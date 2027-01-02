/* ── Surf Patrol Log – weather.js ──
   Weather tab:
   - Warnings and BOM marine forecast from weather.json (published by the
     "Weather data" GitHub workflow), shown as a badge/banner app-wide.
   - Model forecast from Open-Meteo (free, no key): now tiles, tide estimate
     and a 24-hour strip.
   - Coastal boating forecast: 5 days, hour by hour, with a moving wave drawn
     to a metre scale, rated green/yellow/red by the limits in config.js.
   - Sun, first and last light and the moon (moon.js) calculated on the device.
     Night hours in the strip are shaded, with the moon (or a dark sky) in place of the sun.
   - Live maps: Windy (wind, waves) and RainViewer (radar, auto-plays).
   Last good data is cached so a dead spot still shows the latest, with its age.
*/
(() => {
  const WX_CACHE   = 'surfPatrolWx';
  const FEED_CACHE = 'surfPatrolFeed';
  const UNITS_KEY  = 'surfPatrolUnits';
  const point = APP_CONFIG.forecastPoint;

  const $ = id => document.getElementById(id);
  const wxNow = $('wx-now'), wxStrip = $('wx-strip'), wxUpdated = $('wx-updated');
  const warningsCard = $('warnings-card'), warningsSummary = $('warnings-summary');
  const warningsBody = $('warnings-body'), warnBadge = $('warn-badge'), warnBanner = $('warning-banner');
  const bomBody = $('bom-body'), wwCard = $('ww-card'), wwBody = $('ww-body');
  const mapWrap = $('map-wrap'), mapPills = $('map-pills'), mapCredit = $('map-credit');
  const unitPills = $('wind-unit');

  let loadedAt = 0;
  let model = null; // last Open-Meteo data, re-rendered when units change
  let feed = null;  // last weather.json
  let wxNote = '';  // why the forecast is a saved copy, if it is
  let feedOk = false; // did the last check reach weather.json?

  // ── Units (remembered per device) ─────────────────────────────────
  let units = { wind: 'kn' };
  try { units = { ...units, ...JSON.parse(localStorage.getItem(UNITS_KEY)) }; } catch { /* defaults */ }
  unitPills.querySelector(`input[value="${units.wind}"]`).checked = true;

  const windLabel = () => units.wind === 'kmh' ? 'km/h' : 'kn';
  const wind = kn => kn == null ? null : units.wind === 'kmh' ? kn * 1.852 : kn;
  // BOM writes winds in knots. In km/h, "25 to 40 knots" reads "45 to 75 km/h",
  // to the nearest 5 as BOM's own land forecasts do; the row says it's converted
  const inUnits = text => units.wind !== 'kmh' || !text ? text
    : text.replace(/(\d+)(?:( to | or |-)(\d+))? (?:knots?|kn)\b/gi, (_, a, sep, b) => {
      const kmh = n => Math.round(n * 1.852 / 5) * 5;
      return `${kmh(a)}${b ? sep + kmh(b) : ''} km/h`;
    });
  const windsLabel = () => units.wind === 'kmh' ? 'Winds (converted from knots)' : 'Winds';

  unitPills.addEventListener('change', e => {
    units.wind = e.target.value;
    try { localStorage.setItem(UNITS_KEY, JSON.stringify(units)); } catch { /* storage unavailable */ }
    if (model) renderModel(model.data, model.at);
    if (feed) renderFeed(feed.data, feed.at);
  });

  // ── Helpers ───────────────────────────────────────────────────────
  const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const compass = deg => deg == null ? '–' : COMPASS[Math.round(deg / 22.5) % 16];
  const fmt = (v, dp = 0) => v == null || Number.isNaN(v) ? '–' : Number(v).toFixed(dp);
  const hhmm = d => d.toLocaleTimeString('en-AU', { timeZone: 'Australia/Sydney', hour: '2-digit', minute: '2-digit', hour12: false });
  // Sydney wall-clock "YYYY-MM-DDTHH:MM" → instant, right in both AEST (+10) and AEDT (+11)
  const sydneyMs = t => {
    for (const off of ['+11:00', '+10:00']) {
      const ms = new Date(t.slice(0, 16) + ':00' + off).getTime();
      if (sydneyKey(new Date(ms)) === t.slice(0, 13)) return ms;
    }
    return new Date(t.slice(0, 16) + ':00+10:00').getTime(); // the hour skipped when clocks go forward
  };
  const sydneyKey = d => d.toLocaleString('sv-SE', { timeZone: 'Australia/Sydney' }).slice(0, 13).replace(' ', 'T'); // YYYY-MM-DDTHH
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  function cacheGet(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
  function cacheSet(key, data) { try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), data })); } catch { /* full */ } }
  function ageLabel(at) {
    const mins = Math.round((Date.now() - at) / 60000);
    if (mins < 2) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    return `${Math.round(mins / 60)} h ago`;
  }
  // One bar of signal can leave a request hanging for minutes; give up after
  // 12 s so the saved copy is used instead of a spinner
  async function fetchJson(url, ms = 12000) {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl && setTimeout(() => ctl.abort(), ms);
    const res = await fetch(url, { cache: 'no-store', signal: ctl?.signal }).finally(() => clearTimeout(timer));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  // Open-Meteo's forecast server leaves a share of requests hanging (seen in
  // Nov 2026: ~4 in 10 never answer, the rest answer in under half a second).
  // So if there's no answer in 2.5 s, send the same request again alongside it
  // and take whichever answers first: 2 tries, each given 10 s. (More would
  // add to Open-Meteo's per-address limit, which shared mobile addresses hit.)
  function fetchHedged(url, { hedgeMs = 2500, max = 2, ms = 10000 } = {}) {
    return new Promise((resolve, reject) => {
      const ctls = [];
      let started = 0, failed = 0, done = false, lastErr = null;
      const finish = (ok, v) => {
        if (done) return;
        done = true;
        ctls.forEach(c => c && c.abort());
        ok ? resolve(v) : reject(v);
      };
      const launch = () => {
        if (done || started >= max) return;
        const n = started++;
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        ctls.push(ctl);
        const timer = ctl && setTimeout(() => ctl.abort(), ms);
        // A tag makes each try a separate request (the server ignores it)
        fetch(`${url}${url.includes('?') ? '&' : '?'}try=${n}`, { cache: 'no-store', signal: ctl?.signal })
          .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
          .then(d => finish(true, d))
          .catch(e => {
            lastErr = e;
            if (++failed >= max) finish(false, lastErr);
            else launch();                       // failed outright: try again now
          })
          .finally(() => clearTimeout(timer));
        setTimeout(launch, hedgeMs);             // no answer yet: send another
      };
      launch();
    });
  }
  // Is the phone actually offline? (Only then say "no signal".)
  const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

  // ── Sun: sunrise/sunset and civil twilight (first/last light) ─────
  // Standard sunrise equation; zenith 90.833° for sun, 96° for civil twilight.
  function sunEvent(dateKey, zenith, rising) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const rad = Math.PI / 180;
    const N = Math.floor((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 0)) / 86400000);
    const lngHour = point.lon / 15;
    const t = N + ((rising ? 6 : 18) - lngHour) / 24;
    const M = 0.9856 * t - 3.289;
    let L = (M + 1.916 * Math.sin(M * rad) + 0.020 * Math.sin(2 * M * rad) + 282.634 + 360) % 360;
    let RA = (Math.atan(0.91764 * Math.tan(L * rad)) / rad + 360) % 360;
    RA = (RA + Math.floor(L / 90) * 90 - Math.floor(RA / 90) * 90) / 15;
    const sinDec = 0.39782 * Math.sin(L * rad);
    const cosDec = Math.cos(Math.asin(sinDec));
    const cosH = (Math.cos(zenith * rad) - sinDec * Math.sin(point.lat * rad)) / (cosDec * Math.cos(point.lat * rad));
    if (cosH > 1 || cosH < -1) return null;
    const H = (rising ? 360 - Math.acos(cosH) / rad : Math.acos(cosH) / rad) / 15;
    const T = H + RA - 0.06571 * t - 6.622;
    const UT = ((T - lngHour) % 24 + 24) % 24;
    let when = new Date(Date.UTC(y, m - 1, d) + UT * 3600000);
    // UT can land on the neighbouring UTC day — pull it into the local day asked for
    for (let i = 0; i < 2 && when.toLocaleDateString('sv-SE', { timeZone: 'Australia/Sydney' }) !== dateKey; i++) {
      when = new Date(when.getTime() + (when.toLocaleDateString('sv-SE', { timeZone: 'Australia/Sydney' }) < dateKey ? 1 : -1) * 86400000);
    }
    return when;
  }

  function sunToday() {
    const key = new Date().toLocaleDateString('sv-SE', { timeZone: 'Australia/Sydney' });
    return {
      firstLight: sunEvent(key, 96, true), sunrise: sunEvent(key, 90.833, true),
      sunset: sunEvent(key, 90.833, false), lastLight: sunEvent(key, 96, false)
    };
  }

  // ── Tide ──────────────────────────────────────────────────────────
  // Calculated on the phone from Fort Denison harmonic constants (tide.js):
  // free, works offline, high/low times within a few minutes.
  function tideInfo() {
    const now = Date.now();
    const events = Tide.turns(now - 13 * 3600000, now + 30 * 3600000);
    const next = events.filter(e => e.at > now);
    if (!next.length) return null;
    return {
      trend: next[0].type === 'high' ? 'rising' : 'falling',
      nextHigh: next.find(e => e.type === 'high'), nextLow: next.find(e => e.type === 'low'),
      prev: events.filter(e => e.at <= now).pop(),
      source: 'Fort Denison'
    };
  }

  // Within 15 minutes of a high or low, say so rather than rising/falling
  function tideHeadline(tide) {
    const margin = 15 * 60000;
    const next = [tide.nextHigh, tide.nextLow].filter(Boolean).sort((a, b) => a.at - b.at)[0];
    const prev = tide.prev;
    if (next && next.at - Date.now() < margin) return next.type === 'high' ? '≈ Near high' : '≈ Near low';
    if (prev && Date.now() - prev.at < margin) return prev.type === 'high' ? '≈ Near high' : '≈ Near low';
    return tide.trend === 'rising' ? '↑ Rising' : '↓ Falling';
  }

  // ── Open-Meteo model forecast ─────────────────────────────────────
  async function loadModel() {
    const common = `latitude=${point.lat}&longitude=${point.lon}&timezone=Australia%2FSydney&forecast_days=5&cell_selection=sea`;
    const [wx, sea, extra] = await Promise.all([
      fetchHedged(`https://api.open-meteo.com/v1/forecast?${common}&wind_speed_unit=kn` +
        '&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,temperature_2m,weather_code,is_day,uv_index' +
        '&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m'),
      fetchHedged(`https://marine-api.open-meteo.com/v1/marine?${common}` +
        '&hourly=wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,sea_surface_temperature'),
      // Two more wave forecasts; without them the main one still shows
      fetchHedged(`https://marine-api.open-meteo.com/v1/marine?${common}${Waves.EXTRA_QUERY}`, { max: 1, ms: 6000 }).catch(() => null)
    ]);
    return { wx, sea: Waves.highest(sea, extra) };
  }

  // Night sky for clear to partly cloudy hours: the moon if it's up, else a dark starry sky
  const NIGHT_CLEAR = 2;
  function nightSky(code, ms) {
    const box = el('span', 'night-sky');
    if (Moon.isUp(ms, point.lat, point.lon)) {
      const { phase, fraction } = Moon.illumination(ms);
      box.append(Moon.icon(phase, 20));
      box.title = `Moon up, ${Math.round(fraction * 100)}% lit`;
    } else {
      box.append(el('span', 'stars', '✦'));
      box.title = 'Moon down — dark sky';
    }
    if (code === 2) box.append(el('span', 'night-cloud', '☁️'));
    return box;
  }
  // Day or night at an hour: Open-Meteo's is_day, else sunrise/sunset worked out here
  function isNight(h, i) {
    const flag = h.is_day?.[i];
    if (flag != null) return flag === 0;
    const ms = sydneyMs(h.time[i]), key = h.time[i].slice(0, 10);
    const rise = sunEvent(key, 90.833, true), set = sunEvent(key, 90.833, false);
    return !rise || !set ? false : ms < rise.getTime() || ms >= set.getTime();
  }

  // ── Moon tile: phase, % lit, next rise and set ────────────────────
  function moonTile() {
    const now = Date.now();
    const { phase, fraction } = Moon.illumination(now);
    const ev = Moon.events(now, now + 30 * 3600000, point.lat, point.lon);
    const rise = ev.find(e => e.type === 'rise'), set = ev.find(e => e.type === 'set');
    const up = Moon.isUp(now, point.lat, point.lon);
    const t = tile('Moon', Moon.phaseName(phase), [
      `${Math.round(fraction * 100)}% lit · ${up ? 'up now' : 'down now'}`,
      [rise, set].filter(Boolean).sort((a, b) => a.at - b.at)
        .map(e => `${e.type === 'rise' ? 'Rise' : 'Set'} ${hhmm(e.at)}`).join(' · ') || 'No rise or set in the next 30 h'
    ], 'tile-moon');
    t.prepend(Moon.icon(phase, 44));
    return t;
  }

  const SKY = code => code == null ? '' : code === 0 ? '☀️' : code <= 2 ? '🌤️' : code === 3 ? '☁️' : code <= 48 ? '🌫️'
    : code <= 67 ? '🌧️' : code <= 77 ? '🌨️' : code <= 82 ? '🌦️' : '⛈️';

  // Windy-style wind colours (by knots)
  function windColour(kn) {
    if (kn == null) return '';
    if (kn < 5) return '#9FD9F2';
    if (kn < 10) return '#7FE3C9';
    if (kn < 15) return '#8BE36E';
    if (kn < 20) return '#D6E85A';
    if (kn < 26) return '#FFD23F';
    if (kn < 34) return '#FF9A3C';
    return '#FF5A4E';
  }

  // small: text, or a list of lines (each kept on one line)
  function tile(label, big, small, extraClass = '') {
    const t = el('div', `tile ${extraClass}`);
    t.append(el('span', 'tile-label', label), el('span', 'tile-big', big));
    if (Array.isArray(small)) small.forEach(line => t.append(el('span', 'tile-small tile-line', line)));
    else if (small) t.append(el('span', 'tile-small', small));
    return t;
  }

  function renderModel({ wx, sea }, at) {
    model = { data: { wx, sea }, at };
    markReady('model');
    wxNote = '';
    renderUpdated();
    const h = wx.hourly, m = sea.hourly;
    const nowKey = sydneyKey(new Date());
    let start = h.time.findIndex(t => t.slice(0, 13) >= nowKey);
    if (start < 0) start = 0;
    const si = m.time.indexOf(h.time[start]);
    const c = wx.current || {};
    const sun = sunToday();
    const tide = tideInfo();

    const grid = el('div', 'tiles');
    grid.append(
      tile('Water', `${fmt(m.sea_surface_temperature[si], 1)} °C`, c.temperature_2m != null ? `air ${fmt(c.temperature_2m)} °C` : ''),
      tile('Sunrise / Sunset', `${sun.sunrise ? hhmm(sun.sunrise) : '–'} · ${sun.sunset ? hhmm(sun.sunset) : '–'}`, ''),
      tile('First / Last Light', `${sun.firstLight ? hhmm(sun.firstLight) : '–'} · ${sun.lastLight ? hhmm(sun.lastLight) : '–'}`, ''),
      moonTile()
    );
    wxNow.replaceChildren(grid);

    renderStrip(h, m, start, tide);
    renderSea();
    renderMeasured();
  }

  // ── Coastal boating forecast ──────────────────────────────────────
  // wave_height is the significant height of wind waves and swell combined.
  // BOM's guidance: the largest single waves can be about twice that.
  const seaDays = $('sea-days'), seaRange = $('sea-range'), seaScene = $('sea-scene');
  const seaPick = { day: null, hour: null }; // null = follow the clock
  let sea = null;                            // { days: [{ key, hours, peak }], today, unit }

  // WMO sea state words, by significant wave height
  const SEA_WORDS = [[0.1, 'Calm'], [0.5, 'Smooth'], [1.25, 'Slight'], [2.5, 'Moderate'], [4, 'Rough'],
    [6, 'Very rough'], [9, 'High'], [14, 'Very high'], [Infinity, 'Phenomenal']];
  const seaLevel = m => SEA_WORDS.findIndex(([top]) => m < top);
  const seaWord = m => SEA_WORDS[seaLevel(m)][1];
  // Green / yellow / red from the limits in config.js, worse of waves and wind.
  // Compared as displayed (1 decimal, whole knots) so the number and colour agree
  const RATINGS = [{ id: 'ok', word: 'Manageable', icon: '✓' }, { id: 'risky', word: 'Risky', icon: '!' }, { id: 'danger', word: 'Dangerous', icon: '✕' }];
  // The model can sit well under BOM's wind in a gale, so BOM's warnings count
  // too: strong wind = at least yellow, gale (34 kn) or worse = red
  const warningLevel = text => /(gale|storm force|hurricane force) warning/i.test(text) ? 2 : /strong wind warning/i.test(text) ? 1 : 0;

  // What the ride is like: the NSW "Waves and swell" guide's 6 m boat rows (wave
  // height in metres), in our words, scaled to our boat's length
  const RIDES = [[0.35, 'Smooth and comfortable.'], [0.65, 'Full cruising speed with light pounding.'],
    [0.9, 'Ease the speed a little; more pounding.'], [1.1, 'Slower, with spray coming aboard.'],
    [1.35, 'About half speed, lots of spray and water on the foredeck.'],
    [1.65, 'Hard going: solid water on the foredeck and over the windscreen.'],
    [1.9, 'Very slow, steering through waves one at a time.'],
    [2.2, 'Very slow, with big seas breaking aboard at times. Experienced skipper only.'],
    [Infinity, 'Extreme for a boat this size: seas breaking aboard and very hard to control.']];
  const rideFor = hs => RIDES.find(([top]) => hs * 6 / APP_CONFIG.boat.length < top)[1];
  function seaRating(hs, kn, warned) {
    const { risky, dangerous } = APP_CONFIG.seaLimits;
    const waves = +hs.toFixed(1), wnd = Math.round(kn || 0);
    const over = l => [waves >= l.waves && 'waves', wnd >= l.wind && 'wind'].filter(Boolean);
    const red = over(dangerous), yellow = over(risky);
    if (warned === 2) red.push('warning');
    if (red.length) return { level: 2, why: red };
    if (warned) yellow.push('warning');
    return { level: yellow.length ? 1 : 0, why: yellow };
  }
  const uvWord = v => v < 3 ? 'Low' : v < 6 ? 'Moderate' : v < 8 ? 'High' : v < 11 ? 'Very high' : 'Extreme';
  const dayName = (key, opts) => new Date(key + 'T12:00:00Z').toLocaleDateString('en-AU', { timeZone: 'UTC', ...opts });

  function renderSea() {
    const h = model.data.wx.hourly, m = model.data.sea.hourly;
    const seaAt = new Map(m.time.map((t, j) => [t, j]));
    const today = sydneyKey(new Date()).slice(0, 10);
    const byDay = new Map(), warned = new Map();
    h.time.forEach((t, i) => {
      const j = seaAt.get(t), key = t.slice(0, 10);
      if (key < today || m.wave_height?.[j] == null) return;
      if (!byDay.has(key)) { byDay.set(key, []); warned.set(key, warningLevel(bomDay(key)?.warning || '')); }
      byDay.get(key).push({ i, j, hour: +t.slice(11, 13), hs: m.wave_height[j], ...seaRating(m.wave_height[j], h.wind_speed_10m[i], warned.get(key)) });
    });
    const days = [...byDay].map(([key, hours]) => ({ key, hours, peak: hours.reduce((a, b) => b.hs > a.hs ? b : a) }));
    $('sea-body').hidden = !days.length;
    $('sea-empty').hidden = !!days.length;
    if (!days.length) { sea = null; $('sea-empty').textContent = 'Wave forecast not available yet.'; return; }
    // One scale for all days, so a big day looks big next to a small one: units
    // of the picture per metre, zoomed out further only if the biggest needs it
    sea = { days, today, unit: Math.min(8.5, 75 / Math.max(...days.map(d => d.peak.hs))) };

    if (!days.some(d => d.key === seaPick.day)) { seaPick.day = null; seaPick.hour = null; }
    const chosen = seaPick.day || days[0].key;
    const hadFocus = seaDays.contains(document.activeElement);
    seaDays.replaceChildren(...days.map(d => {
      const label = el('label', 'sea-day');
      const input = el('input');
      Object.assign(input, { type: 'radio', name: 'sea-day', value: d.key, checked: d.key === chosen });
      const noon = d.hours.find(x => x.hour === 12) || d.hours[d.hours.length - 1];
      const box = el('span');
      box.append(el('b', null, d.key === today ? 'Today' : dayName(d.key, { weekday: 'short', day: 'numeric' })),
        el('span', 'sea-day-sky', SKY(h.weather_code?.[noon.i])));
      // Morning and afternoon at a glance, each at its worst
      const halves = el('span', 'sea-halves');
      [['morning', d.hours.filter(x => x.hour < 12)], ['afternoon', d.hours.filter(x => x.hour >= 12)]].forEach(([name, half]) => {
        const bar = el('i');
        if (half.length) {
          const rating = RATINGS[Math.max(...half.map(x => x.level))];
          bar.className = `rate-${rating.id}`;
          bar.append(el('span', 'visually-hidden', ` ${name} ${rating.word}`));
        }
        halves.append(bar);
      });
      box.append(halves);
      label.append(input, box);
      return label;
    }));
    if (hadFocus) seaDays.querySelector('input:checked').focus();
    drawSea();
  }

  function drawSea() {
    if (!sea) return;
    const h = model.data.wx.hourly, m = model.data.sea.hourly;
    const day = sea.days.find(d => d.key === seaPick.day) || sea.days[0];
    const want = seaPick.hour ?? (day.key === sea.today ? +sydneyKey(new Date()).slice(11, 13) : 8);
    const pos = day.hours.reduce((best, x, n) => Math.abs(x.hour - want) < Math.abs(day.hours[best].hour - want) ? n : best, 0);
    const { i, j, hs, level, why } = day.hours[pos];
    const max = hs * 2, clock = h.time[i].slice(11, 16), period = m.wave_period?.[j];

    seaRange.max = day.hours.length - 1;
    seaRange.value = pos;
    seaRange.setAttribute('aria-valuetext', `${clock}, ${RATINGS[level].word}, waves ${fmt(hs, 1)} metres`);
    $('sea-bar').replaceChildren(...day.hours.map(x => {
      return el('i', `rate-${RATINGS[x.level].id}`);
    }));
    $('sea-hours').replaceChildren(...day.hours.map(x => el('span', x.hour % 6 ? 'is-mid' : null, x.hour % 3 === 0 ? String(x.hour).padStart(2, '0') : '')));
    $('sea-prev').disabled = pos === 0;
    $('sea-next').disabled = pos === day.hours.length - 1;
    $('sea-hour').textContent = clock;
    // The bar, the clock and the hour labels all line up with the slider's thumb
    const slide = $('sea-slide'), last = Math.max(1, day.hours.length - 1);
    slide.style.setProperty('--last', last);
    slide.style.setProperty('--at', pos / last);
    slide.dataset.rate = RATINGS[level].id;
    $('sea-state').textContent = `${seaWord(hs)} seas`;
    const badge = $('sea-rating');
    badge.className = `sea-rating rate-${RATINGS[level].id}`;
    badge.textContent = `${RATINGS[level].icon} ${RATINGS[level].word}`;
    const limit = level === 2 ? APP_CONFIG.seaLimits.dangerous : APP_CONFIG.seaLimits.risky;
    $('sea-why').hidden = !level;
    $('sea-why').textContent = !level ? ''
      : 'Why: ' + why.map(w => w === 'warning' ? `${warningLevel(bomDay(day.key)?.warning || '') === 2 ? 'gale' : 'strong wind'} warning for this day` : w === 'waves' ? `waves around ${fmt(hs, 1)} m (limit ${limit.waves.toFixed(1)} m)`
        : `wind ${fmt(wind(h.wind_speed_10m[i]))} ${windLabel()} (limit ${fmt(wind(limit.wind))} ${windLabel()})`).join(' and ') + '.';
    $('sea-text').textContent = `Waves around ${fmt(hs, 1)} m, with single waves up to ${fmt(max, 1)} m${period > 0 ? `, about ${fmt(period)} seconds apart` : ''}. ` +
      `Biggest this day: ${fmt(day.peak.hs, 1)} m around ${h.time[day.peak.i].slice(11, 16)}.`;

    const ms = sydneyMs(h.time[i]);
    // On the current hour the tide is for this minute, not the top of the hour
    const tideNow = h.time[i].slice(0, 13) === sydneyKey(new Date()).slice(0, 13) ? tideInfo() : null;
    $('sea-tiles').replaceChildren(
      tile('Wind', `${fmt(wind(h.wind_speed_10m[i]))} ${windLabel()} ${compass(h.wind_direction_10m[i])}`, `gusts ${fmt(wind(h.wind_gusts_10m[i]))} ${windLabel()}`),
      tile('Waves', `${fmt(hs, 1)} m ${compass(m.wave_direction?.[j])}`, `${fmt(period)} s period`),
      tile('Swell part', `${fmt(m.swell_wave_height[j], 1)} m ${compass(m.swell_wave_direction[j])}`, `${fmt(m.swell_wave_period[j])} s period`),
      tile('Tide', tideNow ? tideHeadline(tideNow) : Tide.height(ms + 1800000) > Tide.height(ms) ? '↑ Rising' : '↓ Falling',
        // Next turn first, each high/low with its time on its own line
        (tideNow ? [tideNow.nextHigh, tideNow.nextLow].filter(Boolean).sort((a, b) => a.at - b.at) : Tide.turns(ms, ms + 14 * 3600000).slice(0, 2)).map(e => `${e.type === 'high' ? 'High' : 'Low'} ${hhmm(new Date(e.at))} (${fmt(e.height, 1)} m)`)),
      tile('Rain', `${fmt(h.precipitation?.[i], 1)} mm`, `air ${fmt(h.temperature_2m?.[i])} °C`),
      tile('UV', fmt(h.uv_index?.[i]), h.uv_index?.[i] == null ? '' : uvWord(Math.round(h.uv_index[i]))));
    $('sea-ride').textContent = rideFor(hs);
    const { risky, dangerous } = APP_CONFIG.seaLimits;
    const from = l => `${l.waves.toFixed(1)} m waves or ${fmt(wind(l.wind))} ${windLabel()} of wind`;
    $('sea-limits').textContent = `Yellow from ${from(risky)}, red from ${from(dangerous)}. A strong wind warning makes the day at least yellow, a gale warning red. Set for our 7.6 m boat and an experienced crew.`;
    drawWave(hs, max, period, level === 2, { night: isNight(h, i), code: h.weather_code?.[i] ?? 0, rain: h.precipitation?.[i] || 0, wind: h.wind_speed_10m[i] || 0, gust: h.wind_gusts_10m[i], dir: h.wind_direction_10m[i], swell: m.swell_wave_height[j], swellPeriod: m.swell_wave_period[j], moon: Moon.isUp(ms, point.lat, point.lon) });
    renderSeaBom(day.key);
  }

  // The sky for that hour: sun or moon, cloud, rain leaning with the wind, storm
  function skyArt({ night, code, rain, wind: kn, moon }, still) {
    const cloud = (x, y, s) => `<path class="s-cloud" transform="translate(${x} ${y}) scale(${s})" d="M10 30a14 14 0 0 1 4-27 20 20 0 0 1 37-3 16 16 0 0 1 27 11 10 10 0 0 1 0 19Z"/>`;
    let art = '';
    if (code <= 2) {
      if (!night) art += '<circle class="s-sun" cx="250" cy="30" r="15"/>';
      else if (moon) art += '<circle class="s-moon" cx="250" cy="30" r="12"/>';
    }
    let clouds = '';
    if (code >= 2) clouds += cloud(80, 14, 0.9) + cloud(225, 10, 1.1);
    if (code >= 3) clouds += cloud(150, 6, 1.2) + cloud(20, 6, 1) + cloud(290, 20, 0.9);
    if (clouds) {
      // Drift with the wind (from the right, like the rain and the waves)
      const secs = Math.round(Math.max(25, Math.min(120, 900 / Math.max(kn, 1))));
      art += `<g>${still ? '' : `<animateTransform attributeName="transform" type="translate" values="0 0;-400 0" dur="${secs}s" repeatCount="indefinite"/>`}${clouds}<g transform="translate(400 0)">${clouds}</g></g>`;
    }
    if (code >= 95) art += '<path class="s-bolt" d="M196 40L180 66H192L184 90L210 58H197L206 40Z"/>';
    if (rain > 0 || code >= 51) {
      // More drops for heavier rain; repeated above so the fall loops cleanly
      const n = rain >= 4 ? 60 : rain >= 1 ? 36 : 18, lean = Math.min(24, kn * 0.6);
      let drops = '';
      for (let k = 0; k < n; k++) {
        const x = (k * 67) % 400, y = (k * 41) % 190;
        [y, y - 190].forEach(v => { drops += `M${x} ${v}l${(-lean / 2).toFixed(1)} 12`; });
      }
      art += `<g>${still ? '' : `<animateTransform attributeName="transform" type="translate" values="0 0;${(-lean / 2 * 190 / 12).toFixed(1)} 190" dur="1.1s" repeatCount="indefinite"/>`}<path class="s-rain" d="${drops}"/>` +
        `<path class="s-rain" transform="translate(400 0)" d="${drops}"/></g>`;
    }
    return art;
  }

  // Surf Rescue 30, from photos of the boat: 100 units long, bow to the right,
  // waterline at 0. White lower hull, red and yellow checks, yellow topsides
  // and cabin, black window surround, twin black outboards.
  const BOAT_ART = '<defs><pattern id="sr30-checks" width="6" height="6" patternUnits="userSpaceOnUse">' +
    '<rect width="6" height="6" fill="#FFD700"/><path fill="#CC2200" d="M0 0h3v3H0zM3 3h3v3H3z"/></pattern></defs>' +
    '<path class="s-boat-black" d="M-6 -23Q-6 -26 -2 -26H3V-12H1V9H-3V-12H-6Z"/>' +
    '<path class="s-boat-line" d="M35 -44L25 -64M40 -44L31 -60M76 -26L84 -36H102L100 -28M92 -36V-28M7 -24V-30H28"/>' +
    '<path class="s-boat-yellow" d="M32 -23L29 -40L26 -44H61Q64 -44 66 -41L82 -25Z"/>' +
    '<path class="s-boat-black" d="M37 -28L34 -41H61L75 -28Z"/>' +
    '<path class="s-boat-glass" d="M41 -30L39 -39H51V-30ZM53 -30V-39H60L69 -30Z"/>' +
    '<path class="s-boat-roof" d="M35 -47H57V-44H35Z"/>' +
    '<path class="s-boat-hull" d="M4 -18H70Q88 -18 99 -22Q95 -6 79 3Q73 7 62 7H4Z"/>' +
    '<path fill="url(#sr30-checks)" d="M4 -18H70Q88 -18 99 -22Q97 -15 94 -11Q82 -9 70 -9H4Z"/>' +
    '<path class="s-boat-yellow" d="M4 -25H72L103 -28Q102 -24 99 -21Q88 -17 70 -17H4Z"/>' +
    '<path class="s-boat-strake" d="M4 -17H70Q88 -17 99 -21M4 -4H84"/>' +
    '<text class="s-boat-name" x="20" y="-19">SURF RESCUE</text>';

  // The moving sea. The surface is the hour's own mix: one long swell plus
  // shorter wind waves (what's left of the total once the swell is taken out)
  // and a fine chop that grows with the wind. So a clean swell rolls smoothly
  // and a gale is lumpy. Heights and the boat share the metre scale; distances
  // between crests don't (real ones are 100 m or more apart).
  // Everything comes from the right: a head sea, with the rain and cloud.
  const SCENE_W = 360, SCENE_BASE = 124; // the average water level
  const calmMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let scene = null, sceneT = 0, sceneRaf = 0, sceneLast = 0, sceneVisible = false;

  // A small bar at the side, to scale: the whole bar is the biggest single wave,
  // the thick part the average wave
  function heightBar(hs, max, y) {
    const x = SCENE_W - 34, avg = hs * 0.63, top = y(max / 2), end = y(-max / 2);
    return `<path class="s-bar" d="M${x - 5} ${top}h10M${x} ${top}V${end}M${x - 5} ${end}h10"/><path class="s-bar-avg" d="M${x} ${y(avg / 2)}V${y(-avg / 2)}"/>` +
      `<g transform="translate(${SCENE_W - 70} ${Math.max(4, top - 36).toFixed(1)})"><rect class="s-tag" width="66" height="31" rx="5"/><text class="s-tag-text" x="33" y="13">Avg ${fmt(avg, 1)} m</text><text class="s-tag-text" x="33" y="26">Max ${fmt(max, 1)} m</text></g>`;
  }
  // North is up; the arrow points where the wind is going, as in the 24 h strip
  function windDial(sky) {
    if (sky.dir == null) return '';
    return `<g transform="translate(4 4)"><rect class="s-tag" width="112" height="34" rx="5"/><circle class="s-dial" cx="18" cy="18" r="12"/><path class="s-dial" d="M18 3v5"/>` +
      `<path class="s-arrow" transform="translate(18 18) rotate(${Math.round(sky.dir + 180) % 360})" d="M0 -10L5 7L0 4L-5 7Z"/>` +
      `<text class="s-tag-text s-left" x="36" y="15">${compass(sky.dir)} ${fmt(wind(sky.wind))} ${windLabel()}</text><text class="s-tag-text s-left" x="36" y="28">gusts ${fmt(wind(sky.gust))}</text></g>`;
  }

  function drawWave(hs, max, period, capsized, sky) {
    const W = SCENE_W, unit = sea.unit, y = metres => SCENE_BASE - metres * unit;
    const swell = Math.min(sky.swell || 0, hs), windSea = Math.sqrt(Math.max(0, hs * hs - swell * swell));
    // The main waves pass at the forecast period, in real time; the smaller parts
    // only make them uneven
    const T = period > 0 ? period : 8, swellT = sky.swellPeriod > 0 ? sky.swellPeriod : T;
    // Peaky crests, flat troughs, averaging about zero
    const crest = turns => 2 * ((1 + Math.cos(turns * 2 * Math.PI)) / 2) ** 1.5 - 0.85;
    const chop = Math.min(0.25, sky.wind * 0.008);
    const surface = (x, t) => Math.min(186, y(
      swell / 2 * crest(x / 250 + t / swellT) +
      windSea / 2 * (0.75 * crest(x / 120 + t / T + 0.3) + 0.3 * crest(x / 98 + t / (T * 0.87) + 0.6) + 0.12 * crest(x / 50 + t / (T * 0.41))) +
      chop / 2 * Math.cos((x / 24 + t / 1.3) * 2 * Math.PI)));

    // Numbers only from here down: nothing from the network goes in as text
    const L = APP_CONFIG.boat.length * unit, stormy = sky.code >= 95 || sky.rain >= 2;
    seaScene.setAttribute('class', sky.night ? 'is-night' : stormy ? 'is-grey is-storm' : sky.code >= 3 ? 'is-grey' : '');
    seaScene.setAttribute('aria-label', `Malabar offshore at ${$('sea-hour').textContent}. Waves around ${fmt(hs, 1)} metres, single waves up to ${fmt(max, 1)} metres, average ${fmt(hs * 0.63, 1)} metres, drawn to scale with a ${APP_CONFIG.boat.length} metre boat${capsized ? ' upside down' : ''}. Wind from the ${compass(sky.dir)} at ${fmt(wind(sky.wind))} ${windLabel()}`);
    seaScene.innerHTML = `<rect class="s-sky" width="${W}" height="190"/>${skyArt(sky, calmMotion.matches)}<rect class="s-flash" width="${W}" height="190" opacity="0"/>` +
      `<g class="s-boat"><g class="${capsized ? 's-capsized' : ''}" transform="scale(${(L / 100).toFixed(3)}) translate(-50 ${capsized ? '-10) scale(1 -1' : '0'})">${BOAT_ART}${sky.night ? '<circle class="s-light-white" cx="46" cy="-50" r="3"/><circle class="s-light-green" cx="95" cy="-29" r="3.5"/>' : ''}</g></g>` +
      '<defs><linearGradient id="sea-deep" x1="0" y1="0" x2="0" y2="1"><stop class="s-water-top" offset="0"/><stop class="s-water-deep" offset="1"/></linearGradient></defs>' +
      '<path class="s-water" fill="url(#sea-deep)"/><path class="s-foam"/><path class="s-spray"/>' + heightBar(hs, max, y) + windDial(sky);
    const part = c => seaScene.querySelector(c);
    scene = {
      surface, L, y, hs, storm: sky.code >= 95,
      // Whitecaps start around 11 kn (Beaufort 4); spray around 20 kn or in big wind waves
      foam: sky.wind >= 11 || windSea >= 1.5, spray: sky.wind >= 20 || windSea >= 2,
      boat: part('.s-boat'), water: part('.s-water'), foamEl: part('.s-foam'), sprayEl: part('.s-spray'),
      bolt: part('.s-bolt'), flash: part('.s-flash')
    };
    drawFrame(sceneT);
    runScene();
  }

  function drawFrame(t) {
    const { surface, L, y, hs } = scene, STEP = 5, ys = [];
    for (let x = -STEP; x <= SCENE_W + STEP; x += STEP) ys.push(surface(x, t));
    const px = n => (n - 1) * STEP, dot = (x, v, r) => `M${(x - r).toFixed(1)} ${v.toFixed(1)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    scene.water.setAttribute('d', ys.map((v, n) => `${n ? 'L' : 'M'}${px(n)} ${v.toFixed(1)}`).join('') + 'V190H-6Z');

    // Boat: sits on the water under its hull and tilts with it
    const cx = SCENE_W / 2, half = L * 0.4;
    const aft = surface(cx - half, t), bow = surface(cx + half, t), mid = (aft + bow + surface(cx, t) * 2) / 4;
    const tilt = Math.max(-28, Math.min(28, Math.atan2(bow - aft, 2 * half) * 180 / Math.PI));
    scene.boat.setAttribute('transform', `translate(${cx} ${mid.toFixed(1)}) rotate(${tilt.toFixed(1)})`);

    let foam = '', spray = '';
    if (scene.foam) {
      for (let n = 2; n < ys.length - 2; n++) {
        // A crest standing above the average level breaks, down its front (left) face
        if (ys[n] <= ys[n - 1] && ys[n] < ys[n + 1] && ys[n] < y(hs * 0.12)) {
          foam += [-2, -1, 0, 1].map((k, i) => `${i ? 'L' : 'M'}${px(n + k)} ${(ys[n + k] + 1).toFixed(1)}`).join('');
          if (scene.spray) for (let k = 0; k < 4; k++) {
            const p = (t * 1.1 + k / 4 + n * 0.13) % 1;
            spray += dot(px(n) - 3 - p * 14, ys[n] - 10 * p + 11 * p * p - k, 1.4);
          }
        }
      }
    }
    // Bow slap: when the water rises fast at the bow it throws spray back over
    const slap = (surface(cx + half, t - 0.15) - bow) / 0.15;
    if (scene.spray && slap > 4) for (let k = 0; k < 7; k++) {
      const p = (t * 1.6 + k / 7) % 1, up = Math.min(18, slap);
      spray += dot(cx + L * 0.46 - p * (9 + k * 2), bow - up * 4 * p * (1 - p) * (0.6 + k * 0.08) - 2, 1.6);
    }
    scene.foamEl.setAttribute('d', foam);
    scene.sprayEl.setAttribute('d', spray);

    // One brief flash every 7 s: well under the 3 a second that can trigger seizures
    if (scene.storm) {
      const c = calmMotion.matches ? 0.2 : t % 7;
      scene.bolt.setAttribute('opacity', c < 0.35 ? 1 : 0);
      scene.flash.setAttribute('opacity', c < 0.12 ? 0.35 : 0);
    }
  }

  // About 30 frames a second, and only while the picture is on screen, to spare
  // the battery. With Reduce Motion on it stays a still picture.
  function runScene() {
    if (sceneRaf || !scene || !sceneVisible || calmMotion.matches) return;
    const tick = now => {
      if (!sceneVisible || calmMotion.matches) { sceneRaf = 0; return; }
      sceneRaf = requestAnimationFrame(tick);
      if (now - sceneLast < 30) return;
      // Carry on from where it was after a pause, so nothing jumps
      sceneT += Math.min(1, (now - sceneLast) / 1000);
      sceneLast = now;
      drawFrame(sceneT);
    };
    sceneRaf = requestAnimationFrame(tick);
  }
  calmMotion.addEventListener?.('change', () => drawSea());
  const showScene = on => {
    sceneVisible = on;
    if (on) { seaScene.unpauseAnimations?.(); runScene(); } else seaScene.pauseAnimations?.();
  };
  if ('IntersectionObserver' in window) new IntersectionObserver(es => showScene(es[es.length - 1].isIntersecting)).observe(seaScene);
  else showScene(true);

  // BOM's Sydney Coast forecast for a day, if it covers that day
  function bomDay(key) {
    const area = feed?.data.bom?.areas?.find(a => /^Sydney Coast/i.test(a.name));
    const [weekday, date, month] = [{ weekday: 'long' }, { day: 'numeric' }, { month: 'short' }].map(o => dayName(key, o));
    return area?.periods.find(x => {
      const [w, d, mon] = x.label.split(/\s+/);
      return w === weekday && d === date && (mon || '').slice(0, 3) === month.slice(0, 3);
    });
  }

  // The official forecast for the chosen day, next to the model's numbers
  function renderSeaBom(key) {
    const p = bomDay(key);
    // Not repeated when the warnings line just above already names it
    $('sea-warning').hidden = !p?.warning || p.warning === topWarning;
    $('sea-warning').textContent = p?.warning ? '⚠️ ' + p.warning : '';
    const box = $('sea-bom');
    box.replaceChildren();
    $('sea-bom-box').hidden = !p;
    if (!p) return;
    const wrap = el('div', 'bom-period');
    wrap.append(el('div', 'bom-when', `BOM for Sydney Coast, ${p.label}`));
    [[windsLabel(), inUnits(p.winds)], ['Seas', p.seas], ['Swell', [p.swell1, p.swell2].filter(Boolean).join(' ')]].filter(([, v]) => v).forEach(([k, v]) => {
      const row = el('p');
      row.append(el('strong', null, k + ': '), v);
      wrap.append(row);
    });
    box.append(wrap);
  }

  const seaStep = pos => {
    const day = sea?.days.find(d => d.key === seaPick.day) || sea?.days[0];
    if (!day?.hours[pos]) return;
    seaPick.day = day.key;
    seaPick.hour = day.hours[pos].hour;
    drawSea();
  };
  seaRange.addEventListener('input', () => seaStep(+seaRange.value));
  $('sea-prev').addEventListener('click', () => seaStep(+seaRange.value - 1));
  $('sea-next').addEventListener('click', () => seaStep(+seaRange.value + 1));
  seaDays.addEventListener('change', e => {
    seaPick.day = e.target.value === sea.today ? null : e.target.value;
    seaPick.hour = null; // today opens at now, other days at 08:00
    drawSea();
  });

  // Horizontal hour-by-hour strip, like Windy's bottom panel
  function renderStrip(h, m, start, tide) {
    const end = Math.min(start + 24, h.time.length);
    const cols = [];
    for (let i = start; i < end; i++) cols.push(i);

    // Tide direction per hour from the Fort Denison prediction
    const tideAt = i => {
      const ms = sydneyMs(h.time[i]);
      return Tide.height(ms + 1800000) > Tide.height(ms) ? '↑' : '↓';
    };

    const rows = [
      ['', i => {
        const t = h.time[i];
        const label = t.slice(11, 13);
        return i === start || label === '00'
          ? `${new Date(t.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('en-AU', { weekday: 'short', timeZone: 'UTC' })} ${label}`
          : label;
      }, 'row-time'],
      ['', i => {
        const code = h.weather_code?.[i];
        return isNight(h, i) && code != null && code <= NIGHT_CLEAR ? nightSky(code, sydneyMs(h.time[i])) : SKY(code);
      }, 'row-sky'],
      ['Temp °C', i => fmt(h.temperature_2m?.[i])],
      ['Rain mm', i => h.precipitation?.[i] ? fmt(h.precipitation[i], 1) : ''],
      [`Wind ${windLabel()}`, i => fmt(wind(h.wind_speed_10m[i])), 'row-wind'],
      [`Gusts ${windLabel()}`, i => fmt(wind(h.wind_gusts_10m[i])), 'row-gust'],
      ['Wind dir', i => compass(h.wind_direction_10m[i]), 'row-dir'],
      ['Swell m', i => { const j = m.time.indexOf(h.time[i]); return j < 0 ? '–' : fmt(m.swell_wave_height[j], 1); }],
      ['Period s', i => { const j = m.time.indexOf(h.time[i]); return j < 0 ? '–' : fmt(m.swell_wave_period[j]); }],
      ['Swell dir', i => { const j = m.time.indexOf(h.time[i]); return j < 0 ? '–' : compass(m.swell_wave_direction[j]); }],
      ['Tide', tideAt, 'row-tide']
    ];

    const table = el('table', 'strip');
    const tbody = el('tbody');
    rows.forEach(([label, value, cls]) => {
      const tr = el('tr', cls || '');
      tr.append(el('th', null, label));
      cols.forEach(i => {
        const td = el('td', i === start ? 'now' : '');
        const v = value(i);
        if (cls === 'row-dir') {
          const arrow = el('span', 'dir-arrow', '↓');
          arrow.style.transform = `rotate(${h.wind_direction_10m[i]}deg)`;
          td.append(arrow, el('span', 'dir-text', v));
        } else if (v instanceof Node) {
          td.append(v);
        } else {
          td.textContent = v;
        }
        if ((cls === 'row-time' || cls === 'row-sky') && isNight(h, i)) td.classList.add('night');
        if (cls === 'row-wind') td.style.backgroundColor = windColour(h.wind_speed_10m[i]);
        if (cls === 'row-gust') td.style.backgroundColor = windColour(h.wind_gusts_10m[i]);
        if (h.time[i].slice(11, 13) === '00' && i !== start) td.classList.add('day-start');
        tr.append(td);
      });
      tbody.append(tr);
    });
    table.append(tbody);
    wxStrip.replaceChildren(table);
  }

  // ── Feed: warnings + BOM forecast (+ WillyWeather) ────────────────
  // Sydney waters only: drop Illawarra-only warnings and Illawarra from area lists
  const SYDNEY = /sydney/i;
  function sydneyWarnings(list) {
    return list
      .map(w => ({ ...w, area: (w.area || '').split(/,\s*/).filter(a => SYDNEY.test(a)).join(', ') }))
      .filter(w => SYDNEY.test(`${w.title} ${w.area}`) || (!/illawarra/i.test(w.title) && !w.area));
  }

  // Only one warning fits on the line, so the most serious goes first
  const severity = w => [/strong wind/i, /gale|severe/i, /storm force|storm warning/i, /hurricane|cyclone/i].reduce((n, re, i) => re.test(w.title) ? i + 1 : n, 0);
  const shortWarning = t => t.replace(/ for Sydney (Coast|Enclosed Waters)$/i, '').replace(/ for (?=\w+day\b)/i, ', ')
    .replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*day\b/g, '$1');

  let topWarning = '';   // the one named on the warnings line
  function renderWarnings(all, at) {
    const list = sydneyWarnings(all).sort((a, b) => severity(b) - severity(a));
    topWarning = list[0]?.title || '';
    // "None current" is only true if BOM was checked recently
    const stale = Date.now() - at > 2 * 3600000;
    // Collapsed by default, and always one line: the most serious warning, then how many more
    warningsSummary.replaceChildren(el('span', 'warnings-line', list.length ? `⚠️ ${shortWarning(list[0].title)}`
      : stale ? `No warnings when checked ${ageLabel(at)}` : 'No current warnings'));
    if (list.length > 1) warningsSummary.append(el('span', 'warnings-more', ` +${list.length - 1} more`));
    warningsCard.classList.toggle('has-warnings', list.length > 0);
    warningsBody.replaceChildren();
    if (!list.length) {
      warningsBody.append(stale ? el('p', null, `No marine warnings for Sydney waters when last checked, ${ageLabel(at)}.`)
        : el('p', 'all-clear', '✓ No current marine warnings for Sydney waters.'));
    }
    if (stale) warningsBody.append(el('p', 'warnings-stale', '⚠️ This is old. Check BOM for newer warnings before heading out.'));
    list.forEach(w => {
      const item = el('div', 'warning-item');
      item.append(el('strong', null, '⚠️ ' + w.title));
      const meta = [w.area, w.issued && `issued ${w.issued}`].filter(Boolean).join(' · ');
      if (meta) item.append(el('span', 'warning-meta', meta));
      warningsBody.append(item);
    });
    warningsBody.append(el('p', 'muted small', `BOM data checked ${ageLabel(at)}`));

    // App-wide signals: tab badge and a banner on the Log tab
    warnBadge.hidden = !list.length;
    warnBadge.textContent = list.length ? String(list.length) : '';
    warnBadge.setAttribute('aria-label', `${list.length} weather warnings`);
    // The Log and the start screen carry the same folded line and list
    [warnBanner, $('start-warning')].forEach(fold => {
      fold.hidden = !list.length;
      const [summary, body] = fold.children;
      summary.replaceChildren(...[...warningsSummary.childNodes].map(n => n.cloneNode(true)));
      body.replaceChildren(...[...warningsBody.childNodes].map(n => n.cloneNode(true)));
    });
  }

  function renderBom(bom) {
    bomBody.replaceChildren();
    if (!bom?.areas?.length) { bomBody.append(el('p', 'muted', 'BOM forecast not available yet.')); return; }
    if (bom.issued) bomBody.append(el('p', 'muted small', `Issued ${bom.issued}`));
    bom.areas.filter(a => /^Sydney Coast/i.test(a.name)).forEach(area => {
      bomBody.append(el('h3', null, area.name));
      area.periods.slice(0, 2).forEach(p => {
        const box = el('div', 'bom-period');
        box.append(el('div', 'bom-when', p.label));
        if (p.warning) box.append(el('div', 'bom-warning', '⚠️ ' + p.warning));
        [[windsLabel(), inUnits(p.winds)], ['Seas', p.seas], ['Swell', p.swell1], ['', p.swell2], ['Weather', inUnits(p.weather)], ['Caution', inUnits(p.caution)]]
          .filter(([, v]) => v)
          .forEach(([k, v]) => {
            const row = el('p');
            if (k) row.append(el('strong', null, k + ': '));
            row.append(v);
            box.append(row);
          });
        bomBody.append(box);
      });
    });
  }

  // ── Measured wind and waves (BOM stations, Sydney buoy) ───────────
  // Real readings, each with its age. Old ones are greyed, then dropped: an
  // hours-old wind shown as current is worse than none. The buoy reports late.
  // Sydney's offshore buoy only (crew decision, Jan 2027): never an inshore one.
  const AGE = { wind: { old: 90, drop: 180 }, buoy: { old: 180, drop: 360 } };   // minutes
  const ABOVE = { wind: 5, waves: 0.5 };   // how far over the forecast is worth saying
  function renderMeasured() {
    const m = feed?.data.measured, card = $('measured-card');
    card.hidden = !m;
    if (!m) { $('sea-over').hidden = true; return; }
    const mins = r => (Date.now() - Date.parse(r.at)) / 60000;
    const wnd = (m.wind || []).filter(r => mins(r) < AGE.wind.drop);
    const buoys = (m.buoys || []).filter(r => r.offshore && mins(r) < AGE.buoy.drop);
    // The closest wind station, unless its reading is old and the other's isn't
    const w = wnd.find(r => mins(r) < AGE.wind.old) || wnd[0], b = buoys[0];
    const reading = (label, r, a, big, small) => {
      const box = el('span', `reading ${r && mins(r) >= a.old ? 'is-old' : ''}`);
      box.append(el('span', 'reading-label', label), el('b', null, r ? big : 'No recent reading'));
      if (r) box.append(el('span', null, small), el('span', 'measured-when', r.name),
        el('span', 'measured-when', `${hhmm(new Date(r.at))}, ${ageLabel(Date.parse(r.at))}`));
      return box;
    };
    const pair = el('span', 'readings');
    pair.append(
      reading('Wind', w, AGE.wind, w && `${fmt(wind(w.kn))} ${windLabel()} ${w.dir}`, w?.gust == null ? '' : `gusts ${fmt(wind(w.gust))} ${windLabel()}`),
      reading('Waves', b, AGE.buoy, b && `${fmt(b.hs, 1)} m${b.dir == null ? '' : ` ${compass(b.dir)}`}`, b?.period ? `${fmt(b.period)} s apart` : ''));
    $('measured-line').replaceChildren(pair);

    // Say so when it's worse out there than forecast for that same hour
    const over = [], fresh = wnd.filter(r => mins(r) < AGE.wind.old).sort((a, b) => b.kn - a.kn)[0];
    const hourOf = r => sydneyKey(new Date(r.at)).slice(0, 13);
    if (model && fresh) {
      const h = model.data.wx.hourly, f = h.wind_speed_10m[h.time.findIndex(t => t.slice(0, 13) === hourOf(fresh))];
      if (f != null && fresh.kn - f >= ABOVE.wind) over.push(`${fresh.name}'s last reading was ${fmt(wind(fresh.kn))} ${windLabel()}, forecast ${fmt(wind(f))} ${windLabel()}`);
    }
    const buoy = buoys.find(b => b.offshore && mins(b) < AGE.buoy.old);
    if (model && buoy) {
      const h = model.data.sea.hourly, f = h.wave_height?.[h.time.findIndex(t => t.slice(0, 13) === hourOf(buoy))];
      if (f != null && buoy.hs - f >= ABOVE.waves) over.push(`the Sydney buoy's last reading was ${fmt(buoy.hs, 1)} m waves, forecast ${fmt(f, 1)} m`);
    }
    // On the forecast itself, so nobody trusts it without seeing this
    $('sea-over').hidden = !over.length;
    $('sea-over').textContent = over.length ? `⚠️ Worse than forecast: ${over.join('; ')}` : '';
  }

  function renderWw(ww) {
    const o = ww?.observed;
    wwCard.hidden = !o;
    if (!o) return;
    const kmh = v => v == null ? null : units.wind === 'kmh' ? v : v / 1.852;
    wwBody.replaceChildren(el('p', null,
      `${fmt(kmh(o.speedKmh))} ${windLabel()} ${o.direction}, gusts ${fmt(kmh(o.gustKmh))} ${windLabel()} — ${o.station}, ${o.time}`));
    wwBody.append(el('p', 'muted small', 'Data: WillyWeather'));
  }

  function renderFeed(data, at) {
    feed = { data, at };
    markReady('feed');
    const updated = data.updated ? new Date(data.updated).getTime() : at;
    renderWarnings(data.warnings || [], updated);
    renderBom(data.bom);
    renderWw(data.ww);
    renderMeasured();
    renderUpdated();
    if (model) renderModel(model.data, model.at); // tide may now come from WillyWeather
  }

  // ── Loading screen: hide the tab until the forecast and BOM data are in ──
  const panel = $('panel-weather');
  // The figure-of-8 boat is SVG animation, which CSS can't slow, so honour
  // Reduce Motion here
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) $('eight-motion')?.setAttribute('dur', '12s');
  const ready = new Set();
  function markReady(part) {
    ready.add(part);
    if (ready.has('model') && ready.has('feed')) panel.classList.remove('is-loading');
  }
  // Never leave people stuck on the spinner: show whatever there is after 10 s
  setTimeout(() => panel.classList.remove('is-loading'), 10000);

  // ── Loader: try live, fall back to cache ──────────────────────────
  let retryTimer = null;
  async function load(force = false) {
    if (!force && Date.now() - loadedAt < 10 * 60000) return;
    loadedAt = Date.now();
    clearTimeout(retryTimer);

    // weather.json (built on GitHub every 30 min) carries the BOM data and,
    // since Nov 2026, the Open-Meteo forecast too, fetched there with retries.
    // Phones calling Open-Meteo themselves often hang or get "too many
    // requests", so that's only the fallback when the file's copy is old.
    const feedP = fetchHedged(`${APP_CONFIG.dataUrl}?t=${force ? Date.now() : Math.floor(Date.now() / 300000)}`, { max: 2 })
      .then(d => { feedOk = true; cacheSet(FEED_CACHE, d); renderFeed(d, Date.now()); return d; })
      .catch(() => {
        feedOk = false;
        const c = cacheGet(FEED_CACHE);
        if (c) renderFeed(c.data, c.at);
        else {
          const why = offline() ? 'no signal' : "the warnings feed didn't answer";
          warningsBody.replaceChildren(el('p', 'muted', `Warnings unavailable — ${why}. Check BOM directly.`));
          bomBody.replaceChildren(el('p', 'muted', `BOM forecast unavailable — ${why}.`));
          markReady('feed');
        }
        return c?.data || null;
      });

    const useModel = (data, at) => {
      try { localStorage.setItem(WX_CACHE, JSON.stringify({ at, data })); } catch { /* full */ }
      renderModel(data, at);
    };
    const feedModel = d => {
      const m = d?.model;
      const at = m && Date.parse(m.at);
      return m?.wx?.hourly && m?.sea?.hourly && at ? { data: { wx: m.wx, sea: m.sea }, at } : null;
    };
    return feedP.then(d => {
      const fm = feedModel(d);
      // A copy without wave heights (published by an older workflow) can't draw the sea: ask directly
      if (fm?.data.sea.hourly.wave_height && Date.now() - fm.at < 90 * 60000) { useModel(fm.data, fm.at); return; }
      return loadModel()
        .then(data => useModel(data, Date.now()))
        .catch(() => {
          // Let the next tab visit try again straight away, and keep trying
          loadedAt = 0;
          retryTimer = setTimeout(() => load(), 30000);
          // An older copy from weather.json beats nothing
          const saved = cacheGet(WX_CACHE);
          const best = [fm, saved].filter(Boolean).sort((a, b) => b.at - a.at)[0];
          if (best && Date.now() - best.at < 36 * 3600000) {
            renderModel(best.data, best.at);
            wxNote = offline() ? 'No signal, saved copy' : "Forecast service didn't answer. Saved copy, retrying";
            renderUpdated();
            return;
          }
          const msg = el('p', 'muted', offline()
            ? 'No signal and no saved forecast yet. It will load when there is signal.'
            : "The forecast service didn't answer. Trying again every 30 seconds.");
          const again = el('button', 'wx-retry', 'Try again now');
          again.type = 'button';
          again.addEventListener('click', () => { $('sea-empty').textContent = 'Loading forecast…'; load(true); });
          $('sea-empty').replaceChildren(msg, again);
          $('sea-empty').hidden = false;
          $('sea-body').hidden = true;
          wxNow.replaceChildren(el('p', 'muted', 'Waiting for the forecast.'));
          markReady('model');
        });
    });
  }
  // ── When the page was updated, and Refresh ────────────────────────
  // The older of the two parts, so the time never flatters the page
  const dataAt = () => {
    const f = feed && (feed.data.updated ? Date.parse(feed.data.updated) : feed.at);
    return Math.min(...[model?.at, f].filter(Boolean));
  };
  function renderUpdated() {
    const at = dataAt();
    if (!Number.isFinite(at)) return;
    wxUpdated.textContent = `· updated ${ageLabel(at)}`;
    wxUpdated.classList.toggle('is-stale', Date.now() - at > 2 * 3600000);
    if (!refreshing) refreshMsg.textContent = wxNote;
  }
  const refreshBtn = $('wx-refresh'), refreshWord = refreshBtn.querySelector('span'), refreshMsg = $('wx-refresh-msg');
  let refreshing = false;
  refreshBtn.addEventListener('click', async () => {
    if (refreshing) return;
    const before = dataAt();
    refreshing = true;
    refreshBtn.setAttribute('aria-disabled', 'true');
    refreshWord.textContent = 'Checking…';
    refreshMsg.textContent = '';
    try { await load(true); } catch { feedOk = false; }
    refreshing = false;
    refreshBtn.removeAttribute('aria-disabled');
    refreshWord.textContent = 'Refresh';
    renderUpdated();
    // Say plainly when there was nothing newer: the source itself is half-hourly
    if (!feedOk) refreshMsg.textContent = offline() ? 'No signal. Showing the saved copy.' : "Couldn't get new data. Showing the saved copy.";
    else if (!wxNote) refreshMsg.textContent = dataAt() > before || !Number.isFinite(before) ? 'New data loaded.' : 'Nothing newer yet. Comes about every 30 min.';
  });
  // Ages keep counting while the app stays open, and the open page checks for new data
  setInterval(() => {
    if (document.hidden) return;
    const msg = refreshMsg.textContent;
    renderUpdated();
    refreshMsg.textContent = msg === 'New data loaded.' ? '' : msg;
    if (feed) {
      renderWarnings(feed.data.warnings || [], feed.data.updated ? Date.parse(feed.data.updated) : feed.at);
      renderMeasured();
    }
    if (!refreshing && panel.offsetParent) load();
  }, 60000);

  // Signal back: fetch at once rather than waiting for the next retry
  window.addEventListener('online', () => { if (!model || Date.now() - model.at > 10 * 60000) load(true); });

  // ── Live map: one Windy iframe; the pills change its layer ─────────
  // One map at a time: several Windy maps alive at once ran phones short of
  // memory (pinch zoom stopped responding) and they share Windy's saved
  // settings, so Waves sometimes showed the wind layer.
  let frame = null, frameLayer = '';
  const mapLoading = el('div', 'map-loading');
  mapLoading.hidden = true;
  mapLoading.innerHTML = '<span class="boat-spinner small" aria-hidden="true"></span> Loading map…';

  function mapSrc(layer) {
    // Radar is centred on Malabar (the dot overlay marks it). Wind/waves centre
    // east of the marker so Windy's detail popup isn't cut off at the right edge
    const lon = layer === 'radar' ? point.lon : point.lon + 0.07;
    return 'https://embed.windy.com/embed.html?type=map&location=coordinates' +
      `&metricRain=mm&metricTemp=%C2%B0C&metricWind=${units.wind === 'kmh' ? 'km%2Fh' : 'kt'}` +
      `&zoom=10&overlay=${layer}&product=${layer === 'radar' ? 'radar' : 'ecmwf'}&level=surface` +
      `&lat=${point.lat}&lon=${lon.toFixed(3)}&detailLat=${point.lat}&detailLon=${point.lon}&marker=true`;
  }

  function showMap(layer) {
    if (!frame) {
      frame = el('iframe');
      frame.setAttribute('allow', 'fullscreen');
      frame.addEventListener('load', () => { mapLoading.hidden = true; });
      mapWrap.prepend(frame);
    }
    if (frameLayer !== layer) {
      frameLayer = layer;
      frame.title = `${layer} map`;
      mapLoading.hidden = false;
      frame.src = mapSrc(layer);
      // Never leave the spinner up if the load event goes missing
      setTimeout(() => { mapLoading.hidden = true; }, 10000);
    }
    // White dot = Malabar on the radar. It's only right while the map hasn't
    // been moved, so it hides once the map is touched (the page loses focus).
    radarDot.hidden = layer !== 'radar';
    mapCredit.textContent = layer === 'radar'
      ? 'Map: Windy.com — white dot is Malabar; tap ▶ on the map to play the last hour of radar'
      : 'Map: Windy.com';
  }
  const radarDot = el('div', 'radar-dot');
  radarDot.hidden = true;
  radarDot.setAttribute('aria-label', 'Malabar');
  radarDot.append(el('span', 'radar-dot-label', 'Malabar'));
  mapWrap.append(radarDot, mapLoading);
  window.addEventListener('blur', () => {
    if (document.activeElement && document.activeElement.tagName === 'IFRAME') radarDot.hidden = true;
  });

  mapPills.addEventListener('change', e => showMap(e.target.value));

  // Full screen: on a scrolling page the phone sometimes takes a pinch as a
  // page gesture; with the map filling the screen every gesture goes to it
  const mapCard = mapWrap.closest('.card'), fullBtn = $('map-full-btn');
  function setMapFull(on) {
    mapCard.classList.toggle('map-full', on);
    document.body.classList.toggle('no-scroll', on);
    fullBtn.setAttribute('aria-pressed', String(on));
    fullBtn.textContent = on ? '✕ Close full screen' : '⛶ Full screen map';
    if (on && !frame) showMap(mapPills.querySelector('input:checked').value);
  }
  fullBtn.addEventListener('click', () => setMapFull(!mapCard.classList.contains('map-full')));
  document.addEventListener('tabshown', e => { if (e.detail !== 'weather') setMapFull(false); });

  // Windy is heavy (it slowed the whole tab), so only load it when the map
  // card scrolls into view
  const mapObserver = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    if (entries.some(e => e.isIntersecting) && !frame) {
      showMap(mapPills.querySelector('input:checked').value);
      mapObserver.disconnect();
    }
  }, { rootMargin: '200px' }) : null;

  document.addEventListener('tabshown', e => {
    if (e.detail !== 'weather') return;
    // Chrome freezes the boat for a second or two after the hidden tab is shown
    // unless the figure-of-8 animation is restarted
    if (panel.classList.contains('is-loading')) $('eight-motion')?.beginElement?.();
    load();
    if (mapObserver) mapObserver.observe(mapWrap);
    else if (!frame) showMap(mapPills.querySelector('input:checked').value);
  });

  // Warnings matter even if nobody opens the Weather tab: check on start-up,
  // using the saved copy first so the badge shows straight away.
  const savedFeed = cacheGet(FEED_CACHE);
  if (savedFeed) renderFeed(savedFeed.data, savedFeed.at);

  // Open on the saved forecast (if it still covers today) so the tab is never
  // empty, then fetch fresh data straight away in the background
  const savedModel = cacheGet(WX_CACHE);
  if (savedModel && Date.now() - savedModel.at < 36 * 3600000) {
    try {
      renderModel(savedModel.data, savedModel.at);
      wxNote = 'Checking for new data…';
      renderUpdated();
    } catch { /* old cache shape — wait for fresh data */ }
  }
  load();

  window.sunEventForTest = sunEvent;
})();
