/* ── Surf Patrol Log – config.js ──
   dataUrl: weather.json published every 30 minutes by the "Weather data"
   GitHub workflow (BOM forecasts and warnings, WillyWeather when the
   WW_API_KEY repo secret is set). The model forecast and live maps work
   without it.
*/
const APP_CONFIG = {
  dataUrl: 'https://raw.githubusercontent.com/SurfRescue30/surf-rescue-30-app/weather-data/weather.json',
  // Drawn to scale on the Coastal Boating Forecast wave (length in metres)
  boat: { length: 7.6 }, // Noosa Cat 2400, as on the Info tab
  // Forecast colours: yellow or red from either figure, whichever is worse.
  // Upper end of the published guides for a 7.6 m boat, as the crew asked
  // (experienced crew, Dec 2026):
  // - Waves (metres, wind waves and swell together): WA Transport's "Weather or
  //   Not" gives caution/unsafe at 2/3 m for 5 m boats and 3/4 m for 10 m boats;
  //   between them, 7.6 m comes to 2.5/3.5
  // - Wind (knots): 18 is the top of WA's range for boats over 5 m; 26 is where
  //   BOM's strong wind warning starts (WA says over 20 is unsafe)
  // A BOM strong wind warning day is at least yellow; a gale warning day is red.
  seaLimits: { risky: { waves: 2.5, wind: 18 }, dangerous: { waves: 3.5, wind: 26 } },
  // Where to launch. STARTING GUESSES, not set by the skipper: no published
  // figures exist for the Malabar ramp. What is known: it's a single lane with a
  // steep drop-off at the end that makes low tide hard, and the boat owners' club
  // says south-easterly wind is worst there. Tide in metres (Fort Denison).
  // botanyNm: by water from the Port Botany ramp to off Malabar (this app's route)
  launch: { minTide: 0.6, careWaves: 1.5, maxWaves: 2.5, seWind: 15, botanyNm: 6 },
  // Forecast point just offshore of Malabar, inside the patrol area
  forecastPoint: { lat: -33.97, lon: 151.27, name: 'off Malabar' }
};
