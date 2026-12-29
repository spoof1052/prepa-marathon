import { formatPace, generatePlan } from './plan.js';
import { fetchActivities, importRuns } from './coros.js';
import { adjustmentsFrom, describe, extraRuns, reviewWeek, validateLog, weekToReview } from './review.js';

const KEY = 'prepa-marathon-profil'; // stockage partagé avec les autres pages du même domaine
const COROS_KEY = 'prepa-marathon-cle'; // à part : la clé ne doit pas partir dans les sauvegardes
const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const TYPES = {
  easy: 'Footing',
  long: 'Sortie longue',
  threshold: 'Seuil',
  interval: 'Fractionné',
  marathon: 'Allure marathon',
  race: 'Marathon',
  extra: 'Course en plus',
};
const EFFORTS = { easy: 'facile', ok: 'correct', hard: 'difficile' };
const PHASES = { base: 'Base', build: 'Développement', taper: 'Affûtage', race: 'Semaine de course' };

const $ = (id) => document.getElementById(id);
const form = $('form');
const fields = form.elements;
const utc = (iso) => Date.parse(`${iso}T00:00:00Z`);
const today = () => new Date().toLocaleDateString('sv');
const formatDate = (iso, options) =>
  new Date(utc(iso)).toLocaleDateString('fr-FR', { ...options, timeZone: 'UTC' });
const formatKm = (km) => `${km.toLocaleString('fr-FR', { maximumFractionDigits: 3 })} km`;

let profile = null;
let logs = {}; // séances courues, par date prévue
let reviews = {}; // bilans validés, par lundi de la semaine analysée
let ignored = []; // courses importées puis effacées
let plan = null;
let selected = 0;
let lastSync = 0;

const state = () => ({ profile, logs, reviews, ignored });

function el(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function showWeek(index) {
  selected = index;
  const week = plan.weeks[index];
  [...$('bars').children].forEach((bar, i) => bar.classList.toggle('selected', i === index));
  $('prev').disabled = index === 0;
  $('next').disabled = index === plan.weeks.length - 1;
  $('week-title').textContent = `Semaine ${week.number} sur ${plan.weeks.length}`;
  $('week-info').textContent = [
    `Dès le ${formatDate(week.startDate, { day: 'numeric', month: 'long' })}`,
    week.cutback ? 'Semaine allégée' : PHASES[week.phase],
    formatKm(week.targetKm) + (week.phase === 'race' ? ' avant la course' : ''),
  ].join(' · ');
  const review = reviews[week.startDate];
  $('week-review').textContent = review
    ? `Bilan : ${formatKm(review.doneKm)} sur ${formatKm(review.plannedKm)}. ${describe(review.code).title}.`
    : '';
  $('sessions').replaceChildren(
    ...[...week.sessions, ...extraRuns(week, logs)].map((s) => {
      const li = el('li', '', 'fastKm' in s ? 'hard' : '');
      li.classList.toggle('today', s.date === today());
      const day = formatDate(s.date, { weekday: 'long', day: 'numeric', month: 'long' });
      li.append(
        el('span', s.date === today() ? `Aujourd’hui, ${day}` : day, 'day'),
        el('strong', TYPES[s.type]),
        el('span', formatKm(s.km), 'km'),
        el('p', s.description ?? ''),
      );
      const log = logs[s.date];
      if (log) {
        const parts = [`Couru : ${formatKm(log.km)}`];
        if (log.minutes) parts.push(formatPace((log.minutes * 60) / log.km));
        if (log.climb) parts.push(`${log.climb} m D+`);
        parts.push(EFFORTS[log.effort] ?? 'ressenti à préciser');
        if (log.pain) parts.push('douleur');
        li.append(el('p', parts.join(' · '), 'done'));
      }
      // Dès le lundi : une séance peut être avancée dans la semaine.
      if (s.type !== 'race' && week.startDate <= today()) {
        const button = el('button', log ? 'Modifier' : 'J’ai couru');
        button.type = 'button';
        button.setAttribute('aria-label', `${button.textContent}, ${TYPES[s.type]} du ${day}`);
        button.onclick = () => openLog(s, day);
        li.append(button);
      }
      return li;
    }),
  );
}

function openLog(session, day) {
  const log = logs[session.date];
  const f = $('log-form');
  f.reset();
  f.dataset.date = session.date;
  $('log-title').textContent = `${TYPES[session.type]}, ${day}`;
  $('log-error').textContent = '';
  f.elements.km.value = log?.km ?? session.km;
  f.elements.minutes.value = log?.minutes ?? '';
  f.elements.effort.value = log?.effort ?? 'ok';
  f.elements.pain.checked = log?.pain ?? false;
  $('log-delete').hidden = !log;
  $('log').showModal();
}

// Une semaine modifiée après son bilan doit être analysée à nouveau.
const withoutReviews = (mondays) =>
  Object.fromEntries(Object.entries(reviews).filter(([monday]) => !mondays.includes(monday)));

function saveLog(log) {
  const { date } = $('log-form').dataset;
  const nextLogs = { ...logs, [date]: log };
  if (!log) delete nextLogs[date];
  const week = plan.weeks.findLastIndex((w) => w.startDate <= date);
  save({
    ...state(),
    logs: nextLogs,
    reviews: withoutReviews([plan.weeks[week].startDate]),
    ignored: log ? ignored : [...ignored, ...(logs[date].ids ?? [])],
  });
  showWeek(week);
  $('log').close();
}

function showReview() {
  const week = weekToReview(plan.weeks, logs, reviews, today());
  $('review').hidden = !week;
  if (!week) return;
  const review = reviewWeek(week, logs, plan.paces);
  const missing = review.plannedCount - review.doneCount;
  $('review-title').textContent = `Bilan de la semaine ${week.number}`;
  $('review-stats').textContent =
    `${review.doneCount} séance${review.doneCount > 1 ? 's' : ''} sur ${review.plannedCount} · ${formatKm(review.doneKm)} sur ${formatKm(review.plannedKm)}`;
  $('review-decision').textContent = describe(review.code).title;
  $('review-advice').textContent = describe(review.code).advice;
  $('review-pace').textContent = review.paceNote;
  const notes = [];
  if (missing)
    notes.push(`${missing} séance${missing > 1 ? 's' : ''} sans saisie, comptée${missing > 1 ? 's' : ''} comme manquée${missing > 1 ? 's' : ''}. Si tu as couru, note-la avant de valider.`);
  if (review.unratedCount)
    notes.push(`Ressenti à préciser pour ${review.unratedCount} course${review.unratedCount > 1 ? 's' : ''} : la montre ne connaît ni ta fatigue ni tes douleurs.`);
  $('review-missing').textContent = notes.join(' ');
  $('review-apply').onclick = () => {
    const { code, doneKm, plannedKm } = review;
    save({ ...state(), reviews: { ...reviews, [week.startDate]: { code, doneKm, plannedKm } } });
    showWeek(Math.min(week.number, plan.weeks.length - 1));
    scrollTo(0, 0);
  };
}

function showPlan() {
  $('setup').hidden = true;
  $('plan').hidden = false;
  const daysLeft = Math.round((utc(profile.raceDate) - utc(today())) / 86400000);
  $('countdown').textContent =
    daysLeft > 1 ? `J-${daysLeft}` : daysLeft === 1 ? 'C’est demain' : daysLeft === 0 ? 'C’est aujourd’hui' : 'Marathon passé';
  $('race').textContent = `Marathon le ${formatDate(profile.raceDate, { day: 'numeric', month: 'long', year: 'numeric' })}`;
  $('warnings').replaceChildren(...plan.warnings.map((w) => el('li', w.message)));

  const peak = Math.max(...plan.weeks.map((w) => w.targetKm));
  $('bars').replaceChildren(
    ...plan.weeks.map((w, i) => {
      const bar = el('i', '');
      bar.style.height = `${(w.targetKm / peak) * 100}%`;
      bar.onclick = () => showWeek(i);
      return bar;
    }),
  );
  const { easy, marathon, threshold, interval } = plan.paces;
  $('paces').replaceChildren(
    ...[
      ['Footing et sortie longue', `${formatPace(easy.min)} à ${formatPace(easy.max)}`],
      ['Marathon', formatPace(marathon)],
      ['Seuil', formatPace(threshold)],
      ['Fractionné', formatPace(interval)],
    ].flatMap(([name, pace]) => [el('dt', name), el('dd', pace)]),
  );
  const next = plan.weeks.findLastIndex((w) => w.startDate <= today());
  showReview();
  $('move').hidden = profile.days.length !== 3;
  showWeek(Math.max(0, next));
}

function showForm() {
  $('plan').hidden = true;
  $('setup').hidden = false;
  $('cancel').hidden = !profile;
  $('error').textContent = '';
  form.reset();
  if (!profile) {
    fields.startDate.value = today();
    return;
  }
  const { goalSeconds, recentRace, comfortPace, days } = profile;
  for (const name of ['raceDate', 'startDate', 'weeklyKm', 'longestRunKm', 'longRunDay']) fields[name].value = profile[name];
  if (goalSeconds !== null) {
    fields.goalH.value = Math.floor(goalSeconds / 3600);
    fields.goalM.value = Math.floor((goalSeconds % 3600) / 60);
  }
  fields.distanceKm.value = recentRace.distanceKm;
  fields.timeH.value = Math.floor(recentRace.seconds / 3600);
  fields.timeM.value = Math.floor((recentRace.seconds % 3600) / 60);
  fields.timeS.value = recentRace.seconds % 60;
  if (comfortPace) {
    fields.comfortM.value = Math.floor(comfortPace / 60);
    fields.comfortS.value = comfortPace % 60;
  }
  for (const box of $('days').querySelectorAll('input')) box.checked = days.includes(Number(box.value));
}

function readForm() {
  const n = (name) => Number(fields[name].value);
  const longRunDay = n('longRunDay');
  const checked = [...$('days').querySelectorAll('input:checked')].map((box) => Number(box.value));
  return {
    startDate: fields.startDate.value,
    raceDate: fields.raceDate.value,
    goalSeconds: fields.goalH.value || fields.goalM.value ? n('goalH') * 3600 + n('goalM') * 60 : null,
    recentRace: { distanceKm: n('distanceKm'), seconds: n('timeH') * 3600 + n('timeM') * 60 + n('timeS') },
    comfortPace: fields.comfortM.value || fields.comfortS.value ? n('comfortM') * 60 + n('comfortS') : null,
    weeklyKm: n('weeklyKm'),
    longestRunKm: n('longestRunKm'),
    days: [...new Set([...checked, longRunDay])].sort(),
    longRunDay,
  };
}

function load(data) {
  const { profile: p, logs: l = {}, reviews: r = {}, ignored: i = [] } = data;
  Object.values(l).forEach(validateLog);
  plan = generatePlan(p, adjustmentsFrom(r));
  [profile, logs, reviews, ignored] = [p, l, r, i];
}

// Le programme est toujours recalculé : seuls le profil, les séances courues et les bilans sont enregistrés.
function save(data) {
  load(data); // refuse des données invalides avant d'écraser les anciennes
  localStorage.setItem(KEY, JSON.stringify(data));
  showPlan();
}

function showCoros(message = '') {
  const connected = Boolean(localStorage.getItem(COROS_KEY));
  $('coros-form').hidden = connected;
  $('coros-actions').hidden = !connected;
  $('coros-status').textContent = message;
}

async function sync() {
  const key = localStorage.getItem(COROS_KEY);
  if (!key || !profile) return;
  lastSync = Date.now();
  $('coros-sync').disabled = true;
  showCoros('Import en cours…');
  try {
    const recent = new Date(Date.now() - 14 * 86400000).toLocaleDateString('sv');
    const { startDate } = profile;
    const activities = await fetchActivities(key, startDate < recent ? startDate : recent);
    // Un formulaire est ouvert : l'import reprendra plus tard, sans perturber la saisie.
    if ($('plan').hidden || $('log').open) {
      lastSync = 0;
      return showCoros();
    }
    const result = importRuns({ weeks: plan.weeks, logs, ignored, startDate: profile.startDate, activities });
    if (result.count) {
      const week = selected;
      save({ ...state(), logs: result.logs, reviews: withoutReviews(result.changedWeeks) });
      showWeek(week);
    }
    const messages = [
      result.count ? `${result.count} course${result.count > 1 ? 's' : ''} importée${result.count > 1 ? 's' : ''}.` : 'Aucune nouvelle course.',
    ];
    if (startDate > today()) messages.push(`Connexion réussie : les courses compteront à partir du ${formatDate(startDate, { day: 'numeric', month: 'long' })}.`);
    if (activities.some((a) => a.source === 'STRAVA' || !a.type))
      messages.push('Certaines activités viennent de Strava et sont illisibles : relie COROS directement à Intervals.icu.');
    showCoros(messages.join(' '));
  } catch (error) {
    showCoros(error.message);
  } finally {
    $('coros-sync').disabled = false;
  }
}

async function backup() {
  const file = new File([JSON.stringify(state(), null, 2)], `prepa-marathon-${today()}.json`, { type: 'application/json' });
  // Sur iPhone, une application installée ne sait pas toujours télécharger un fichier : on passe par le partage.
  if (navigator.canShare?.({ files: [file] })) {
    try {
      return await navigator.share({ files: [file] });
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function restore(event) {
  const [file] = event.target.files;
  if (!file) return;
  try {
    const restored = JSON.parse(await file.text());
    if (!profile || confirm('Remplacer ton profil et ton suivi actuels par cette sauvegarde ?')) save(restored);
  } catch {
    $('error').textContent = 'Cette sauvegarde est illisible ou invalide. Tes données n’ont pas changé.';
  }
  event.target.value = '';
}

DAYS.forEach((name, i) => {
  fields.longRunDay.add(new Option(name, i, i === 6, i === 6));
  const label = el('label', name);
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.value = i;
  label.prepend(box);
  $('days').append(label);
});

form.onsubmit = (event) => {
  event.preventDefault();
  try {
    save({ ...state(), profile: readForm() });
    scrollTo(0, 0);
  } catch (error) {
    $('error').textContent = error.message;
  }
};
$('prev').onclick = () => showWeek(selected - 1);
$('next').onclick = () => showWeek(selected + 1);
$('edit').onclick = showForm;
$('cancel').onclick = showPlan;
$('backup').onclick = backup;
$('restore').onchange = restore;
$('coros-form').onsubmit = (event) => {
  event.preventDefault();
  const key = event.target.elements.key.value.trim();
  if (!/^[\w-]+$/.test(key)) return showCoros('Cette clé contient des caractères inattendus. Copie-la à nouveau.');
  localStorage.setItem(COROS_KEY, key);
  event.target.reset();
  sync();
};
$('coros-sync').onclick = sync;
$('coros-disconnect').onclick = () => {
  localStorage.removeItem(COROS_KEY);
  showCoros('Montre déconnectée. Tes courses déjà importées sont conservées.');
};
// L'application installée reste ouverte en arrière-plan : on importe aussi à son retour.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !$('plan').hidden && Date.now() - lastSync > 600000) sync();
});
$('log-cancel').onclick = () => $('log').close();
$('log-delete').onclick = () => saveLog(null);
$('log-form').onsubmit = (event) => {
  event.preventDefault();
  const f = event.target.elements;
  const log = {
    ...logs[event.target.dataset.date], // garde l'origine et le dénivelé d'une course importée
    km: Number(f.km.value),
    minutes: f.minutes.value ? Number(f.minutes.value) : null,
    effort: f.effort.value,
    pain: f.pain.checked,
  };
  try {
    validateLog(log);
    saveLog(log);
  } catch (error) {
    $('log-error').textContent = error.message;
  }
};

try {
  const stored = JSON.parse(localStorage.getItem(KEY));
  if (stored) load(stored);
} catch {
  // Données illisibles : elles restent en place tant que le formulaire n'est pas validé.
}
if (profile) showPlan();
else showForm();
showCoros();
sync();

navigator.serviceWorker?.register('sw.js');
navigator.storage?.persist?.();
