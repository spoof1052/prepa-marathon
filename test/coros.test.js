import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchActivities, importRuns } from '../src/coros.js';
import { reviewWeek, validateLog } from '../src/review.js';

const paces = { easy: { min: 405, max: 449 } };
const weeks = ['2027-01-04', '2027-01-11'].map((startDate, i) => ({
  startDate,
  targetKm: 15,
  sessions: [5, 7, 10].map((d) => ({ date: `2027-01-${String(d + i * 7).padStart(2, '0')}`, type: 'easy', km: 5 })),
}));
const run = (day, km = 5, extra = {}) => ({
  id: `i${day}-${km}`,
  start_date_local: `2027-01-${day}T18:30:00`,
  type: 'Run',
  source: 'COROS',
  distance: km * 1000,
  moving_time: km * 420,
  total_elevation_gain: 42.4,
  average_heartrate: 150,
  athlete_max_hr: 200,
  ...extra,
});
const go = (activities, logs = {}, ignored = []) =>
  importRuns({ weeks, logs, ignored, startDate: '2027-01-04', activities });
const manual = (km) => ({ km, minutes: null, effort: 'hard', pain: true });

test('une course devient une séance courue', () => {
  const { logs, count, changedWeeks } = go([run('05')]);
  assert.equal(count, 1);
  assert.deepEqual(changedWeeks, ['2027-01-04']);
  assert.deepEqual(logs, {
    '2027-01-05': { ids: ['i05-5'], date: '2027-01-05', km: 5, minutes: 35, climb: 42, hr: 150, hrMax: 200, effort: null, pain: false },
  });
  Object.values(logs).forEach(validateLog);
});

test('importer deux fois ne crée pas de doublon', () => {
  const activities = [run('06'), run('08'), run('09', 3), run('10', 6)];
  const first = go(activities);
  const second = go(activities, first.logs);
  assert.equal(second.count, 0);
  assert.deepEqual(second.logs, first.logs);
  assert.deepEqual(go(activities, {}, activities.map((a) => a.id)).logs, {});
});

test('une séance déplacée garde l’ordre de la semaine', () => {
  const { logs } = go([run('10', 7), run('08', 6), run('06', 5)]);
  assert.deepEqual(Object.entries(logs).map(([d, l]) => [d, l.km]).sort(), [['2027-01-05', 5], ['2027-01-07', 6], ['2027-01-10', 7]]);
});

test('la montre complète une saisie manuelle sans la doubler', () => {
  const same = go([run('05', 5.2)], { '2027-01-05': manual(5) });
  assert.deepEqual(Object.keys(same.logs), ['2027-01-05']);
  assert.equal(same.logs['2027-01-05'].km, 5.2);
  assert.equal(same.logs['2027-01-05'].effort, 'hard');
  assert.equal(same.logs['2027-01-05'].pain, true);
  const moved = go([run('06', 5.2)], { '2027-01-05': manual(5) });
  assert.deepEqual(Object.keys(moved.logs), ['2027-01-05']);
});

test('deux courses le même jour s’additionnent, même importées séparément', () => {
  const second = run('05', 2, { icu_rpe: 9 });
  const together = go([run('05'), second]).logs;
  assert.deepEqual(go([second], go([run('05')]).logs).logs, together);
  assert.equal(together['2027-01-05'].km, 7);
  assert.equal(together['2027-01-05'].minutes, 49);
  assert.equal(together['2027-01-05'].climb, 84);
  assert.equal(together['2027-01-05'].hr, 150);
  assert.equal(together['2027-01-05'].effort, 'hard');
});

test('une course en plus compte dans le bilan', () => {
  const { logs } = go([run('05'), run('07'), run('09'), run('10', 5.5)].concat(run('08', 6)));
  assert.equal(Object.keys(logs).length, 5);
  const review = reviewWeek(weeks[0], logs, paces);
  assert.equal(review.doneKm, 26.5);
  assert.equal(review.doneCount, 3);
  assert.equal(review.unratedCount, 5);
  assert.equal(review.code, 'OVER');
});

test('activités ignorées', () => {
  const { logs, count } = go([
    run('05', 5, { type: 'Ride' }),
    run('05', 0.2),
    { id: 'strava' },
    { ...run('05'), start_date_local: '2026-12-30T10:00:00' },
    { ...run('05'), id: 'apres', start_date_local: '2027-02-20T10:00:00' },
  ]);
  assert.deepEqual([logs, count], [{}, 0]);
  assert.equal(go([run('05', 5, { type: 'TrailRun' })]).count, 1);
});

test('appel à Intervals.icu et erreurs', async (t) => {
  const calls = [];
  let answer = { ok: true, status: 200, json: async () => [] };
  t.mock.method(globalThis, 'fetch', async (...args) => {
    calls.push(args);
    if (answer instanceof Error) throw answer;
    return answer;
  });
  assert.deepEqual(await fetchActivities('abc', '2027-01-04'), []);
  assert.match(calls[0][0], /^https:\/\/intervals\.icu\/api\/v1\/athlete\/0\/activities\?oldest=2027-01-04&/);
  assert.equal(atob(calls[0][1].headers.Authorization.slice(6)), 'API_KEY:abc');
  answer = { ok: false, status: 401 };
  await assert.rejects(fetchActivities('abc', '2027-01-04'), /Clé refusée/);
  answer = { ok: false, status: 500 };
  await assert.rejects(fetchActivities('abc', '2027-01-04'), /500/);
  answer = new TypeError('réseau');
  await assert.rejects(fetchActivities('abc', '2027-01-04'), /injoignable/);
});
