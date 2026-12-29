import { formatPace, generatePlan } from './plan.js';
import { monthOf, monthWeeks, shiftMonth } from './calendar.js';
import { fetchActivities, importRuns } from './coros.js';
import { arrivalDate, createJourney, decodePolyline, effortKm, journeySteps, placeNear, travelled, validateJourney } from './journey.js';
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
  new Date(utc(iso)).toLocaleDateString('fr-FR', { ...options, timeZone: 'UTC' }).replace(/(^| )1 (?=\p{L})/u, '$11er ');
const longDay = (iso) => formatDate(iso, { weekday: 'long', day: 'numeric', month: 'long' });
const dayMonth = (iso) => formatDate(iso, { day: 'numeric', month: 'long' });
const plural = (n, word) => `${n.toLocaleString('fr-FR')} ${word}${n > 1 ? 's' : ''}`;
const formatKm = (km) => `${km.toLocaleString('fr-FR', { maximumFractionDigits: 1 })}\u00a0km`;

let profile = null;
let logs = {}; // séances courues, par date prévue
let reviews = {}; // bilans faits, par lundi de la semaine analysée
let ignored = []; // courses importées puis effacées
let seen = ''; // lundi de la dernière semaine dont les conseils ont été lus
let journey = null; // voyage virtuel en cours
let plan = null;
let selected = 0; // semaine affichée
let month = ''; // mois affiché dans le calendrier
let day = ''; // jour choisi dans le calendrier
let shownOn = ''; // date du dernier affichage, pour suivre le changement de jour
let lastSync = 0;

const state = () => ({ profile, logs, reviews, ignored, seen, journey });

function el(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

const rows = (pairs) => pairs.flatMap(([name, value]) => [el('dt', name), el('dd', value)]);
const kind = (session) => ('fastKm' in session ? 'hard' : session.type);
const weekIndexOf = (date) => Math.max(0, plan.weeks.findLastIndex((w) => w.startDate <= date));
const allRuns = () => plan.weeks.flatMap((w) => [...w.sessions, ...extraRuns(w, logs)]);

function duration(session) {
  const { easy } = plan.paces;
  const fastKm = session.type === 'race' ? session.km : (session.fastKm ?? 0);
  const fastPace = plan.paces[session.type === 'race' ? 'marathon' : session.type];
  const seconds = (session.km - fastKm) * ((easy.min + easy.max) / 2) + (fastKm ? fastKm * fastPace : 0);
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${String(minutes % 60).padStart(2, '0')}` : ''}`;
}

function sessionCard(s) {
  const li = el('li', '', kind(s) === 'hard' ? 'hard' : '');
  const isToday = s.date === today();
  li.classList.toggle('today', isToday);
  li.append(
    el('span', isToday ? `Aujourd’hui, ${longDay(s.date)}` : longDay(s.date), 'day'),
    el('strong', TYPES[s.type]),
    el('span', formatKm(s.km), 'km'),
  );
  const log = logs[s.date];
  if (s.description) li.append(el('p', s.description));
  if (!log && s.type !== 'extra') li.append(el('p', `Environ ${duration(s)}.`, 'hint'));
  if (log) {
    const parts = [log.date && log.date !== s.date ? `Courue ${longDay(log.date)}` : 'Courue', formatKm(log.km)];
    if (log.minutes) parts.push(formatPace((log.minutes * 60) / log.km));
    if (log.hr) parts.push(`${log.hr} bpm`);
    if (log.climb) parts.push(`${log.climb} m D+`);
    parts.push(log.effort ? `ressenti ${EFFORTS[log.effort]}` : 'ressenti à préciser');
    if (log.pain) parts.push('douleur');
    const done = el('p', '', 'done');
    done.append(icon('check'), el('span', parts.join(' · ')));
    li.append(done);
  }
  // Dès le lundi : une séance peut être avancée dans la semaine.
  const opensOn = s.type === 'race' ? s.date : plan.weeks[weekIndexOf(s.date)].startDate;
  if (opensOn <= today()) {
    const button = el('button', log ? 'Modifier' : 'J’ai couru', log || s.date > today() ? '' : 'primary');
    button.dataset.log = s.date;
    button.type = 'button';
    button.setAttribute('aria-label', `${button.textContent}, ${TYPES[s.type]} du ${longDay(s.date)}`);
    button.onclick = () => openLog(s);
    li.append(button);
  }
  return li;
}

function showWeek(index) {
  selected = index;
  const week = plan.weeks[index];
  $('prev').disabled = index === 0;
  $('next').disabled = index === plan.weeks.length - 1;
  $('week-title').textContent = `Semaine ${week.number} sur ${plan.weeks.length}`;
  const sunday = new Date(utc(week.startDate) + 6 * 86400000).toISOString().slice(0, 10);
  $('week-dates').textContent = `Du ${dayMonth(week.startDate)} au ${dayMonth(sunday)}`;
  $('week-info').textContent = [
    week.cutback ? 'Semaine allégée' : PHASES[week.phase],
    formatKm(week.targetKm) + (week.phase === 'race' ? ' avant la course' : ''),
  ].join(' · ');
  const review = reviews[week.startDate];
  $('week-review').textContent = review
    ? `${formatKm(review.doneKm)} courus sur ${formatKm(review.plannedKm)}. ${describe(review.code).title}.`
    : '';
  $('sessions').replaceChildren(...[...week.sessions, ...extraRuns(week, logs)].map(sessionCard));
}

function showDay(date) {
  day = date;
  for (const cell of $('month-days').querySelectorAll('button')) cell.setAttribute('aria-pressed', cell.dataset.date === date);
  const runs = allRuns().filter((s) => s.date === date);
  $('day-title').textContent = date && !runs.length ? `${longDay(date)} : repos` : '';
  $('day-sessions').replaceChildren(...runs.map(sessionCard));
}

function showMonth(value) {
  month = value;
  const runs = new Map(allRuns().filter((s) => monthOf(s.date) === month).map((s) => [s.date, s]));
  const planned = [...runs.values()].filter((s) => s.type !== 'extra');
  const doneKm = [...runs.keys()].reduce((total, date) => total + (logs[date]?.km ?? 0), 0);
  $('month-title').textContent = formatDate(`${month}-01`, { month: 'long', year: 'numeric' }).replace(/^./, (c) => c.toUpperCase());
  $('month-info').textContent = [
    plural(planned.length, 'course'),
    (doneKm ? `${formatKm(doneKm)} sur ` : '') + formatKm(planned.reduce((total, s) => total + s.km, 0)),
  ].join(' · ');
  $('month-prev').disabled = month <= monthOf(plan.weeks[0].sessions[0]?.date ?? profile.startDate);
  $('month-next').disabled = month >= monthOf(profile.raceDate);
  $('month-today').hidden = month === monthOf(today()) || !hasMonth(monthOf(today()));
  $('month-days').replaceChildren(
    ...monthWeeks(month).map((week) => {
      const tr = document.createElement('tr');
      tr.append(
        ...week.map((date) => {
          const td = document.createElement('td');
          if (!date) return td;
          const run = runs.get(date);
          const cell = el(run ? 'button' : 'span', '', 'cell');
          cell.append(el('span', Number(date.slice(8)), 'num'));
          if (date === today()) cell.setAttribute('aria-current', 'date');
          if (run) {
            const log = logs[date];
            const missed = !log && date < today();
            cell.type = 'button';
            cell.dataset.date = date;
            cell.classList.add(missed ? 'missed' : kind(run));
            cell.append(el('span', (log?.km ?? run.km).toLocaleString('fr-FR', { maximumFractionDigits: 1 }), 'km'));
            if (log) cell.append(icon('check'));
            cell.setAttribute(
              'aria-label',
              `${longDay(date)}, ${TYPES[run.type]}, ${formatKm(log?.km ?? run.km)}${log ? ', courue' : missed ? ', non notée' : ''}`,
            );
            cell.onclick = () => showDay(date);
          }
          td.append(cell);
          return td;
        }),
      );
      return tr;
    }),
  );
  // Le jour choisi suit le mois affiché : le marathon, sinon la prochaine course, sinon la première du mois.
  const dates = [...runs.keys()].sort();
  const best = runs.has(profile.raceDate) ? profile.raceDate : (dates.find((date) => date >= today()) ?? dates[0] ?? '');
  showDay(runs.has(day) ? day : best);
}

const hasMonth = (value) => value >= monthOf(profile.startDate) && value <= monthOf(profile.raceDate);

const doneKmOf = (week) => [...week.sessions, ...extraRuns(week, logs)].reduce((total, s) => total + (logs[s.date]?.km ?? 0), 0);

function showChartWeek(index) {
  const week = plan.weeks[index];
  $('chart-week').value = index;
  [...$('bars').children].forEach((bar, i) => bar.classList.toggle('selected', i === index));
  const done = doneKmOf(week);
  const text = `Semaine ${week.number}, dès le ${dayMonth(week.startDate)} : ${formatKm(week.targetKm)} prévus${done ? `, ${formatKm(done)} courus` : ''}`;
  $('chart-info').textContent = text;
  $('chart-week').setAttribute('aria-valuetext', text);
}

function showProgress() {
  const done = Object.values(logs);
  $('stats').replaceChildren(
    ...[
      [done.length > 1 ? 'courses faites' : 'course faite', String(done.length)],
      ['au total', formatKm(Math.round(done.reduce((total, log) => total + log.km, 0)))],
      ['plus longue course', formatKm(Math.max(0, ...done.map((log) => log.km)))],
    ].map((pair) => {
      const div = document.createElement('div');
      div.append(...rows([pair]));
      return div;
    }),
  );
  const max = Math.max(...plan.weeks.map((w) => Math.max(w.targetKm, doneKmOf(w))));
  $('chart-max').textContent = formatKm(max);
  $('chart-start').textContent = formatDate(profile.startDate, { day: 'numeric', month: 'short' });
  $('chart-end').textContent = formatDate(profile.raceDate, { day: 'numeric', month: 'short' });
  $('chart-week').max = plan.weeks.length - 1;
  $('bars').replaceChildren(
    ...plan.weeks.map((w) => {
      const column = document.createElement('div');
      for (const [className, km] of [['planned', w.targetKm], ['long', doneKmOf(w)]]) {
        const bar = el('i', '', className);
        bar.style.height = `${(km / max) * 100}%`;
        column.append(bar);
      }
      return column;
    }),
  );
  showChartWeek(selected);
  const { easy, marathon, threshold, interval } = plan.paces;
  $('paces').replaceChildren(
    ...rows([
      ['Footing et sortie longue', `${formatPace(easy.min).replace('/km', '')} à ${formatPace(easy.max)}`],
      ['Allure marathon', formatPace(marathon)],
      ['Seuil', formatPace(threshold)],
      ['Fractionné', formatPace(interval)],
    ]),
  );
  $('notes').hidden = !plan.warnings.length;
  $('warnings').replaceChildren(...plan.warnings.map((w) => el('li', w.message)));
}

function showHeader() {
  const daysLeft = Math.round((utc(profile.raceDate) - utc(today())) / 86400000);
  $('countdown').textContent =
    daysLeft > 1 ? `J-${daysLeft}` : daysLeft === 1 ? 'C’est demain' : daysLeft === 0 ? 'C’est aujourd’hui' : 'Marathon terminé';
  $('countdown').className = daysLeft > 1 ? '' : 'words';
  $('race').textContent = `Marathon le ${formatDate(profile.raceDate, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
  const run = plan.weeks.flatMap((w) => w.sessions).find((s) => s.date >= today() && !logs[s.date]);
  $('next-run').hidden = !run;
  if (!run) return;
  const wait = Math.round((utc(run.date) - utc(today())) / 86400000);
  $('next-title').textContent = `${TYPES[run.type]}, ${formatKm(run.km)}`;
  $('next-info').textContent =
    `${wait === 0 ? 'Aujourd’hui' : wait === 1 ? 'Demain' : longDay(run.date).replace(/^./, (c) => c.toUpperCase())}, environ ${duration(run)}`;
}

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').textContent = ''), 5000);
}

function openLog(session) {
  const log = logs[session.date];
  const f = $('log-form');
  f.reset();
  f.dataset.date = session.date;
  $('log-title').textContent = `${TYPES[session.type]}, ${longDay(session.date)}`;
  $('log-error').textContent = '';
  f.elements.km.value = log?.km ?? session.km;
  f.elements.minutes.value = log?.minutes ?? '';
  f.elements.climb.value = log?.climb ?? '';
  f.elements.effort.value = log?.effort ?? 'ok';
  f.elements.pain.checked = log?.pain ?? false;
  $('log-delete').hidden = !log;
  $('log').showModal();
}

// Une semaine modifiée après son bilan est analysée à nouveau, ainsi que les suivantes qui en dépendent.
const reviewsBefore = (monday) => Object.fromEntries(Object.entries(reviews).filter(([key]) => key < monday));

// Analyse chaque semaine terminée et adapte aussitôt la suite du programme.
function applyReviews() {
  let changed = false;
  for (let week; (week = weekToReview(plan.weeks, logs, reviews, today())); changed = true) {
    const { code, doneKm, plannedKm } = reviewWeek(week, logs, plan.paces);
    load({ ...state(), reviews: { ...reviews, [week.startDate]: { code, doneKm, plannedKm } } });
  }
  if (changed) save(state());
}

function saveLog(log) {
  const { date } = $('log-form').dataset;
  const nextLogs = { ...logs, [date]: log };
  if (!log) delete nextLogs[date];
  save({
    ...state(),
    logs: nextLogs,
    reviews: reviewsBefore(plan.weeks[weekIndexOf(date)].startDate),
    ignored: log ? ignored : [...ignored, ...(logs[date].ids ?? [])],
  });
  applyReviews();
  $('log').close();
  // La carte a été redessinée : on rend le focus à son nouveau bouton.
  document.querySelector(`#app > main:not([hidden]) [data-log="${date}"]`)?.focus({ preventScroll: true });
  toast(!log ? 'Course effacée.' : $('review').hidden ? 'Course enregistrée.' : 'Course enregistrée. Tes conseils sont dans Semaine.');
}

function showReview() {
  const week = plan.weeks.findLast((w) => reviews[w.startDate]);
  $('review').hidden = $('review-dot').hidden = !week || week.startDate <= seen;
  if ($('review').hidden) return;
  const { code, doneKm, plannedKm } = reviews[week.startDate];
  const review = reviewWeek(week, logs, plan.paces);
  const missing = review.plannedCount - review.doneCount;
  $('review-title').textContent = `Tes conseils après la semaine ${week.number}`;
  $('review-stats').textContent =
    `${plural(review.doneCount, 'séance')} sur ${review.plannedCount} · ${formatKm(doneKm)} sur ${formatKm(plannedKm)}`;
  $('review-decision').textContent = describe(code).title;
  $('review-advice').textContent = describe(code).advice;
  $('review-pace').textContent = review.paceNote;
  $('review-pulse').textContent = review.pulseNote;
  const next = plan.weeks[week.number];
  const hard = next.sessions.filter((s) => 'fastKm' in s).length;
  $('review-next').textContent =
    `Semaine ${next.number} : ${formatKm(next.targetKm)} en ${plural(next.sessions.filter((s) => s.type !== 'race').length, 'séance')}, ${hard ? `dont ${plural(hard, 'séance')} rapide${hard > 1 ? 's' : ''}` : 'uniquement en allure facile'}${next.phase === 'race' ? ', puis le marathon' : ''}. Ton programme est à jour.`;
  const notes = [];
  if (missing)
    notes.push(`${missing} séance${missing > 1 ? 's' : ''} sans saisie, comptée${missing > 1 ? 's' : ''} comme manquée${missing > 1 ? 's' : ''}. Si tu as couru, note-la : les conseils et le programme seront recalculés.`);
  if (review.unratedCount)
    notes.push(`Ressenti à préciser pour ${plural(review.unratedCount, 'course')} : la montre ne connaît ni ta fatigue ni tes douleurs.`);
  $('review-missing').textContent = notes.join(' ');
  $('review-open').hidden = !notes.length;
  $('review-open').onclick = () => {
    showWeek(week.number - 1);
    $('week-title').scrollIntoView({ block: 'center' });
  };
  $('review-apply').onclick = () => {
    save({ ...state(), seen: week.startDate });
    scrollTo(0, 0);
  };
}

function showView() {
  const views = [...document.querySelectorAll('#app > main')];
  const current = views.find((view) => `#${view.id}` === location.hash) ?? views[0];
  for (const view of views) view.hidden = view !== current;
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === `#${current.id}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  scrollTo(0, 0);
  if (profile) showJourney();
}

let tripForm = false; // formulaire ouvert alors qu'un voyage existe déjà
let map = null;
let mapLayers = null;
let mapFor = ''; // tracé déjà cadré sur la carte
let placeAsked = null;

// Leaflet n'est chargé qu'à l'ouverture de la carte.
function loadLeaflet() {
  return (loadLeaflet.done ??= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'vendor/leaflet.css';
    document.head.prepend(css);
    const script = document.createElement('script');
    script.src = 'vendor/leaflet.js';
    script.onload = resolve;
    script.onerror = () => {
      loadLeaflet.done = null;
      reject(new Error('Carte indisponible.'));
    };
    document.head.append(script);
  }));
}

function showJourney() {
  const editing = !journey || tripForm;
  $('trip').hidden = editing;
  $('trip-setup').hidden = !editing;
  $('trip-progress').hidden = !journey;
  $('trip-cancel').hidden = !journey;
  if (!journey) {
    $('trip-title').textContent = 'Voyage virtuel';
    $('trip-summary').textContent = 'Choisis un trajet et avance à chaque course.';
    if (!$('trip-form').elements.since.value) $('trip-form').elements.since.value = profile.startDate;
    return;
  }
  const steps = journeySteps(journey, logs);
  const at = steps.at(-1)?.to ?? 0;
  const arrived = at >= journey.km;
  $('trip-title').textContent = `${journey.from.name} → ${journey.to.name}`;
  $('trip-summary').textContent = arrived
    ? `Arrivée le ${dayMonth(steps.at(-1).date)}, après ${formatKm(journey.km)}. Bravo !`
    : `${formatKm(at)} parcourus sur ${formatKm(journey.km)}`;
  $('trip-progress').value = (at / journey.km) * 100;
  const place = journey.place && Math.abs(journey.place.at - at) < 0.05 ? journey.place.name : '';
  $('trip-now').textContent = arrived ? `Tu es à ${journey.to.name}` : at === 0 ? `Départ de ${journey.from.name}` : place ? `Tu es près de ${place}` : 'Où tu en es';

  const upcoming = plan.weeks.flatMap((w) => w.sessions).filter((s) => s.date >= today() && !logs[s.date]);
  const arrival = arrivalDate(journey.km - at, upcoming);
  $('trip-facts').replaceChildren(
    ...rows(
      arrived
        ? [['Courses', String(steps.length)]]
        : [
            ['Reste à courir', formatKm(journey.km - at)],
            ...(upcoming.length ? [['Après ta prochaine course', formatKm(Math.min(journey.km, at + upcoming[0].km))]] : []),
            ['Arrivée estimée', arrival ? formatDate(arrival, { day: 'numeric', month: 'long', year: 'numeric' }) : 'après ton marathon'],
          ],
    ),
  );
  $('trip-empty').hidden = steps.length > 0;
  $('trip-steps').replaceChildren(
    ...rows(
      steps
        .map(({ date, log }) => [
          `${longDay(date).replace(/^./, (c) => c.toUpperCase())}${log.climb ? ` (${formatKm(log.km)} et ${log.climb} m D+)` : ''}`,
          `+ ${formatKm(effortKm(log))}`,
        ])
        .reverse(),
    ),
  );
  $('trip-new').textContent = arrived ? 'Continuer vers une nouvelle destination' : 'Choisir un autre voyage';
  if (!$('voyage').hidden && !editing) drawMap(at);
}

async function drawMap(at) {
  try {
    await loadLeaflet();
  } catch (error) {
    $('map').textContent = error.message;
    return;
  }
  if ($('voyage').hidden || !journey) return;
  const { L } = window;
  if (!map) {
    // Un seul doigt fait défiler la page, pas la carte.
    map = L.map('map', { dragging: !L.Browser.mobile, scrollWheelZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, itinéraire OSRM / FOSSGIS',
    }).addTo(map);
    mapLayers = L.layerGroup().addTo(map);
  }
  map.invalidateSize();
  const points = decodePolyline(journey.geometry);
  const path = travelled(points, at / journey.km);
  const route = L.polyline(points, { color: '#17337f', weight: 5, opacity: 0.55 });
  const dot = (point, options) => L.circleMarker(point, { color: '#fff', weight: 3, fillOpacity: 1, interactive: false, ...options });
  if (mapFor !== journey.geometry) {
    map.fitBounds(route.getBounds(), { padding: [30, 30], animate: false });
    mapFor = journey.geometry;
  }
  mapLayers.clearLayers();
  mapLayers.addLayer(route);
  mapLayers.addLayer(L.polyline(path, { color: '#c4203b', weight: 6 }));
  mapLayers.addLayer(dot(points[0], { radius: 7, fillColor: '#17337f' }));
  mapLayers.addLayer(dot(points.at(-1), { radius: 7, fillColor: '#17337f' }));
  mapLayers.addLayer(dot(path.at(-1), { radius: 10, fillColor: '#c4203b' }));
  $('map-me').onclick = () => map.setView(path.at(-1), 12);
  $('map-all').onclick = () => map.fitBounds(route.getBounds(), { padding: [30, 30] });

  // Nom de la commune : une seule demande par nouvelle position.
  if (at > 0 && at < journey.km && journey.place?.at !== at && placeAsked !== at) {
    placeAsked = at;
    const current = journey;
    try {
      const name = await placeNear(path.at(-1));
      if (journey === current) save({ ...state(), journey: { ...journey, place: { at, name } } });
    } catch {
      // Hors ligne : le nom sera demandé à la prochaine ouverture.
    }
  }
}
function showProfile() {
  const { goalSeconds, recentRace, weeklyKm, days } = profile;
  const clock = (seconds) => new Date(seconds * 1000).toISOString().slice(11, 19).replace(/^00:/, '');
  $('profile').replaceChildren(
    ...rows([
      ['Marathon', formatDate(profile.raceDate, { day: 'numeric', month: 'long', year: 'numeric' })],
      ['Objectif', goalSeconds === null ? 'Finir' : `${Math.floor(goalSeconds / 3600)} h ${String(Math.floor((goalSeconds % 3600) / 60)).padStart(2, '0')}`],
      ['Chrono récent', `${formatKm(recentRace.distanceKm)} en ${clock(recentRace.seconds)}`],
      ['Volume de départ', `${formatKm(weeklyKm)} par semaine`],
      ['Jours', days.map((d) => DAYS[d].slice(0, 3).toLowerCase()).join(', ')],
    ]),
  );
}

// Redessine tout sans changer la semaine ni le jour affichés.
function render() {
  $('setup').hidden = true;
  $('app').hidden = false;
  $('move').hidden = profile.days.length !== 3;
  selected = Math.min(selected, plan.weeks.length - 1);
  showHeader();
  showReview();
  showWeek(selected);
  showMonth(month);
  showProgress();
  showProfile();
  showJourney();
}

function goToToday() {
  shownOn = today();
  selected = weekIndexOf(today());
  month = hasMonth(monthOf(today())) ? monthOf(today()) : monthOf(today() < profile.startDate ? profile.startDate : profile.raceDate);
  day = '';
  render();
}

function showForm() {
  $('app').hidden = true;
  $('setup').hidden = false;
  $('cancel').hidden = !profile;
  $('error').textContent = '';
  form.reset();
  scrollTo(0, 0);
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
  const { profile: p, logs: l = {}, reviews: r = {}, ignored: i = [], seen: n = '', journey: j = null } = data;
  Object.values(l).forEach(validateLog);
  if (j) validateJourney(j);
  plan = generatePlan(p, adjustmentsFrom(r));
  [profile, logs, reviews, ignored, seen, journey] = [p, l, r, i, n, j];
}

// Le programme est toujours recalculé : seuls le profil, les séances courues et les bilans sont enregistrés.
function save(data) {
  load(data); // refuse des données invalides avant d'écraser les anciennes
  localStorage.setItem(KEY, JSON.stringify(data));
  if (shownOn) render();
  else goToToday();
}

function showCoros(message = '') {
  const connected = Boolean(localStorage.getItem(COROS_KEY));
  $('coros-form').hidden = connected;
  $('coros-actions').hidden = !connected;
  $('coros-status').textContent = message || (connected ? 'Connectée.' : '');
}

async function sync() {
  const key = localStorage.getItem(COROS_KEY);
  if (!profile) return;
  if (!key) return applyReviews();
  lastSync = Date.now();
  $('coros-sync').disabled = true;
  showCoros('Import en cours…');
  try {
    const recent = new Date(Date.now() - 14 * 86400000).toLocaleDateString('sv');
    const { startDate } = profile;
    const activities = await fetchActivities(key, startDate < recent ? startDate : recent);
    // Un formulaire est ouvert : l'import reprendra plus tard, sans perturber la saisie.
    if ($('app').hidden || $('log').open) {
      lastSync = 0;
      return showCoros();
    }
    const result = importRuns({ weeks: plan.weeks, logs, ignored, startDate: profile.startDate, activities });
    if (result.count) {
      save({ ...state(), logs: result.logs, reviews: reviewsBefore(result.changedWeeks.sort()[0]) });
      toast(`${plural(result.count, 'course')} importée${result.count > 1 ? 's' : ''} de ta montre.`);
    }
    // Seulement après un import réussi : hors ligne, des courses pas encore reçues passeraient pour manquées.
    applyReviews();
    const messages = [
      result.count ? `${plural(result.count, 'course')} importée${result.count > 1 ? 's' : ''}.` : 'Aucune nouvelle course.',
    ];
    if (startDate > today()) messages.push(`Connexion réussie : les courses compteront à partir du ${dayMonth(startDate)}.`);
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
    if (!profile || confirm('Remplacer ton profil et ton suivi actuels par cette copie ?')) {
      save(restored);
      goToToday();
      toast('Copie restaurée.');
      sync();
    }
  } catch {
    toast('Cette copie est illisible ou invalide. Tes données n’ont pas changé.');
  }
  event.target.value = '';
}

DAYS.forEach((name, i) => {
  fields.longRunDay.add(new Option(name, i, i === 6, i === 6));
  const label = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.value = i;
  box.setAttribute('aria-label', name);
  label.append(box, el('span', name.slice(0, 3)));
  $('days').append(label);
  const th = el('th', name.slice(0, 3));
  th.scope = 'col';
  th.abbr = name;
  $('weekdays').append(th);
});

form.onsubmit = (event) => {
  event.preventDefault();
  try {
    save({ ...state(), profile: readForm() });
    goToToday();
    location.hash = '#semaine';
    scrollTo(0, 0);
    sync();
  } catch (error) {
    $('error').textContent = error.message;
  }
};
$('prev').onclick = () => showWeek(selected - 1);
$('next').onclick = () => showWeek(selected + 1);
$('edit').onclick = showForm;
$('cancel').onclick = render;
$('month-prev').onclick = () => showMonth(shiftMonth(month, -1));
$('month-next').onclick = () => showMonth(shiftMonth(month, 1));
$('month-today').onclick = () => showMonth(monthOf(today()));
// Balayer le calendrier change de mois, comme dans une application native.
let touch;
$('month').addEventListener('touchstart', (event) => (touch = event.touches.length === 1 ? event.touches[0] : null), { passive: true });
$('month').addEventListener('touchend', (event) => {
  if (!touch) return;
  const dx = event.changedTouches[0].clientX - touch.clientX;
  const dy = event.changedTouches[0].clientY - touch.clientY;
  if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) $(dx < 0 ? 'month-next' : 'month-prev').click();
});
$('chart-week').oninput = (event) => showChartWeek(Number(event.target.value));
$('chart-open').onclick = () => {
  showWeek(Number($('chart-week').value));
  location.hash = '#semaine';
};
addEventListener('hashchange', showView);
$('backup').onclick = backup;
$('restore').onchange = restore;
for (const button of document.querySelectorAll('.restore')) button.onclick = () => $('restore').click();
$('trip-new').onclick = () => {
  const steps = journeySteps(journey, logs);
  const f = $('trip-form').elements;
  const arrived = steps.at(-1)?.to >= journey.km;
  $('trip-form').reset();
  f.from.value = arrived ? journey.to.name : '';
  // Après une arrivée, seules les courses suivantes comptent pour le nouveau voyage.
  f.since.value = arrived ? new Date(utc(steps.at(-1).date) + 86400000).toISOString().slice(0, 10) : journey.since;
  $('trip-error').textContent = '';
  tripForm = true;
  showJourney();
  scrollTo(0, 0);
};
$('trip-cancel').onclick = () => {
  tripForm = false;
  showJourney();
};
$('trip-form').onsubmit = async (event) => {
  event.preventDefault();
  const f = event.target.elements;
  const button = event.submitter;
  $('trip-error').textContent = '';
  button.disabled = true;
  button.textContent = 'Recherche en cours…';
  try {
    const created = await createJourney(f.from.value.trim(), f.to.value.trim(), f.since.value);
    if (journey && !confirm(`Remplacer ton voyage ${journey.from.name} → ${journey.to.name} ?`)) return;
    tripForm = false;
    save({ ...state(), journey: created });
    scrollTo(0, 0);
    toast(`${created.from.detail.split(', ').slice(0, 3).join(', ')} → ${created.to.detail.split(', ').slice(0, 3).join(', ')}`);
  } catch (error) {
    $('trip-error').textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Tracer l’itinéraire';
  }
};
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
// L'application installée reste ouverte en arrière-plan : on se met à jour à son retour.
document.addEventListener('visibilitychange', () => {
  if (document.hidden || $('app').hidden || $('log').open) return;
  if (shownOn !== today()) {
    goToToday();
    lastSync = 0;
  }
  if (Date.now() - lastSync > 600000) sync();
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
    climb: f.climb.value ? Number(f.climb.value) : null,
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
showView();
if (profile) goToToday();
else showForm();
showCoros();
sync();

navigator.serviceWorker?.register('sw.js');
navigator.storage?.persist?.();
