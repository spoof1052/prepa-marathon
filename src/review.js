import { formatPace } from './plan.js';

// Effet de chaque bilan sur la semaine suivante :
// week = part du volume prévu cette semaine-là, trend = niveau d'où repart la progression.
const DECISIONS = {
  PAIN: {
    adjust: { week: 0.7, trend: 0.85, easyOnly: true },
    title: 'On lève le pied',
    advice: 'Tu as signalé une douleur : volume réduit et footing uniquement. Ne cours pas si elle modifie ta foulée. Si elle persiste ou s’aggrave, arrête et consulte.',
  },
  MISSED: {
    adjust: { week: 0.85, trend: 0.9, easyOnly: true },
    title: 'Reprise en douceur',
    advice: 'Aucune séance courue : on repart un peu plus bas, sans rattraper les kilomètres manqués.',
  },
  TIRED: {
    adjust: { week: 0.85, trend: 1, easyOnly: true },
    title: 'Semaine de récupération',
    advice: 'La plupart de tes séances ont été difficiles : la semaine prochaine est allégée et sans séance rapide.',
  },
  PARTIAL: {
    adjust: { week: 0.9, trend: 0.95, easyOnly: false },
    title: 'On réduit un peu',
    advice: 'Tu as couru moins de 60 % du volume prévu : la suite repart légèrement plus bas, sans rattrapage.',
  },
  HOLD: {
    adjust: { week: 1, trend: 1, easyOnly: false },
    title: 'On stabilise',
    advice: 'Il manque une partie du volume : on le consolide avant de l’augmenter.',
  },
  OVER: {
    adjust: { week: 1, trend: 1, easyOnly: false },
    title: 'On n’accélère pas',
    advice: 'Tu as couru nettement plus que prévu : le volume prévu n’augmente pas la semaine prochaine, pour laisser ton corps s’adapter.',
  },
  PROGRESS: { adjust: null, title: 'On continue', advice: 'Semaine réussie : la progression se poursuit comme prévu.' },
};

const addDays = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

export const describe = (code) => DECISIONS[code];

// Courses de la semaine qui ne correspondent à aucune séance prévue.
export function extraRuns(week, logs) {
  const end = addDays(week.startDate, 6);
  return Object.keys(logs)
    .filter((date) => date >= week.startDate && date <= end && !week.sessions.some((s) => s.date === date))
    .sort()
    .map((date) => ({ date, type: 'extra', km: logs[date].km }));
}

export function reviewWeek(week, logs, paces) {
  const planned = week.sessions.filter((s) => logs[s.date]);
  const done = [...planned, ...extraRuns(week, logs)].map((s) => ({ type: s.type, ...logs[s.date] }));
  const doneKm = done.reduce((total, log) => total + log.km, 0);
  const ratio = doneKm / week.targetKm;
  const hard = done.filter((log) => log.effort === 'hard').length;

  let code = 'PROGRESS';
  if (done.some((log) => log.pain)) code = 'PAIN';
  else if (!done.length) code = 'MISSED';
  else if (hard > done.length / 2) code = 'TIRED';
  else if (ratio < 0.6) code = 'PARTIAL';
  else if (ratio < 0.85) code = 'HOLD';
  else if (ratio > 1.2) code = 'OVER';

  const easy = done.filter((log) => log.minutes && ['easy', 'long'].includes(log.type));
  const easyKm = easy.reduce((total, log) => total + log.km, 0);
  const easyPace = easyKm ? (easy.reduce((total, log) => total + log.minutes, 0) * 60) / easyKm : null;
  return {
    code,
    doneKm,
    plannedKm: week.targetKm,
    doneCount: planned.length,
    unratedCount: done.filter((log) => !log.effort).length,
    plannedCount: week.sessions.length,
    paceNote:
      easyPace && easyPace < paces.easy.min - 5
        ? `Tes footings sont trop rapides : ${formatPace(easyPace)} en moyenne. Reste au-dessus de ${formatPace(paces.easy.min)}.`
        : '',
  };
}

// La plus ancienne semaine terminée sans bilan ; une semaine entièrement notée peut être analysée dès sa dernière séance.
export function weekToReview(weeks, logs, reviews, today) {
  return weeks.find(
    (w) =>
      w.phase !== 'race' &&
      w.sessions.length > 0 &&
      !reviews[w.startDate] &&
      (addDays(w.startDate, 6) < today || (w.sessions.at(-1).date <= today && w.sessions.every((s) => logs[s.date]))),
  );
}

export function adjustmentsFrom(reviews) {
  return Object.fromEntries(
    Object.entries(reviews)
      .filter(([, review]) => DECISIONS[review.code].adjust)
      .map(([monday, review]) => [addDays(monday, 7), DECISIONS[review.code].adjust]),
  );
}

export function validateLog({ km, minutes, effort }) {
  if (!(Number.isFinite(km) && km > 0 && km <= 100)) throw new Error('La distance doit être comprise entre 0 et 100 km.');
  if (minutes !== null && !(Number.isFinite(minutes) && minutes / km >= 2 && minutes / km <= 20))
    throw new Error('La durée ne correspond pas à la distance : vérifie les minutes.');
  // null : course importée dont le ressenti n'est pas encore noté.
  if (![null, 'easy', 'ok', 'hard'].includes(effort)) throw new Error('Indique ton ressenti.');
}
