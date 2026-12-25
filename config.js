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
  // Waves (metres, wind waves and swell together) set by the crew for the 7.6 m
  // boat, Dec 2026. Wind (knots) is where Deckee turned yellow and red; BOM's
  // strong wind warning also starts at 26. A day with a BOM wind warning is never green. Change the numbers here.
  seaLimits: { risky: { waves: 2.0, wind: 17 }, dangerous: { waves: 2.7, wind: 26 } },
  // Forecast point just offshore of Malabar, inside the patrol area
  forecastPoint: { lat: -33.97, lon: 151.27, name: 'off Malabar' }
};
