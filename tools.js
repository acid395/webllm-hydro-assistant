// tools.js
// Tool schemas (OpenAI-style function definitions) + implementations, backed by
// real public APIs that work from a browser with no API key:
//
//   USGS Water Services   waterservices.usgs.gov   streamgage data + site search
//   Open-Meteo            open-meteo.com           precipitation, weather, geocoding
//   Open-Meteo Flood      flood-api.open-meteo.com GloFAS river discharge + forecast
//   NWS / weather.gov     api.weather.gov          active flood alerts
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
        "Total precipitation at a place over the last N days (default 30), cross-checked against two " +
        "independent sources (a near-real-time blend and an ERA5 reanalysis) so you can see whether they " +
        "agree, plus the wettest single day. Use this for rainfall questions. Call it ONCE per question — " +
        "it already returns both sources' totals; calling it again with a different 'days' value does not " +
        "make the answer more correct.",
      parameters: {
        type: "object",
        properties: {
          place: {
            type: "string",
            description:
              "Place name, e.g. 'Fremont, CA'. Pass it exactly as the user said it — if they named a state " +
              "('Louisiana'), pass the state name itself, don't substitute a specific city.",
          },
          days: { type: "number", description: "Look-back window in days, 1-90. Use 7 for 'weekly', 30 for 'monthly'. Default 30." },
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
        properties: {
          place: {
            type: "string",
            description: "Place name, passed through as the user said it — a state name if that's what they gave.",
          },
        },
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
      name: "get_river_discharge_forecast",
      description:
        "Modeled river discharge (m³/s) for the river nearest a place: recent values, a 7-day forecast, " +
        "and the trend. Global coverage (GloFAS). Use for 'is the river rising / will it flood' questions.",
      parameters: {
        type: "object",
        properties: { place: { type: "string", description: "Place name near the river, e.g. 'St. Louis, MO'" } },
        required: ["place"],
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

// Number(null) === 0 in JS — without the explicit check, a genuinely missing
// API value (both USGS and Open-Meteo return JSON null for data gaps) would
// silently become a fabricated 0 reading instead of staying "no data".
const num = (v) => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

// --------------------------------------------------------------------------- //
// geocoding (Open-Meteo)                                                     //
// --------------------------------------------------------------------------- //

// Open-Meteo's geocoder ranks by population/relevance, not by "is this the
// obvious US state" — a query for a bare state name can lose to an obscure
// same-named village elsewhere (e.g. "Louisiana" matching a hamlet in El
// Salvador before the US state). For the common "rainfall/weather in <state>"
// phrasing, resolve against a fixed table first so it's both correct and
// skips a network round trip.
const US_STATE_CENTROIDS = {
  alabama: [32.318, -86.902], alaska: [63.588, -154.493], arizona: [34.049, -111.094],
  arkansas: [34.9697, -92.3731], california: [36.7783, -119.4179], colorado: [39.5501, -105.7821],
  connecticut: [41.6032, -73.0877], delaware: [38.9108, -75.5277], florida: [27.6648, -81.5158],
  georgia: [32.1656, -82.9001], hawaii: [19.8968, -155.5828], idaho: [44.0682, -114.742],
  illinois: [40.6331, -89.3985], indiana: [40.2672, -86.1349], iowa: [41.878, -93.0977],
  kansas: [39.0119, -98.4842], kentucky: [37.8393, -84.27], louisiana: [30.9843, -91.9623],
  maine: [45.2538, -69.4455], maryland: [39.0458, -76.6413], massachusetts: [42.4072, -71.3824],
  michigan: [44.3148, -85.6024], minnesota: [46.7296, -94.6859], mississippi: [32.3547, -89.3985],
  missouri: [37.9643, -91.8318], montana: [46.8797, -110.3626], nebraska: [41.4925, -99.9018],
  nevada: [38.8026, -116.4194], "new hampshire": [43.1939, -71.5724], "new jersey": [40.0583, -74.4057],
  "new mexico": [34.5199, -105.8701], "new york": [43.2994, -74.2179], "north carolina": [35.7596, -79.0193],
  "north dakota": [47.5515, -101.002], ohio: [40.4173, -82.9071], oklahoma: [35.0078, -97.0929],
  oregon: [43.8041, -120.5542], pennsylvania: [41.2033, -77.1945], "rhode island": [41.5801, -71.4774],
  "south carolina": [33.8361, -81.1637], "south dakota": [43.9695, -99.9018], tennessee: [35.5175, -86.5804],
  texas: [31.9686, -99.9018], utah: [39.321, -111.0937], vermont: [44.5588, -72.5778],
  virginia: [37.4316, -78.6569], washington: [47.7511, -120.7401], "west virginia": [38.5976, -80.4549],
  wisconsin: [43.7844, -88.7879], wyoming: [43.076, -107.2903], "district of columbia": [38.9072, -77.0369],
};

function levenshtein(a, b) {
  const m = a.length,
    n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...new Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

// A model occasionally typos a state name ("Lousiana", "Conneticut"). Fall
// back to the closest state by edit distance rather than failing outright —
// bounded by a length-scaled threshold so short names (Ohio/Iowa) don't
// collide on a distance that would be fine for a longer name.
function fuzzyStateMatch(text) {
  if (US_STATE_CENTROIDS[text]) return text;
  let best = null,
    bestDist = Infinity;
  for (const name of Object.keys(US_STATE_CENTROIDS)) {
    const d = levenshtein(text, name);
    if (d < bestDist) {
      bestDist = d;
      best = name;
    }
  }
  if (!best) return null;
  const threshold = best.length >= 10 ? 3 : best.length >= 6 ? 2 : 1;
  return bestDist <= threshold ? best : null;
}

const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

async function geocodeOnce(q) {
  const url =
    "https://geocoding-api.open-meteo.com/v1/search" + `?name=${encodeURIComponent(q)}&count=1&language=en&format=json`;
  const data = await getJson(url);
  return data?.results?.[0] ?? null;
}

async function geocode(place) {
  // Strip a trailing ", XX" / ", USA" and see if what's left is a (possibly
  // misspelled) bare state name.
  const firstSegment = String(place || "").split(",")[0].trim().toLowerCase();
  const stateMatch = fuzzyStateMatch(firstSegment);
  if (stateMatch) {
    const [lat, lon] = US_STATE_CENTROIDS[stateMatch];
    return { name: `${titleCase(stateMatch)}, US`, lat, lon, timezone: "auto" };
  }

  let hit = await geocodeOnce(place);

  // Verified live: the geocoder returns zero results for "City ST" with no
  // comma (e.g. "fremont ca") even though "City, ST" succeeds for the exact
  // same place. If there's no comma and the query ends in a short trailing
  // word (a state name or abbreviation), retry once with a comma inserted.
  if (!hit && !place.includes(",")) {
    const m = /^(.+)\s+([A-Za-z]{2,})$/.exec(place.trim());
    if (m) hit = await geocodeOnce(`${m[1]}, ${m[2]}`);
  }

  // The opposite gap, also verified live: "Baltimore, MD" returns zero
  // results even though the bare city name "Baltimore" succeeds for the same
  // place (state suffixes work as a *filter* on some queries but as a
  // dead-end on others, apparently query-dependent on the geocoder's side).
  // Last resort: drop everything after the first comma and try just that.
  if (!hit && place.includes(",")) {
    const bare = place.split(",")[0].trim();
    if (bare) hit = await geocodeOnce(bare);
  }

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
      const n = Math.max(1, Math.min(90, Math.round(days || 30)));

      // Source 1: "recent" — Open-Meteo's forecast endpoint, a blended
      // near-real-time analysis. forecast_days=1 always adds "today" on top
      // of past_days, so back off by one so today plus the past days sums
      // to exactly n.
      const pastDays = Math.max(0, n - 1);
      const recentUrl =
        "https://api.open-meteo.com/v1/forecast" +
        `?latitude=${g.lat}&longitude=${g.lon}` +
        `&daily=precipitation_sum&past_days=${pastDays}&forecast_days=1&timezone=auto`;

      // Source 2: "reanalysis" — Open-Meteo's archive endpoint, backed by
      // ERA5, a completely different model. Genuinely independent of the
      // forecast blend above, so the two can be cross-checked against each
      // other rather than trusting a single number.
      const end = new Date();
      const start = new Date(end.getTime() - (n - 1) * 86400000);
      const iso = (d) => d.toISOString().slice(0, 10);
      const reanalysisUrl =
        "https://archive-api.open-meteo.com/v1/archive" +
        `?latitude=${g.lat}&longitude=${g.lon}` +
        `&start_date=${iso(start)}&end_date=${iso(end)}&daily=precipitation_sum&timezone=auto`;

      const [recentSettled, reanalysisSettled] = await Promise.allSettled([
        getJson(recentUrl),
        getJson(reanalysisUrl),
      ]);

      function summarize(settled) {
        if (settled.status !== "fulfilled") return null;
        const data = settled.value;
        const times = data?.daily?.time ?? [];
        const vals = data?.daily?.precipitation_sum ?? [];
        const unit = data?.daily_units?.precipitation_sum ?? "mm";
        if (!times.length) return null;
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
          fromDate: times[0],
          toDate: times[times.length - 1],
          days: times.length,
          total: { value: num(total.toFixed(1)), unit },
          wettestDay: wi >= 0 ? { date: times[wi], amount: { value: num(wm.toFixed(1)), unit } } : null,
          series: times.map((d, i) => ({ label: d, value: vals[i] ?? 0 })),
        };
      }

      const recent = summarize(recentSettled);
      const reanalysis = summarize(reanalysisSettled);
      if (!recent && !reanalysis) throw new Error("both precipitation sources failed");

      let agreement = "only one source responded";
      if (recent && reanalysis) {
        const a = recent.total.value ?? 0;
        const b = reanalysis.total.value ?? 0;
        const base = Math.max(a, b, 1);
        agreement = Math.abs(a - b) / base <= 0.25 ? "sources agree" : "sources diverge — treat totals as approximate";
      }

      const primary = recent || reanalysis; // for the convenience top-level fields + chart

      return {
        place: g.name,
        requestedDays: n,
        periodDays: primary.days,
        totalPrecipitation: primary.total,
        wettestDay: primary.wettestDay,
        agreement,
        sources: {
          recent: recent
            ? { provider: "open-meteo forecast blend", total: recent.total, wettestDay: recent.wettestDay, fromDate: recent.fromDate, toDate: recent.toDate }
            : { error: "unavailable" },
          reanalysis: reanalysis
            ? { provider: "open-meteo ERA5 reanalysis", total: reanalysis.total, wettestDay: reanalysis.wettestDay, fromDate: reanalysis.fromDate, toDate: reanalysis.toDate }
            : { error: "unavailable" },
        },
        // UI-only: stripped before this result is sent back to the model (see app.js toModelJson).
        _chart: {
          type: "bar",
          title: `Daily precipitation — ${g.name}`,
          unit: primary.total.unit,
          points: primary.series,
        },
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

  async get_river_discharge_forecast({ place }) {
    try {
      const g = await geocode(place);
      const url =
        "https://flood-api.open-meteo.com/v1/flood" +
        `?latitude=${g.lat}&longitude=${g.lon}` +
        "&daily=river_discharge&past_days=7&forecast_days=7";
      const data = await getJson(url);
      const times = data?.daily?.time ?? [];
      const vals = data?.daily?.river_discharge ?? [];
      const unit = data?.daily_units?.river_discharge ?? "m3/s";
      if (!times.length) throw new Error("no discharge data for this location");

      // past_days=7 -> index 6 is "today"; the rest is forecast.
      const todayIdx = Math.min(6, times.length - 1);
      const latest = { date: times[todayIdx], value: num(vals[todayIdx]) };
      const forecast = times
        .slice(todayIdx + 1)
        .map((d, i) => ({ date: d, value: num(vals[todayIdx + 1 + i]) }));
      const end = forecast.length ? forecast[forecast.length - 1].value : latest.value;
      const change = latest.value ? (end - latest.value) / latest.value : 0;
      const trend = change > 0.1 ? "rising" : change < -0.1 ? "falling" : "steady";

      let peak = latest;
      for (const f of forecast) if (num(f.value) > num(peak.value)) peak = f;

      return {
        place: g.name,
        unit,
        latest,
        trend,
        forecastPeak: peak,
        forecast,
        // UI-only: stripped before this result is sent back to the model.
        _chart: {
          type: "line",
          title: `River discharge — ${g.name}`,
          unit,
          points: [
            { label: latest.date, value: latest.value, kind: "observed" },
            ...forecast.map((f) => ({ label: f.date, value: f.value, kind: "forecast" })),
          ],
        },
      };
    } catch (e) {
      return { error: e.message };
    }
  },
};
