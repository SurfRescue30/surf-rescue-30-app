# Surf Rescue 30 — Patrol Log

Mobile-first voice log and toolkit for the Surf Rescue 30 offshore rescue boat (Malabar, Sydney). Plain HTML/CSS/JS served as static files (GitHub Pages). No build step, no framework, no server. BOM and WillyWeather data come from a scheduled GitHub workflow that publishes `weather.json` to the `weather-data` branch.

- Repo: https://github.com/SurfRescue30/surf-rescue-30-app (moved from PaceyMia/surf-rescue-log, Oct 2026)
- Live app: https://surfrescue30.github.io/surf-rescue-30-app/
- Weather data: https://raw.githubusercontent.com/SurfRescue30/surf-rescue-30-app/weather-data/weather.json
- Stakeholder app guide: https://claude.ai/artifact/KcQsu3EAdzrB7qeMDWwYVr

## Constraints that drive every change
- **Used on a boat.** Direct sunlight (high contrast only), wet fingers (≥48px targets, every swipe has a button equivalent), patchy signal.
- **Must never lose an entry.** Recording saves a draft as words arrive; entries, shift and draft live in localStorage and survive reloads, screen lock and the app being closed.
- **Devices:** mix of iPhone and Android, plus an iPad on the boat. Check layouts at 390px and 820px wide.
- **Look:** white cards on a pale grey page, sentence-case headings, thin lines, flat buttons with one solid colour for the main action; red/yellow header and solid-red warnings stay. Colours are variables at the top of `style.css`. Few words on every screen: no filler or explanations of the obvious, but keep safety warnings whole (crew request, Jan 2027). Keep the log compact (crew request): it's the one screen where more entries beat more white space.
- `en-AU` speech, Australian spelling, 24-hour times in the log.

## Files
| File | Role |
|---|---|
| `index.html` / `style.css` | Start screen, tabs (Log, Weather, Tools, Info), edit and sign-off dialogs. The page scrolls; the red/yellow header scrolls away and `#sticky-top` (boundary bar) stays pinned; `#bottom-bar` (tabs either side of a big centred microphone, Matt's choice, Dec 2026) is pinned on every tab, with the quick log buttons above it on the Log |
| `script.js` | Log, shift/crew (tap names used before), recording, tabs, quick buttons and taskings, sign off, report |
| `vocab.js` | Transcript clean-up: place names, mishearings, marine terms, 12/24h times. Phrase hints for Chrome |
| `places.js` | Generated place list (Central Coast → Illawarra) with OSM coordinates; `confirmed:false` = nickname for the skipper to check |
| `geo.js` | DDM/DMS formatting, distance/bearing, position parsing, and `describePlace()` using the crew-ticked job-route list (`route-places.js`) plus the clubs in `SHARED_BEACHES` and Kurnell: entries show a place ("0.8 NM off Maroubra"), not GPS numbers, because the skipper copies them onto a paper log (Dec 2026). Off the open coast it names what the boat is level with, skips names inside the bay and harbour, and lets a main beach beat a slightly closer small point (Coogee, not Dolphins Point); on beaches shared by clubs (`SHARED_BEACHES`: Bondi, Maroubra, Cronulla) it names the club straight in from the boat. The numbers are always saved, shown when an entry is tapped and listed at the end of the report |
| `tide.js` / `tide-constants.js` | Fort Denison tide predictions on the phone (harmonic constants with nodal corrections). Refit yearly: `python3 data-scripts/fit_tides.py h333.csv tide-constants.js` with https://uhslc.soest.hawaii.edu/data/csv/fast/hourly/h333.csv |
| `moon.js` | Moon phase, % lit, rise/set and an SVG moon drawn as seen from Sydney (waxing lit on the left), all on the phone |
| `coast.js` | Generated coastline + outcrops (South Head → Cape Baily), pre-computed 2 NM / warning lines, and the detailed navigable-water grid for routing (Figure Eight Pools → Long Reef, harbour, Botany Bay/Georges River, Port Hacking) |
| `coast-outer.js` | Generated coarse 100 m land/water grid + simplified shoreline, Newcastle → Scarborough, for approximate routes outside the detailed area (`fetch_outer.sh`, `build_outer.py`) |
| `route-places.js` | Generated job-route place list: the crew's ticks in the "SR30 Route Locations" artifact (https://claude.ai/artifact/4dmjAm3EPZgCmwNwXfLKSC). `data-scripts/route-candidates.json` + `route-picks.json` → `node data-scripts/build_route_places.mjs data-scripts/route-picks.json` |
| `geofence.js` | 2 NM boundary alarm (watchPosition) and SVG map |
| `route.js` | Job route by water: detailed (A* on the coast.js grid; 50 m off land, 25 m in estuaries) when both ends are in the detailed area, else approximate on the coarse grid (straight line if clear of land). Depth/tide warning box for river and estuary water. Searchable From/To pickers, courses, time at speed, route map |
| `setup.js` | Phone setup check: mic / location / notification permissions with one-tap request |
| `weather.js` | Sydney-only warnings (badge, plus one folded line on the Weather, Log and start screens that unfolds in place; crew request, Dec 2026) and Sydney Coast BOM forecast from `weather.json`; one page, no sub-tabs (crew decision, Dec 2026): warnings line, boating forecast (must stay at the top: crew request, Jan 2027; carries the update time and any "Worse than forecast" line: wind only when a reading is 18 kn or more and 5 over, checked against 152 Kurnell readings, Jan 2027), "Last live readings" of wind and waves (not "Measured": the crew didn't know what it meant; named by place only, "Offshore Sydney buoy", "Little Bay" or "Kurnell", never how far away: crew request, Jan 2027) with a small Refresh that says whether it found anything newer (tap the readings for notes), sun/moon/water (the sea temperature is from a model: no live sea thermometer is open to us yet; no "estimated" wording on it: crew request, Jan 2027), 24 h, map; each figure is shown once, and so is the BOM text: one folded line under the forecast for the chosen day (crew request, Jan 2027); 5-day Coastal Boating Forecast card (day picker, hour slider, moving sea with the boat to scale, wind dial, avg/max height bar, no buttons on the picture (crew decision, Dec 2026: it just runs); card styled after Deckee's clean layout (white, one slider that is also the colour bar, thin morning/afternoon lines on day tiles, which with the "Biggest" line cover 04:00 to 22:00 only (crew request, Jan 2027), BOM text folded away; no "About this forecast" or "the skipper decides" text: crew request, Jan 2027; limits are in `config.js` and the app guide); no launch-ramp advice and no outside source named in the conditions wording (crew decision, Dec 2026; sources are in the `config.js` comments); `wave_height` split into swell and wind waves, chop, whitecaps from 11 kn, spray from 20 kn, one lightning flash per 7 s; drawn at about 30 frames a second only while on screen, still with Reduce Motion; max = 2×; green/yellow/red from `seaLimits` in `config.js`, upper end of WA/NSW/BOM guides, at the crew's request; ride text scaled from the NSW 6 m table; the boat is Surf Rescue 30, drawn capsized on red), tide ("Near high/low" within the estimate's margin), 24 h strip; sun/first/last light and a Moon tile computed locally; night hours in the 24 h strip are shaded with the moon (if up) or a star for dark sky; Sydney times convert with the right AEST/AEDT offset; wind units (kn/km/h) remembered; one Windy map (wind/waves/radar pills change its layer, full-screen button for pinch zoom) loaded only when scrolled to; data prefetched at start-up and a loading screen until it's in |
| `waves.js` | Takes the highest of three wave forecasts for each hour; used by `weather.js` and `fetch_weather.mjs`. The buoy check behind it is in the file |
| `tools.js` | Speed/distance/time calculator, fuel range (rule of thirds) |
| `config.js` | `dataUrl` (raw URL of `weather.json`), forecast point (must stay offshore, with `cell_selection=sea`: at 151.27 the wind came from a land cell and read half the real strength) |
| `sw.js` / `manifest.webmanifest` / `icons/` | App shell cache (cache-first, so it opens instantly on one bar; a new version installs in the background and is used from the next open), Home Screen install |
| `.github/workflows/weather-data.yml` + `data-scripts/fetch_weather.mjs` | Every 30 min (see Known gaps): measured wind (BOM IDN60920: Little Bay, Kurnell) and the Sydney offshore wave buoy (AODN; no inshore buoys: Collaroy was removed at the crew's request, Jan 2027), BOM coastal/local waters forecasts and current NSW warning products via BOM's anonymous FTP, WillyWeather via API (repo secret `WW_API_KEY`), published to the `weather-data` branch |
| `data-scripts/` | Regenerate `places.js` and `coast.js` from OpenStreetMap; build `weather.json` |

Storage keys: `surfPatrolLogs`, `surfPatrolShift`, `surfPatrolCrewNames`, `surfPatrolHistory` (last 5 signed-off patrols), `surfPatrolDraft`, `surfPatrolTab`, `surfPatrolBoundaryAlarm`, `surfPatrolFuel`, `surfPatrolUnits`, `surfPatrolRoute`, `surfPatrolWx` / `surfPatrolFeed` (weather caches).

**Bump `CACHE` in `sw.js` on every change to an app file** — the app opens from the phone's copy, so without a bump the change never reaches crew phones. When adding a file the app loads, also add it to `SHELL`.

Never use `confirm()`/`alert()`: browsers label them with the site address. Use `askConfirm()` (in-app dialog) or a status message.

## Recording behaviour
Push to talk: one tap starts one recognition session, the next tap stops and saves it. Never restart sessions automatically — on Android every start plays the phone's tone and re-sends earlier words. The transcript is rebuilt from the session's full `event.results` on every event and merged so Android's cumulative results ("departing", "departing Botany", …) don't repeat. If the phone ends the session itself (long silence), what was heard is saved and the microphone offers "Continue" for 60 s, which appends to that same entry. Entries are timestamped at the start of recording and get a GPS position if available.

## Quick buttons and taskings
Departed (leaving), Arrived (a planned stop, or the job) and 🚨 Tasking (SurfCom gives the boat a job). Each saves the time at once and adds the position when the GPS answers; all but Tasking offer Undo. Tasking saves first, then starts the microphone for what and where; the heard place shows on the tasking line with a Route button if it is within 0.5 NM of a place on the job-route list, until Arrived is tapped. Departed and Arrived never move or change; only the third button switches, Tasking to Released. During a tasking Arrived means reached the job, so there is no separate On scene button, and no second Log entry button: the microphone is the only one (one name, one job, one place per button; crew decision, Dec 2026). The stage is worked out from the log (`kind` and `task` on entries), never stored separately; everything logged until Released carries the tasking's id, a red bar and a "Tasking 1" tag, also in the report. Sign Off replaces New Patrol and End of Shift: it never wipes, it moves the patrol to `surfPatrolHistory`. Keep the archive low-key (crew request): one "Last patrol" line on the start screen.

Crew names are not asked for when a patrol starts (crews skipped it every time, Dec 2026); they can still be added by tapping the patrol strip. Mark was removed: a log entry already saves time and position.

## Known gaps (Oct 2026)
- Dictation needs signal (Chrome/Safari speech is server-based). The app itself opens offline.
- iOS Safari speech in continuous mode is untested on a real device; restarts may need a tap.
- The boundary alarm only runs while the app is open on screen (web apps get no background GPS). Notifications on iPhone/iPad need the app added to the Home Screen.
- Boundary data covers South Head → Cape Baily only; Botany Bay interior is excluded (all within 2 NM).
- BOM's website refuses automated requests; only use the FTP service for BOM files. Don't spoof a browser user agent.
- GitHub's own schedule starts the "every 30 min" weather job only about every 7 hours, so a free cron-job.org timer (Mia's account) starts it every 30 min instead (since 30 Dec 2026). It uses a GitHub key that expires about December 2027; if the timer stops, readings go hours old and the app says so after 2 h. A branch push runs the job as a rehearsal; only `main` publishes.
- WillyWeather field names in `fetch_weather.mjs` need checking against the first live response once `WW_API_KEY` is set.

## Stakeholder app guide
An annotated walkthrough of every screen lives at https://claude.ai/artifact/KcQsu3EAdzrB7qeMDWwYVr (owner: Mia). Keep it current: after any UI change, update the matching entry in `docs/guide/components.mjs` (what / how to use / data / note), then

    node docs/guide/build-guide.mjs <scratchpad>/app-guide.html

and republish that file to the same artifact. The generator drives the real app with example data, screenshots each screen and places the numbered markers by measuring each component's selector; it warns about any selector it can't find.

## Verifying changes
Speech can't be driven in headless Chromium, so the smoke test injects a fake `SpeechRecognition`, fake GPS, and mocked weather/relay responses:

    node .claude/skills/verify-app/scripts/smoke.mjs

Use the `verify-app` skill for the full procedure.
