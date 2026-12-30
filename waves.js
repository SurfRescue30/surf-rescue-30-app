/* Highest of three wave forecasts for each hour.
   Loaded by the app and by data-scripts/fetch_weather.mjs.
   Checked against the Sydney wave buoy, 23-30 Dec 2026 (126 hours, one gale):
   with seas of 2.5 m or more, one forecast alone read over 0.5 m low in 31% of
   hours; the highest of three did in 14%, but read over 0.5 m high in 34%, up
   from 11%. Asking for squares further out to sea overshot by 0.8 m on average. */
(function () {
  const EXTRA_MODELS = ['ncep_gfswave025', 'gwam'];
  const EXTRA_QUERY = `&hourly=wave_height,wave_direction,wave_period&models=${EXTRA_MODELS.join(',')}`;

  // Height, direction and period all come from whichever forecast is highest.
  // Without usable extra forecasts, the main one is returned as it was.
  function highest(sea, extra) {
    const h = sea?.hourly, x = extra?.hourly;
    if (!h?.wave_height || !x?.time) return sea;
    const models = EXTRA_MODELS.filter(m => x[`wave_height_${m}`]);
    if (!models.length) return sea;
    const at = new Map(x.time.map((t, k) => [t, k]));
    const out = { ...h, wave_height: [...h.wave_height] };
    for (const f of ['wave_direction', 'wave_period']) if (h[f]) out[f] = [...h[f]];
    h.time.forEach((t, j) => {
      const k = at.get(t);
      if (k === undefined) return;
      for (const m of models) {
        const v = x[`wave_height_${m}`][k];
        if (v == null || (out.wave_height[j] != null && v <= out.wave_height[j])) continue;
        out.wave_height[j] = v;
        for (const f of ['wave_direction', 'wave_period']) if (out[f]) out[f][j] = x[`${f}_${m}`]?.[k] ?? out[f][j];
      }
    });
    return { ...sea, hourly: out };
  }

  const api = { EXTRA_QUERY, highest };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.Waves = api;
})();
