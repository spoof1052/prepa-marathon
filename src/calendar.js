const DAY_MS = 86400000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

export const monthOf = (date) => date.slice(0, 7);

export function shiftMonth(month, by) {
  const [year, number] = month.split('-').map(Number);
  return monthOf(iso(Date.UTC(year, number - 1 + by, 1)));
}

// Semaines du lundi au dimanche couvrant le mois ; null hors du mois.
export function monthWeeks(month) {
  const first = Date.parse(`${month}-01T00:00:00Z`);
  const monday = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY_MS;
  const weeks = [];
  for (let start = monday; monthOf(iso(start)) <= month; start += 7 * DAY_MS) {
    weeks.push(
      Array.from({ length: 7 }, (_, i) => iso(start + i * DAY_MS)).map((date) => (monthOf(date) === month ? date : null)),
    );
  }
  return weeks;
}
