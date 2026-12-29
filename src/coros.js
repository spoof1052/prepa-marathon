// Les courses COROS sont lues dans Intervals.icu, qui les reçoit de la montre.
const FIELDS = 'id,start_date_local,type,source,distance,moving_time,total_elevation_gain,icu_rpe,average_heartrate,athlete_max_hr';
const toDay = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000;

export async function fetchActivities(key, oldest) {
  let response;
  try {
    // 0 désigne le propriétaire de la clé.
    response = await fetch(`https://intervals.icu/api/v1/athlete/0/activities?oldest=${oldest}&fields=${FIELDS}`, {
      headers: { Authorization: `Basic ${btoa(`API_KEY:${key}`)}` },
    });
  } catch {
    throw new Error('Intervals.icu est injoignable. Vérifie ta connexion.');
  }
  if (response.status === 401 || response.status === 403) throw new Error('Clé refusée par Intervals.icu. Vérifie-la.');
  if (!response.ok) throw new Error(`Intervals.icu a répondu par une erreur (${response.status}). Réessaie plus tard.`);
  return response.json();
}

const effortFrom = (rpe) => (!rpe ? null : rpe <= 4 ? 'easy' : rpe <= 7 ? 'ok' : 'hard');

function toRun(activity) {
  const km = Math.round(activity.distance / 10) / 100;
  const minutes = Math.round((activity.moving_time ?? 0) / 6) / 10;
  const pace = minutes / km;
  return {
    ids: [activity.id],
    date: activity.start_date_local.slice(0, 10),
    km,
    minutes: pace >= 2 && pace <= 20 ? minutes : null,
    climb: Math.round(activity.total_elevation_gain ?? 0),
    hr: activity.average_heartrate ?? null,
    hrMax: activity.athlete_max_hr ?? null, // maximum réglé dans Intervals.icu
    effort: effortFrom(activity.icu_rpe),
    pain: false,
  };
}

function merge(a, b) {
  return {
    ...a,
    ids: [...a.ids, ...b.ids],
    km: Math.round((a.km + b.km) * 100) / 100,
    minutes: a.minutes && b.minutes ? Math.round((a.minutes + b.minutes) * 10) / 10 : null,
    climb: (a.climb ?? 0) + b.climb,
    hr: a.hr && b.hr ? Math.round((a.hr * a.km + b.hr * b.km) / (a.km + b.km)) : null,
    effort: [a.effort, b.effort].includes('hard') ? 'hard' : (a.effort ?? b.effort),
  };
}

// Associe chaque nouvelle course à une séance de sa semaine. Une course sans séance libre est gardée « en plus ».
export function importRuns({ weeks, logs, ignored, startDate, activities }) {
  const known = new Set([...ignored, ...Object.values(logs).flatMap((log) => log.ids ?? [])]);
  const byDate = new Map();
  let count = 0;
  for (const activity of activities) {
    if (!/Run$/.test(activity.type ?? '') || !(activity.distance >= 500 && activity.distance <= 100000)) continue;
    const run = toRun(activity);
    if (known.has(activity.id) || run.date < startDate) continue;
    known.add(activity.id);
    count++;
    byDate.set(run.date, byDate.has(run.date) ? merge(byDate.get(run.date), run) : run);
  }

  const next = { ...logs };
  const changedWeeks = new Set();
  const place = (key, run) => {
    const manual = next[key];
    // La montre complète une saisie manuelle, sans perdre le ressenti déjà noté.
    next[key] = manual ? { ...run, effort: manual.effort ?? run.effort, pain: manual.pain } : run;
  };
  const runs = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  const left = runs.filter((run) => {
    const week = weeks.findLast((w) => w.startDate <= run.date);
    if (!week || toDay(run.date) - toDay(week.startDate) > 6) {
      count -= run.ids.length;
      return false;
    }
    changedWeeks.add(week.startDate);
    const sameDay = Object.keys(next).find((key) => next[key].ids && next[key].date === run.date);
    if (sameDay) next[sameDay] = merge(next[sameDay], run);
    else if (week.sessions.some((s) => s.date === run.date) && !next[run.date]?.ids) place(run.date, run);
    else return true;
    return false;
  });
  for (const run of left) {
    const week = weeks.findLast((w) => w.startDate <= run.date);
    const distance = (s) => Math.abs(toDay(s.date) - toDay(run.date));
    const nearest = (sessions) => sessions.sort((a, b) => distance(a) - distance(b))[0];
    const open = week.sessions.filter((s) => s.type !== 'race');
    const target =
      nearest(open.filter((s) => next[s.date] && !next[s.date].ids && Math.abs(next[s.date].km - run.km) <= run.km * 0.15)) ??
      nearest(open.filter((s) => !next[s.date]));
    if (target) place(target.date, run);
    else next[run.date] = next[run.date]?.ids ? merge(next[run.date], run) : run;
  }
  return { logs: next, count, changedWeeks: [...changedWeeks] };
}
