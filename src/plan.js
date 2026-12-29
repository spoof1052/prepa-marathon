const MARATHON_KM = 42.195;
const DAY_MS = 86400000;
const EASY_MIN = 1.1; // footing le plus rapide, par rapport à l'allure marathon prévue

const toDay = (iso) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;
const toIso = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const weekday = (day) => (day + 3) % 7; // le 1er janvier 1970 était un jeudi
const mondayOf = (day) => day - weekday(day);
const floorHalf = (km) => Math.floor(km * 2 + 1e-9) / 2;
const sum = (sessions) => sessions.reduce((total, s) => total + s.km, 0);
// Distance sur la semaine circulaire : dimanche et lundi sont voisins.
const gap = (a, b) => Math.min(Math.abs(a - b), 7 - Math.abs(a - b));

export function formatPace(seconds) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}/km`;
}

export function predictSeconds({ distanceKm, seconds }, targetKm) {
  return seconds * (targetKm / distanceKm) ** 1.06;
}

// Un chrono couru sans forcer sous-estime le niveau : l'allure de confort sert alors de repère.
function marathonSeconds({ recentRace, comfortPace }) {
  const fromRace = predictSeconds(recentRace, MARATHON_KM);
  return comfortPace ? Math.min(fromRace, (comfortPace / EASY_MIN) * MARATHON_KM) : fromRace;
}

export function computePaces(profile) {
  const { goalSeconds } = profile;
  const seconds = marathonSeconds(profile);
  const predicted = seconds / MARATHON_KM;
  const hourKm = MARATHON_KM * (3600 / seconds) ** (1 / 1.06);
  return {
    easy: { min: Math.round(predicted * EASY_MIN), max: Math.round(predicted * 1.22) },
    // Un objectif trop rapide ne doit pas accélérer l'entraînement.
    marathon: Math.round(Math.max(predicted, (goalSeconds ?? 0) / MARATHON_KM)),
    threshold: Math.round(3600 / hourKm),
    interval: Math.round(predictSeconds({ distanceKm: MARATHON_KM, seconds }, 5) / 5),
  };
}

function validate({ startDate, raceDate, goalSeconds, recentRace, comfortPace, weeklyKm, longestRunKm, days, longRunDay }) {
  const check = (ok, message) => {
    if (!ok) throw new Error(message);
  };
  const between = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
  const isDate = (iso) =>
    /^\d{4}-\d{2}-\d{2}$/.test(iso) && Number.isFinite(toDay(iso)) && toIso(toDay(iso)) === iso;

  check(isDate(startDate), 'La date de début est invalide.');
  check(isDate(raceDate), 'La date de course est invalide.');
  const weeks = (mondayOf(toDay(raceDate)) - mondayOf(toDay(startDate))) / 7 + 1;
  check(between(weeks, 4, 52), 'La préparation doit durer entre 4 et 52 semaines.');
  check(between(recentRace?.distanceKm, 3, MARATHON_KM), 'Le chrono récent doit porter sur 3 à 42,195 km.');
  check(
    between(recentRace.seconds / recentRace.distanceKm, 150, 720),
    'L’allure du chrono récent doit être comprise entre 2:30 et 12:00/km.',
  );
  check(comfortPace == null || between(comfortPace, 180, 720), 'L’allure de confort doit être comprise entre 3:00 et 12:00/km.');
  check(goalSeconds === null || between(goalSeconds, 7200, 28800), 'L’objectif doit être compris entre 2 h et 8 h.');
  check(between(weeklyKm, 10, 150), 'Le volume hebdomadaire doit être compris entre 10 et 150 km.');
  check(between(longestRunKm, 3, MARATHON_KM), 'La plus longue sortie récente doit faire entre 3 et 42,195 km.');
  check(
    Array.isArray(days) && days.length >= 3 && days.length <= 6 && new Set(days).size === days.length &&
      days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6),
    'Choisis entre 3 et 6 jours d’entraînement différents.',
  );
  check(days.includes(longRunDay), 'Le jour de sortie longue doit être un jour d’entraînement.');
  return weeks;
}

// Les mêmes jours servent chaque semaine : aucun enchaînement intense possible du dimanche au lundi.
function pickHardDays(days, longRunDay) {
  const free = days
    .filter((d) => gap(d, longRunDay) >= 2)
    .sort((a, b) => gap(b, longRunDay) - gap(a, longRunDay) || a - b);
  for (const a of free) {
    const b = free.find((d) => gap(a, d) >= 2);
    if (b !== undefined) return [a, b];
  }
  return free.slice(0, 1);
}

function hardSession(type, targetKm, limitKm, paces) {
  if (type === 'interval') {
    const kmFor = (reps) => Math.ceil((reps * 1.4 + 3) * 2 - 1e-9) / 2;
    let reps = Math.floor(Math.min(8, targetKm * 0.1));
    while (reps >= 3 && kmFor(reps) > limitKm) reps--;
    if (reps < 3) return null;
    return {
      type,
      km: kmFor(reps),
      fastKm: reps,
      description: `Échauffement 2 km, puis ${reps} × 1000 m à ${formatPace(paces.interval)} (récupération 400 m en trottinant), retour au calme 1 km.`,
    };
  }
  const [maxKm, share] = type === 'threshold' ? [10, 0.1] : [16, 0.15];
  const fastKm = floorHalf(Math.min(maxKm, targetKm * share, limitKm - 3));
  if (fastKm < 2) return null;
  return {
    type,
    km: fastKm + 3,
    fastKm,
    description: `Échauffement 2 km, puis ${String(fastKm).replace('.', ',')} km à ${formatPace(paces[type])}, retour au calme 1 km.`,
  };
}

function buildWeek({ monday, wantedKm, longShare, maxLongShare, maxLongKm, hardTypes, ctx }) {
  const { days, longRunDay, hardDays, raceDay, paces } = ctx;
  const easyPace = (paces.easy.min + paces.easy.max) / 2;
  const easyText = `à allure facile, entre ${formatPace(paces.easy.min)} et ${formatPace(paces.easy.max)}.`;
  const usable = days.map((d) => monday + d).filter((day) => raceDay - day >= 2);
  const capFor = (day) => floorHalf(Math.min(raceDay - day < 7 ? 10 : 18, 7200 / easyPace));

  const longDay = monday + longRunDay;
  const hasLong = raceDay - longDay >= 6 && raceDay - monday >= 7;
  const longLimit = Math.min(maxLongKm, 10800 / easyPace);
  // Les parts se calculent sur le volume réellement plaçable, pas sur un volume théorique.
  const targetKm = Math.min(
    wantedKm,
    usable.reduce((total, day) => total + (hasLong && day === longDay ? longLimit : capFor(day)), 0),
  );

  const sessions = [];
  let left = floorHalf(targetKm);
  const add = (session) => {
    sessions.push(session);
    left -= session.km;
    return session;
  };

  const longCap = floorHalf(Math.min(longLimit, Math.max(3, targetKm * maxLongShare)));
  let long = null;
  if (hasLong) {
    const km = Math.min(longCap, Math.max(3, floorHalf(targetKm * longShare)));
    long = add({ day: longDay, type: 'long', km, description: `Sortie longue ${easyText}` });
  }

  const freeHardDays = hardDays.map((d) => monday + d).filter((day) => raceDay - day >= 3);
  for (const type of hardTypes) {
    const day = freeHardDays.shift();
    if (day === undefined) break;
    const limit = Math.min(capFor(day), long ? long.km : Infinity, left);
    const session = hardSession(type, targetKm, limit, paces);
    if (session) add({ day, ...session });
  }

  const easies = usable
    .filter((day) => day !== longDay || !long)
    .filter((day) => !sessions.some((s) => s.day === day))
    .sort((a, b) => gap(weekday(b), longRunDay) - gap(weekday(a), longRunDay) || a - b)
    .slice(0, Math.floor(left / 3))
    .map((day) => add({ day, type: 'easy', km: 3, description: `Footing ${easyText}` }));
  // Répartit le reste par pas de 500 m, toujours sur la séance la plus courte.
  while (left > 0) {
    const open = easies.filter((s) => s.km < Math.min(capFor(s.day), long ? long.km : Infinity));
    if (long && long.km < longCap && !open.length) open.push(long);
    if (!open.length) break;
    open.reduce((a, b) => (b.km < a.km ? b : a)).km += 0.5;
    left -= 0.5;
  }
  return sessions;
}

// adjustments : corrections issues des bilans, par lundi de la semaine à corriger (voir review.js).
export function generatePlan(profile, adjustments = {}) {
  const weekCount = validate(profile);
  const { startDate, raceDate, goalSeconds, weeklyKm, longestRunKm, days, longRunDay } = profile;
  const startDay = toDay(startDate);
  const raceDay = toDay(raceDate);
  const paces = computePaces(profile);
  const predictedSeconds = Math.round(marathonSeconds(profile));
  const ctx = { days, longRunDay, hardDays: pickHardDays(days, longRunDay), raceDay, paces };

  const taper = weekCount < 8 ? [0.6, 0.35] : [0.75, 0.55, 0.35];
  const trainingCount = weekCount - taper.length;
  const [minShare, maxShare] = { 3: [0.35, 0.55], 4: [0.35, 0.5] }[days.length] ?? [0.3, 0.4];

  const isCutback = (i) => i % 4 === 3 && i < trainingCount - 1;
  const loadWeeks = Array.from({ length: trainingCount }, (_, i) => i).filter((i) => !isCutback(i));
  // Avec du temps, on peut dépasser 1,8 fois le volume de départ à raison de 4 % par semaine de charge.
  const maxRatio = Math.max(1.8, 1.04 ** (loadWeeks.length - 1));
  const capKm = Math.max(weeklyKm, Math.min(weeklyKm * maxRatio, days.length * 16));
  // La hausse s'étale sur toute la préparation : plus elle est longue, plus elle est douce.
  const growthFrom = (km, i) =>
    Math.min(1.08, (capKm / km) ** (1 / Math.max(1, loadWeeks.filter((w) => w > i).length)));
  let growth = growthFrom(weeklyKm, 0);
  let trendKm = weeklyKm; // volume visé, avant arrondi

  const weeks = [];
  let loadKm = 0; // volume de la dernière semaine non allégée
  let peakKm = 0;
  let firstKm = 0;
  let longestKm = 0;
  for (let i = 0; i < weekCount; i++) {
    const monday = mondayOf(startDay) + i * 7;
    const taperIndex = i - trainingCount;
    const training = taperIndex < 0;
    const cutback = training && isCutback(i);
    const isRace = i === weekCount - 1;
    const phase = isRace ? 'race' : !training ? 'taper' : i < Math.ceil(trainingCount / 2) ? 'base' : 'build';

    const adjust = adjustments[toIso(monday)];
    if (training && adjust) {
      trendKm = Math.max(9, trendKm * adjust.trend); // 9 km : trois séances de 3 km
      loadKm = Math.min(loadKm, trendKm);
      growth = growthFrom(trendKm, i);
    } else if (training && !cutback && i > 0) trendKm *= growth;

    let targetKm;
    if (!training) targetKm = loadKm * taper[taperIndex];
    else if (i === 0) targetKm = weeklyKm;
    else targetKm = cutback ? loadKm * 0.8 : Math.min(capKm, trendKm, loadKm * 1.08);
    if (adjust) targetKm *= adjust.week;

    let hardTypes = ['marathon'];
    // Au-delà de 20 semaines d'entraînement, le début se fait uniquement en footing.
    if (phase === 'base') hardTypes = i < trainingCount - 20 ? [] : ['threshold'];
    if (phase === 'build') {
      hardTypes = i % 2 ? ['marathon', 'interval'] : ['interval', 'marathon'];
      if (cutback || days.length < 5 || targetKm < 40) hardTypes.pop();
    }

    if (adjust?.easyOnly) hardTypes = [];

    const built = buildWeek({
      monday,
      wantedKm: targetKm,
      longShare: training ? minShare + ((maxShare - minShare) * i) / (trainingCount - 1) : minShare,
      maxLongShare: maxShare,
      maxLongKm: Math.min(32, i === 0 ? longestRunKm : longestKm + 3),
      hardTypes,
      ctx,
    });
    // Une semaine réduite après un bilan ne sert pas de référence, comme une semaine allégée.
    if (training && !cutback && !(adjust?.week < 1)) loadKm = sum(built);
    if (training) peakKm = Math.max(peakKm, sum(built));
    if (i === 0) firstKm = loadKm;
    const longKm = built.find((s) => s.type === 'long')?.km ?? 0;
    longestKm = Math.max(longestKm, longKm);

    // Une première semaine entamée perd ses séances passées, sans rattrapage.
    const sessions = built.filter((s) => s.day >= startDay);
    const kept = sum(sessions);
    if (isRace) {
      sessions.push({
        day: raceDay,
        type: 'race',
        km: MARATHON_KM,
        description: `Marathon : pars à ${formatPace(paces.marathon)}.`,
      });
    }
    weeks.push({
      number: i + 1,
      startDate: toIso(monday),
      phase,
      cutback,
      targetKm: kept,
      sessions: sessions
        .sort((a, b) => a.day - b.day)
        .map(({ day, ...session }) => ({ date: toIso(day), ...session })),
    });
  }

  const warnings = [];
  const warn = (condition, code, message) => condition && warnings.push({ code, message });
  warn(
    goalSeconds !== null && goalSeconds < predictedSeconds * 0.95,
    'GOAL_TOO_FAST',
    'Ton objectif est nettement plus rapide que ton niveau actuel : les allures suivent ton chrono récent.',
  );
  warn(weekCount < 12, 'SHORT_PREP', 'Moins de 12 semaines de préparation : c’est court pour un marathon.');
  warn(weekCount > 24, 'LONG_PREP', 'Plus de 24 semaines de préparation : actualise ton chrono en cours de route.');
  warn(peakKm < 40, 'LOW_VOLUME', 'Le volume maximal reste sous 40 km par semaine : c’est peu pour un marathon.');
  warn(
    firstKm < weeklyKm * 0.9,
    'VOLUME_REDUCED',
    'Ton volume actuel ne tient pas dans les jours choisis sans séances trop longues : il a été réduit.',
  );
  // À partir de 4 séances, deux jours de suite sont inévitables.
  warn(
    days.length === 3 && days.some((d) => days.includes((d + 1) % 7)),
    'NO_REST_DAY',
    'Deux de tes séances tombent deux jours de suite : choisis des jours séparés par au moins un jour de repos.',
  );
  return { paces, predictedSeconds, warnings, weeks };
}

