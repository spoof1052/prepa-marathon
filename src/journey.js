const NOMINATIM = 'https://nominatim.openstreetmap.org';
const ROUTER = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot';

// Kilomètre-effort : 100 m de dénivelé positif comptent comme 1 km.
export const effortKm = (log) => log.km + (log.climb ?? 0) / 100;

// Étapes du voyage, dans l'ordre des dates réelles de course.
export function journeySteps(journey, logs) {
  let at = 0;
  return Object.entries(logs)
    .map(([key, log]) => ({ date: log.date ?? key, log }))
    .filter(({ date }) => date >= journey.since)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(({ date, log }) => {
      const from = Math.min(at, journey.km);
      at += effortKm(log);
      return { date, log, from, to: Math.min(at, journey.km) };
    })
    .filter((step) => step.from < journey.km);
}

// Date de la séance prévue qui couvrira les kilomètres restants, null si le programme n'y suffit pas.
export function arrivalDate(remainingKm, sessions) {
  let left = remainingKm;
  return sessions.find((s) => (left -= s.km) <= 1e-9)?.date ?? null;
}

// Tracé encodé par le service d'itinéraires (format « polyline », 5 décimales).
export function decodePolyline(text) {
  const points = [];
  let [index, lat, lon] = [0, 0, 0];
  const next = () => {
    let [result, shift, byte] = [0, 0, 0];
    do {
      byte = text.charCodeAt(index++) - 63;
      if (!(byte >= 0)) throw new Error('Tracé illisible.');
      result |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < text.length) {
    lat += next();
    lon += next();
    points.push([lat / 1e5, lon / 1e5]);
  }
  return points;
}

function distance([lat1, lon1], [lat2, lon2]) {
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

// Partie du tracé déjà parcourue ; son dernier point est la position actuelle.
export function travelled(points, share) {
  const lengths = points.slice(1).map((point, i) => distance(points[i], point));
  let left = lengths.reduce((total, km) => total + km, 0) * Math.min(1, Math.max(0, share));
  const path = [points[0]];
  for (let i = 0; i < lengths.length && left > 0; i++) {
    const part = lengths[i] ? Math.min(1, left / lengths[i]) : 1;
    const [a, b] = [points[i], points[i + 1]];
    path.push(part === 1 ? b : [a[0] + (b[0] - a[0]) * part, a[1] + (b[1] - a[1]) * part]);
    left -= lengths[i];
  }
  return path;
}

async function getJson(url) {
  let response;
  try {
    response = await fetch(url);
  } catch {
    throw new Error('Le service de carte est injoignable. Vérifie ta connexion.');
  }
  // Le service d'itinéraires répond 400 avec un code quand aucun chemin n'existe.
  if (!response.ok && response.status !== 400) throw new Error(`Le service de carte a répondu par une erreur (${response.status}). Réessaie plus tard.`);
  return response.json();
}

async function findPlace(query) {
  const [place] = await getJson(`${NOMINATIM}/search?format=jsonv2&limit=1&accept-language=fr&q=${encodeURIComponent(query)}`);
  if (!place) throw new Error(`Lieu introuvable : ${query}. Ajoute le pays ou le département.`);
  return { name: place.name || query, detail: place.display_name, lat: Number(place.lat), lon: Number(place.lon) };
}

export async function createJourney(fromQuery, toQuery, since) {
  const from = await findPlace(fromQuery);
  // Nominatim n'accepte qu'une requête par seconde.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const to = await findPlace(toQuery);
  const { code, routes } = await getJson(`${ROUTER}/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full`);
  if (code !== 'Ok') throw new Error('Aucun itinéraire à pied entre ces deux lieux.');
  const journey = { from, to, since, km: Math.round(routes[0].distance / 100) / 10, geometry: routes[0].geometry };
  validateJourney(journey);
  return journey;
}

export async function placeNear([lat, lon]) {
  const place = await getJson(`${NOMINATIM}/reverse?format=jsonv2&zoom=10&accept-language=fr&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
  return place.name || '';
}

export function validateJourney({ from, to, km, since, geometry }) {
  if (!(km >= 5 && km <= 5000)) throw new Error('Choisis deux lieux séparés de 5 à 5 000 km.');
  if (!from?.name || !to?.name || !/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error('Ce voyage est incomplet.');
  if (decodePolyline(geometry).length < 2) throw new Error('Tracé illisible.');
}
