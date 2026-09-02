// tools.js
// Tool schemas (OpenAI-style function definitions) + implementations, backed by
// real public APIs that work from a browser with no API key:
//
//   USGS Water Services   waterservices.usgs.gov   streamgage data + site search
//   Open-Meteo            open-meteo.com            precipitation, weather, geocoding
//   NWS / weather.gov     api.weather.gov          active flood alerts
//   NOAA NWPS             api.water.noaa.gov       river stage observations + forecast
//
// Every implementation is wrapped so a network/CORS failure returns
// { error: "..." } instead of throwing, and the USGS streamgage calls fall back
// to synthetic values so the demo still works offline.

// Seed stations, used only as an offline fallback for search_stations.
export const STATIONS = {
  "01646500": { name: "Potomac River near Washington, DC (Little Falls Pump Sta)", state: "MD" },
  "01638500": { name: "Potomac River at Point of Rocks, MD", state: "MD" },
  "03069500": { name: "Elk River at Sutton, WV", state: "WV" },
  "07010000": { name: "Mississippi River at St. Louis, MO", state: "MO" },
  "08074500": { name: "Buffalo Bayou at Houston, TX", state: "TX" },
  "11446500": { name: "American River at Fair Oaks, CA", state: "CA" },
  "11447650": { name: "Sacramento River at Freeport, CA", state: "CA" },
};

// --------------------------------------------------------------------------- //
// tool schemas                                                               //
// --------------------------------------------------------------------------- //

export const toolDefs = [
  {
    type: "function",
    function: {
      name: "geocode_place",
      description: "Resolve a place name (city, town, landmark) to latitude/longitude and its timezone.",
      parameters: {
        type: "object",
        properties: { place: { type: "string", description: "e.g. 'Fremont, CA' or 'Washington, DC'" } },
        required: ["place"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_stations",
      description:
        "Find USGS streamgage stations in a US state, optionally filtered by a name substring (river or place). " +
        "Returns 8-digit site codes to use with the gage/flow/temperature tools.",
      parameters: {
        type: "object",
        properties: {
          state: { type: "string", description: "Two-letter US state code, required, e.g. CA, MD, DC" },
          query: { type: "string", description: "Optional name filter, e.g. 'Potomac' or 'Sacramento'" },
        },
        required: ["state"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_gage_height",
      description: "Most recent gage height (water surface elevation, feet) for a USGS 8-digit site code.",
      parameters: {
        type: "object",
        properties: { siteCode: { type: "string", description: "8-digit USGS site code, e.g. 01646500" } },
        required: ["siteCode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_streamflow",
      description: "Most recent streamflow / discharge (cubic feet per second) for a USGS 8-digit site code.",
      parameters: {
        type: "object",
        properties: { siteCode: { type: "string", description: "8-digit USGS site code" } },
        required: ["siteCode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_water_temperature",
      description: "Most recent water temperature (degrees Celsius) for a USGS 8-digit site code.",
      parameters: {
        type: "object",
        properties: { siteCode: { type: "string", description: "8-digit USGS site code" } },
        required: ["siteCode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_precipitation",
      description:
        "Total precipitation at a place over the last N days (default 30), plus the wettest single day. " +
        "Use this for questions about rainfall.",
      parameters: {
        type: "object",
        properties: {
          place: { type: "string", description: "Place name, e.g. 'Fremont, CA'" },
          days: { type: "number", description: "Look-back window in days, 1-92. Default 30." },
        },
        required: ["place"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_weather",
      description: "Current conditions at a place: temperature, precipitation rate, humidity, wind speed.",
      parameters: {
        type: "object",
        properties: { place: { type: "string", description: "Place name" } },
        required: ["place"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_flood_alerts",
      description: "Active flood-related watches, warnings, and advisories from the US National Weather Service for a state.",
      parameters: {
        type: "object",
        properties: { state: { type: "string", description: "Two-letter US state code, e.g. TX" } },
        required: ["state"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_river_forecast",
      description:
        "Observed and forecast river stage/flow from NOAA's National Water Prediction Service for a gauge id " +
        "(NWS location id, e.g. GNVW2, or a USGS site code). Best effort — not every gauge is covered.",
      parameters: {
        type: "object",
        properties: { gaugeId: { type: "string", description: "NWS location id or USGS site code" } },
        required: ["gaugeId"],
      },
    },
  },
];

// --------------------------------------------------------------------------- //
// fetch helpers                                                              //
// --------------------------------------------------------------------------- //

async function getJson(url, { timeout = 8000, headers } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

async function getText(url, { timeout = 10000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// --------------------------------------------------------------------------- //
// geocoding (Open-Meteo)                                                     //
// --------------------------------------------------------------------------- //

async function geocode(place) {
  const url =
    "https://geocoding-api.open-meteo.com/v1/search" +
    `?name=${encodeURIComponent(place)}&count=1&language=en&format=json`;
  const data = await getJson(url);
  const hit = data?.results?.[0];
  if (!hit) throw new Error(`could not geocode "${place}"`);
  return {
    name: [hit.name, hit.admin1, hit.country_code].filter(Boolean).join(", "),
    lat: hit.latitude,
    lon: hit.longitude,
    timezone: hit.timezone,
  };
}

// --------------------------------------------------------------------------- //
// USGS streamgage instantaneous values                                       //
// --------------------------------------------------------------------------- //

async function usgsLatest(siteCode, parameterCd) {
  const url =
    "https://waterservices.usgs.gov/nwis/iv/?format=json" +
    `&sites=${encodeURIComponent(siteCode)}&parameterCd=${parameterCd}&siteStatus=all`;
  const data = await getJson(url);
  const series = data?.value?.timeSeries?.[0];
  const point = series?.values?.[0]?.value?.[0];
  if (!point) throw new Error("no recent data for this site/parameter");
  return {
    source: "usgs",
    siteCode,
    siteName: series?.sourceInfo?.siteName ?? STATIONS[siteCode]?.name ?? "unknown",
    value: num(point.value),
    unit: series?.variable?.unit?.unitCode ?? "",
    observedAt: point.dateTime,
  };
}

function synthetic(siteCode, kind) {
  const bases = { height: 3.7, flow: 4200, temp: 14 };
  const spans = { height: 0.6, flow: 800, temp: 3 };
  const units = { height: "ft", flow: "ft3/s", temp: "degC" };
  const swing = (Math.sin(Date.now() / 6e5) + 1) * spans[kind];
  return {
    source: "synthetic-fallback",
    siteCode,
    siteName: STATIONS[siteCode]?.name ?? "unknown",
    value: num((bases[kind] + swing).toFixed(2)),
    unit: units[kind],
    observedAt: new Date().toISOString(),
  };
}

async function usgsWithFallback(siteCode, parameterCd, kind) {
  try {
    return await usgsLatest(siteCode, parameterCd);
  } catch (e) {
    return { ...synthetic(siteCode, kind), note: `USGS call failed (${e.message}); using fallback` };
  }
}

// --------------------------------------------------------------------------- //
// USGS site search (RDB tab-delimited)                                       //
// --------------------------------------------------------------------------- //

const siteCache = new Map();

function parseRdb(text) {
  const lines = text.split(/\r?\n/).filter((l) => l && !l.startsWith("#"));
  if (lines.length < 3) return [];
  const header = lines[0].split("\t");
  // lines[1] is a column-width spec line ("5s\t15s\t...") — skip it.
  return lines.slice(2).map((line) => {
    const cols = line.split("\t");
    const row = {};
    header.forEach((h, i) => (row[h] = cols[i]));
    return row;
  });
}

async function usgsStreamSites(stateCd) {
  const key = stateCd.toLowerCase();
  if (siteCache.has(key)) return siteCache.get(key);
  const url =
    "https://waterservices.usgs.gov/nwis/site/?format=rdb" +
    `&stateCd=${key}&siteType=ST&siteStatus=active&hasDataTypeCd=iv`;
  const rows = parseRdb(await getText(url));
  const sites = rows
    .filter((r) => r.site_no && r.station_nm)
    .map((r) => ({ siteCode: r.site_no, name: r.station_nm, state: key.toUpperCase() }));
  siteCache.set(key, sites);
  return sites;
}

// --------------------------------------------------------------------------- //
// implementations                                                            //
// --------------------------------------------------------------------------- //

export const toolImpls = {
  async geocode_place({ place }) {
    try {
      return await geocode(place);
    } catch (e) {
      return { error: e.message };
    }
  },

  async search_stations({ state, query } = {}) {
    const st = String(state || "").trim();
    if (!/^[A-Za-z]{2}$/.test(st)) return { error: "need a two-letter US state code, e.g. CA" };
    const q = String(query || "").trim().toLowerCase();

    let sites;
    try {
      sites = await usgsStreamSites(st);
    } catch (e) {
      // offline fallback: filter the seed list
      sites = Object.entries(STATIONS)
        .filter(([, s]) => s.state.toUpperCase() === st.toUpperCase())
        .map(([code, s]) => ({ siteCode: code, name: s.name, state: s.state }));
      if (!sites.length) return { error: `station search failed (${e.message}) and no seed data for ${st.toUpperCase()}` };
    }

    const matched = q ? sites.filter((s) => s.name.toLowerCase().includes(q)) : sites;
    return {
      state: st.toUpperCase(),
      query: q || null,
      count: matched.length,
      stations: matched.slice(0, 10),
      truncated: matched.length > 10,
    };
  },

  get_gage_height: ({ siteCode }) => usgsWithFallback(siteCode, "00065", "height"),
  get_streamflow: ({ siteCode }) => usgsWithFallback(siteCode, "00060", "flow"),
  get_water_temperature: ({ siteCode }) => usgsWithFallback(siteCode, "00010", "temp"),

  async get_precipitation({ place, days = 30 }) {
    try {
      const g = await geocode(place);
      const n = Math.max(1, Math.min(92, Math.round(days || 30)));
      const url =
        "https://api.open-meteo.com/v1/forecast" +
        `?latitude=${g.lat}&longitude=${g.lon}` +
        `&daily=precipitation_sum&past_days=${n}&forecast_days=1&timezone=auto`;
      const data = await getJson(url);
      const times = data?.daily?.time ?? [];
      const vals = data?.daily?.precipitation_sum ?? [];
      const unit = data?.daily_units?.precipitation_sum ?? "mm";
      const total = vals.reduce((a, b) => a + (b ?? 0), 0);

      let wi = -1,
        wm = -Infinity;
      vals.forEach((v, i) => {
        if ((v ?? 0) > wm) {
          wm = v ?? 0;
          wi = i;
        }
      });

      return {
        place: g.name,
        fromDate: times[0],
        toDate: times[times.length - 1],
        periodDays: times.length,
        totalPrecipitation: { value: num(total.toFixed(1)), unit },
        wettestDay: wi >= 0 ? { date: times[wi], amount: { value: num(wm.toFixed(1)), unit } } : null,
      };
    } catch (e) {
      return { error: e.message };
    }
  },

  async get_weather({ place }) {
    try {
      const g = await geocode(place);
      const url =
        "https://api.open-meteo.com/v1/forecast" +
        `?latitude=${g.lat}&longitude=${g.lon}` +
        "&current=temperature_2m,precipitation,relative_humidity_2m,wind_speed_10m&timezone=auto";
      const data = await getJson(url);
      const c = data?.current ?? {};
      const u = data?.current_units ?? {};
      return {
        place: g.name,
        observedAt: c.time,
        temperature: { value: num(c.temperature_2m), unit: u.temperature_2m ?? "" },
        precipitation: { value: num(c.precipitation), unit: u.precipitation ?? "" },
        humidity: { value: num(c.relative_humidity_2m), unit: u.relative_humidity_2m ?? "" },
        windSpeed: { value: num(c.wind_speed_10m), unit: u.wind_speed_10m ?? "" },
      };
    } catch (e) {
      return { error: e.message };
    }
  },

  async get_flood_alerts({ state }) {
    const st = String(state || "").toUpperCase();
    if (!/^[A-Z]{2}$/.test(st)) return { error: "need a two-letter US state code" };
    try {
      const data = await getJson(`https://api.weather.gov/alerts/active?area=${st}`, {
        headers: { Accept: "application/geo+json" },
      });
      const alerts = (data?.features ?? [])
        .map((f) => f.properties || {})
        .filter((p) => /flood/i.test(p.event || ""))
        .map((p) => ({
          event: p.event,
          severity: p.severity,
          area: p.areaDesc,
          headline: p.headline,
          effective: p.effective,
          expires: p.expires,
        }));
      return { state: st, count: alerts.length, alerts: alerts.slice(0, 10) };
    } catch (e) {
      return { error: e.message };
    }
  },

  async get_river_forecast({ gaugeId }) {
    const id = String(gaugeId || "").trim();
    if (!id) return { error: "need an NWS location id or USGS site code" };
    try {
      const base = `https://api.water.noaa.gov/nwps/v1/gauges/${encodeURIComponent(id)}`;
      const meta = await getJson(base);
      const sf = await getJson(`${base}/stageflow`);

      const obs = sf?.observed?.data ?? [];
      const fct = sf?.forecast?.data ?? [];
      const last = obs[obs.length - 1];
      let peak = null;
      for (const d of fct) if (!peak || num(d.primary) > num(peak.primary)) peak = d;

      return {
        gaugeId: id,
        name: meta?.name ?? null,
        river: meta?.reach?.name ?? meta?.river ?? null,
        floodStage: num(meta?.flood?.stages?.major ?? meta?.flood?.stage) ,
        latestObserved: last
          ? { value: num(last.primary), unit: sf?.observed?.primaryUnits ?? "", at: last.validTime }
          : null,
        forecastPeak: peak
          ? { value: num(peak.primary), unit: sf?.forecast?.primaryUnits ?? "", at: peak.validTime }
          : null,
      };
    } catch (e) {
      return { error: `NWPS lookup failed: ${e.message}` };
    }
  },
};
