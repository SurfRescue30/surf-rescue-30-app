// Smoke test for the patrol log: serves the repo, drives it in headless
// Chromium at phone size with a fake SpeechRecognition and fake GPS, and
// checks the core flow. Weather APIs are mocked so it runs without network.
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join, extname, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

const server = createServer(async (req, res) => {
  const path = join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname.replace(/\/$/, '/index.html')));
  if (!path.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  try {
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' }).end(await readFile(path));
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

// ── Fake SpeechRecognition ─────────────────────────────────────────
// __speech.say(text) emits a final result, interim(text) a partial one,
// autoEnd() ends the session as the browser would (timeout, screen lock),
// error(code) fires onerror then onend. __speech.sessions counts start() calls.
const fakeSpeech = () => {
  // Behaves like the real API: event.results is the session's full list so far.
  // sayAndroid(text) mimics Chrome on Android, where each result repeats the
  // whole phrase so far.
  let active = null;
  class FakeRecognition {
    start() { window.__speech.sessions++; this.results = []; setTimeout(() => { active = this; this.onstart?.(); }, 0); }
    stop() { setTimeout(() => this._end(), 0); }
    _end() { if (active === this) active = null; this.onend?.(); }
  }
  window.SpeechRecognition = FakeRecognition;
  window.webkitSpeechRecognition = FakeRecognition;
  const push = (text, isFinal) => {
    if (!active) return;
    const r = active.results;
    if (r.length && !r[r.length - 1].isFinal) r.pop(); // interim is replaced
    r.push(Object.assign([{ transcript: text, confidence: 1 }], { isFinal }));
    active.onresult?.({ resultIndex: r.length - 1, results: r });
  };
  window.__speech = {
    sessions: 0,
    get active() { return !!active; },
    say: text => push(text, true),
    interim: text => push(text, false),
    sayAndroid: words => { let so = ''; words.split(' ').forEach(w => { so = so ? `${so} ${w}` : w; push(so, true); }); },
    autoEnd() { active?._end(); },
    error(code) { const a = active; a?.onerror?.({ error: code }); a?._end(); },
  };
  navigator.share = undefined; // force the download fallback
};

// Minimal Open-Meteo responses for the Weather tab
const hours = Array.from({ length: 48 }, (_, i) => {
  const d = new Date(Date.now() + (i - 2) * 3600000);
  return d.toLocaleString('sv-SE', { timeZone: 'Australia/Sydney' }).slice(0, 13).replace(' ', 'T') + ':00';
});
const forecastFixture = {
  current: { wind_speed_10m: 14, wind_direction_10m: 22, wind_gusts_10m: 20, temperature_2m: 22 },
  hourly: { time: hours, wind_speed_10m: hours.map((_, i) => i === 6 ? 28 : 15), wind_direction_10m: hours.map(() => 22),
            wind_gusts_10m: hours.map(() => 22), precipitation: hours.map((_, i) => i === 8 ? 1.2 : 0),
            uv_index: hours.map(() => 11), temperature_2m: hours.map(() => 22), weather_code: hours.map((_, i) => i % 3 === 0 ? 0 : 3),
            // night from 19:00 to 06:00 local
            is_day: hours.map(t => { const hr = +t.slice(11, 13); return hr >= 6 && hr < 19 ? 1 : 0; }) }
};
const marineFixture = {
  hourly: { time: hours, wave_height: hours.map(() => 1.6), swell_wave_height: hours.map(() => 1.2),
            swell_wave_direction: hours.map(() => 180), swell_wave_period: hours.map(() => 9), wave_period: hours.map(() => 9), sea_surface_temperature: hours.map(() => 20.5),
            // ~12.4 h tide cycle, rising at the current hour
            sea_level_height_msl: hours.map((_, i) => Math.sin((i - 2) * 2 * Math.PI / 12.4) * 0.8) }
};

const results = [];
const check = async (name, fn) => {
  try { await fn(); results.push(['PASS', name]); }
  catch (e) { results.push(['FAIL', name, e.message.split('\n').slice(0, 12).join(' ').slice(0, 700)]); }
};
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, acceptDownloads: true,
  locale: 'en-AU', timezoneId: 'Australia/Sydney',
  permissions: ['geolocation'], geolocation: { latitude: -33.9685, longitude: 151.2700, accuracy: 8 }
});
await context.addInitScript(fakeSpeech);
await context.route('**/api.open-meteo.com/**', r => r.fulfill({ json: forecastFixture }));
await context.route('**/marine-api.open-meteo.com/**', r => r.fulfill({ json: marineFixture }));
// Published weather.json (BOM forecast + warnings) from the weather-data branch
const todayLabel = [{ weekday: 'long' }, { day: 'numeric' }, { month: 'short' }]
  .map(o => new Date().toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', ...o })).join(' ');
const feedFixture = {
  updated: new Date().toISOString(), errors: [],
  bom: { issued: 'Sat 10:00', areas: [{ name: 'Sydney Coast: Broken Bay to Port Hacking', synoptic: '',
    periods: [{ label: todayLabel, warning: 'Strong Wind Warning for Saturday for Sydney Coast', winds: 'Northerly 20 to 25 knots.', seas: '1.5 to 2 metres.', swell1: 'Southerly 1 to 1.5 metres.', swell2: '', weather: 'Partly cloudy.', caution: '' }] }] },
  warnings: [
    { title: 'Strong Wind Warning for Saturday for Sydney Coast', area: 'Sydney Coast: Broken Bay to Port Hacking', source: 'BOM coastal waters forecast' },
    { title: 'Strong Wind Warning for Saturday for Illawarra Coast', area: 'Illawarra Coast: Port Hacking to Ulladulla', source: 'BOM coastal waters forecast' },
    { title: 'Hazardous Surf Warning for New South Wales', link: 'https://www.bom.gov.au/nsw/warnings/hazardoussurf.shtml', issued: 'Sat 04:19', source: 'BOM warnings',
      detail: 'Surf and swell conditions are expected to be hazardous for coastal activities such as rock fishing, boating, and swimming.' }
  ],
  ww: { location: 'Malabar', tides: [], observed: { station: 'Little Bay', speedKmh: 15, gustKmh: 22, direction: 'NNE', time: '09:00' } }
};
await context.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: feedFixture }));
await context.route('**/www.rainviewer.com/**', r => r.fulfill({ body: '<html><body>radar</body></html>', contentType: 'text/html' }));
await context.route('**/embed.windy.com/**', r => r.fulfill({ body: '<html><body>map</body></html>', contentType: 'text/html' }));
context.setDefaultTimeout(8000);
const page = await context.newPage();
page.on('dialog', d => d.accept());
const errors = [];
page.on('pageerror', e => errors.push(e.message));

const startRec = async () => {
  await page.click('#dictate-btn');
  await page.waitForFunction(() => window.__speech.active);
};
const stopRec = async () => {
  await page.click('#dictate-btn');
  await page.waitForFunction(() => !window.__speech.active && !document.getElementById('dictate-btn').classList.contains('listening'));
};
const record = async (text) => {
  await startRec();
  await page.evaluate(t => window.__speech.say(t), text);
  await stopRec();
};
const entryTexts = () => page.$$eval('.log-entry .text', els => els.map(e => e.textContent));

await page.goto(url);

// ── Start screen ───────────────────────────────────────────────────
await check('first load shows the start screen, not the log', async () => {
  assert(await page.isVisible('#start-screen'), 'start screen hidden');
  assert(!(await page.isVisible('#dictate-btn')), 'log controls visible before crew entered');
  assert(await page.isChecked('input[name="duty"][value="Patrol"]'), 'Patrol not the default duty');
  assert(!(await page.isVisible('#crew-group')), 'crew should not be asked for at the start');
  assert(await page.locator('#start-screen [required]').count() === 0, 'start screen still has required fields');
});

await check('date defaults to the local calendar date', async () => {
  const [value, expected] = await page.evaluate(() => {
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    return [document.getElementById('patrol-date').value, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`];
  });
  assert(value === expected, `date ${value}, expected ${expected}`);
});

await check('nothing is required: an empty start screen opens the log', async () => {
  await page.click('#start-btn');
  assert(await page.isVisible('#dictate-btn'), 'empty start screen did not open the log');
  const summary = await page.textContent('#shift-summary');
  assert(summary.includes('Patrol') && !summary.includes('S:') && !summary.includes('crew') && !summary.includes('undefined'), `summary "${summary}"`);
  await page.click('#shift-summary');
  assert(await page.isVisible('#start-screen'), 'crew bar did not reopen the start screen');
  assert(await page.locator('.crew-extra').count() === 2, 'crew rows missing when adding names later');
});

await check('Other duty opens a text box', async () => {
  await page.click('label.pill:has-text("Other")');
  assert(await page.isVisible('#duty-other'), 'other text box not shown');
  await page.click('label.pill:has-text("Patrol")');
  assert(!(await page.isVisible('#duty-other')), 'other text box still shown');
});

await check('a new crew row appears when the rows are full, up to six on board', async () => {
  await page.fill('#crew-skipper', 'Matt Pacey');
  await page.fill('#crew-driver', 'Marie Bowen');
  assert(await page.locator('#add-crew-btn').count() === 0, '+ Add crew should be gone');
  for (const [i, n] of ['A', 'B', 'C', 'D'].entries()) await page.fill(`.crew-extra >> nth=${i}`, n);
  assert(await page.locator('.crew-extra').count() === 4, 'should stop at four crew rows');
  await page.locator('.row-remove').last().click();
  await page.locator('.row-remove').nth(2).click();
  await page.locator('.row-remove').last().click();
});

await check('start patrol opens the log with a crew summary', async () => {
  await page.fill('.crew-extra >> nth=0', 'Nick Tyler');
  await page.fill('.crew-extra >> nth=1', 'Chiara Palazzo');
  await page.click('#start-btn');
  assert(await page.isVisible('#dictate-btn'), 'log not shown');
  const summary = await page.textContent('#shift-summary');
  assert(summary.includes('Patrol') && summary.includes('Matt Pacey') && summary.includes('Chiara Palazzo'), `summary "${summary}"`);
});

// ── Recording ──────────────────────────────────────────────────────
await check('records an entry with formatting and local-word corrections', async () => {
  await record('two swimmers near bear island at 1430 hours');
  const texts = await entryTexts();
  assert(texts.at(-1) === 'Two swimmers near Bare Island at 14:30 hrs.', `got ${JSON.stringify(texts.at(-1))}`);
});

await check('IRB is understood however the phone spells it', async () => {
  const wrong = await page.evaluate(() => [
    ['the irb launched', 'the IRB launched'], ['I.R.B. on the beach', 'IRB on the beach'],
    ['the i are b launched', 'the IRB launched'], ['eye are bee', 'IRB'], ['two IR bees', 'two IRBs'],
    ['the irbs were out', 'the IRBs were out'], ["the IRB's crew", "the IRB's crew"],
    ['the IRV launched', 'the IRB launched'], ['the I or B came out', 'the IRB came out'],
    ['passed the IRB. Then left', 'passed the IRB. Then left'],
    // Ordinary words stay as they are
    ['I are being towed', 'I are being towed'], ['I are beside the boat', 'I are beside the boat'],
    ['if our boat', 'if our boat'], ['the herb', 'the herb']
  ].filter(([said, want]) => correctTranscript(said) !== want).map(([said]) => `${said} -> ${correctTranscript(said)}`));
  assert(!wrong.length, wrong.join('; '));
});

await check('voice entries say where they were by place name, with the GPS numbers behind a tap', async () => {
  await page.waitForFunction(() => document.querySelector('.log-entry:last-child .pos'), null, { timeout: 5000 });
  const pos = await page.textContent('.log-entry:last-child .pos');
  // The crew want the log compact: spacing around an entry's own lines stays small
  const spare = await page.$eval('.log-entry:last-child', e => e.offsetHeight - ['.timestamp', '.text', '.pos'].reduce((h, q) => h + e.querySelector(q).getBoundingClientRect().height, 0));
  assert(spare < 28, `log entry has ${spare}px of spare height`);
  assert(/^📍 \d\.\d NM off Boora Point$/.test(pos), `pos "${pos}"`);
  await page.locator('.log-entry').last().click();
  assert(/GPS 33°58\.\d{3}′S 151°16\.\d{3}′E/.test(await page.textContent('#edit-pos')), 'GPS numbers not in the edit box');
  await page.click('#edit-dialog button[value="cancel"]');
  const wrong = await page.evaluate(() => {
    const at = [['Diamond Bay', -33.8625, 151.2855], ['Coogee', -33.9212, 151.2595], ['Kurnell', -34.0025, 151.2165], ['Botany Boat Ramp', -33.9585, 151.1995],
      ['Malabar Boat Ramp', -33.965, 151.2558], ['1.5 NM off Maroubra', -33.9474, 151.288], ['0.3 NM off Coogee', -33.921, 151.2665], ['0.2 NM off The Trap', -33.985, 151.2582], ['0.9 NM off Little Bay', -33.985, 151.2684],
      ['1.0 NM off South Maroubra', -33.9525, 151.2774], ['Rose Bay', -33.866, 151.263], ['1.2 NM off North Bondi', -33.8767, 151.299]];
    const out = at.map(([want, ...p]) => [want, describePlace(...p)]).filter(([a, b]) => a !== b).map(x => x.join(' != '));
    // Neighbouring clubs on one beach: straight out from each, near and far, stays that club
    for (const [names, sea] of [[['North Bondi', 'Bondi'], [-0.86, 0.6]], [['Maroubra', 'South Maroubra'], [0, 1.2]], [['Wanda', 'Elouera', 'North Cronulla', 'Cronulla'], [-0.51, 1.04]]]) {
      for (const name of names) for (const nm of /(Bondi|^Cronulla)/.test(name) ? [0.05, 0.12] : [0.05, 0.3, 0.7]) { // further out from these is a headland
        const p = SHARED_BEACHES.flatMap(b => b.clubs).find(c => c.name === name);
        const got = describePlace(p.lat + sea[0] * nm / 60, p.lon + sea[1] * nm / 60);
        if (got.replace(/^.* off /, '') !== name) out.push(`${nm} NM out from ${name} reads ${got}`);
      }
    }
    return out;
  });
  assert(!wrong.length, wrong.join('; '));
});

await check('live box shows words as they are heard', async () => {
  await startRec();
  assert(await page.isVisible('#live-box'), 'live box hidden while recording');
  await page.evaluate(() => window.__speech.interim('rip forming'));
  assert((await page.textContent('#live-text')).includes('rip forming'), 'interim text not shown');
  await page.evaluate(() => window.__speech.say('rip forming north end'));
  await stopRec();
  assert(!(await page.isVisible('#live-box')), 'live box still visible after stop');
});

await check('Android-style repeated results make one clean sentence', async () => {
  await startRec();
  await page.evaluate(() => window.__speech.sayAndroid('departing botany bay for ben buckler'));
  await stopRec();
  const texts = await entryTexts();
  assert(texts.at(-1) === 'Departing Botany Bay for Ben Buckler.', `got ${JSON.stringify(texts.at(-1))}`);
});

await check('push to talk: no automatic restart when the phone stops listening', async () => {
  await startRec();
  const before = await page.evaluate(() => window.__speech.sessions);
  await page.evaluate(() => { window.__speech.say('kayaker heading south'); window.__speech.autoEnd(); });
  await page.waitForFunction(() => !document.getElementById('dictate-btn').classList.contains('listening'));
  await page.waitForTimeout(600);
  assert(await page.evaluate(() => window.__speech.sessions) === before, 'session was restarted (would beep on Android)');
  assert((await entryTexts()).includes('Kayaker heading south.'), 'words not saved');
  assert((await page.textContent('#dictate-btn')).includes('Continue'), 'no Continue entry offer');
});

await check('Continue entry adds to the same entry', async () => {
  const count = (await entryTexts()).length;
  await page.click('#dictate-btn');
  await page.waitForFunction(() => window.__speech.active);
  await page.evaluate(() => window.__speech.say('towards cape banks'));
  await stopRec();
  const texts = await entryTexts();
  assert(texts.length === count, `a new entry was created (${count} → ${texts.length})`);
  assert(texts.includes('Kayaker heading south towards Cape Banks.'), `got ${JSON.stringify(texts)}`);
  assert((await page.textContent('#dictate-btn')).includes('Log entry'), 'button did not return to Log entry');
});

await check('keeps transcript when the mic is blocked mid-recording', async () => {
  await startRec();
  await page.evaluate(() => { window.__speech.say('patient conscious and breathing'); window.__speech.error('not-allowed'); });
  await page.waitForFunction(() => !document.getElementById('dictate-btn').classList.contains('listening'));
  const texts = await entryTexts();
  assert(texts.includes('Patient conscious and breathing.'), 'transcript discarded on fatal error');
});

await check('entries persist across reload', async () => {
  const count = (await entryTexts()).length;
  await page.reload();
  assert((await entryTexts()).length === count, 'entries lost on reload');
  assert(await page.isVisible('#dictate-btn'), 'reload returned to start screen mid-shift');
});

await check('a recording interrupted by the app closing is recovered', async () => {
  const count = (await entryTexts()).length;
  await page.evaluate(() => localStorage.setItem('surfPatrolDraft',
    JSON.stringify({ startedAt: new Date().toISOString(), text: 'surfer with board leg rope tangled' })));
  await page.reload();
  const texts = await entryTexts();
  assert(texts.length === count + 1 && texts.some(t => t.includes('[recovered]')), `got ${JSON.stringify(texts.at(-1))}`);
});

await check('tap an entry to edit it', async () => {
  await page.click('.log-entry >> nth=0');
  assert(await page.isVisible('#edit-dialog'), 'edit dialog not shown');
  await page.fill('#edit-text', 'Two swimmers near Bare Island at 14:30 hrs, both assisted ashore.');
  await page.click('#edit-save');
  await page.waitForFunction(() => document.querySelector('.log-entry .text').textContent.includes('both assisted ashore'), null, { timeout: 3000 });
  assert(!(await page.isVisible('#edit-dialog')), 'dialog still open');
});

// ── Crew changes ───────────────────────────────────────────────────
await check('logging off and adding crew records a crew change', async () => {
  await page.click('#shift-summary');
  assert(await page.inputValue('#crew-skipper') === 'Matt Pacey', 'crew not prefilled');
  const rows = page.locator('.crew-row:has(.crew-extra)');
  const n = await rows.count();
  for (let i = 0; i < n; i++) {
    if (await rows.nth(i).locator('.crew-extra').inputValue() === 'Nick Tyler') { await rows.nth(i).locator('.row-remove').click(); break; }
  }
  await page.locator('.crew-extra').evaluateAll(els => els.find(e => !e.value).setAttribute('data-free', ''));
  await page.fill('[data-free]', 'Doug Lucas');
  await page.click('#start-btn');
  const texts = await entryTexts();
  assert(texts.includes('Crew change — Off: Nick Tyler (C). On: Doug Lucas (C).'), `got ${JSON.stringify(texts.at(-1))}`);
  const summary = await page.textContent('#shift-summary');
  assert(summary.includes('Doug Lucas') && !summary.includes('Nick Tyler'), `summary "${summary}"`);
});

await check('swipe deletes an entry', async () => {
  const count = (await entryTexts()).length;
  const card = await page.$('.log-entry');
  const box = await card.boundingBox();
  const y = box.y + box.height / 2;
  await card.dispatchEvent('touchstart', { touches: [{ identifier: 0, clientX: box.x + 20, clientY: y }] });
  await card.dispatchEvent('touchmove', { touches: [{ identifier: 0, clientX: box.x + 160, clientY: y }] });
  await card.dispatchEvent('touchend', { touches: [] });
  await page.waitForSelector('#confirm-dialog[open]');
  assert((await page.textContent('#confirm-text')).startsWith('Delete this entry?'), 'in-app confirm not shown');
  await page.click('#confirm-ok');
  await page.waitForTimeout(400);
  assert((await entryTexts()).length === count - 1, 'entry not deleted');
});

await check('end of shift report has duty, crew, logged-off crew and positions', async () => {
  await page.click('#finish-btn');
  assert(await page.isVisible('#finish-dialog'), 'finish sheet not shown');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#finish-send')]);
  const body = await readFile(await download.path(), 'utf8');
  assert(body.includes('Duty     : Patrol'), 'report missing duty');
  assert(body.includes('S  Matt Pacey') && body.includes('D  Marie Bowen') && body.includes('C  Doug Lucas'), 'report missing crew');
  assert(/Logged off:\n\s+C  Nick Tyler \(off \d\d:\d\d\)/.test(body), 'report missing logged-off crew');
  assert(/Location: \d\.\d NM off Boora Point/.test(body) && /GPS positions\n\[\d{3}\] \d\d:\d\d  33°58\.\d{3}′S/.test(body), 'report missing positions');
  // Sending finishes the patrol; the checks after this need one running
  await page.waitForSelector('#start-screen:not([hidden])');
  await page.click('#start-btn');
});

// ── Quick buttons, taskings, finishing (their own patrol) ──────────
const quickCtx = async (seed = {}, opts = {}) => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, acceptDownloads: true, locale: 'en-AU', timezoneId: 'Australia/Sydney',
    permissions: ['geolocation'], geolocation: { latitude: -33.9685, longitude: 151.2700, accuracy: 8 }, ...opts });
  c.setDefaultTimeout(8000);
  await c.addInitScript(fakeSpeech);
  await c.addInitScript(s => { if (!sessionStorage.seeded) { sessionStorage.seeded = 1; Object.entries(s).forEach(([k, v]) => localStorage.setItem(k, JSON.stringify(v))); } }, seed);
  await c.route(/open-meteo|githubusercontent|windy/, r => r.abort());
  const p = await c.newPage();
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(url);
  return p;
};
const onPatrol = { surfPatrolShift: { duty: 'Patrol', dutyOther: '', date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Australia/Sydney' }), skipper: 'Ann', driver: 'Bo', crew: ['Cy'], loggedOff: [], startedAt: new Date(Date.now() - 3600000).toISOString() } };
const texts = p => p.$$eval('.log-entry .text', els => els.map(e => e.textContent));
const shownQuick = p => p.$$eval('#quick-row button:not([hidden])', els => els.map(e => e.textContent.replace('🚨', '').trim()));

// Separate browser contexts, so they run side by side
await Promise.all([
check('tasking: tap, speak, arrived, log entry, released, every entry tagged with the job', async () => {
  const p = await quickCtx(onPatrol);
  assert((await shownQuick(p)).join() === 'Departed,Arrived,Tasking', `idle buttons ${await shownQuick(p)}`);
  await p.click('[data-quick="departed"]');
  assert((await texts(p)).join() === 'Departed.', 'departed not logged');
  await p.click('#undo-btn');
  assert((await texts(p)).length === 0, 'undo did not remove it');
  await p.click('[data-quick="tasking"]');
  assert((await texts(p)).join() === '🚨 Tasking 1 received.', 'tasking not saved before speaking');
  await p.waitForFunction(() => window.__speech.active);
  assert(!(await p.isVisible('#quick-row')), 'quick buttons should step aside while recording');
  await p.evaluate(() => window.__speech.say('IRB from Maroubra reports jet ski broken down off boora point'));
  await p.click('#dictate-btn');
  await p.waitForFunction(() => !window.__speech.active);
  assert((await texts(p)).join('|') === '🚨 Tasking 1: IRB from Maroubra reports jet ski broken down off Boora Point.', JSON.stringify(await texts(p)));
  assert((await shownQuick(p)).join() === 'Departed,Arrived,Released', `tasked buttons ${await shownQuick(p)}`);
  assert((await p.textContent('#task-line')).includes('Boora Point'), await p.textContent('#task-line'));
  await p.waitForSelector('.log-entry .pos');
  await p.reload();
  assert((await shownQuick(p)).join() === 'Departed,Arrived,Released', 'tasking lost on reload');
  assert(await p.isVisible('#task-route'), 'no Route button for a place on the route list');
  await p.click('#task-route');
  await p.waitForFunction(() => /NM/.test(document.getElementById('route-result').textContent), null, { timeout: 15000 });
  assert(/Boora/.test(await p.textContent('#route-to-btn')), 'route not set to the heard place: ' + await p.textContent('#route-to-btn'));
  await p.click('[data-tab="log"]');
  await p.click('[data-quick="arrived"]');
  assert(!(await p.isVisible('#task-route')), 'Route still showing after Arrived');
  await p.waitForSelector('.log-entry:last-child .pos');
  await p.waitForFunction(() => document.querySelector('.log-entry:last-child').getBoundingClientRect().bottom <= document.querySelector('footer').getBoundingClientRect().top + 1, null, { timeout: 3000 }).catch(() => { throw new Error('new entry hidden behind the buttons'); });
  assert((await texts(p)).at(-1) === 'Tasking 1 Arrived.', 'arrived not tagged with the job: ' + (await texts(p)).at(-1));
  await p.click('#dictate-btn');
  await p.waitForFunction(() => window.__speech.active);
  await p.evaluate(() => window.__speech.say('two people on board both fine'));
  await p.click('#dictate-btn');
  await p.waitForFunction(() => !window.__speech.active);
  await p.click('[data-quick="released"]');
  assert((await shownQuick(p)).join() === 'Departed,Arrived,Tasking', 'buttons did not go back after release');
  assert(/^Tasking 1 Released after \d+ min\.$/.test((await texts(p)).at(-1)), (await texts(p)).at(-1));
  await p.click('[data-quick="arrived"]');
  const bars = await p.$$eval('.log-entry', els => els.map(e => e.classList.contains('in-task')));
  assert(bars.join() === 'true,true,true,true,false', `highlight ${bars}`);
  // Second job gets its own number
  await p.click('[data-quick="tasking"]');
  await p.waitForFunction(() => window.__speech.active);
  await p.click('#dictate-btn');
  await p.waitForFunction(() => !window.__speech.active);
  assert((await texts(p)).at(-1) === '🚨 Tasking 2 received.', 'second tasking number');
  await p.evaluate(() => removeEntry(logs.at(-1)));
  // Sign off: report lists the tasking, patrol is kept, a new one starts clean
  await p.click('#finish-btn');
  const [d] = await Promise.all([p.waitForEvent('download'), p.click('#finish-send')]);
  const body = await readFile(await d.path(), 'utf8');
  assert(/Taskings: 1\n  1\. IRB from Maroubra.*\n     Tasked \d\d:\d\d · Arrived \d\d:\d\d · Released \d\d:\d\d/.test(body), 'report has no tasking summary');
  assert((body.match(/\[TASKING 1\]/g) || []).length === 4, 'tasking entries not marked in the report');
  await p.waitForSelector('#start-screen:not([hidden])');
  assert((await p.textContent('#last-patrols')).includes('Send again'), 'last patrol not offered');
  assert(await p.evaluate(() => JSON.parse(localStorage.surfPatrolHistory)[0].logs.length) === 5, 'patrol not kept');
  await p.click('#start-btn');
  assert(await p.isVisible('#empty-msg'), 'new patrol did not start clean');
  await p.context().close();
}),

check('tasking with nothing heard is still saved, and the microphone retries it', async () => {
  const p = await quickCtx(onPatrol);
  await p.click('[data-quick="tasking"]');
  await p.waitForFunction(() => window.__speech.active);
  await p.evaluate(() => window.__speech.error('network'));
  await p.waitForFunction(() => /no words were heard/.test(document.getElementById('status-msg').textContent));
  assert((await texts(p)).length === 1, 'tasking lost');
  await p.click('[data-tab="tools"]');
  await p.click('#dictate-btn');
  assert(await p.isVisible('#live-box'), 'microphone on another tab did not open the log');
  await p.waitForFunction(() => window.__speech.active);
  await p.evaluate(() => window.__speech.say('swimmer missing at coogee'));
  await p.click('#dictate-btn');
  await p.waitForFunction(() => !window.__speech.active);
  assert((await texts(p)).join() === '🚨 Tasking 1: swimmer missing at Coogee.', JSON.stringify(await texts(p)));
  await p.context().close();
}),

check('finish: cancelled share keeps the patrol open; only the last 5 are kept', async () => {
  const old = Array.from({ length: 5 }, (_, i) => ({ shift: { ...onPatrol.surfPatrolShift, date: `2026-12-0${5 - i}` }, logs: [], finishedAt: `2026-12-0${5 - i}T05:00:00Z`, sent: true }));
  const p = await quickCtx({ ...onPatrol, surfPatrolHistory: old });
  await p.click('[data-quick="departed"]');
  await p.evaluate(() => { navigator.share = () => Promise.reject(new DOMException('x', 'AbortError')); });
  await p.click('#finish-btn');
  await p.click('#finish-send');
  await p.waitForFunction(() => /cancelled/.test(document.getElementById('finish-msg').textContent));
  assert(await p.isVisible('#finish-dialog') && (await texts(p)).length === 1, 'patrol closed though nothing was sent');
  await p.click('#finish-later');
  assert((await p.textContent('.last-row')).includes('report not sent'), 'unsent report not flagged');
  assert(await p.evaluate(() => JSON.parse(localStorage.surfPatrolHistory).map(h => h.finishedAt.slice(0, 10)).pop()) === '2026-12-02', 'oldest of 6 should drop off');
  await p.context().close();
}),

check('crew chips fill skipper, driver, then crew, and tap off again', async () => {
  const p = await quickCtx({ surfPatrolCrewNames: ['Ann', 'Bo', 'Cy', 'Di', 'Ed'], surfPatrolShift: { ...onPatrol.surfPatrolShift, skipper: '', driver: '', crew: [] } });
  await p.click('#shift-summary');
  for (const n of ['Bo', 'Ann', 'Cy', 'Di', 'Ed']) await p.click(`.chip:has-text("${n}")`);
  assert(await p.inputValue('#crew-skipper') === 'Bo' && await p.inputValue('#crew-driver') === 'Ann' && (await p.$$eval('.crew-extra', els => els.map(e => e.value).filter(Boolean))).join() === 'Cy,Di,Ed', 'chips filled the wrong spots');
  await p.click('.chip:has-text("Cy")');
  assert((await p.$$eval('.crew-extra', els => els.map(e => e.value).filter(Boolean))).join() === 'Di,Ed', 'tap off failed');
  await p.context().close();
}),

check('bottom bar: mic is centred, big, and clear of the buttons above', async () => {
  for (const width of [320, 390, 820]) {
    const p = await quickCtx(onPatrol, { viewport: { width, height: 844 } });
    const m = await p.locator('#mic-disc').boundingBox(), q = await p.locator('#quick-row').boundingBox();
    assert(Math.abs(m.x + m.width / 2 - width / 2) < 1.5 && m.width >= 88, `mic at ${width}: ${JSON.stringify(m)}`);
    assert(m.y - (q.y + q.height) >= 8, `mic only ${m.y - q.y - q.height}px below the buttons at ${width}`);
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sideways overflow at ${width}`);
    const cut = await p.$$eval('#quick-row button:not([hidden]), #tabs button', els => els.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent));
    assert(!cut.length, `text cut at ${width}: ${cut}`);
    await p.context().close();
  }
})
]);

// ── Tabs ───────────────────────────────────────────────────────────
await check('warnings show as a badge and a banner on the log', async () => {
  await page.click('[data-tab="log"]');
  await page.waitForSelector('#warning-banner:not([hidden])', { timeout: 5000 });
  assert((await page.textContent('#warning-banner summary')).trim() === '⚠️ Strong Wind Warning, Sat +1 more', 'banner text');
  assert(!(await page.$eval('#warning-banner', d => d.open)) && (await page.locator('#warning-banner').boundingBox()).height <= 52, 'log warning should start folded to one line');
  await page.click('#warning-banner summary');
  assert(await page.locator('#warning-banner .warning-item:visible').count() === 2 && await page.isVisible('#panel-log'), 'log warning did not unfold in place');
  await page.click('#warning-banner summary');
  assert(!(await page.$eval('#start-warning', d => d.open)), 'start screen warning should start folded');
  assert((await page.textContent('#warn-badge')).includes('2'), 'badge count');
});

await check('weather tab: warnings, now tiles, tide, sun and first/last light', async () => {
  await page.click('[data-tab="weather"]');
  await page.waitForSelector('#sea-tiles .tile', { timeout: 5000 });
  assert(await page.locator('#warnings-body .warning-item').count() === 2, 'warnings not listed');
  assert(!(await page.$eval('#warnings-card', d => d.open)), 'warnings should start collapsed');
  assert((await page.textContent('#warnings-summary')).trim() === '⚠️ Strong Wind Warning, Sat +1 more', 'warning summary line: ' + await page.textContent('#warnings-summary'));
  assert((await page.locator('#warnings-card').boundingBox()).height <= 52, 'warnings line should stay on one line');
  await page.click('#warnings-summary');
  assert(await page.isVisible('#warnings-body .warning-item'), 'warnings did not expand');
  assert(!(await page.textContent('#warnings-body')).includes('Illawarra'), 'Illawarra warning should be filtered out');
  assert(await page.locator('#warn-details-card').count() === 0, 'warning details section should be gone');
  assert(await page.$eval('.warning-item', el => el.tagName) === 'DIV', 'warnings should not be clickable');
  const now = await page.textContent('#wx-now');
  assert(!now.includes('Waves'), 'Waves tile should be gone');
  assert(!/Swell|Tide|gusts/.test(now), 'wind, swell and tide belong in the boating forecast only');
  const seaNow = await page.textContent('#sea-tiles');
  for (const want of ['15 kn NNE', '1.2 m S']) assert(seaNow.includes(want), `missing "${want}" in "${seaNow}"`);
  for (const want of ['20.5 °C', 'Sunrise / Sunset', 'First / Last Light']) {
    assert(now.includes(want), `missing "${want}" in "${now}"`);
  }
  assert(/First \/ Last Light\s*0[45]:\d\d · (19|20):\d\d/.test(now), 'first/last light times');
  assert(/(Rising|Falling|Near high|Near low)/.test(seaNow), 'tide direction missing');
  // Tide: next turns in time order, each "High/Low hh:mm (x.x m)" on its own line
  const tideLines = await page.$$eval('#sea-tiles .tile:nth-child(4) .tile-line', els => els.map(e => [e.textContent, e.getBoundingClientRect().height]));
  assert(tideLines.length >= 1 && tideLines.every(([t]) => /^(High|Low) \d\d:\d\d \(\d\.\d m\)$/.test(t)), `tide lines ${JSON.stringify(tideLines)}`);
  assert(tideLines.every(([, h]) => h < 20), 'a tide line wrapped');
  const tideTimes = tideLines.map(([t]) => t.match(/\d\d:\d\d/)[0]);
  const expected = await page.evaluate(() => {
    const now = Date.now(), next = Tide.turns(now, now + 30 * 3600000).filter(e => e.at > now);
    const hi = next.find(e => e.type === 'high'), lo = next.find(e => e.type === 'low');
    return [hi, lo].filter(Boolean).sort((a, b) => a.at - b.at)
      .map(e => e.at.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Australia/Sydney' }));
  });
  assert(JSON.stringify(tideTimes) === JSON.stringify(expected), `tide order ${tideTimes} expected ${expected}`);
  assert(await page.locator('#bom-card').count() === 0 && !(await page.textContent('#panel-weather')).includes('Illawarra'), 'BOM forecast once, Sydney Coast only');
});

await check('weather tab shows a loading screen until the data is in', async () => {
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-AU', timezoneId: 'Australia/Sydney' });
  await ctx2.addInitScript(fakeSpeech);
  let release;
  const gate = new Promise(r => { release = r; });
  await ctx2.route('**/api.open-meteo.com/**', async r => { await gate; r.fulfill({ json: forecastFixture }); });
  await ctx2.route('**/marine-api.open-meteo.com/**', async r => { await gate; r.fulfill({ json: marineFixture }); });
  await ctx2.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: feedFixture }));
  const p2 = await ctx2.newPage();
  await p2.goto(url);
  await p2.evaluate(() => localStorage.setItem('surfPatrolShift', JSON.stringify({ duty: 'Patrol', dutyOther: '', date: '2026-10-31', skipper: 'A', driver: 'B', crew: [], loggedOff: [] })));
  await p2.reload();
  await p2.click('[data-tab="weather"]');
  assert(await p2.isVisible('#wx-loading .boat-spinner'), 'spinner not shown while loading');
  assert(!(await p2.isVisible('#warnings-card')), 'content shown before data loaded');
  release();
  await p2.waitForSelector('#sea-tiles .tile', { timeout: 5000 });
  assert(!(await p2.isVisible('#wx-loading')), 'spinner still shown after loading');
  await ctx2.close();
});

await check('weather: a forecast request that hangs is retried, so the forecast still loads in seconds', async () => {
  const ctx4 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-AU', timezoneId: 'Australia/Sydney' });
  await ctx4.addInitScript(fakeSpeech);
  await ctx4.addInitScript(() => localStorage.setItem('surfPatrolShift', JSON.stringify({ duty: 'Patrol', dutyOther: '', date: '2026-10-31', skipper: 'A', driver: 'B', crew: [], loggedOff: [] })));
  // Like Open-Meteo in Nov 2026: the first request to each server never answers
  const seen = { f: 0, m: 0 };
  await ctx4.route('**/api.open-meteo.com/**', r => { if (seen.f++ === 0) return; r.fulfill({ json: forecastFixture }); });
  await ctx4.route('**/marine-api.open-meteo.com/**', r => { if (seen.m++ === 0) return; r.fulfill({ json: marineFixture }); });
  await ctx4.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: feedFixture }));
  const p4 = await ctx4.newPage();
  const t = Date.now();
  await p4.goto(url);
  await p4.click('[data-tab="weather"]');
  await p4.waitForSelector('#wx-now .tile', { timeout: 8000 });
  assert(Date.now() - t < 8000, `forecast took ${Date.now() - t} ms`);
  assert(seen.f >= 2 && seen.m >= 2, `requests: forecast ${seen.f}, marine ${seen.m}`);
  await ctx4.close();
});

await check('weather: when the forecast service never answers, it says so (not "no signal") and retries', async () => {
  const ctx5 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-AU', timezoneId: 'Australia/Sydney' });
  await ctx5.addInitScript(fakeSpeech);
  await ctx5.addInitScript(() => localStorage.setItem('surfPatrolShift', JSON.stringify({ duty: 'Patrol', dutyOther: '', date: '2026-10-31', skipper: 'A', driver: 'B', crew: [], loggedOff: [] })));
  let up = false;
  await ctx5.route('**/api.open-meteo.com/**', r => up ? r.fulfill({ json: forecastFixture }) : r.abort('connectionreset'));
  await ctx5.route('**/marine-api.open-meteo.com/**', r => r.fulfill({ json: marineFixture }));
  await ctx5.route(/windy\.com/, r => r.abort());   // the map loading shifts the page under the tap
  await ctx5.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: feedFixture }));
  const p5 = await ctx5.newPage();
  await p5.goto(url);
  await p5.click('[data-tab="weather"]');
  await p5.waitForSelector('#sea-empty .wx-retry', { timeout: 15000 });
  const msg = await p5.textContent('#sea-empty');
  assert(await p5.isVisible('#sea-bom-box summary') && (await p5.textContent('#sea-bom')).trim(), 'BOM text gone when the sea forecast is missing');
  assert(!/Loading/.test(msg), 'boating forecast stuck on loading');
  assert(!/no signal/i.test(msg) && /didn't answer/.test(msg), `message: "${msg}"`);
  // Service back: Try again now loads it
  assert(await p5.isVisible('#sea-empty .wx-retry'), 'Try again now not visible');
  up = true;
  // Tapped in the page: the app also retries by itself, and can load the
  // forecast and hide the button while Playwright is still lining up a tap
  await p5.evaluate(() => document.querySelector('#sea-empty .wx-retry')?.click());
  await p5.waitForSelector('#wx-now .tile', { timeout: 8000 });
  await ctx5.close();
});

await check('weather: forecast comes from weather.json, with no call to Open-Meteo, when its copy is fresh', async () => {
  const ctx6 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-AU', timezoneId: 'Australia/Sydney' });
  await ctx6.addInitScript(fakeSpeech);
  await ctx6.addInitScript(() => localStorage.setItem('surfPatrolShift', JSON.stringify({ duty: 'Patrol', dutyOther: '', date: '2026-10-31', skipper: 'A', driver: 'B', crew: [], loggedOff: [] })));
  let direct = 0;
  await ctx6.route('**/api.open-meteo.com/**', r => { direct++; r.abort('connectionreset'); });
  await ctx6.route('**/marine-api.open-meteo.com/**', r => { direct++; r.abort('connectionreset'); });
  const at = new Date(Date.now() - 20 * 60000).toISOString();
  await ctx6.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: { ...feedFixture, model: { at, wx: forecastFixture, sea: marineFixture } } }));
  const p6 = await ctx6.newPage();
  await p6.goto(url);
  await p6.click('[data-tab="weather"]');
  await p6.waitForSelector('#wx-now .tile', { timeout: 6000 });
  assert(direct === 0, `app called Open-Meteo ${direct} times`);
  assert(/20 min ago/.test(await p6.textContent('#wx-updated')), `age label: ${await p6.textContent('#wx-updated')}`);
  await ctx6.close();
});

await check('weather: the forecast point is out at sea, and both requests ask for a sea cell', async () => {
  const d = await page.evaluate(() => window.boundary.distanceToLand(APP_CONFIG.forecastPoint.lat, APP_CONFIG.forecastPoint.lon));
  const metres = typeof d === 'number' ? d : d.metres ?? d.d ?? d.dist;
  assert(metres > 2500 && metres < 4500, `forecast point is ${JSON.stringify(d)} from land`);
  for (const f of ['weather.js', 'data-scripts/fetch_weather.mjs']) {
    assert(/cell_selection=sea/.test(await readFile(join(ROOT, f), 'utf8')), `${f} may use a land cell`);
  }
});

await check('weather: measured readings show their age, grey out, drop off, and flag worse than forecast', async () => {
  const ago = m => new Date(Date.now() - m * 60000).toISOString();
  const show = async (measured, updated = ago(5), warnings = [], calm = null) => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-AU', timezoneId: 'Australia/Sydney' });
    await c.addInitScript(fakeSpeech);
    await c.addInitScript(() => localStorage.setItem('surfPatrolShift', JSON.stringify({ duty: 'Patrol', dutyOther: '', date: '2026-10-31', skipper: 'A', driver: 'B', crew: [], loggedOff: [] })));
    const wx = calm == null ? forecastFixture : { ...forecastFixture, hourly: { ...forecastFixture.hourly, wind_speed_10m: forecastFixture.hourly.time.map(() => calm) } };
    await c.route('**/api.open-meteo.com/**', r => r.fulfill({ json: wx }));
    await c.route('**/marine-api.open-meteo.com/**', r => r.fulfill({ json: marineFixture }));
    await c.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: { ...feedFixture, updated, warnings, measured } }));
    const p = await c.newPage();
    await p.goto(url);
    await p.click('[data-tab="weather"]');
    await p.waitForSelector('#wx-now .tile');
    const shut = await p.evaluate(() => { const d = document.getElementById('measured-card'); return { line: d.innerText, open: document.getElementById('measured-notes').open, hidden: d.hidden }; });
    assert(shut.hidden || !shut.open && !/Real readings/.test(shut.line), 'measured should start closed');
    await p.evaluate(() => { document.getElementById('measured-notes').open = true; });
    const out = await p.evaluate(() => ({ hidden: document.getElementById('measured-card').hidden, text: document.getElementById('measured-card').innerText + '\n' + document.getElementById('sea-over').textContent,
      old: document.querySelectorAll('#measured-card .is-old').length, tiles: document.querySelectorAll('#measured-card .reading .measured-when:last-child').length,
      summary: document.getElementById('warnings-summary').textContent, warn: document.getElementById('warnings-body').textContent }));
    await c.close();
    return out;
  };
  const w = (name, m, kn) => ({ name, at: ago(m), kn, gust: kn + 8, dir: 'S' });
  const b = (name, m, hs, offshore) => ({ name, at: ago(m), hs, offshore, period: 8, dir: 180 });
  const [light, strong, fresh, old, swap, gone, none] = await Promise.all([
    show({ wind: [w('Kurnell', 20, 17)], buoys: [] }, ago(5), [], 5),
    show({ wind: [w('Kurnell', 20, 18)], buoys: [] }, ago(5), [], 5),
    show({ wind: [w('Little Bay', 20, 16), w('Kurnell', 20, 40)], buoys: [b('Offshore Sydney buoy', 50, 2.6, true), b('Collaroy buoy', 30, 9, false)] }),
    show({ wind: [w('Kurnell', 100, 40)], buoys: [b('Offshore Sydney buoy', 200, 5, true)] }, ago(100)),
    show({ wind: [w('Little Bay', 100, 12), w('Kurnell', 20, 14)], buoys: [b('Offshore Sydney buoy', 200, 5, true), b('Collaroy buoy', 30, 1, false)] }),
    show({ wind: [w('Kurnell', 200, 40)], buoys: [b('Offshore Sydney buoy', 400, 5, true)] }, ago(300)),
    show(undefined)]);
  assert(!/\bNM\b/.test(await page.$eval('#measured-card', e => e.textContent)), 'readings give a distance');
  assert(fresh.tiles === 2 && !fresh.old && /Little Bay/.test(fresh.text) && /Waves\s+2\.6 m S\s+8 s apart\s+Offshore Sydney buoy/.test(fresh.text) && /16 kn S/.test(fresh.text) && /20 min ago/.test(fresh.text), JSON.stringify(fresh));
  assert(/Worse than forecast: Kurnell's last reading was 40 kn.*offshore Sydney buoy's last reading was 2\.6 m/.test(fresh.text) && !/9\.0 m waves/.test(fresh.text), fresh.text);
  assert(!/Worse/.test(light.text) && /Worse than forecast: Kurnell's last reading was 18 kn, forecast 5 kn/.test(strong.text), `18 kn minimum: ${light.text} | ${strong.text}`);
  assert(old.tiles === 2 && old.old === 2 && !/Worse/.test(old.text), JSON.stringify(old));
  assert(swap.tiles === 2 && swap.old === 1 && /Kurnell/.test(swap.text) && /5\.0 m S/.test(swap.text) && !/Collaroy|1\.0 m/.test(swap.text), JSON.stringify(swap));
  assert(gone.tiles === 0 && /Wind\s+No recent reading\s+Waves\s+No recent reading/.test(gone.text), JSON.stringify(gone));
  const order = await page.evaluate(() => ['warnings-card', 'sea-card', 'measured-card', 'wx-now', 'wx-strip', 'map-wrap'].map(id => document.getElementById(id)).every((e, i, a) => !i || a[i - 1].compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING));
  assert(order, 'weather cards out of order');
  assert(none.hidden, 'card shown with no measurements in the feed');
  assert(/No current warnings/.test(fresh.summary) && /when checked 5 h ago/.test(gone.summary) && /Check BOM/.test(gone.warn) && !/✓/.test(gone.warn), `${fresh.summary} | ${gone.summary} | ${gone.warn}`);
});

await check('weather: update time and Refresh say what really happened', async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-AU', timezoneId: 'Australia/Sydney' });
  await c.addInitScript(() => localStorage.setItem('surfPatrolShift', JSON.stringify({ duty: 'Patrol', dutyOther: '', date: '2026-10-31', skipper: '', driver: '', crew: [], loggedOff: [] })));
  let mins = 40, down = false;
  const t0 = Date.now(), iso = m => new Date(t0 - m * 60000).toISOString();
  await c.route('**/*windy.com/**', r => r.abort());
  await c.route('https://raw.githubusercontent.com/**/weather.json*', r => down ? r.abort() : r.fulfill({ json: { ...feedFixture, updated: iso(mins), measured: { wind: [], buoys: [] }, model: { at: iso(mins), wx: forecastFixture, sea: marineFixture } } }));
  const p = await c.newPage();
  await p.goto(url);
  await p.click('[data-tab="weather"]');
  await p.waitForFunction(() => /40 min ago/.test(document.getElementById('wx-updated').textContent));
  const press = async want => {
    await p.click('#wx-refresh');
    await p.waitForFunction(w => document.getElementById('wx-refresh-msg').textContent.includes(w), want, { timeout: 15000 });
    return p.textContent('#wx-updated');
  };
  assert(/updated 40 min ago$/.test(await press('Nothing newer yet')), 'same data should keep its age');
  mins = 5;
  assert(/5 min ago/.test(await press('New data loaded')), 'new data not shown');
  down = true;
  assert(/5 min ago/.test(await press("Couldn't get new data")), 'a failed refresh must not look fresh');
  assert((await p.locator('#wx-refresh').boundingBox()).height >= 48, 'Refresh too small');
  assert((await p.locator('#warnings-card').boundingBox()).height >= 48, 'warnings bar squashed');
  await c.close();
});

await check('weather: waves show the highest of three forecasts, or the main one alone', async () => {
  const r = await page.evaluate(() => {
    const sea = { hourly: { time: ['a', 'b', 'c'], wave_height: [2, 3, 1], wave_direction: [10, 10, 10], wave_period: [5, 5, 5] } };
    const extra = { hourly: { time: ['b', 'a'], wave_height_ncep_gfswave025: [2.5, 2.4], wave_direction_ncep_gfswave025: [20, 20], wave_period_ncep_gfswave025: [8, 8],
      wave_height_gwam: [null, 2.2], wave_direction_gwam: [30, 30], wave_period_gwam: [9, 9] } };
    return { all: Waves.highest(sea, extra).hourly, alone: Waves.highest(sea, null) === sea, untouched: sea.hourly.wave_height.join() };
  });
  assert(r.all.wave_height.join() === '2.4,3,1' && r.all.wave_period.join() === '8,5,5' && r.all.wave_direction.join() === '20,10,10', JSON.stringify(r.all));
  assert(r.alone && r.untouched === '2,3,1', 'main forecast changed or not returned alone');
});

await check('weather: a weather.json without wave heights falls back to asking directly', async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-AU', timezoneId: 'Australia/Sydney' });
  await c.addInitScript(fakeSpeech);
  await c.addInitScript(() => localStorage.setItem('surfPatrolShift', JSON.stringify({ duty: 'Patrol', dutyOther: '', date: '2026-10-31', skipper: 'A', driver: 'B', crew: [], loggedOff: [] })));
  await c.route('**/api.open-meteo.com/**', r => r.fulfill({ json: forecastFixture }));
  await c.route('**/marine-api.open-meteo.com/**', r => r.fulfill({ json: marineFixture }));
  await c.route(/windy\.com/, r => r.abort());
  const { wave_height, ...noWaves } = marineFixture.hourly;
  await c.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: { ...feedFixture, model: { at: new Date().toISOString(), wx: forecastFixture, sea: { hourly: noWaves } } } }));
  const p = await c.newPage();
  await p.goto(url);
  await p.click('[data-tab="weather"]');
  await p.waitForSelector('#sea-body:not([hidden])', { timeout: 6000 });
  await c.close();
});

await check('wind map loads when the app opens on the Weather tab', async () => {
  const ctx3 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'en-AU', timezoneId: 'Australia/Sydney' });
  await ctx3.route('**/api.open-meteo.com/**', r => r.fulfill({ json: forecastFixture }));
  await ctx3.route('**/marine-api.open-meteo.com/**', r => r.fulfill({ json: marineFixture }));
  await ctx3.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: feedFixture }));
  await ctx3.route('**/embed.windy.com/**', r => r.fulfill({ body: '<html><body>map</body></html>', contentType: 'text/html' }));
  await ctx3.addInitScript(() => {
    localStorage.setItem('surfPatrolTab', 'weather');
    localStorage.setItem('surfPatrolShift', JSON.stringify({ duty: 'Patrol', dutyOther: '', date: '2026-10-31', skipper: 'A', driver: 'B', crew: [], loggedOff: [] }));
  });
  const p3 = await ctx3.newPage();
  await p3.goto(url);
  await p3.waitForSelector('#sea-tiles .tile', { timeout: 5000 });
  await p3.evaluate(() => document.getElementById('map-wrap').scrollIntoView({ block: 'center' }));
  await p3.waitForSelector('#map-wrap iframe[src*="overlay=wind"]', { timeout: 5000 });
  await ctx3.close();
});

await check('tide prediction: Saturday 31 Oct high at about 12:56 at Fort Denison', async () => {
  const turns = await page.evaluate(() => {
    const from = Date.parse('2026-10-31T09:00:00+11:00');
    return Tide.turns(from, from + 8 * 3600000).map(e => ({ type: e.type, at: e.at.toISOString() }));
  });
  const high = turns.find(t => t.type === 'high');
  const mins = (Date.parse(high.at) - Date.parse('2026-10-31T12:56:00+11:00')) / 60000;
  assert(Math.abs(mins) <= 5, `high predicted at ${high.at}`);
});

await check('coastal boating forecast: days, time slider, wave height and BOM for the day', async () => {
  const days = await page.locator('.sea-day').count();
  assert(days >= 2, `${days} days`);
  const text = await page.textContent('#sea-text');
  assert(/around 1\.6 m/.test(text) && /up to 3\.2 m/.test(text), `text "${text}"`);
  assert((await page.textContent('#sea-state')) === 'Moderate seas', 'sea state word');
  assert(/Risky/.test(await page.textContent('#sea-rating')) && /strong wind warning for this day/.test(await page.textContent('#sea-why')), 'a BOM wind warning day should not be green');
  assert(await page.locator('.s-capsized').count() === 0, 'boat flipped when not dangerous');
  assert(/Sydney Coast, [\s\S]*Winds: [\s\S]*Seas: [\s\S]*Weather: [\s\S]*Issued /.test(await page.textContent('#sea-bom')) && (await page.isVisible('#sea-warning') || /Strong Wind Warning/i.test(await page.textContent('#warnings-summary'))), 'BOM for today missing');
  assert(!(await page.isVisible('#sea-warning')) || !(await page.textContent('#sea-warning')).includes((await page.textContent('#warnings-body strong')).replace('⚠️ ', '')), 'same warning shown twice');
  await page.click('#sea-bom-box summary');
  assert(await page.isVisible('#sea-bom'), 'BOM forecast does not open');
  assert(await page.locator('#sea-bar i').count() === +(await page.getAttribute('#sea-range', 'max')) + 1, 'one bar segment per hour');
  assert(/UV11Extreme/.test(await page.textContent('#sea-tiles')), 'UV tile');
  assert((await page.textContent('#panel-info')).includes('7.6 m Noosa Cat'), 'boat length should match the Info tab');
  await page.click('.sea-day:nth-child(2)');
  assert(/only goes to \S+ \d+ \w+\./.test(await page.textContent('#sea-bom')), `day past the end of the BOM forecast not explained: ${await page.textContent('#sea-bom')}`);
  assert(/08:00$/.test(await page.textContent('#sea-hour')), 'next day does not open at 08:00');
  assert(/Manageable/.test(await page.textContent('#sea-rating')), 'no warning tomorrow: 1.6 m is green');
  assert(!(await page.isVisible('#sea-warning')), "today's warning shown on tomorrow");
  await page.click('#sea-next');
  assert(/09:00$/.test(await page.textContent('#sea-hour')), 'later button');
  await page.locator('#sea-range').fill('0');
  assert(/00:00$/.test(await page.textContent('#sea-hour')), 'slider');
  assert((await page.locator('#sea-hours').innerText()).replace(/\s+/g, ' ').trim() === '00 03 06 09 12 15 18 21', 'hour labels every 3 hours');
  const dot = await page.evaluate(() => {
    const s = document.getElementById('sea-slide'), was = s.dataset.rate;
    const get = r => { s.dataset.rate = r; return getComputedStyle(s).getPropertyValue('--dot').trim(); };
    const all = ['ok', 'risky', 'danger'].map(get); s.dataset.rate = was;
    return { all, was, badge: document.getElementById('sea-rating').className };
  });
  assert(new Set(dot.all).size === 3 && dot.badge.includes('rate-' + dot.was), `slider dot colour ${JSON.stringify(dot)}`);
  assert(await page.isDisabled('#sea-prev'), 'earlier button not disabled at midnight');
  const daysFit = await page.evaluate(() => {
    const d = document.getElementById('sea-days'), extra = [];
    while (d.children.length < 5) { const c = d.lastElementChild.cloneNode(true); c.querySelector('input').name = 'copy'; d.append(c); extra.push(c); }
    const fits = d.scrollWidth <= d.clientWidth + 1 && [...d.children].every(e => e.getBoundingClientRect().right <= innerWidth);
    extra.forEach(c => c.remove());
    return fits;
  });
  assert(!/Slide to change/.test(await page.textContent('#sea-card')), 'slider hint should be gone');
  assert(daysFit, 'all five days should fit without swiping');
  const small = await page.$$eval('#sea-card button, #sea-card input[type=range], #sea-card summary, .sea-day', els => els.filter(e => e.getClientRects().length && e.getBoundingClientRect().height < 48).length);
  assert(!small, `${small} controls under 48px`);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'page wider than the screen');
  assert(/Biggest 04:00 to 22:00/.test(text), 'biggest waves of the day missing');
  const pic = await page.textContent('#sea-scene');
  assert(/Avg 1\.0 m/.test(pic) && /Max 3\.2 m/.test(pic) && /[NSEW]+ \d+ kn/.test(pic) && await page.locator('.s-arrow').count() === 1, `picture labels "${pic}"`);
  assert(!(await page.locator('.sea-view button').count()), 'the picture should have no buttons');
  const sea = () => page.evaluate(() => document.getElementById('sea-scene').innerHTML);
  await page.locator('#sea-scene').scrollIntoViewIfNeeded();
  const before = await sea();
  await page.waitForTimeout(400);
  assert(before !== await sea(), 'the sea should move by itself');
  assert(/Malabar offshore/.test(await page.textContent('.sea-place')), 'location missing');
  assert(!/About this forecast|guide only/.test(await page.textContent('#sea-card')), 'forecast notes were removed at the crew\'s request');
  assert(await page.evaluate(() => document.querySelector('.sea-view').nextElementSibling.classList.contains('sea-time')), 'time slider should sit right under the picture');
  assert(await page.locator('#sea-scene .s-boat-hull').count() === 1, 'boat not drawn');
  // Hour 8 of the test data has rain: the picture shows it, and dry hours don't
  const rainHour = +hours[8].slice(11, 13), sameDay = hours[8].slice(0, 10) === hours[2].slice(0, 10);
  await page.click(`.sea-day:nth-child(${sameDay ? 1 : 2})`);
  const first = sameDay ? Math.max(0, +hours.find(t => t.slice(0, 10) === hours[8].slice(0, 10)).slice(11, 13)) : 0;
  await page.locator('#sea-range').fill(String(rainHour - first));
  assert(await page.locator('#sea-scene .s-rain').count() > 0, 'rain not drawn');
  await page.click(rainHour === 23 ? '#sea-prev' : '#sea-next');   // 23:00 is the end of the slider
  assert(await page.locator('#sea-scene .s-rain').count() === 0, 'rain drawn in a dry hour');
  await page.click('.sea-day:nth-child(1)');
});

await check('coastal boating forecast: green, yellow and red at the limits, and the boat flips on red', async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: 'Australia/Sydney' });
  // Tomorrow, hour by hour: [waves m, wind kn, rating]
  const day = hours.find(t => t.slice(0, 10) > hours[2].slice(0, 10)).slice(0, 10);
  const cases = [[2.4, 10, 'Manageable'], [2.5, 10, 'Risky'], [3.4, 10, 'Risky'], [3.5, 10, 'Dangerous'], [0.4, 18, 'Risky'], [0.4, 26, 'Dangerous'], [0.4, 17, 'Manageable']];
  const at = t => t.slice(0, 10) !== day ? null : t.slice(11, 13) === '23' ? [4, 10] : cases[+t.slice(11, 13)];
  const wx = { ...forecastFixture, hourly: { ...forecastFixture.hourly, wind_speed_10m: hours.map(t => at(t)?.[1] ?? 10) } };
  const gale = JSON.parse(JSON.stringify(feedFixture));
  gale.bom.areas[0].periods[0].warning = 'Gale Warning for Sydney Coast';
  const sea = { hourly: { ...marineFixture.hourly, wave_height: hours.map(t => at(t)?.[0] ?? 0.5) } };
  await c.route('**/embed.windy.com/**', r => r.fulfill({ body: '' }));
  await c.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: { ...gale, model: { at: new Date().toISOString(), wx, sea } } }));
  const p = await c.newPage();
  await p.goto(page.url());
  await p.waitForSelector('.sea-day', { state: 'attached' });
  assert(/Dangerous/.test(await p.textContent('#sea-rating')) && /gale warning/.test(await p.textContent('#sea-why')), 'a gale warning day should be red');
  const got = await p.evaluate(({ day, n }) => {
    document.querySelector(`.sea-day input[value="${day}"]`).click();
    const range = document.getElementById('sea-range');
    return Array.from({ length: n }, (_, i) => {
      range.value = i; range.dispatchEvent(new Event('input'));
      return [document.getElementById('sea-rating').textContent.slice(2), !!document.querySelector('.s-capsized'), document.getElementById('sea-ride').textContent];
    });
  }, { day, n: cases.length });
  cases.forEach(([w, k, want], i) => assert(got[i][0] === want && got[i][1] === (want === 'Dangerous'), `${w} m ${k} kn: ${got[i]}`));
  assert(/one at a time/.test(got[0][2]) && /Experienced skipper/.test(got[1][2]) && /Extreme/.test(got[3][2]) && /Smooth|light pounding/.test(got[4][2]), `ride text ${got.map(g => g[2])}`);

  // The crew's wording: no ramp advice, and no outside source named in the conditions
  const words = await p.evaluate(() => ['sea-why', 'sea-ride', 'sea-text'].map(id => document.getElementById(id).textContent).join(' '));
  assert(!/BOM|NSW|WA |Transport|Maritime|Deckee/.test(words), `source named: ${words}`);
  assert(!/\bramp\b|Botany/i.test(await p.textContent('#sea-card')), 'ramp advice still there');

  // Morning and afternoon keep their own colours: tomorrow's test data is dangerous early, calm after noon
  const halves = await p.$$eval('.sea-day:nth-child(2) .sea-halves i', els => els.map(e => `${e.textContent.trim()} ${e.className}`));
  assert(halves[0] === 'morning Dangerous rate-danger' && halves[1] === 'afternoon Manageable rate-ok', `day tile ${halves}`);

  // 3.5 m at 03:00 and 4 m at 23:00 are outside the boat's hours, so the day's summary leaves them out
  assert(/Biggest 04:00 to 22:00: 0\.5 m around 07:00/.test(await p.textContent('#sea-text')), await p.textContent('#sea-text'));

  // Waves pass the boat at the forecast period in a 3.5 m wind-driven sea
  await p.click('#start-btn');
  await p.click('[data-tab="weather"]');
  await p.locator('#sea-scene').scrollIntoViewIfNeeded();
  const { drawn, forecast } = await p.evaluate(async () => {
    const range = document.getElementById('sea-range');
    range.value = 3; range.dispatchEvent(new Event('input', { bubbles: true }));
    const real = window.requestAnimationFrame; let next;
    window.requestAnimationFrame = f => { next = f; return 1; };
    await new Promise(r => setTimeout(r, 200));
    const el = document.querySelector('#sea-scene .s-water'), v = [];
    for (let s = 0; s < 600; s += 0.2) { next(1e8 + s * 1000); v.push(+el.getAttribute('d').split(/[ML]/)[31].split(' ')[1]); }
    window.requestAnimationFrame = real; real(next);
    const mean = v.reduce((a, b) => a + b) / v.length;
    // A wave counts once it clears the mean by a margin, so chop isn't counted
    const band = (Math.max(...v) - Math.min(...v)) * 0.1; let waves = 0, high = false;
    v.forEach(y => { if (!high && y < mean - band) { high = true; waves++; } else if (high && y > mean + band) high = false; });
    return { drawn: 600 / waves, forecast: +document.getElementById('sea-text').textContent.match(/about (\d+) seconds apart/)[1] };
  });
  assert(Math.abs(drawn - forecast) <= forecast * 0.15, `waves drawn every ${drawn.toFixed(1)} s, forecast ${forecast} s`);
  await c.close();
});

await check('coastal boating forecast: the sea moves, breaks in wind, and stops when off screen', async () => {
  const svg = page.locator('#sea-scene'), water = () => page.getAttribute('#sea-scene .s-water', 'd');
  await svg.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const a = await water(), boatA = await page.getAttribute('.s-boat', 'transform');
  await page.waitForTimeout(600);
  assert(a !== await water() && boatA !== await page.getAttribute('.s-boat', 'transform'), 'sea or boat not moving');
  assert(!/NaN|undefined/.test(a + boatA), 'bad path');
  assert((await page.getAttribute('.s-foam', 'd')).length > 0, 'no whitecaps in 15 kn');
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(300);
  const b = await water();
  await page.waitForTimeout(400);
  assert(b === await water(), 'still drawing while off screen');
  await page.evaluate(() => scrollTo(0, 0));
});

await check('coastal boating forecast: older saved data without wave heights says so', async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const { wave_height, ...old } = marineFixture.hourly;
  await c.route('**/*.open-meteo.com/**', r => r.abort('connectionreset'));   // and asking directly fails too
  await c.route('**/api.open-meteo.com/**', r => r.abort('connectionreset'));
  await c.route('**/embed.windy.com/**', r => r.fulfill({ body: '' }));
  await c.route('https://raw.githubusercontent.com/**/weather.json*', r => r.fulfill({ json: { ...feedFixture, model: { at: new Date().toISOString(), wx: forecastFixture, sea: { hourly: old } } } }));
  const p = await c.newPage();
  await p.goto(page.url());
  await p.waitForFunction(() => /not available yet/.test(document.getElementById('sea-empty').textContent), null, { timeout: 6000 });
  assert(await p.locator('#wx-now .tile').count() >= 4, 'tiles missing');
  await c.close();
});

await check('weather tab: 24-hour strip with coloured wind', async () => {
  const cols = await page.locator('.strip .row-wind td').count();
  assert(cols === 24, `expected 24 hours, got ${cols}`);
  const bg = await page.locator('.strip .row-wind td').nth(4).evaluate(td => td.style.backgroundColor);
  assert(bg, 'wind cell not coloured');
});

await check('weather: night hours shaded with the moon or a dark sky; moon tile', async () => {
  const night = await page.$$eval('.strip .row-time td', tds => tds.map(td => td.classList.contains('night')));
  const hrs = await page.$$eval('.strip .row-time td', tds => tds.map(td => +td.textContent.trim().slice(-2)));
  night.forEach((n, i) => assert(n === (hrs[i] < 6 || hrs[i] >= 19), `hour ${hrs[i]} night=${n}`));
  // A clear night hour shows a moon or stars, never the sun
  const sky = await page.$$eval('.strip .row-sky td.night', tds => tds.map(td => td.textContent + (td.querySelector('.night-sky') ? '|N' : '')));
  if (sky.length) assert(!sky.some(t => t.includes('☀️')), `sun at night: ${sky}`);
  const nightClear = await page.locator('.strip .row-sky td.night .night-sky').count();
  const expected = await page.evaluate(() => {
    const tds = [...document.querySelectorAll('.strip .row-sky td')];
    return tds.filter(td => td.classList.contains('night') && !/☁️/.test(td.textContent) || td.querySelector('.night-sky')).length;
  });
  assert(nightClear === expected, `night clear cells ${nightClear} vs ${expected}`);
  const moon = await page.textContent('.tile-moon');
  assert(/(moon|quarter|crescent|gibbous)/i.test(moon) && /\d+% lit/.test(moon) && /(Rise|Set) \d\d:\d\d/.test(moon), `moon tile "${moon}"`);
  assert(await page.locator('.tile-moon svg.moon-icon').count() === 1, 'moon drawing missing');
});

await check('wind units switch to km/h and are remembered', async () => {
  await page.click('#wind-unit label:has-text("km/h")');
  assert((await page.textContent('#sea-tiles')).includes('28 km/h NNE'), 'tiles not in km/h');
  assert((await page.textContent('.strip .row-wind th')).includes('km/h'), 'strip not in km/h');
  for (const id of ['#sea-card']) {
    // textContent, minus the "converted from knots" label
    const text = (await page.textContent(id)).replace('(converted from knots)', '');
    assert(/Northerly 35 to 45 km\/h/.test(text), `${id}: BOM winds not in km/h`);
    assert(!/\d+ ?(kn|knots)\b/.test(text), `${id} still has knots: ${text.match(/.{20}\d+ ?(kn|knots)\b/)}`);
  }
  await page.reload();
  await page.click('[data-tab="weather"]');
  await page.waitForSelector('#sea-tiles .tile', { timeout: 5000 });
  assert((await page.textContent('#sea-tiles')).includes('28 km/h'), 'units not remembered');
  await page.click('#wind-unit label:has-text("knots")');
  assert(/Northerly 20 to 25 knots/.test(await page.textContent('#sea-card')), 'not back in knots');
});

await check('live map: one Windy map whose layer follows the pills; full screen', async () => {
  assert(await page.locator('#map-pills input[value="satellite"]').count() === 0, 'satellite still there');
  assert((await page.textContent('#map-pills')).includes('Radar') && !(await page.textContent('#map-pills')).includes('Rain radar'), 'pill should say Radar');
  const srcs = [];
  for (const [label, layer] of [['Waves', 'waves'], ['Radar', 'radar'], ['Wind', 'wind'], ['Waves', 'waves']]) {
    await page.click(`#map-pills label:has-text("${label}")`);
    const frames = await page.$$eval('#map-wrap iframe', fs => fs.map(f => f.src));
    assert(frames.length === 1, `expected one map, got ${frames.length}`);
    assert(frames[0].includes('embed.windy.com') && frames[0].includes(`overlay=${layer}`), `${label} pill showed ${frames[0]}`);
    srcs.push(frames[0]);
  }
  await page.click('#map-full-btn');
  const box = await page.$eval('#map-wrap iframe', f => f.getBoundingClientRect().toJSON());
  assert(box.height > 600 && box.width > 350, `full screen map ${JSON.stringify(box)}`);
  await page.click('#map-full-btn');
  assert(await page.$eval('#map-wrap iframe', f => f.getBoundingClientRect().height) < 450, 'map did not leave full screen');
});

await check('header scrolls away, bottom bar stays pinned', async () => {
    await page.evaluate(() => window.scrollTo(0, 2000));
  const gap = await page.$eval('#bottom-bar', el => innerHeight - el.getBoundingClientRect().bottom);
  const headerBottom = await page.$eval('header', el => el.getBoundingClientRect().bottom);
  assert(Math.abs(gap) < 2 && headerBottom <= 0, `bar is ${gap}px off the bottom, header bottom ${headerBottom}`);
});

// Choose a place in a job-route chooser by typing part of its name
const pick = async (which, typed, name) => {
  await page.click(`#route-${which}-btn`);
  await page.fill(`#route-${which}-input`, typed);
  await page.click(`#route-${which}-list [role="option"]:text-is("${name}")`);
};

await check('tools tab order: Job Route, Calculator, Fuel & Range, 2 NM Boundary; no Position', async () => {
  await page.click('[data-tab="tools"]');
  const heads = await page.$$eval('#panel-tools .card > h2', hs => hs.map(h => h.textContent.trim()));
  assert(heads[0] === 'Job Route' && heads[1].startsWith('Calculator') && heads[2].startsWith('Fuel') && heads[3].startsWith('2 NM'), `order ${heads}`);
  assert(heads.length === 4, `expected 4 sections, got ${heads.length}`);
});

await check('job route From and To stack full width on a phone and are searchable', async () => {
  const [a, b] = await Promise.all(['#route-from-btn', '#route-to-btn'].map(sel => page.$eval(sel, el => el.getBoundingClientRect().toJSON())));
  assert(b.top > a.bottom - 1 && Math.abs(a.width - b.width) < 2 && a.width > 300 && a.height >= 48, `from ${JSON.stringify(a)} to ${JSON.stringify(b)}`);
  await page.click('#route-to-btn');
  await page.fill('#route-to-input', 'gunna');
  const opts = await page.$$eval('#route-to-list [role="option"]', os => os.map(o => o.textContent));
  assert(opts.length >= 1 && opts.every(o => /gunna/i.test(o)), `options ${opts}`);
  await page.keyboard.press('Escape');
  assert(!(await page.isVisible('#route-to-sheet')), 'Escape did not close the chooser');
});

await check('place chooser: opens full screen, cleared and focused; scrolling never closes or picks', async () => {
  await page.click('[data-tab="tools"]');
  await pick('to', 'coogee b', 'Coogee Beach');
  const before = await page.$eval('#route-to', s => s.value);
  await page.click('#route-to-btn');
  // Full screen on a phone, search box empty and ready for typing
  const box = await page.$eval('#route-to-sheet', d => d.getBoundingClientRect().toJSON());
  assert(box.width >= 389 && box.height >= 800, `chooser not full screen: ${JSON.stringify(box)}`);
  assert(await page.inputValue('#route-to-input') === '', 'search box was not cleared');
  assert(await page.evaluate(() => document.activeElement.id) === 'route-to-input', 'search box not focused');
  // The current choice is marked in the list
  assert((await page.textContent('#route-to-list [aria-selected="true"]')).trim() === 'Coogee Beach', 'current place not marked');
  // A finger put down to scroll: pointerdown with no tap
  await page.$eval('#route-to-list [role="option"]:nth-of-type(3)', li => {
    li.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
    li.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
  });
  assert(await page.isVisible('#route-to-sheet'), 'chooser closed on a scroll touch');
  assert(await page.$eval('#route-to', s => s.value) === before, 'a scroll touch picked a place');
  // Keyboard closed (iPhone "Done"), then scroll the list: still open
  await page.$eval('#route-to-input', i => i.blur());
  await page.locator('#route-to-list').evaluate(l => { l.scrollTop = 1500; l.dispatchEvent(new Event('scroll')); });
  await page.waitForTimeout(200);
  assert(await page.isVisible('#route-to-sheet'), 'chooser closed when the keyboard was dismissed and the list scrolled');
  const target = page.locator('#route-to-list [role="option"]').nth(40);
  const name = (await target.textContent()).trim();
  await target.tap();
  assert((await page.textContent('#route-to-btn')).trim() === name, `tap did not choose ${name}`);
  assert(!(await page.isVisible('#route-to-sheet')), 'chooser did not close after choosing');
  // Close backs out without a change
  await page.click('#route-from-btn');
  const fromBefore = await page.$eval('#route-from', s => s.value);
  await page.click('#route-from-close');
  assert(!(await page.isVisible('#route-from-sheet')) && await page.$eval('#route-from', s => s.value) === fromBefore, 'Close changed the place or left the chooser open');
  await page.waitForTimeout(100);
  assert(!(await page.evaluate(() => history.state?.placeSheet)), 'Close left a history step behind');
});

await check('place chooser: the phone Back closes it and stays on the Tools tab', async () => {
  await page.click('[data-tab="tools"]');
  const url = page.url();
  const toBefore = await page.$eval('#route-to', s => s.value);
  await page.click('#route-to-btn');
  assert(await page.isVisible('#route-to-sheet'), 'chooser did not open');
  await page.goBack();
  await page.waitForTimeout(200);
  assert(!(await page.isVisible('#route-to-sheet')), 'Back did not close the chooser');
  assert(page.url() === url && await page.isVisible('#panel-tools'), `Back left the page: ${page.url()}`);
  assert(await page.$eval('#route-to', s => s.value) === toBefore, 'Back changed the place');
  // After choosing, no stray history step is left for Back to use up
  await pick('to', 'bondi b', 'Bondi Beach');
  await page.waitForTimeout(200);
  assert(!(await page.evaluate(() => history.state?.placeSheet)), 'choosing left a history step behind');
});

await check('job route: Coogee to Ben Buckler by water with time at speed', async () => {
  await page.click('[data-tab="tools"]');
  await pick('from', 'coogee', 'Coogee Beach');
  await pick('to', 'ben buck', 'Ben Buckler Headland');
  await page.fill('#route-speed', '20');
  await page.waitForFunction(() => document.getElementById('route-result').textContent.includes('at 20 kn'));
  const r = await page.textContent('#route-result');
  assert(await page.locator('#route-result .route-warning').count() === 0, 'open-coast route should have no depth warning');
  const nm = parseFloat(r);
  assert(nm > 1.9 && nm < 2.8 && /min at 20 kn/.test(r) && /Steer \d{3}°T/.test(r), `got "${r}"`);
  assert(await page.locator('#route-map .m-route').count() === 1, 'route not drawn');
});

await check('job route: changing the speed updates the times without re-routing', async () => {
  // The route found above stays on screen; only the times change
  await page.evaluate(() => { window.__mapNode = document.querySelector('#route-map .m-route'); });
  await page.fill('#route-speed', '');
  await page.type('#route-speed', '25');
  await page.waitForFunction(() => document.getElementById('route-result').textContent.includes('at 25 kn'));
  assert(await page.evaluate(() => document.querySelector('#route-map .m-route') === window.__mapNode), 'map was redrawn: speed change re-ran the route');
  await page.fill('#route-speed', '20');
  await page.waitForFunction(() => document.getElementById('route-result').textContent.includes('at 20 kn'));
});

await check('job route map shows both place names in full', async () => {
  await pick('from', 'malabar b', 'Malabar Beach');
  await pick('to', 'north cronulla', 'North Cronulla Beach');
  await page.waitForFunction(() => document.getElementById('route-result').textContent.includes('NM by water'));
  const labels = await page.$eval('#route-map', svg => {
    const w = svg.viewBox.baseVal.width;
    return [...svg.querySelectorAll('.m-label-big')].map(t => { const b = t.getBBox(); return { text: t.textContent, inside: b.x >= 0 && b.x + b.width <= w }; });
  });
  assert(labels.length === 2 && labels.every(l => l.inside), `labels ${JSON.stringify(labels)}`);
});

await check('job route reaches Grays Point up Port Hacking', async () => {
  await pick('from', 'bundeena b', 'Bundeena Bay');
  await pick('to', 'grays', 'Grays Point');
  await page.waitForFunction(() => /NM by water/.test(document.getElementById('route-result').textContent) && document.getElementById('route-result').textContent.includes('Grays') === false);
  const nm = parseFloat(await page.textContent('#route-result'));
  assert(nm > 3 && nm < 5, `Bundeena Bay → Grays Point ${nm} NM`);
  const warn = await page.textContent('#route-result .route-warning');
  assert(/Port Hacking/.test(warn) && /does not confirm depth/.test(warn) && /affected by the tide/.test(warn) && /Tide now (rising|falling)/.test(warn), `warning "${warn}"`);
  await page.click('#route-to-btn');
  const groups = await page.$$eval('#route-to-list .picker-group', gs => gs.map(g => g.textContent));
  assert(groups.includes('Port Hacking') && groups.includes('Harbour (eastern bays)'), `groups ${groups}`);
  await page.keyboard.press('Escape');
});

await check('job route: crew place list, approximate route into Pittwater with warnings', async () => {
  await page.click('#route-to-btn');
  const groups = await page.$$eval('#route-to-list .picker-group', gs => gs.map(g => g.textContent));
  assert(groups[0] === 'Boat ramps & wharves' && groups.includes('Pittwater') && groups.includes('Central Coast') && groups.includes('Otford to Scarborough'), `groups ${groups}`);
  assert(!groups.includes('Lake Macquarie & Newcastle'), 'Newcastle was not chosen');
  await page.keyboard.press('Escape');
  await pick('from', 'malabar boat', 'Malabar Boat Ramp');
  await pick('to', 'bayview', 'Bayview');
  await page.waitForFunction(() => /NM by water \(approx\.\)/.test(document.getElementById('route-result').textContent), null, { timeout: 10000 });
  const r = await page.textContent('#route-result');
  assert(/Pittwater/.test(r) && /does not confirm depth/.test(r), `no Pittwater warning: "${r.slice(0, 200)}"`);
  assert(await page.locator('#route-result .route-approx').count() === 1, 'approximate note missing');
  const nm = parseFloat(r);
  assert(nm > 26 && nm < 34, `Malabar Boat Ramp → Bayview ${nm} NM`);
});

await check('job route goes around Cape Banks, not over land', async () => {
  await pick('from', 'little bay', 'Little Bay Beach');
  await pick('to', 'frenchmans', 'Frenchmans Bay');
  await page.waitForFunction(() => document.getElementById('route-result').textContent.includes('NM by water'));
  const nm = parseFloat(await page.textContent('#route-result'));
  assert(nm > 2.2, `Little Bay → Frenchmans Bay only ${nm} NM — cutting across land`);
});

await check('info tab shows the phone setup check', async () => {
  await page.click('[data-tab="info"]');
  await page.waitForFunction(() => document.querySelectorAll('#perm-list li').length === 3);
  assert((await page.textContent('#perm-list')).includes('Location'), 'location row missing');
  const calls = await page.textContent('#panel-info');
  for (const line of ['Vessel Traffic Services (VTS)', 'Botany Bay: VHF Ch 12', 'Sydney Harbour: VHF Ch 13']) assert(calls.includes(line), `missing "${line}"`);
  await page.click('[data-tab="tools"]');
});

await check('tools: speed/distance/time defaults to knots and NM', async () => {
  await page.click('[data-tab="tools"]');
  await page.fill('#sdt-speed', '10');
  await page.fill('#sdt-dist', '5');
  const r = await page.textContent('#sdt-result');
  assert(r.startsWith('Time: 30 min'), `got "${r}"`);
  await page.click('#sdt-clear');
  await page.fill('#sdt-dist', '3');
  await page.fill('#sdt-min', '15');
  assert((await page.textContent('#sdt-result')) === 'Speed: 12.0 kn', 'speed calc wrong');
});

await check('tools: fuel range uses the rule of thirds', async () => {
  await page.fill('#fuel-onboard', '300');
  await page.fill('#fuel-burn', '60');
  await page.fill('#fuel-speed', '20');
  const r = await page.textContent('#fuel-result');
  assert(r.includes('Endurance 5 h 0 min') && r.includes('1 h 40 min out') && r.includes('Radius 33.3 NM'), `got "${r}"`);
});

// ── 2 NM boundary ──────────────────────────────────────────────────
const pointAt = async (targetM) => page.evaluate(t => {
  // Walk east from Malabar until the distance to land reaches t metres
  for (let lon = 151.265; lon < 151.40; lon += 0.0002) {
    if (window.boundary.distanceToLand(-33.965, lon) >= t) return lon;
  }
  return null;
}, targetM);

await check('2 NM limit is measured from the outermost land or outcrop', async () => {
  const lon = await pointAt(3704);
  assert(lon > 151.295 && lon < 151.32, `2 NM off Malabar at lon ${lon}`);
  const cake = await page.evaluate(() => window.boundary.distanceToLand(-33.926, 151.2654));
  assert(cake < 60, `Wedding Cake Island not treated as land (${Math.round(cake)} m)`);
});

await check('boundary alarm warns at 500 m and alerts beyond the limit', async () => {
  const warnLon = await pointAt(3400);
  const beyondLon = await pointAt(3900);
  await page.click('#boundary-toggle');
  await page.waitForFunction(() => document.getElementById('boundary-bar').className === 'boundary-inside');
  await context.setGeolocation({ latitude: -33.965, longitude: warnLon, accuracy: 8 });
  await page.waitForFunction(() => document.getElementById('boundary-bar').className === 'boundary-warning', null, { timeout: 5000 });
  await context.setGeolocation({ latitude: -33.965, longitude: beyondLon, accuracy: 8 });
  await page.waitForFunction(() => document.getElementById('boundary-bar').className === 'boundary-beyond', null, { timeout: 5000 });
  assert((await page.textContent('#boundary-readout')).includes('BEYOND'), 'readout does not say beyond');
  assert(await page.locator('#boundary-map .m-limit').count() >= 1, 'map has no limit line');
});

// Route engine without the page: detailed and approximate (coarse grid) routes
const { runInNewContext } = await import('node:vm');
const routeEngine = await (async () => {
  const src = f => readFile(join(ROOT, f), 'utf8');
  const ctx = { Math, console };
  runInNewContext([(await src('geo.js')).replace(/^const /gm, 'var '),
    (await src('coast.js')).replace('const COAST', 'var COAST'),
    (await src('coast-outer.js')).replace('const COAST_OUTER', 'var COAST_OUTER')].join('\n'), ctx);
  const r = await src('route.js');
  runInNewContext('var NM = 1852;\n' + r.slice(r.indexOf('  // ── Grids'), r.indexOf('  // ── UI ──')) + '\nthis.route = route;', ctx);
  return ctx.route;
})();
const timed = (a, b) => { const t = performance.now(); const r = routeEngine(a, b); return [r, performance.now() - t]; };

await check('route engine: detailed area runs Era to Long Reef, quickly', async () => {
  const [r, ms] = timed({ lat: -34.19, lon: 151.06 }, { lat: -33.742, lon: 151.318 });
  assert(r && !r.approx && r.nm > 28 && r.nm < 34, `Figure Eight → Long Reef ${r && r.nm} NM approx=${r && r.approx}`);
  assert(ms < 2000, `longest detailed route took ${ms.toFixed(0)} ms`);
  const [h] = timed({ lat: -34.085, lon: 151.15 }, { lat: -33.853, lon: 151.247 });
  assert(h && !h.approx, 'Bundeena → Bradleys Head should be detailed');
});

await check('route engine: into Pittwater goes round Barrenjoey, not over the isthmus', async () => {
  const [r] = timed({ lat: -33.60055, lon: 151.32315 }, { lat: -33.61426, lon: 151.32256 }); // Palm Beach → Careel Bay
  assert(r && r.approx && !r.direct, `Palm Beach → Careel Bay: ${JSON.stringify(r && { nm: r.nm, direct: r.direct })}`);
  assert(Math.max(...r.pts.map(p => p[0])) > -33.585, 'route did not go north round Barrenjoey');
  assert(r.nm > 3, `${r.nm.toFixed(1)} NM is too short to have gone round`);
});

// Is a point on the maps' shaded land? (coast.js detailed area, coast-outer.js beyond)
const routeLand = await (async () => {
  const src = f => readFile(join(ROOT, f), 'utf8');
  const ctx = {};
  runInNewContext((await src('coast.js')).replace('const COAST', 'var COAST') + '\n' +
    (await src('coast-outer.js')).replace('const COAST_OUTER', 'var COAST_OUTER'), ctx);
  const inRing = (lat, lon, r) => {
    let ins = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [ya, xa] = r[i], [yb, xb] = r[j];
      if ((ya > lat) !== (yb > lat) && lon < (xb - xa) * (lat - ya) / (yb - ya) + xa) ins = !ins;
    }
    return ins;
  };
  const polys = [...ctx.COAST.mapLand, ...ctx.COAST_OUTER.mapLand];
  return (lat, lon) => polys.some(p => inRing(lat, lon, p[0]) && !p.slice(1).some(h => inRing(lat, lon, h)));
})();
const landShare = r => {
  let n = 0, land = 0;
  for (let i = 1; i < r.pts.length; i++) {
    const [a, b] = [r.pts[i - 1], r.pts[i]];
    for (let k = 0; k < 40; k++) { const t = k / 40; n++; if (routeLand(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) land++; }
  }
  return land / n;
};

await check('route engine: routes never cross the land the maps shade', async () => {
  const ramp = { lat: -33.95815, lon: 151.19874 }, malabar = { lat: -33.96473, lon: 151.25545 };
  for (const [a, b, name] of [
    [malabar, { lat: -33.8445, lon: 151.2302 }, 'Malabar ramp → Mosman Bay (round Georges Head)'],
    [malabar, { lat: -33.8380, lon: 151.2520 }, 'Malabar ramp → Chowder Bay'],
    [ramp, { lat: -33.9530, lon: 151.1530 }, 'Botany ramp → Kyeemagh'],
    [malabar, { lat: -33.66029, lon: 151.16067 }, 'Malabar ramp → Bobbin Head'],
    [{ lat: -33.60055, lon: 151.32315 }, { lat: -33.48316, lon: 151.32506 }, 'Palm Beach → Woy Woy Wharf']]) {
    const [r] = timed(a, b);
    assert(r, `${name}: no route`);
    const share = landShare(r);
    assert(share < 0.01, `${name}: ${(share * 100).toFixed(1)}% of the route is over land`);
  }
});

await check('route engine: approximate routes reach Woy Woy, Bobbin Head, Newcastle and Scarborough', async () => {
  for (const [a, b, name] of [
    [{ lat: -33.48316, lon: 151.32506 }, { lat: -33.54652, lon: 151.34544 }, 'Woy Woy Wharf → Box Head'],
    [{ lat: -33.66029, lon: 151.16067 }, { lat: -33.55131, lon: 151.27468 }, 'Bobbin Head → Patonga'],
    [{ lat: -32.92749, lon: 151.78635 }, { lat: -33.44499, lon: 151.44394 }, 'Newcastle Beach → Terrigal'],
    [{ lat: -34.2675, lon: 150.95972 }, { lat: -34.17, lon: 151.065 }, 'Scarborough → Garie']]) {
    const [r, ms] = timed(a, b);
    assert(r && r.approx, `${name}: no approximate route`);
    assert(ms < 2000, `${name} took ${ms.toFixed(0)} ms`);
  }
  // Open water both ends: a straight line
  const [d] = timed({ lat: -33.85, lon: 151.40 }, { lat: -33.70, lon: 151.42 });
  assert(d && d.direct, 'clear water should give a straight line');
});

await check('no uncaught page errors', async () => {
  assert(errors.length === 0, errors.join('; '));
});

// ── Screenshots ────────────────────────────────────────────────────
const shotDir = await mkdtemp(join(process.env.CLAUDE_SCRATCH || tmpdir(), 'smoke-'));
const shoot = async (name, fn) => { try { await fn(); await page.screenshot({ path: join(shotDir, name) }); } catch (e) { console.log(`(screenshot ${name} skipped: ${e.message.split('\n')[0]})`); } };
await shoot('tools.png', async () => { await page.click('[data-tab="tools"]'); });
try { await page.locator('#boundary-map').screenshot({ path: join(shotDir, 'boundary-map.png') }); } catch { /* optional */ }
await shoot('log.png', async () => { await page.click('[data-tab="log"]'); });
await shoot('recording.png', async () => {
  await startRec();
  await page.evaluate(() => window.__speech.interim('jet ski broken down east of'));
});
try { await page.evaluate(() => window.__speech.say('jet ski broken down east of boora point')); await stopRec(); } catch { /* optional */ }
await shoot('weather.png', async () => { await page.click('[data-tab="weather"]'); });
await shoot('sea.png', async () => { await page.locator('#sea-card').evaluate(e => e.scrollIntoView()); await page.evaluate(() => scrollBy(0, -130)); });
await shoot('info.png', async () => { await page.click('[data-tab="info"]'); });
await shoot('crew-edit.png', async () => { await page.click('[data-tab="log"]'); await page.click('#shift-summary'); });
await shoot('log-ipad.png', async () => { await page.setViewportSize({ width: 820, height: 1180 }); await page.click('#start-cancel'); });
await browser.close();
server.close();

for (const [status, name, msg] of results) console.log(`${status}  ${name}${msg ? ` — ${msg}` : ''}`);
console.log(`\nScreenshots: ${shotDir}`);
process.exit(results.some(r => r[0] === 'FAIL') ? 1 : 0);
