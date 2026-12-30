/* ── Surf Patrol Log – script.js ── */

// ── Element references ──────────────────────────────────────────────
const dictateBtn    = document.getElementById('dictate-btn');
const entryBtn      = document.getElementById('entry-btn');
const markBtn       = document.getElementById('mark-btn');
const statusMsg     = document.getElementById('status-msg');
const logEntries    = document.getElementById('log-entries');
const finishBtn     = document.getElementById('finish-btn');
const finishDialog  = document.getElementById('finish-dialog');
const finishMsg     = document.getElementById('finish-msg');
const undoBtn       = document.getElementById('undo-btn');
const quickRow      = document.getElementById('quick-row');
const taskPanel     = document.getElementById('task-panel');
const taskLine      = document.getElementById('task-line');
const taskRoute     = document.getElementById('task-route');
const micLabel      = document.getElementById('mic-label');
const crewPick      = document.getElementById('crew-pick');
const crewChips     = document.getElementById('crew-chips');
const sameCrewBtn   = document.getElementById('same-crew');
const lastPatrols   = document.getElementById('last-patrols');
const currentTime   = document.getElementById('current-time');
const liveBox       = document.getElementById('live-box');
const liveText      = document.getElementById('live-text');
const liveTimer     = document.getElementById('live-timer');
const startScreen   = document.getElementById('start-screen');
const startBtn      = document.getElementById('start-btn');
const startCancel   = document.getElementById('start-cancel');
const startError    = document.getElementById('start-error');
const dutyOther     = document.getElementById('duty-other');
const patrolDate    = document.getElementById('patrol-date');
const skipperInput  = document.getElementById('crew-skipper');
const driverInput   = document.getElementById('crew-driver');
const crewExtras    = document.getElementById('crew-extras');
const loggedOffMsg  = document.getElementById('logged-off');
const crewNameList  = document.getElementById('crew-names');
const shiftSummary  = document.getElementById('shift-summary');
const appEl         = document.getElementById('app');
const tabButtons    = [...document.querySelectorAll('#tabs [role="tab"]')];
const editDialog    = document.getElementById('edit-dialog');
const editText      = document.getElementById('edit-text');

const STORAGE_KEY = 'surfPatrolLogs';
const SHIFT_KEY   = 'surfPatrolShift';
const NAMES_KEY   = 'surfPatrolCrewNames';
const DRAFT_KEY   = 'surfPatrolDraft';
const HISTORY_KEY = 'surfPatrolHistory';
const HISTORY_MAX = 5;
const EMPTY_MSG   = '<p id="empty-msg">No entries yet. Tap a button below, or the microphone to talk.</p>';

// Storage can throw in private mode or when full; the in-memory log still works
function storeSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { statusMsg.textContent = '⚠️ Could not save to this device — export the report before closing.'; return false; }
}
function storeGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storeRemove(key) {
  try { localStorage.removeItem(key); } catch { /* nothing to do */ }
}

// ── Live clock ──────────────────────────────────────────────────────
function updateClock() {
  currentTime.textContent = new Date().toLocaleTimeString('en-AU', {
    weekday: 'short', year: 'numeric', month: 'short',
    day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  });
}
updateClock();
setInterval(updateClock, 1000);

// ── Tabs ────────────────────────────────────────────────────────────
const TAB_KEY = 'surfPatrolTab';

function showTab(name) {
  storeSet(TAB_KEY, name);
  // Start the new tab at its top, with the header scrolled away if it already was
  const headerH = document.querySelector('header').offsetHeight;
  if (window.scrollY > headerH) window.scrollTo(0, headerH);
  tabButtons.forEach(btn => {
    const active = btn.dataset.tab === name;
    btn.setAttribute('aria-selected', String(active));
    document.getElementById(`panel-${btn.dataset.tab}`).hidden = !active;
  });
  // At start-up the saved tab opens before weather.js, geofence.js and
  // setup.js have loaded, so tell them once every script has run
  const announce = () => document.dispatchEvent(new CustomEvent('tabshown', { detail: name }));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', announce, { once: true });
  else announce();
}
tabButtons.forEach(btn => btn.addEventListener('click', () => showTab(btn.dataset.tab)));

// ── Log store ───────────────────────────────────────────────────────
// Timestamps are stored as ISO strings in localStorage, converted back to
// Date objects when loaded. pos = { lat, lon, acc } when GPS was available.
// kind = which quick button made it (departed, arrived, tasking, released). task = id of the tasking it belongs to, for everything logged
// between being tasked and released.
const logs = []; // [{ timestamp: Date, text: string, pos?: object, kind?: string, task?: string }]
const cardFor = new WeakMap();

// ── Text formatting ─────────────────────────────────────────────────
function formatText(raw) {
  const t = correctTranscript(raw.trim());
  if (!t) return t;
  // Capitalise first letter
  const capped = t.charAt(0).toUpperCase() + t.slice(1);
  // Append a full stop if not already ending in sentence punctuation
  return /[.!?]$/.test(capped) ? capped : capped + '.';
}

const packLogs = list => list.map(e => ({
  timestamp: e.timestamp.toISOString(),
  text: e.text,
  ...(e.pos ? { pos: e.pos } : {}),
  ...(e.kind ? { kind: e.kind } : {}),
  ...(e.task ? { task: e.task } : {})
}));
const unpackLogs = list => list.map(item => ({ ...item, timestamp: new Date(item.timestamp) }));

function saveLogs() {
  storeSet(STORAGE_KEY, JSON.stringify(packLogs(logs)));
  renderPatrol();
}

function positionLine(pos) {
  const where = describeFromLandmark(pos.lat, pos.lon);
  return `${formatDDM(pos.lat, pos.lon)}${where ? ' · ' + where : ''}`;
}

function fillCard(card, entry) {
  card.replaceChildren();
  card.classList.toggle('in-task', Boolean(entry.task));
  card.classList.toggle('is-quick', Boolean(entry.kind));
  const tsSpan = document.createElement('span');
  tsSpan.className = 'timestamp';
  tsSpan.textContent = cardTime(entry.timestamp);

  const textSpan = document.createElement('span');
  textSpan.className = 'text';
  if (entry.kind === 'tasking') {
    textSpan.textContent = `🚨 ${entry.text.replace(/^Tasking/, taskName(entry.task))}`;
  } else {
    if (entry.task) {
      const tag = document.createElement('b');
      tag.className = 'task-tag';
      tag.textContent = taskName(entry.task);
      textSpan.append(tag, ' ');
    }
    textSpan.append(entry.text);
  }
  card.append(tsSpan, textSpan);

  if (entry.pos) {
    const posSpan = document.createElement('span');
    posSpan.className = 'pos';
    posSpan.textContent = '📍 ' + positionLine(entry.pos);
    card.append(posSpan);
  }
}

function renderEntry(entry) {
  // Remove the placeholder if it still exists
  const placeholder = document.getElementById('empty-msg');
  if (placeholder) placeholder.remove();

  const card = document.createElement('div');
  card.className = 'log-entry';
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', 'Log entry — tap to edit');
  fillCard(card, entry);
  logEntries.appendChild(card);
  cardFor.set(entry, card);

  addSwipeToDelete(card, entry);
  card.addEventListener('click', () => {
    if (card.dataset.swiped) { delete card.dataset.swiped; return; }
    openEditor(entry);
  });
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEditor(entry); }
  });
  return card;
}

function addLogEntry(text, { timestamp = new Date(), pos = null, raw = false, kind = null, task = activeTask()?.id } = {}) {
  if (!text.trim()) return null;

  const entry = { timestamp, text: raw ? text.trim() : formatText(text) };
  if (pos) entry.pos = pos;
  if (kind) entry.kind = kind;
  if (task) entry.task = task;
  logs.push(entry);
  logs.sort((a, b) => a.timestamp - b.timestamp);
  saveLogs();

  // Keep the on-screen order in step with timestamps
  const card = renderEntry(entry);
  const next = logs[logs.indexOf(entry) + 1];
  if (next && cardFor.get(next)) logEntries.insertBefore(card, cardFor.get(next));
  card.scrollIntoView({ behavior: 'smooth', block: 'end' });
  return entry;
}

function updateEntry(entry) {
  saveLogs();
  const card = cardFor.get(entry);
  if (card) fillCard(card, entry);
}

function removeEntry(entry) {
  const idx = logs.indexOf(entry);
  if (idx !== -1) logs.splice(idx, 1);
  // Without its tasking, what was logged during it is ordinary log again
  if (entry.kind === 'tasking') {
    logs.forEach(e => {
      if (e.task === entry.task) delete e.task;
      if (cardFor.get(e)) fillCard(cardFor.get(e), e); // later taskings renumber
    });
  }
  saveLogs();
  cardFor.get(entry)?.remove();
  if (logs.length === 0) logEntries.innerHTML = EMPTY_MSG;
}

// ── In-app confirmation ─────────────────────────────────────────────
// Used instead of the browser's confirm(), which shows the site's web
// address ("surfrescue30.github.io says…") above the question.
const confirmDialog = document.getElementById('confirm-dialog');
function askConfirm(message, okLabel) {
  return new Promise(resolve => {
    document.getElementById('confirm-text').textContent = message;
    document.getElementById('confirm-ok').textContent = okLabel;
    confirmDialog.returnValue = '';
    confirmDialog.addEventListener('close', () => resolve(confirmDialog.returnValue === 'ok'), { once: true });
    confirmDialog.showModal();
  });
}

// ── Edit / delete dialog (tap an entry) ─────────────────────────────
let editing = null;

function openEditor(entry) {
  editing = entry;
  editText.value = entry.text;
  editDialog.showModal();
  editText.focus();
}

editDialog.addEventListener('close', async () => {
  const entry = editing;
  editing = null;
  if (!entry) return;
  if (editDialog.returnValue === 'save') {
    const text = editText.value.trim();
    if (text && text !== entry.text) {
      entry.text = text;
      updateEntry(entry);
      statusMsg.textContent = '✅ Entry updated.';
    }
  } else if (editDialog.returnValue === 'delete') {
    if (await askConfirm("Delete this entry? This can't be undone.", 'Delete')) {
      removeEntry(entry);
      statusMsg.textContent = 'Entry deleted.';
    }
  }
});

// ── Swipe-to-delete ─────────────────────────────────────────────────
function addSwipeToDelete(card, entry) {
  let startX   = 0;
  let startY   = 0;
  let currentX = 0;
  let tracking = false; // true once we've committed to a horizontal swipe

  card.addEventListener('touchstart', (e) => {
    startX   = e.touches[0].clientX;
    startY   = e.touches[0].clientY;
    currentX = 0;
    tracking = false;
    card.style.transition = 'none';
  }, { passive: true });

  card.addEventListener('touchmove', (e) => {
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;

    // Commit to horizontal-swipe mode only if horiz movement dominates
    if (!tracking) {
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy)) return; // tap or vertical scroll — ignore
      tracking = true;
      card.dataset.swiped = '1'; // suppress the click that follows a swipe
    }

    currentX = dx;
    const opacity = Math.max(0.35, 1 - Math.abs(dx) / 220);
    card.style.transform = `translateX(${dx}px)`;
    card.style.opacity   = opacity;
  }, { passive: true });

  card.addEventListener('touchend', async () => {
    if (!tracking) return;
    // The click (if any) fires right after touchend; clear the flag after it
    setTimeout(() => { delete card.dataset.swiped; }, 400);

    const THRESHOLD = 80; // px needed to trigger the delete prompt
    const snapBack = () => {
      card.style.transition = 'transform 0.3s ease, opacity 0.3s ease';
      card.style.transform  = 'translateX(0)';
      card.style.opacity    = '1';
    };

    if (Math.abs(currentX) >= THRESHOLD) {
      const confirmed = await askConfirm("Delete this entry? This can't be undone.", 'Delete');

      if (confirmed) {
        // Slide fully off-screen then remove from DOM + storage
        const direction = currentX > 0 ? '110%' : '-110%';
        card.style.transition = 'transform 0.22s ease, opacity 0.22s ease';
        card.style.transform  = `translateX(${direction})`;
        card.style.opacity    = '0';
        setTimeout(() => removeEntry(entry), 230);
      } else {
        snapBack();
      }
    } else {
      snapBack();
    }
  });
}

function loadLogsFromStorage() {
  const raw = storeGet(STORAGE_KEY);
  if (!raw) return;
  try {
    unpackLogs(JSON.parse(raw)).forEach(entry => {
      logs.push(entry);
      renderEntry(entry);
    });
  } catch {
    // Corrupted data — start fresh
    storeRemove(STORAGE_KEY);
  }
}

// On a card: just the time, plus the day if it isn't the patrol's own date
function cardTime(date) {
  const time = date.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (!shift || localDateValue(date) === shift.date) return time;
  return `${time} ${date.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}`;
}

// In the report: to the second, with the date
function formatTimestamp(date) {
  return date.toLocaleTimeString('en-AU', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }) + '  –  ' + date.toLocaleDateString('en-AU', {
    weekday: 'short', year: 'numeric', month: 'short', day: 'numeric'
  });
}

// ── Shift: duty, date and crew ──────────────────────────────────────
// Stored as { duty, dutyOther, date: 'YYYY-MM-DD', skipper, driver, crew: [],
// loggedOff: [{ name, role, at }] }. Times on/off are filled in afterwards.
let shift = null;

// Local calendar date as YYYY-MM-DD. toISOString() is UTC, which in Sydney
// gives yesterday's date for any patrol starting before 10–11am.
function localDateValue(d = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDateValue(value) {
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function dutyLabel(s) {
  return s.duty === 'Other' && s.dutyOther ? `Other – ${s.dutyOther}` : s.duty;
}

function shortTime(iso) {
  return new Date(iso).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function loadShift() {
  try {
    shift = JSON.parse(storeGet(SHIFT_KEY));
    if (shift && !shift.loggedOff) shift.loggedOff = [];
  } catch {
    shift = null;
  }
}

function saveShift() {
  storeSet(SHIFT_KEY, JSON.stringify(shift));
}

// Remember names used before so the crew list autocompletes next patrol
function loadCrewNames() {
  try {
    return JSON.parse(storeGet(NAMES_KEY)) || [];
  } catch {
    return [];
  }
}

function rememberCrewNames(names) {
  const seen = new Set(names.map(n => n.toLowerCase()));
  const merged = [...names, ...loadCrewNames().filter(n => !seen.has(n.toLowerCase()))];
  storeSet(NAMES_KEY, JSON.stringify(merged.slice(0, 60)));
}

function fillCrewNameList() {
  crewNameList.replaceChildren(...loadCrewNames().map(name => {
    const opt = document.createElement('option');
    opt.value = name;
    return opt;
  }));
}

function crewInputs() {
  return [...crewExtras.querySelectorAll('.crew-extra')];
}

function addCrewRow(value = '', focus = false) {
  const editingShift = Boolean(shift);
  const row = document.createElement('div');
  row.className = 'crew-row';

  const badge = document.createElement('span');
  badge.className = 'award award-c';
  badge.setAttribute('aria-hidden', 'true');
  badge.textContent = 'C';

  const input = document.createElement('input');
  Object.assign(input, { type: 'text', className: 'crew-extra', placeholder: 'Crew (optional)', value, autocomplete: 'off' });
  input.setAttribute('list', 'crew-names');
  input.setAttribute('autocapitalize', 'words');
  input.setAttribute('enterkeyhint', 'next');
  input.setAttribute('aria-label', 'Crew');

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'row-remove';
  // Mid-patrol this records the person leaving; before the patrol it just clears the row
  remove.textContent = editingShift && value ? 'Log off' : '✕';
  remove.setAttribute('aria-label', editingShift && value ? `Log off ${value}` : 'Remove crew row');
  remove.addEventListener('click', () => {
    row.remove();
    topUpCrewRows();
    renderCrewChips();
  });

  row.append(badge, input, remove);
  crewExtras.appendChild(row);
  if (focus) input.focus();
}

// Two crew rows to start, then a fresh one whenever they are all filled, up to
// the six people the boat is surveyed for
function topUpCrewRows() {
  while (crewInputs().length < 2 || (crewInputs().length < 4 && crewInputs().every(i => i.value.trim()))) addCrewRow();
}

// ── Crew by tapping names ───────────────────────────────────────────
// Names used before are buttons. A tap fills the next empty spot (skipper,
// driver, then crew); tapping a chosen name takes them off again.
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

function crewRole(name) {
  if (sameName(skipperInput.value, name)) return 'S';
  if (sameName(driverInput.value, name)) return 'D';
  return crewInputs().some(i => sameName(i.value, name)) ? 'C' : '';
}

function takeOffCrew(name) {
  if (sameName(skipperInput.value, name)) skipperInput.value = '';
  else if (sameName(driverInput.value, name)) driverInput.value = '';
  else crewInputs().filter(i => sameName(i.value, name)).forEach(i => i.closest('.crew-row').remove());
  topUpCrewRows();
}

function putOnCrew(name) {
  const spot = [skipperInput, driverInput, ...crewInputs()].find(i => !i.value.trim());
  if (spot) spot.value = name; else addCrewRow(name);
  topUpCrewRows();
}

function renderCrewChips() {
  const names = loadCrewNames().slice(0, 12);
  crewChips.replaceChildren(...names.map(name => {
    const role = crewRole(name);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.setAttribute('aria-pressed', String(Boolean(role)));
    if (role) {
      const tag = document.createElement('b');
      tag.textContent = role;
      chip.append(tag);
    }
    chip.append(name);
    chip.addEventListener('click', () => {
      if (role) takeOffCrew(name); else putOnCrew(name);
      renderCrewChips();
    });
    return chip;
  }));
  const last = loadHistory()[0]?.shift;
  sameCrewBtn.hidden = Boolean(shift) || !last || !roster(last).length || roster(last).every(r => crewRole(r.name) === r.role);
  crewPick.hidden = !names.length && sameCrewBtn.hidden;
}

sameCrewBtn.addEventListener('click', () => {
  const last = loadHistory()[0].shift;
  skipperInput.value = last.skipper;
  driverInput.value = last.driver;
  crewExtras.replaceChildren();
  last.crew.forEach(name => addCrewRow(name));
  topUpCrewRows();
  renderCrewChips();
});

function selectedDuty() {
  return startScreen.querySelector('input[name="duty"]:checked').value;
}

function syncDutyOther() {
  const isOther = selectedDuty() === 'Other';
  dutyOther.hidden = !isOther;
  if (isOther && !dutyOther.value) dutyOther.focus();
}

function fillStartForm(s) {
  startScreen.querySelector(`input[name="duty"][value="${s ? s.duty : 'Patrol'}"]`).checked = true;
  dutyOther.value    = s ? s.dutyOther : '';
  patrolDate.value   = s ? s.date : localDateValue();
  skipperInput.value = s ? s.skipper : '';
  driverInput.value  = s ? s.driver : '';
  crewExtras.replaceChildren();
  if (s) s.crew.forEach(name => addCrewRow(name));
  // Always at least two crew rows (four spots with skipper and driver), so
  // names skipped at the start can be filled in later
  topUpCrewRows();

  const off = s ? s.loggedOff : [];
  loggedOffMsg.hidden = !off.length;
  loggedOffMsg.textContent = off.length
    ? 'Logged off: ' + off.map(o => `${o.name} (${o.role}) ${shortTime(o.at)}`).join(' · ')
    : '';

  syncDutyOther();
  startScreen.querySelectorAll('[aria-invalid]').forEach(el => el.removeAttribute('aria-invalid'));
  startError.textContent = '';
}

function showStartScreen() {
  fillCrewNameList();
  fillStartForm(shift);
  renderCrewChips();
  renderLastPatrols();
  startBtn.textContent = shift ? 'Save & Return to Log' : 'Start Patrol';
  startCancel.hidden = !shift;
  appEl.hidden = true;
  startScreen.hidden = false;
  window.scrollTo(0, 0);
}

function showLogScreen() {
  startScreen.hidden = true;
  appEl.hidden = false;
  showTab(storeGet(TAB_KEY) || 'log');
  renderShiftSummary();
}

function renderShiftSummary() {
  // Nothing on the start screen is required, so leave out empty roles
  const crew = [
    shift.skipper && `S: ${shift.skipper}`,
    shift.driver && `D: ${shift.driver}`,
    shift.crew.length && `C: ${shift.crew.join(', ')}`
  ].filter(Boolean).join(' · ') || 'Add crew';
  const since = patrolStart(shift, logs);
  // The header shows today, so only a patrol with another date names it
  const day = shift.date === localDateValue() ? '' : ' · ' + dayLabel(shift.date);
  const strong = document.createElement('strong');
  strong.textContent = `${dutyLabel(shift)}${since ? ` since ${shortTime(since)}` : ''}${day}`;
  const names = document.createElement('span');
  names.textContent = `${crew} ✎`;
  shiftSummary.replaceChildren(strong, names);
}

const dayLabel = value => parseDateValue(value).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
// Patrols started before start times were kept fall back to their first entry
const patrolStart = (s, list) => s?.startedAt || list[0]?.timestamp;
const fmtSpan = ms => { const m = Math.max(0, Math.round(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };

function roster(s) {
  return [
    { role: 'S', name: s.skipper },
    { role: 'D', name: s.driver },
    ...s.crew.map(name => ({ role: 'C', name }))
  ].filter(r => r.name);
}

// Records who got off / on, so the log shows who was aboard when
function crewChangeText(before, after) {
  const key = n => n.toLowerCase();
  const beforeMap = new Map(roster(before).map(r => [key(r.name), r]));
  const afterMap  = new Map(roster(after).map(r => [key(r.name), r]));
  const off   = [...beforeMap.values()].filter(r => !afterMap.has(key(r.name)));
  const on    = [...afterMap.values()].filter(r => !beforeMap.has(key(r.name)));
  const moved = [...afterMap.values()].filter(r => beforeMap.has(key(r.name)) && beforeMap.get(key(r.name)).role !== r.role);

  const parts = [];
  if (off.length)   parts.push('Off: ' + off.map(r => `${r.name} (${r.role})`).join(', '));
  if (on.length)    parts.push('On: ' + on.map(r => `${r.name} (${r.role})`).join(', '));
  if (moved.length) parts.push('Now: ' + moved.map(r => `${r.name} (${r.role})`).join(', '));
  return { text: parts.length ? `Crew change — ${parts.join('. ')}.` : '', off };
}

startScreen.addEventListener('change', (e) => {
  if (e.target.name === 'duty') syncDutyOther();
});

startScreen.addEventListener('input', (e) => {
  e.target.removeAttribute('aria-invalid');
  if (e.target.matches('.crew-row input')) { topUpCrewRows(); renderCrewChips(); }
});

startCancel.addEventListener('click', showLogScreen);

startScreen.addEventListener('submit', (e) => {
  e.preventDefault();
  const clean = v => v.trim().replace(/\s+/g, ' ');
  const duty  = selectedDuty();

  // Nothing is required: crew can be added later by tapping the crew bar,
  // and a cleared date falls back to today
  const next = {
    duty,
    dutyOther: duty === 'Other' ? clean(dutyOther.value) : '',
    date:      patrolDate.value || localDateValue(),
    skipper:   clean(skipperInput.value),
    driver:    clean(driverInput.value),
    crew:      crewInputs().map(i => clean(i.value)).filter(Boolean),
    loggedOff: shift ? [...shift.loggedOff] : [],
    startedAt: shift ? shift.startedAt : new Date().toISOString()
  };
  if (!shift) storeSet(TAB_KEY, 'log'); // a new patrol opens on the log

  if (shift) {
    const change = crewChangeText(shift, next);
    if (change.text) {
      const at = new Date();
      change.off.forEach(r => next.loggedOff.push({ name: r.name, role: r.role, at: at.toISOString() }));
      addLogEntry(change.text, { timestamp: at, raw: true });
    }
  }

  shift = next;
  saveShift();
  rememberCrewNames(roster(shift).map(r => r.name));
  logs.forEach(e => fillCard(cardFor.get(e), e)); // a changed date shows on the times
  showLogScreen();
});

shiftSummary.addEventListener('click', showStartScreen);

// ── Speech Recognition ──────────────────────────────────────────────
// Push to talk: tap the microphone to start one listening session, tap Stop to
// save it. Sessions are never restarted automatically: on Android each
// restart plays the phone's start/stop tone and re-sends earlier words.
// If the phone stops listening by itself (a long silence), what was heard is
// saved and the button offers "Continue entry" to keep adding to it.
// Text is saved as a draft as it arrives, so a crash or a closed app can't
// lose what was said.
const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

if (!SpeechRecognition) {
  statusMsg.textContent =
    '⚠️ Voice entry is not supported in this browser. ' +
    'Use Chrome on Android, or Safari on iPhone/iPad.';
  dictateBtn.disabled = true;
}

const CONTINUE_WINDOW_MS = 60000;

// The microphone in the bottom bar: green to talk, red and square to stop
function setMic(state) {
  micLabel.textContent = { idle: 'Log entry', listening: 'Stop', more: 'Continue' }[state];
  dictateBtn.setAttribute('aria-label', { idle: 'Log entry: tap and speak', listening: 'Stop and save entry', more: 'Continue entry' }[state]);
  dictateBtn.classList.toggle('listening', state === 'listening');
}

let recognition = null;
let isListening = false;
let finishing   = false;
let userStopped = false;
let lastError   = null;
let baseText    = '';    // text already in the entry when continuing it
let heardText   = '';    // this session, rebuilt from every result event
let lastIsFinal = true;
let startedAt   = null;
let entryPos    = null;
let posPromise  = null;
let timerId     = null;
let wakeLock    = null;
let usePhrases  = true;
let continueEntry = null; // entry the next tap adds to, after the phone stopped listening
let continueTimer = null;

// Android sends each result as the whole phrase so far ("departing",
// "departing Botany", "departing Botany Bay"); desktop sends new pieces.
// Merge either into one clean sentence without repeats.
// Compare ignoring case and punctuation (Safari re-sends phrases re-cased)
const normWords = t => t.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

function mergeText(a, b) {
  if (!a) return b;
  const na = normWords(a), nb = normWords(b);
  if (nb.startsWith(na)) return b;      // cumulative result: the new one supersedes
  if (na.endsWith(nb)) return a;        // the last words re-sent
  return `${a} ${b}`;
}

function sessionText(results) {
  let text = '';
  for (let i = 0; i < results.length; i++) {
    const t = results[i][0].transcript.trim();
    if (t) text = mergeText(text, t);
  }
  return text;
}

const fullText = () => [baseText, heardText].filter(Boolean).join(' ').trim();

function saveDraft() {
  const text = fullText();
  if (!text) return;
  const continuing = Boolean(continueEntry && logs.includes(continueEntry));
  storeSet(DRAFT_KEY, JSON.stringify({ startedAt: startedAt.toISOString(), text, pos: entryPos, continuing }));
}

function renderLive() {
  liveText.replaceChildren();
  if (!heardText && (!baseText || baseText === 'Tasking:')) {
    liveText.textContent = baseText ? 'Listening… say the job, then where it is.' : 'Listening… speak now.';
    return;
  }
  const strong = document.createElement('span');
  strong.textContent = correctTranscript(fullText());
  liveText.append(strong);
  liveText.scrollTop = liveText.scrollHeight;
}

function tickTimer() {
  const s = Math.floor((Date.now() - startedAt) / 1000);
  liveTimer.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
  } catch { wakeLock = null; }
}

function releaseWakeLock() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

document.addEventListener('visibilitychange', () => {
  if (isListening && document.visibilityState === 'visible') requestWakeLock();
});

function clearContinue() {
  continueEntry = null;
  clearTimeout(continueTimer);
  if (!isListening) setMic('idle');
}

function beginRecording() {
  const continuing = continueEntry && logs.includes(continueEntry) ? continueEntry : null;
  baseText    = !continuing ? '' : continuing.text === TASK_BLANK ? 'Tasking:' : continuing.text.replace(/[.!?]$/, '');
  heardText   = '';
  lastIsFinal = true;
  userStopped = false;
  finishing   = false;
  lastError   = null;
  startedAt   = continuing ? continuing.timestamp : new Date();
  entryPos    = continuing ? continuing.pos || null : null;
  isListening = true;
  clearTimeout(continueTimer);

  setMic('listening');
  undoBtn.hidden = true;
  liveBox.hidden = false;
  statusMsg.textContent = '';
  renderPatrol(); // quick buttons step aside, so Stop is the only thing to hit
  renderLive();
  tickTimer();
  timerId = setInterval(tickTimer, 1000);
  requestWakeLock();

  if (!entryPos) posPromise = getPosition().then(p => { if (p) entryPos = p; return p; });

  const rec = new SpeechRecognition();
  recognition = rec;
  rec.lang            = 'en-AU'; // Australian English
  rec.interimResults  = true;    // show words as they're heard
  rec.maxAlternatives = 1;
  rec.continuous      = true;    // one session until Stop (or a long silence)

  if (usePhrases && 'phrases' in rec && window.SpeechRecognitionPhrase) {
    try {
      rec.phrases = recognitionPhrases().map(p => new SpeechRecognitionPhrase(p, 3.0));
    } catch { usePhrases = false; }
  }

  rec.onresult = (event) => {
    heardText = sessionText(event.results);
    lastIsFinal = event.results[event.results.length - 1]?.isFinal ?? true;
    renderLive();
    saveDraft();
  };

  rec.onerror = (event) => {
    if (event.error === 'aborted') return;
    if (event.error === 'phrases-not-supported') { usePhrases = false; return; }
    lastError = event.error;
  };

  rec.onend = () => {
    if (recognition === rec) recognition = null;
    if (isListening) finishRecording();
  };

  try {
    rec.start();
  } catch {
    lastError = 'start-failed';
    finishRecording();
  }
}

function finishRecording() {
  if (finishing) return;
  finishing = true;
  isListening = false;

  const continuing = continueEntry && logs.includes(continueEntry) ? continueEntry : null;
  const text = fullText();
  let entry = null;
  if (continuing && heardText) {
    continuing.text = formatText(text);
    updateEntry(continuing);
    entry = continuing;
  } else if (!continuing && text) {
    entry = addLogEntry(text, { timestamp: startedAt, pos: entryPos });
    // GPS may still be arriving — attach it when it does
    if (entry && !entry.pos && posPromise) {
      posPromise.then(p => { if (p && !entry.pos) { entry.pos = p; updateEntry(entry); } });
    }
  } else if (continuing) {
    entry = continuing;
  }
  storeRemove(DRAFT_KEY);
  resetButton();

  // The phone stopped listening by itself: offer to keep adding to this entry
  const blankTask = entry?.text === TASK_BLANK;
  if (!userStopped && entry && !lastError && !blankTask) {
    continueEntry = entry;
    setMic('more');
    statusMsg.textContent = '⏸ The phone stopped listening — what was heard is saved. Tap Continue to add more (within a minute).';
    continueTimer = setTimeout(() => { clearContinue(); statusMsg.textContent = ''; }, CONTINUE_WINDOW_MS);
    return;
  }
  clearContinue();
  if (blankTask) {
    // Nothing heard (no signal, engines, no mic): the time and place are already safe
    statusMsg.textContent = '⚠️ Tasking saved, but no words were heard. Tap the microphone to try again, or tap the entry to type.';
    return;
  }
  statusMsg.textContent = endMessage(Boolean(entry && (heardText || baseText)));
}

function endMessage(saved) {
  if (lastError === 'not-allowed' || lastError === 'service-not-allowed') {
    return saved
      ? '⚠️ Microphone stopped by the phone — what was heard has been saved.'
      : '⚠️ Microphone access denied. Allow mic access for this site (Info → Phone Setup Check).';
  }
  if (lastError === 'audio-capture') {
    return '⚠️ No microphone found. Check a headset is connected, then try again.';
  }
  if (lastError === 'network') {
    return saved
      ? '⚠️ Lost signal — what was heard has been saved.'
      : '⚠️ No signal — voice entry needs mobile data. Try again when back in range.';
  }
  if (lastError === 'no-speech') {
    return saved ? '✅ Entry saved.' : "Didn't hear anything. Tap the microphone and speak after the tone.";
  }
  return saved ? '✅ Entry saved.' : 'Nothing recorded. Tap the microphone to try again.';
}

function stopRecognition() {
  userStopped = true;
  if (recognition) {
    recognition.stop();
    // Some browsers occasionally never fire onend — don't leave it hanging
    setTimeout(() => { if (!finishing) finishRecording(); }, 2500);
  } else {
    finishRecording();
  }
}

function resetButton() {
  isListening = false;
  recognition = null;
  clearInterval(timerId);
  releaseWakeLock();
  liveBox.hidden = true;
  setMic('idle');
  renderPatrol();
}

dictateBtn.addEventListener('click', () => {
  if (isListening) {
    stopRecognition();
  } else {
    // The microphone is on every tab; what is heard shows on the Log
    if (document.getElementById('panel-log').hidden) showTab('log');
    // A tasking still without words: talk into it, not a separate entry
    const task = activeTask();
    if (!continueEntry && task?.entry.text === TASK_BLANK) continueEntry = task.entry;
    beginRecording();
  }
});

// ── Mark position ───────────────────────────────────────────────────
markBtn.addEventListener('click', async () => {
  const at = new Date();
  undoBtn.hidden = true;
  statusMsg.textContent = '📍 Getting GPS fix…';
  markBtn.disabled = true;
  const pos = await getPosition(20000);
  markBtn.disabled = false;
  if (!pos) {
    statusMsg.textContent = '⚠️ GPS unavailable — allow location access for this site.';
    return;
  }
  addLogEntry('Position marked.', { timestamp: at, pos, raw: true });
  statusMsg.textContent = `📍 Marked (±${pos.acc} m).`;
});

// ── Quick log buttons and taskings ──────────────────────────────────
// One tap saves the time straight away; the position is added when the GPS
// answers. Tasking (SurfCom gives the boat a job) also starts the microphone
// for what and where. From then until Released, everything logged belongs to
// that tasking. Which stage it is at is worked out from the log itself, so it
// survives a reload, an undo or a deleted entry.
const TASK_BLANK = 'Tasking received.';
const QUICK_TEXT = { departed: 'Departed.', arrived: 'Arrived.' };

function taskInfo(list, id) {
  const own = list.filter(e => e.task === id);
  return {
    id, own,
    entry:    own.find(e => e.kind === 'tasking'),
    released: own.find(e => e.kind === 'released')
  };
}

const taskings = list => list.filter(e => e.kind === 'tasking').map(e => taskInfo(list, e.task));
// Taskings are numbered in the order they came in, for the tag on every entry
const taskName = (id, list = logs) => `Tasking ${taskings(list).findIndex(t => t.id === id) + 1}`;
const activeTask = () => taskings(logs).findLast(t => !t.released) || null;

// The place a sentence is about: one after "at/off/near/to…" beats one just
// mentioned, and one after "from" (where a caller or another boat is) is last
const TASK_PLACES = PLACES
  .filter(p => p.lat != null && !AMBIGUOUS_NAMES.some(n => n.toLowerCase() === p.name.toLowerCase()))
  .map(p => ({ p, name: p.name.replace(' Manly', '') }))
  .sort((a, b) => b.name.length - a.name.length);

function placeIn(text) {
  const found = [];
  let rest = text;
  for (const { p, name } of TASK_PLACES) {
    let i;
    while ((i = rest.search(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'))) !== -1) {
      const before = rest.slice(0, i).trim().split(/\s+/).slice(-3).join(' ').toLowerCase();
      const rank = /\bfrom( the)?$/.test(before) ? 2 : /\b(at|off|near|to|towards|in|of|outside|around|by)( the)?$/.test(before) ? 0 : 1;
      found.push({ p, name, i, rank });
      rest = rest.slice(0, i) + '\u0000'.repeat(name.length) + rest.slice(i + name.length);
    }
  }
  return found.sort((a, b) => a.rank - b.rank || a.i - b.i)[0] || null;
}

// From the tasking itself, else the first later entry that names one
function taskPlace(task) {
  for (const e of task.own) {
    const place = e.kind && e.kind !== 'tasking' ? null : placeIn(e.text);
    if (place) return place;
  }
  return null;
}

let undoEntry = null;
let undoTimer = null;

function offerUndo(entry) {
  undoEntry = entry;
  undoBtn.hidden = false;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { undoBtn.hidden = true; statusMsg.textContent = ''; }, 20000);
}

undoBtn.addEventListener('click', () => {
  undoBtn.hidden = true;
  if (logs.includes(undoEntry)) removeEntry(undoEntry);
  statusMsg.textContent = 'Undone.';
});

function logQuick(kind) {
  const at = new Date();
  const task = kind === 'tasking' ? { id: at.toISOString() } : activeTask();
  let text = QUICK_TEXT[kind];
  if (kind === 'tasking') text = TASK_BLANK;
  if (kind === 'released') text = `Released after ${fmtSpan(at - task.entry.timestamp)}.`;
  clearContinue();
  const entry = addLogEntry(text, { timestamp: at, raw: true, kind, task: task?.id });
  const name = quickRow.querySelector(`[data-quick="${kind}"]`).textContent.replace('🚨', '').trim();
  statusMsg.textContent = `✅ ${name} logged ${shortTime(at)}`;
  getPosition(20000).then(pos => {
    if (!logs.includes(entry)) return;
    if (pos) { entry.pos = pos; updateEntry(entry); }
    else if (!isListening) statusMsg.textContent = `⚠️ ${name} logged ${shortTime(at)}, but the GPS gave no position.`;
  });
  return entry;
}

quickRow.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-quick]');
  if (!btn || isListening) return;
  // A wet double tap must not log twice
  btn.disabled = true;
  setTimeout(() => { btn.disabled = false; }, 1200);
  const entry = logQuick(btn.dataset.quick);
  if (btn.dataset.quick !== 'tasking') { offerUndo(entry); return; }
  if (!SpeechRecognition) { statusMsg.textContent = '✅ Tasking saved. Tap the entry to type the job and location.'; return; }
  continueEntry = entry;
  beginRecording();
});

// During a tasking the big button does the same as the microphone
entryBtn.addEventListener('click', () => dictateBtn.click());

taskRoute.addEventListener('click', () => {
  const place = taskPlace(activeTask());
  if (!place) return;
  showTab('tools');
  window.jobRoute.goTo(place.p);
});

// Quick buttons, tasking line and crew strip, from the log as it stands
function renderPatrol() {
  if (shift) renderShiftSummary();
  const task = activeTask();
  const show = { departed: !task, arrived: !task, tasking: !task, released: Boolean(task) };
  quickRow.querySelectorAll('[data-quick]').forEach(b => { b.hidden = !show[b.dataset.quick]; });
  entryBtn.hidden = !task;
  markBtn.hidden = Boolean(task);
  quickRow.classList.toggle('tasked', Boolean(task));
  quickRow.hidden = isListening;
  taskPanel.hidden = !task || isListening;
  if (!task) return;
  const place = taskPlace(task);
  taskLine.textContent = `🚨 ${taskName(task.id)} · ${place ? `to ${place.name}` : 'no location heard yet'} · ${fmtSpan(Date.now() - task.entry.timestamp)}`;
  taskRoute.hidden = !place || !window.jobRoute?.near(place.p);
}
setInterval(() => { if (!appEl.hidden) renderPatrol(); }, 30000);

// ── Sign off ───────────────────────────────────────────────────
// Signing off never wipes anything: the patrol moves to the last five kept on
// this phone, and its report can be sent again from the start screen.
function loadHistory() {
  try { return JSON.parse(storeGet(HISTORY_KEY)) || []; } catch { return []; }
}

finishBtn.addEventListener('click', () => {
  if (isListening) { statusMsg.textContent = 'Tap Stop first, so the entry is saved.'; return; }
  const jobs = taskings(logs).length;
  const start = patrolStart(shift, logs);
  document.getElementById('finish-facts').textContent = [
    start && fmtSpan(Date.now() - new Date(start)),
    `${logs.length} ${logs.length === 1 ? 'entry' : 'entries'}`,
    `${jobs} ${jobs === 1 ? 'tasking' : 'taskings'}`
  ].filter(Boolean).join(' · ');
  const warn = document.getElementById('finish-warn');
  warn.hidden = !activeTask();
  warn.textContent = '🚨 A tasking is still open. Keep patrolling and tap Released first, so its end time is logged.';
  document.getElementById('finish-send').hidden = !logs.length;
  document.getElementById('finish-later').textContent = logs.length ? 'Sign off, send later' : 'Sign off';
  finishMsg.textContent = `The last ${HISTORY_MAX} patrols stay on this phone.`;
  finishDialog.showModal();
});

function finishPatrol(sent) {
  if (logs.length) {
    const kept = [{ shift, logs: packLogs(logs), finishedAt: new Date().toISOString(), sent }, ...loadHistory()].slice(0, HISTORY_MAX);
    if (!storeSet(HISTORY_KEY, JSON.stringify(kept))) {
      finishMsg.textContent = "⚠️ This phone is full, so the patrol couldn't be put away. It is still open: send the report, then free up space.";
      return;
    }
  }
  logs.length = 0;
  storeRemove(STORAGE_KEY);
  logEntries.innerHTML = EMPTY_MSG;
  shift = null;
  storeRemove(SHIFT_KEY);
  clearContinue();
  undoBtn.hidden = true;
  statusMsg.textContent = '';
  finishDialog.close();
  showStartScreen();
}

document.getElementById('finish-send').addEventListener('click', async () => {
  const result = await sendReport(shift, logs);
  if (result.sent) finishPatrol(true); else finishMsg.textContent = result.message;
});
document.getElementById('finish-later').addEventListener('click', () => finishPatrol(false));
document.getElementById('finish-cancel').addEventListener('click', () => finishDialog.close());

// Start screen: a quiet line for the last patrol, earlier ones folded under it
function renderLastPatrols() {
  const history = loadHistory();
  lastPatrols.hidden = Boolean(shift) || !history.length;
  lastPatrols.replaceChildren();
  if (lastPatrols.hidden) return;
  const line = (p, i) => {
    const row = document.createElement('div');
    row.className = 'last-row';
    const label = document.createElement('span');
    label.textContent = `${i ? '' : 'Last patrol: '}${dayLabel(p.shift.date)}${p.sent ? '' : ' · report not sent'}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = p.sent ? 'Send again' : 'Send report';
    btn.addEventListener('click', async () => {
      const result = await sendReport(p.shift, unpackLogs(p.logs));
      label.textContent = result.message;
      if (!result.sent) return;
      storeSet(HISTORY_KEY, JSON.stringify(loadHistory().map(h => h.finishedAt === p.finishedAt ? { ...h, sent: true } : h)));
      btn.textContent = 'Send again';
    });
    row.append(label, btn);
    return row;
  };
  lastPatrols.append(line(history[0], 0));
  if (history.length > 1) {
    const more = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Earlier';
    more.append(summary, ...history.slice(1).map((p, i) => line(p, i + 1)));
    lastPatrols.append(more);
  }
}

// ── End-of-Shift Report ─────────────────────────────────────────────
function buildReportContent(shift, logs) {
  const today = new Date();
  const date  = shift ? parseDateValue(shift.date) : today;

  const crewLines = shift
    ? [
        'Crew on board:',
        ...roster(shift).map(r => `  ${r.role}  ${r.name}`),
        ...(shift.loggedOff.length
          ? ['Logged off:', ...shift.loggedOff.map(o => `  ${o.role}  ${o.name} (off ${shortTime(o.at)})`)]
          : [])
      ]
    : [];

  const jobs = taskings(logs);
  const jobLines = jobs.flatMap((t, i) => [
    `  ${i + 1}. ${t.entry.text.replace(/^Tasking: ?/, '')}`,
    '     ' + [
      `Tasked ${shortTime(t.entry.timestamp)}`,
      t.released ? `Released ${shortTime(t.released.timestamp)} (${fmtSpan(t.released.timestamp - t.entry.timestamp)})` : 'Release not logged'
    ].join(' · ')
  ]);

  const header = [
    '========================================',
    '    SURF RESCUE 30 PATROL SHIFT LOG',
    '========================================',
    ...(shift ? [`Duty     : ${dutyLabel(shift)}`] : []),
    `Date     : ${date.toLocaleDateString('en-AU', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}`,
    `Generated: ${today.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}`,
    `Total entries: ${logs.length}`,
    ...(crewLines.length ? ['----------------------------------------', ...crewLines] : []),
    ...(jobs.length ? ['----------------------------------------', `Taskings: ${jobs.length}`, ...jobLines] : []),
    '========================================',
    ''
  ].join('\n');

  const body = logs.map((entry, i) =>
    `[${String(i + 1).padStart(3, '0')}] ${formatTimestamp(entry.timestamp)}${entry.task ? `  [${taskName(entry.task, logs).toUpperCase()}]` : ''}\n      ${entry.text}` +
    (entry.pos ? `\n      Pos: ${positionLine(entry.pos)}` : '')
  ).join('\n\n');

  const footer = [
    '',
    '========================================',
    '           END OF SHIFT REPORT',
    '========================================',
    ''
  ].join('\n');

  return header + body + footer;
}

function downloadReport(content, filename) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Shares the report, or downloads it where sharing isn't available
async function sendReport(shift, logs) {
  const patrolDay = shift ? parseDateValue(shift.date) : new Date();
  const dateStr   = patrolDay.toLocaleDateString('en-AU', {
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).replace(/\//g, '-'); // e.g. 09-03-2026
  const content  = buildReportContent(shift, logs);
  const filename = `Surf_Log_${dateStr}.txt`;

  // ── Try Web Share API first (mobile-native share sheet) ──
  if (navigator.share) {
    try {
      await navigator.share({ title: `Surf Rescue 30 Patrol Log – ${dateStr}`, text: content });
      return { sent: true, message: '✅ Report sent' };
    } catch (err) {
      // User cancelled the share dialog — don't fall through to download
      if (err.name === 'AbortError') return { sent: false, message: 'Not sent: sharing was cancelled.' };
    }
  }
  // ── Fallback: .txt download ──
  downloadReport(content, filename);
  return { sent: true, message: `📥 Report downloaded as "${filename}"` };
}

// ── Startup ─────────────────────────────────────────────────────────
loadShift(); // first: entry times depend on the patrol's date
loadLogsFromStorage();

// A draft left behind means the page closed mid-recording — save it now
(() => {
  try {
    const draft = JSON.parse(storeGet(DRAFT_KEY));
    if (draft && draft.text) {
      const when = new Date(draft.startedAt);
      // Closed during "Continue entry": update that entry rather than add a copy
      const existing = draft.continuing && logs.find(e => e.timestamp.getTime() === when.getTime());
      if (existing) {
        existing.text = formatText(`${draft.text} [recovered]`);
        updateEntry(existing);
      } else {
        addLogEntry(`${draft.text} [recovered]`, { timestamp: when, pos: draft.pos });
      }
      statusMsg.textContent = '⚠️ Recovered an entry that was being recorded when the app closed.';
    }
  } catch { /* unreadable draft — nothing to recover */ }
  storeRemove(DRAFT_KEY);
})();

renderPatrol();
document.addEventListener('DOMContentLoaded', renderPatrol); // route.js has loaded by then
if (shift) showLogScreen(); else showStartScreen();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // The app opens from the copy on the phone (sw.js); a new version installs
  // in the background and is used from the next open. A Home Screen app often
  // resumes instead of reloading, so also check when it comes back on screen.
  navigator.serviceWorker.register('sw.js').then(reg => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
  }).catch(() => {});
}
