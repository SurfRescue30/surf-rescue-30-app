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

// Beaches shared by neighbouring clubs. Looking straight out from the sand, the
// water in front of each club carries that club's name. from/to are the ends of
// the beach, clubs are in order between them (crew request, Dec 2026).
const SHARED_BEACHES = [
  { from: [-33.8903, 151.2823], to: [-33.8944, 151.2738], clubs: [
    { name: 'North Bondi', lat: -33.8908, lon: 151.2812 }, { name: 'Bondi', lat: -33.8917, lon: 151.2765 }] },
  { from: [-33.9452, 151.2580], to: [-33.9541, 151.2580], clubs: [
    { name: 'Maroubra', lat: -33.9474, lon: 151.2578 }, { name: 'South Maroubra', lat: -33.952, lon: 151.2573 }] },
  { from: [-34.0395, 151.1666], to: [-34.0563, 151.1546], clubs: [
    { name: 'Wanda', lat: -34.04245, lon: 151.16315 }, { name: 'Elouera', lat: -34.04662, lon: 151.15931 },
    { name: 'North Cronulla', lat: -34.05092, lon: 151.15633 }, { name: 'Cronulla', lat: -34.05508, lon: 151.15502 }] }
];

// The names an entry can use: the job-route list the crew ticked, plus the clubs
// above and Kurnell, which that list lacks. "Coogee Beach" and "Coogee Bay" both
// read "Coogee", as the crew say it.
let logPlaces = null;
function getLogPlaces() {
  if (logPlaces) return logPlaces;
  const known = new Set(PLACES.map(p => p.name));
  logPlaces = [
    ...ROUTE_PLACES.routePlaces.map(p => {
      const base = p.name.replace(/ (Beach|Bay)$/, '');
      const main = base !== p.name && known.has(base); // a main beach
      // Not seen from the ocean: Botany Bay, and the harbour behind Dover Heights
      const inside = p.region.startsWith('Botany Bay') || (p.lat > -33.885 && p.lat < -33.84 && p.lon < 151.28);
      return { name: main ? base : p.name, lat: p.lat, lon: p.lon, main, inside };
    }),
    ...SHARED_BEACHES.flatMap(b => b.clubs).map(c => ({ ...c, main: true })),
    { name: 'Kurnell', lat: -34.00341, lon: 151.21742, main: true, inside: true } // the wharf
  ];
  return logPlaces;
}

// The club straight in from the boat, if the place is on a shared beach
function clubFor(name, lat, lon) {
  const beach = SHARED_BEACHES.find(b => b.clubs.some(c => c.name === name));
  if (!beach) return null;
  const east = Math.cos(toRad(lat)); // a degree of longitude in degrees of latitude
  const [dy, dx] = [beach.to[0] - beach.from[0], (beach.to[1] - beach.from[1]) * east];
  const along = (la, lo) => (la - beach.from[0]) * dy + (lo - beach.from[1]) * east * dx;
  const gap = c => Math.abs(along(c.lat, c.lon) - along(lat, lon));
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
    if (openCoast && place.inside) continue;
    const dist = distanceNm(place.lat, place.lon, lat, lon);
    const ns = (place.lat - lat) * 60;
    // A main beach beats a small point that is only a little closer: "Coogee",
    // not "Dolphins Point"
    const rank = (openCoast ? Math.sqrt(dist * dist + 5.25 * ns * ns) : dist) * (place.main ? 1 : 1.6);
    if (!best || rank < best.rank) best = { name: place.name, dist, rank };
  }
  return best;
}

// "Coogee", or "0.8 NM off Maroubra" further out: words that go straight onto
// the paper log
function describePlace(lat, lon) {
  let near = nearestOf(getLogPlaces(), lat, lon);
  const club = clubFor(near.name, lat, lon);
  if (club) near = { name: club.name, dist: distanceNm(club.lat, club.lon, lat, lon) };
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
