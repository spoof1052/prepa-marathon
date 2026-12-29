import test from 'node:test';
import assert from 'node:assert/strict';
import { monthWeeks, shiftMonth } from '../src/calendar.js';

test('chaque mois contient tous ses jours, dans la bonne colonne', () => {
  for (let month = '2026-01'; month < '2029-01'; month = shiftMonth(month, 1)) {
    const weeks = monthWeeks(month);
    const [y, m] = month.split('-').map(Number);
    const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const expected = Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
    assert.deepEqual(weeks.flat().filter(Boolean), expected);
    for (const week of weeks) {
      assert.equal(week.length, 7);
      assert.ok(week.some(Boolean));
      week.forEach((date, i) => date && assert.equal((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7, i));
    }
  }
});

test('le changement de mois passe les années', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2027-01', -1), '2026-12');
});
