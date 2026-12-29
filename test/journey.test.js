import test from 'node:test';
import assert from 'node:assert/strict';
import { arrivalDate, createJourney, decodePolyline, journeySteps, travelled, validateJourney } from '../src/journey.js';

const GEOMETRY = '_p~iF~ps|U_ulLnnqC_mqNvxq`@'; // exemple officiel du format
const journey = { from: { name: 'A' }, to: { name: 'B' }, since: '2027-01-01', km: 20, geometry: GEOMETRY };

test('le dénivelé compte et le voyage s’arrête à l’arrivée', () => {
  const logs = {
    '2027-01-08': { km: 10, climb: 200, date: '2027-01-09' },
    '2026-12-30': { km: 50 },
    '2027-01-03': { km: 5 },
    '2027-01-15': { km: 8, climb: null },
    '2027-01-17': { km: 5 },
  };
  assert.deepEqual(
    journeySteps(journey, logs).map(({ date, from, to }) => [date, from, to]),
    [['2027-01-03', 0, 5], ['2027-01-09', 5, 17], ['2027-01-15', 17, 20]],
  );
});

test('arrivée estimée avec les séances prévues', () => {
  const sessions = [{ date: 'a', km: 5 }, { date: 'b', km: 5 }, { date: 'c', km: 7 }];
  assert.equal(arrivalDate(10, sessions), 'b');
  assert.equal(arrivalDate(10.1, sessions), 'c');
  assert.equal(arrivalDate(50, sessions), null);
});

test('tracé et position', () => {
  const points = decodePolyline(GEOMETRY);
  assert.deepEqual(points, [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  assert.deepEqual(travelled(points, 0), [points[0]]);
  assert.deepEqual(travelled(points, 1).at(-1).map((n) => n.toFixed(4)), points[2].map((n) => n.toFixed(4)));
  const line = [[0, 0], [0, 1], [0, 1], [0, 4]];
  assert.ok(Math.abs(travelled(line, 0.5).at(-1)[1] - 2) < 1e-9);
  assert.throws(() => decodePolyline('_p~iF~ps|'), /illisible/);
});

test('création d’un voyage et erreurs', async (t) => {
  t.mock.method(globalThis, 'setTimeout', (callback) => callback());
  const urls = [];
  let route = { code: 'Ok', routes: [{ distance: 333868, geometry: GEOMETRY }] };
  let places = [{ name: 'Lyon', display_name: 'Lyon, France', lat: '45.7', lon: '4.8' }];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url);
    return { ok: true, status: 200, json: async () => (url.includes('search') ? places : route) };
  });
  const made = await createJourney('Lyon & co', 'Marseille', '2027-01-01');
  assert.equal(made.km, 333.9);
  assert.match(urls[0], /q=Lyon%20%26%20co$/);
  assert.match(urls[2], /4\.8,45\.7;4\.8,45\.7/);
  route = { code: 'NoRoute' };
  await assert.rejects(createJourney('a', 'b', '2027-01-01'), /Aucun itinéraire/);
  places = [];
  await assert.rejects(createJourney('zzz', 'b', '2027-01-01'), /introuvable : zzz/);
  for (const bad of [{ km: 2 }, { km: NaN }, { from: undefined }, { since: 'x' }, { geometry: '' }])
    assert.throws(() => validateJourney({ ...journey, ...bad }), JSON.stringify(bad));
});
