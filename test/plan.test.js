import test from 'node:test';
import assert from 'node:assert/strict';
import { computePaces, generatePlan, predictSeconds } from '../src/plan.js';

const DAY = 86400000;
const num = (iso) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const iso = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const HARD = ['threshold', 'interval', 'marathon'];
const base = {
  startDate: '2027-01-04',
  raceDate: '2027-04-25',
  goalSeconds: null,
  recentRace: { distanceKm: 10, seconds: 3000 },
  weeklyKm: 40,
  longestRunKm: 14,
  days: [1, 3, 5, 6],
  longRunDay: 6,
};
const codes = (profile) => generatePlan({ ...base, ...profile }).warnings.map((w) => w.code);

function checkPlan(p) {
  const label = JSON.stringify(p);
  const { weeks, paces } = generatePlan(p);
  const race = num(p.raceDate);
  const all = weeks.flatMap((w) => w.sessions);
  const easyMid = (paces.easy.min + paces.easy.max) / 2;
  const ok = (condition, message) => assert.ok(condition, `${message} ${label}`);

  assert.equal(all.at(-1).type, 'race', label);
  assert.equal(all.at(-1).date, p.raceDate, label);
  assert.equal(all.filter((s) => s.type === 'race').length, 1, label);
  assert.equal(new Set(all.map((s) => s.date)).size, all.length, label);

  let load = null;
  let longest = null;
  weeks.forEach((w, i) => {
    const runs = w.sessions.filter((s) => s.type !== 'race');
    const total = runs.reduce((t, s) => t + s.km, 0);
    const partial = i === 0 && num(p.startDate) !== num(w.startDate);
    const training = ['base', 'build'].includes(w.phase);
    assert.equal(w.targetKm, total, label);
    assert.equal((num(w.startDate) + 3) % 7, 0, label);
    for (const s of w.sessions) {
      const offset = num(s.date) - num(w.startDate);
      ok(offset >= 0 && offset < 7, 'hors semaine');
      ok(num(s.date) >= num(p.startDate), 'avant le début');
      if (s.type === 'race') continue;
      ok(p.days.includes(offset), 'jour non choisi');
      ok(race - num(s.date) >= 2, 'séance la veille');
      ok(s.km >= 3 && Number.isInteger(s.km * 2), 'km invalide');
      ok(s.description.length > 0 && !/NaN|undefined/.test(s.description), 'description');
    }
    const long = runs.find((s) => s.type === 'long');
    if (long) {
      ok(long.km <= 32 && long.km * easyMid <= 10800, 'sortie longue trop longue');
      ok(runs.every((s) => s.km <= long.km), 'la sortie longue doit être la plus longue');
      // 55 % du volume visé au plus ; marge pour un reste de moins de 3 km non placé et les séances plafonnées.
      if (!partial) ok(long.km <= Math.max(3, (total + 2.5) * 0.6), 'part de sortie longue');
      if (i === 0) ok(long.km <= p.longestRunKm, 'première sortie longue');
      if (longest !== null) ok(long.km <= longest + 3, 'sortie longue : hausse trop brusque');
      if (!partial) longest = Math.max(longest ?? 0, long.km);
      ok(race - num(long.date) >= 6, 'sortie longue trop proche');
    }
    const hard = runs.filter((s) => HARD.includes(s.type));
    ok(hard.length <= (w.phase === 'build' && !w.cutback && p.days.length >= 5 ? 2 : 1), 'trop de qualité');
    ok(hard.every((s) => race - num(s.date) >= 3), 'qualité trop proche');
    if (!partial) ok(hard.reduce((t, s) => t + s.fastKm, 0) <= total * 0.25 + 1e-9, 'trop de vite');
    if (w.phase === 'race') ok(!long, 'sortie longue la semaine de course');
    if (training && !partial) {
      if (w.cutback) ok(total <= load * 0.8 + 1e-9 || load === null, 'semaine allégée');
      else {
        if (load !== null) ok(total <= load * 1.08 + 1e-9, 'progression');
        load = total;
      }
      ok(total <= Math.max(p.weeklyKm * 1.08, Math.min(p.weeklyKm * Math.max(1.8, 1.04 ** weeks.length), p.days.length * 16)), 'plafond');
    }
  });
  const peak = Math.max(...weeks.filter((w) => ['base', 'build'].includes(w.phase)).map((w) => w.targetKm));
  ok(weeks.at(-1).targetKm <= peak, 'affûtage');
  const firstTaper = weeks.findIndex((w) => w.phase === 'taper');
  ok(!weeks[firstTaper - 1].cutback, 'allégée avant affûtage');

  const strain = all.filter((s) => s.type === 'long' || HARD.includes(s.type)).map((s) => num(s.date));
  strain.forEach((d, i) => ok(i === 0 || d - strain[i - 1] >= 2, 'séances dures collées'));
}

test('invariants sur une matrice de profils', () => {
  let count = 0;
  const daySets = [[[0, 5, 6], 6], [[1, 3, 6], 6], [[0, 1, 2], 0], [[1, 3, 5, 6], 6], [[0, 2, 4, 5, 6], 5], [[0, 1, 2, 3, 4], 2], [[0, 1, 2, 3, 5, 6], 6]];
  for (const [days, longRunDay] of daySets)
    for (const n of [4, 7, 8, 12, 16, 24, 30, 52])
      for (const weeklyKm of [10, 30, 60, 100, 150])
        for (const seconds of [2000, 3000, 6500])
          for (const raceDow of [0, 2, 5, 6])
            for (const startDow of [0, 2, 6]) {
              const monday = num('2027-01-04');
              checkPlan({
                startDate: iso(monday + startDow),
                raceDate: iso(monday + (n - 1) * 7 + raceDow),
                goalSeconds: null,
                recentRace: { distanceKm: 10, seconds },
                weeklyKm,
                longestRunKm: Math.max(3, Math.min(30, weeklyKm * 0.4)),
                days,
                longRunDay,
              });
              count++;
            }
  assert.equal(count, 7 * 8 * 5 * 3 * 4 * 3);
});

test('allures calculées avec la formule de Riegel', () => {
  // 10 km en 50:00 : référence calculée à la main, 3000 × 4,2195^1,06 ≈ 13800 s.
  assert.ok(Math.abs(predictSeconds(base.recentRace, 42.195) - 13800) < 10);
  assert.equal(predictSeconds(base.recentRace, 10), 3000);
  const p = computePaces(base);
  assert.ok(p.interval < p.threshold && p.threshold < p.marathon && p.marathon < p.easy.min && p.easy.min < p.easy.max);
  assert.equal(computePaces({ ...base, goalSeconds: 9000 }).marathon, p.marathon);
  assert.equal(computePaces({ ...base, goalSeconds: 42195 / 2.5 }).marathon, 400);
});

test('l’allure de confort corrige un chrono couru sans forcer', () => {
  const slow = { ...base, recentRace: { distanceKm: 7, seconds: 2652 } };
  assert.equal(computePaces({ ...slow, comfortPace: 405 }).easy.min, 405);
  assert.equal(computePaces({ ...slow, comfortPace: 405 }).marathon, 368); // 405 / 1,1
  assert.deepEqual(computePaces({ ...slow, comfortPace: 700 }), computePaces(slow));
  assert.deepEqual(computePaces({ ...slow, comfortPace: null }), computePaces(slow));
});

test('le volume progresse vraiment pour un profil courant', () => {
  const { weeks } = generatePlan(base);
  assert.equal(weeks.length, 16);
  assert.equal(weeks[0].targetKm, 40);
  assert.ok(Math.max(...weeks.map((w) => w.targetKm)) >= 60);
  assert.ok(Math.max(...weeks.flatMap((w) => w.sessions.filter((s) => s.type === 'long').map((s) => s.km))) >= 26);
  for (const type of HARD) assert.ok(weeks.some((w) => w.sessions.some((s) => s.type === type)), type);
});

test('une préparation de 9 mois monte doucement', () => {
  const { weeks } = generatePlan({ ...base, weeklyKm: 25, longestRunKm: 9, raceDate: '2027-10-03' });
  assert.equal(weeks.length, 39);
  const load = weeks.filter((w) => ['base', 'build'].includes(w.phase) && !w.cutback).map((w) => w.targetKm);
  load.slice(1).forEach((km, i) => assert.ok(km <= load[i] * 1.04 + 0.5, `${load[i]} -> ${km}`));
  assert.ok(load.at(-1) >= 60 && load.at(-1) <= 64);
  assert.ok(weeks.slice(0, 16).every((w) => w.sessions.every((s) => ['easy', 'long'].includes(s.type))));
  assert.ok(weeks.slice(16).some((w) => w.sessions.some((s) => s.type === 'threshold')));
});

test('avertissements', () => {
  assert.deepEqual(codes({}), []);
  assert.ok(codes({ goalSeconds: 10800 }).includes('GOAL_TOO_FAST'));
  assert.ok(codes({ raceDate: '2027-03-07' }).includes('SHORT_PREP'));
  assert.ok(codes({ raceDate: '2027-09-26' }).includes('LONG_PREP'));
  assert.ok(codes({ weeklyKm: 10 }).includes('LOW_VOLUME'));
  for (const days of [[1, 3, 6], [1, 4, 6], [2, 4, 6]]) assert.ok(!codes({ days }).includes('NO_REST_DAY'));
  for (const days of [[0, 3, 6], [1, 2, 6], [3, 5, 6]]) assert.ok(codes({ days }).includes('NO_REST_DAY'));
  assert.ok(codes({ weeklyKm: 120 }).includes('VOLUME_REDUCED'));
});

test('entrées invalides refusées', () => {
  for (const [bad, message] of [
    [{ startDate: '2027-02-30' }, /début/],
    [{ raceDate: 'demain' }, /course/],
    [{ raceDate: '2027-01-24' }, /semaines/],
    [{ raceDate: '2026-04-25' }, /semaines/],
    [{ raceDate: '2029-04-25' }, /semaines/],
    [{ recentRace: undefined }, /chrono/],
    [{ recentRace: { distanceKm: 2, seconds: 600 } }, /chrono/],
    [{ recentRace: { distanceKm: 10, seconds: 600 } }, /allure/],
    [{ recentRace: { distanceKm: 10, seconds: NaN } }, /allure/],
    [{ goalSeconds: 3600 }, /objectif/],
    [{ goalSeconds: undefined }, /objectif/],
    [{ weeklyKm: Infinity }, /volume/],
    [{ weeklyKm: 5 }, /volume/],
    [{ comfortPace: 60 }, /confort/],
    [{ comfortPace: 'vite' }, /confort/],
    [{ longestRunKm: undefined }, /longue sortie/],
    [{ longestRunKm: 2 }, /longue sortie/],
    [{ days: [1, 6] }, /jours/],
    [{ days: [1, 1, 6] }, /jours/],
    [{ days: [1, 3, 7] }, /jours/],
    [{ longRunDay: 0 }, /sortie longue/],
  ])
    assert.throws(() => generatePlan({ ...base, ...bad }), message, JSON.stringify(bad));
});

test('le profil n’est pas modifié et le résultat est stable', () => {
  const profile = structuredClone(base);
  profile.days = [6, 1, 5, 3];
  const before = structuredClone(profile);
  const first = generatePlan(profile);
  assert.deepEqual(profile, before);
  assert.deepEqual(generatePlan(profile), first);
});
