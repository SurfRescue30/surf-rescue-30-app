/* ── Surf Patrol Log – geo.js ──
   Position formatting, distance/bearing and the place name for a position.
   Distances in nautical miles, bearings in degrees true.
*/

const EARTH_RADIUS_NM = 3440.065;
const toRad = d => d * Math.PI / 180;
const toDeg = r => r * 180 / Math.PI;

// Great-circle distance in NM
function distanceNm(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_NM * Math.asin(Math.sqrt(a));
}

// Initial bearing from point 1 to point 2, degrees true 0–359
function bearingDeg(lat1, lon1, lat2, lon2) {
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
            Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

const pad3 = n => String(Math.round(n) % 360).padStart(3, '0');

// Degrees and decimal minutes — the format positions are passed over radio
function formatDDM(lat, lon) {
  const part = (v, pos, neg, degWidth) => {
    const hemi = v < 0 ? neg : pos;
    const abs = Math.abs(v);
    let deg = Math.floor(abs);
    let min = (abs - deg) * 60;
    if (min >= 59.9995) { deg += 1; min = 0; }
    return `${String(deg).padStart(degWidth, '0')}°${min.toFixed(3).padStart(6, '0')}′${hemi}`;
  };
  return `${part(lat, 'N', 'S', 2)} ${part(lon, 'E', 'W', 3)}`;
}

function formatDMS(lat, lon) {
  const part = (v, pos, neg) => {
    const hemi = v < 0 ? neg : pos;
    const abs = Math.abs(v);
    const deg = Math.floor(abs);
    const minF = (abs - deg) * 60;
    const min = Math.floor(minF);
    const sec = (minF - min) * 60;
    return `${deg}°${String(min).padStart(2, '0')}′${sec.toFixed(1).padStart(4, '0')}″${hemi}`;
  };
  return `${part(lat, 'N', 'S')} ${part(lon, 'E', 'W')}`;
}

function formatDecimal(lat, lon) {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

// The names written on the paper log: a short list the crew actually uses, so
// an entry never says "off The Trap". Positions © OpenStreetMap contributors.
// Maroubra Beach is split at its midpoint into Maroubra and South Maroubra.
const LOG_PLACES = [
  ['North Head', -33.81309, 151.29811], ['Bradleys Head', -33.85152, 151.24597],
  ['Double Bay', -33.86947, 151.24517], ['Rose Bay', -33.86607, 151.26331], ['South Head', -33.83297, 151.2805], ['Watsons Bay', -33.84424, 151.28158],
  ['The Gap', -33.84569, 151.28523], ['Diamond Bay', -33.86227, 151.28422], ['Dover Heights', -33.87398, 151.28104],
  ['North Bondi', -33.8908, 151.2812], ['Bondi', -33.8917, 151.2765], ['Tamarama', -33.90057, 151.27048],
  ['Bronte', -33.90359, 151.26865], ['Clovelly', -33.91442, 151.2678], ['Gordons Bay', -33.91592, 151.26329],
  ['Coogee', -33.92083, 151.25856], ['Lurline Bay', -33.93752, 151.26176], ['Maroubra', -33.9474, 151.2578],
  ['South Maroubra', -33.952, 151.2573], ['Magic Point', -33.95906, 151.26533], ['Malabar', -33.96434, 151.25249],
  ['Malabar Boat Ramp', -33.96473, 151.25545], ['Boora Point', -33.9681, 151.26524], ['Long Bay', -33.97012, 151.25885],
  ['Little Bay', -33.9793, 151.25342], ['Cape Banks', -34.0009, 151.24887], ['Henry Head', -33.99839, 151.23834],
  ['Bare Island', -33.99202, 151.23133], ['La Perouse', -33.98905, 151.22899], ['Frenchmans Bay', -33.9853, 151.23064],
  ['Yarra Bay', -33.97905, 151.22599], ['Port Botany', -33.96964, 151.21417], ['Botany Boat Ramp', -33.95815, 151.19874],
  ['Towra Point', -34.00021, 151.1623], ['Kurnell', -34.00755, 151.20374], ['Kurnell', -34.00341, 151.21742],
  ['Cape Solander', -34.01662, 151.23178], ['Cape Baily', -34.03942, 151.22092], ['Boat Harbour', -34.03901, 151.20143],
  ['Wanda', -34.04245, 151.16315], ['Elouera', -34.04662, 151.15931],
  ['North Cronulla', -34.05092, 151.15633], ['Cronulla', -34.05508, 151.15502], ['Port Hacking Point', -34.0748, 151.16879],
  ['Bundeena', -34.0808, 151.15183], ['Jibbon', -34.08059, 151.16256]
].map(([name, lat, lon]) => ({ name, lat, lon }));

// Beaches shared by neighbouring clubs. Looking straight out from the sand, the
// water in front of each club carries that club's name. from/to are the ends of
// the beach, clubs are in order between them (crew request, Dec 2026).
const SHARED_BEACHES = [
  { from: [-33.8903, 151.2823], to: [-33.8944, 151.2738], clubs: ['North Bondi', 'Bondi'] },
  { from: [-33.9452, 151.2580], to: [-33.9541, 151.2580], clubs: ['Maroubra', 'South Maroubra'] },
  { from: [-34.0395, 151.1666], to: [-34.0563, 151.1546], clubs: ['Wanda', 'Elouera', 'North Cronulla', 'Cronulla'] }
];

function clubFor(name, lat, lon) {
  const beach = SHARED_BEACHES.find(b => b.clubs.includes(name));
  if (!beach) return name;
  const east = Math.cos(toRad(lat)); // a degree of longitude in degrees of latitude
  const [dy, dx] = [beach.to[0] - beach.from[0], (beach.to[1] - beach.from[1]) * east];
  const along = (la, lo) => (la - beach.from[0]) * dy + (lo - beach.from[1]) * east * dx;
  const boat = along(lat, lon);
  const gap = club => {
    const p = LOG_PLACES.find(x => x.name === club);
    return Math.abs(along(p.lat, p.lon) - boat);
  };
  return beach.clubs.reduce((a, b) => (gap(b) < gap(a) ? b : a));
}

// Off the open coast (Diamond Bay to Cape Baily, which runs north-south) a crew
// names what they are level with. Plain distance would name the headlands, which
// stick out: straight off Maroubra would read "Magic Point". So north-south
// distance counts 2.5 times there.
const onOpenCoast = (lat, lon) => lat < -33.855 && lat > -34.04 && lon > (lat > -33.885 ? 151.282 : 151.25);

function nearestOf(places, lat, lon) {
  const openCoast = onOpenCoast(lat, lon);
  let best = null;
  for (const place of places) {
    if (place.lat == null) continue;
    const dist = distanceNm(place.lat, place.lon, lat, lon);
    const ns = (place.lat - lat) * 60;
    const rank = openCoast ? Math.sqrt(dist * dist + 5.25 * ns * ns) : dist;
    if (!best || rank < best.rank) best = { name: place.name.replace(' Manly', ''), dist, rank };
  }
  return best;
}

// "Coogee", or "0.8 NM off Maroubra" further out: words that go straight onto
// the paper log. Away from the usual patch the full place lists are used.
function describePlace(lat, lon) {
  let near = nearestOf(LOG_PLACES, lat, lon);
  if (near.dist > 0.8 && !onOpenCoast(lat, lon)) {
    const all = typeof ROUTE_PLACES !== 'undefined' ? [...PLACES, ...ROUTE_PLACES.routePlaces] : PLACES;
    const other = nearestOf(all, lat, lon);
    if (other.dist < near.dist / 2) near = other;
  }
  const club = clubFor(near.name, lat, lon);
  if (club !== near.name) {
    const p = LOG_PLACES.find(x => x.name === club);
    near = { name: club, dist: distanceNm(p.lat, p.lon, lat, lon) };
  }
  return near.dist < 0.15 ? near.name : `${near.dist.toFixed(1)} NM off ${near.name}`;
}

// Parse decimal, DDM or DMS input; Southern/Eastern hemisphere assumed if no sign/letter.
// Accepts "33 58.12 S 151 15.45 E", "-33.9687, 151.2575", "33°58'07\"S 151°15'27\"E".
function parsePosition(input) {
  const s = input.trim().toUpperCase().replace(/[°′″'"]/g, ' ').replace(/,/g, ' ');
  const hemis = s.match(/[NSEW]/g) || [];
  const nums = s.replace(/[NSEW]/g, ' ').trim().split(/\s+/).filter(Boolean).map(Number);
  if (!nums.length || nums.some(Number.isNaN)) return null;

  let latParts, lonParts;
  if (nums.length === 2) { latParts = [nums[0]]; lonParts = [nums[1]]; }
  else if (nums.length === 4) { latParts = nums.slice(0, 2); lonParts = nums.slice(2); }
  else if (nums.length === 6) { latParts = nums.slice(0, 3); lonParts = nums.slice(3); }
  else return null;

  const toDec = parts => {
    const sign = parts[0] < 0 ? -1 : 1;
    const [d, m = 0, sec = 0] = parts.map(Math.abs);
    if (m >= 60 || sec >= 60) return NaN;
    return sign * (d + m / 60 + sec / 3600);
  };
  let lat = toDec(latParts);
  let lon = toDec(lonParts);
  if (Number.isNaN(lat) || Number.isNaN(lon)) return null;

  // Hemisphere letters win; otherwise default to S/E (we're off Sydney)
  const latHemi = hemis.find(h => h === 'N' || h === 'S');
  const lonHemi = hemis.find(h => h === 'E' || h === 'W');
  if (latHemi) lat = Math.abs(lat) * (latHemi === 'S' ? -1 : 1);
  else if (latParts[0] > 0) lat = -lat;
  if (lonHemi) lon = Math.abs(lon) * (lonHemi === 'W' ? -1 : 1);

  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

// One-shot GPS fix, resolving to null on failure/denial instead of throwing
function getPosition(timeout = 15000) {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, acc: Math.round(p.coords.accuracy) }),
      () => resolve(null),
      { enableHighAccuracy: true, maximumAge: 20000, timeout }
    );
  });
}

if (typeof module !== 'undefined') {
  module.exports = { distanceNm, bearingDeg, formatDDM, formatDMS, formatDecimal, describePlace, parsePosition };
}
