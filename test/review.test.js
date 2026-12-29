import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePlan } from '../src/plan.js';
import { adjustmentsFrom, reviewWeek, validateLog, weekToReview } from '../src/review.js';

const profile = {
  startDate: '2027-01-04',
  raceDate: '2027-10-10',
  goalSeconds: 15000,
  recentRace: { distanceKm: 7, seconds: 2652 },
  comfortPace: 405,
  weeklyKm: 15,
  longestRunKm: 9,
  days: [1, 3, 6],
  longRunDay: 6,
};
const HARD = ['threshold', 'interval', 'marathon'];
const original = generatePlan(profile);
const logAll = (week, change = {}) =>
  Object.fromEntries(week.sessions.map((s) => [s.date, { km: s.km, minutes: null, effort: 'ok', pain: false, ...change }]));
const codeFor = (logs, week = original.weeks[1]) => reviewWeek(week, logs, original.paces).code;
const planAfter = (index, code, p = profile) =>
  generatePlan(p, adjustmentsFrom({ [generatePlan(p).weeks[index].startDate]: { code } }));

test('décision selon la semaine courue', () => {
  const week = original.weeks[1];
  const all = logAll(week);
  const [a, b, c] = week.sessions.map((s) => s.date);
  assert.equal(codeFor(all), 'PROGRESS');
  assert.equal(codeFor({}), 'MISSED');
  assert.equal(codeFor({ [a]: all[a] }), 'PARTIAL');
  assert.equal(codeFor({ [a]: all[a], [c]: all[c] }), 'HOLD');
  assert.equal(codeFor({ ...all, [c]: { ...all[c], km: 12 } }), 'OVER');
  assert.equal(codeFor(logAll(week, { effort: 'hard' })), 'TIRED');
  assert.equal(codeFor({ ...all, [b]: { ...all[b], effort: 'hard' } }), 'PROGRESS');
  assert.equal(codeFor({ ...logAll(week, { effort: 'hard' }), [b]: { ...all[b], pain: true } }), 'PAIN');
});

test('des footings courus trop vite ou cardio trop haut bloquent la hausse', () => {
  const week = original.weeks[0];
  const review = (change) => reviewWeek(week, logAll(week, change), original.paces);
  assert.equal(review({ minutes: 28 }).code, 'FAST'); // 5:36/km au lieu de 6:45
  assert.equal(review({ minutes: 33 }).code, 'PROGRESS'); // un peu vite : simple conseil
  assert.equal(review({ minutes: 36, hr: 175, hrMax: 200 }).code, 'FAST');
  const warm = review({ minutes: 36, hr: 165, hrMax: 200 });
  assert.equal(warm.code, 'PROGRESS');
  assert.match(warm.pulseNote, /sous 160/);
  assert.equal(review({ minutes: 36, hr: 150, hrMax: 200 }).pulseNote, '');
  assert.equal(review({ minutes: 28, pain: true }).code, 'PAIN');
});

test('les footings trop rapides sont signalés', () => {
  const week = original.weeks[0]; // trois séances de 5 km, allure facile dès 6:45
  assert.match(reviewWeek(week, logAll(week, { minutes: 30 }), original.paces).paceNote, /6:00/);
  assert.equal(reviewWeek(week, logAll(week, { minutes: 35 }), original.paces).paceNote, '');
  assert.equal(reviewWeek(week, logAll(week), original.paces).paceNote, '');
});

test('le recalcul ne touche jamais le passé et ne rattrape pas les kilomètres', () => {
  for (const code of ['PAIN', 'MISSED', 'TIRED', 'PARTIAL', 'FAST', 'HOLD', 'OVER'])
    for (let i = 0; i < original.weeks.length - 1; i++) {
      const { weeks } = planAfter(i, code);
      const label = `${code} semaine ${i + 1}`;
      assert.deepEqual(weeks.slice(0, i + 1), original.weeks.slice(0, i + 1), label);
      assert.equal(weeks.length, 40, label);
      weeks.forEach((w, k) => assert.ok(w.targetKm <= original.weeks[k].targetKm + 1, `${label} -> ${k + 1}`));
      if (['PAIN', 'MISSED', 'TIRED'].includes(code)) {
        assert.ok(!weeks[i + 1].sessions.some((s) => HARD.includes(s.type)), label);
        assert.ok(weeks[i + 1].targetKm < original.weeks[i + 1].targetKm, label);
      }
    }
});

test('après un bilan, la progression reste limitée à 8 %', () => {
  for (const code of ['PAIN', 'MISSED', 'PARTIAL', 'HOLD'])
    for (const i of [1, 4, 20, 30]) {
      const load = planAfter(i, code).weeks.slice(i + 2).filter((w) => !w.cutback && ['base', 'build'].includes(w.phase));
      load.slice(1).forEach((w, k) => assert.ok(w.targetKm <= load[k].targetKm * 1.08 + 1e-9, `${code} ${i}`));
    }
});

test('une semaine réussie ne change rien ; des absences répétées font baisser la suite', () => {
  assert.deepEqual(planAfter(5, 'PROGRESS'), original);
  const missed = (n) =>
    generatePlan(profile, adjustmentsFrom(Object.fromEntries(original.weeks.slice(8, 8 + n).map((w) => [w.startDate, { code: 'MISSED' }]))));
  assert.ok(missed(4).weeks[13].targetKm < missed(1).weeks[13].targetKm);
  assert.ok(missed(30).weeks.every((w) => w.sessions.length > 0));
});

test('moment du bilan', () => {
  const [first, second] = original.weeks;
  const at = (today, logs = {}, reviews = {}) => weekToReview(original.weeks, logs, reviews, today)?.number;
  assert.equal(at('2027-01-10'), undefined); // dimanche, rien de noté
  assert.equal(at('2027-01-10', logAll(first)), 1); // dimanche, tout est noté
  assert.equal(at('2027-01-11'), 1);
  assert.equal(at('2027-01-18', {}, { [first.startDate]: { code: 'MISSED' } }), 2);
  assert.equal(at('2027-01-18', {}, { [first.startDate]: {}, [second.startDate]: {} }), undefined);
});

test('saisies invalides refusées', () => {
  const ok = { km: 5, minutes: 35, effort: 'ok' };
  validateLog(ok);
  validateLog({ ...ok, minutes: null });
  for (const bad of [{ km: 0 }, { km: NaN }, { km: 500 }, { minutes: 3 }, { minutes: 3000 }, { effort: 'x' }, { climb: -5 }, { climb: NaN }])
    assert.throws(() => validateLog({ ...ok, ...bad }), JSON.stringify(bad));
  assert.throws(() => adjustmentsFrom({ '2027-01-04': { code: 'x' } }));
});
