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
  // Read off a recording of Deckee set to a 4.5 m craft (Dec 2026): green up to
  // 0.9 m, yellow 1.0-1.6 m, red from 2.0 m (nothing seen between, so red starts
  // at 1.7); wind yellow from 31 km/h, red from 49 km/h. Not yet checked by the
  // skipper for our boat: change the numbers here.
  seaLimits: { risky: { waves: 1.0, wind: 17 }, dangerous: { waves: 1.7, wind: 26 } }, // metres, knots
  // Forecast point just offshore of Malabar, inside the patrol area
  forecastPoint: { lat: -33.97, lon: 151.27, name: 'off Malabar' }
};
