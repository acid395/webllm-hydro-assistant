// tools.js
// Tool schemas (OpenAI-style function definitions that WebLLM understands) plus
// their implementations. The implementations call the public USGS Water Services
// API (https://waterservices.usgs.gov, no API key required) and fall back to
// synthetic values if the request fails, so the demo works offline too.

export const STATIONS = {
  "01646500": { name: "Potomac River near Washington, D.C. Little Falls Pump Sta", state: "MD" },
  "01638500": { name: "Potomac River at Point of Rocks, MD", state: "MD" },
  "03069500": { name: "Elk River at Sutton, WV", state: "WV" },
  "07010000": { name: "Mississippi River at St. Louis, MO", state: "MO" },
  "08074500": { name: "Buffalo Bayou at Houston, TX", state: "TX" },
};

export const toolDefs = [
  {
    type: "function",
    function: {
      name: "list_stations",
      description:
        "List known USGS streamgage stations with their 8-digit site codes. Optionally filter by two-letter US state abbreviation.",
      parameters: {
        type: "object",
        properties: {
          state: { type: "string", description: "Two-letter US state code, e.g. TX. Omit to list all." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_gage_height",
      description: "Get the most recent gage height (water surface elevation, in feet) for a USGS site code.",
      parameters: {
        type: "object",
        properties: {
          siteCode: { type: "string", description: "8-digit USGS site code, e.g. 01646500" },
        },
        required: ["siteCode"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_streamflow",
      description: "Get the most recent streamflow / discharge (cubic feet per second) for a USGS site code.",
      parameters: {
        type: "object",
        properties: {
          siteCode: { type: "string", description: "8-digit USGS site code, e.g. 01646500" },
        },
        required: ["siteCode"],
      },
    },
  },
];

// --- implementation helpers -------------------------------------------------

async function usgsLatest(siteCode, parameterCd) {
  const url =
    "https://waterservices.usgs.gov/nwis/iv/?format=json" +
    `&sites=${encodeURIComponent(siteCode)}` +
    `&parameterCd=${parameterCd}&siteStatus=all`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const series = data?.value?.timeSeries?.[0];
    const point = series?.values?.[0]?.value?.[0];
    if (!point) throw new Error("no data points returned");
    return {
      source: "usgs",
      siteCode,
      siteName: series?.sourceInfo?.siteName ?? STATIONS[siteCode]?.name ?? "unknown",
      value: Number(point.value),
      unit: series?.variable?.unit?.unitCode ?? "",
      observedAt: point.dateTime,
    };
  } finally {
    clearTimeout(timer);
  }
}

function synthetic(siteCode, kind) {
  const base = kind === "flow" ? 4200 : 3.7;
  const swing = (Math.sin(Date.now() / 6e5) + 1) * (kind === "flow" ? 800 : 0.6);
  return {
    source: "synthetic-fallback",
    siteCode,
    siteName: STATIONS[siteCode]?.name ?? "unknown",
    value: Number((base + swing).toFixed(2)),
    unit: kind === "flow" ? "ft3/s" : "ft",
    observedAt: new Date().toISOString(),
  };
}

// --- exported implementations --------------------------------------------------

export const toolImpls = {
  async list_stations({ state } = {}) {
    const rows = Object.entries(STATIONS)
      .filter(([, s]) => !state || s.state.toUpperCase() === state.toUpperCase())
      .map(([code, s]) => ({ siteCode: code, name: s.name, state: s.state }));
    return { count: rows.length, stations: rows };
  },

  async get_gage_height({ siteCode }) {
    try {
      return await usgsLatest(siteCode, "00065");
    } catch (e) {
      return { ...synthetic(siteCode, "height"), note: `USGS call failed (${e.message}); using fallback` };
    }
  },

  async get_streamflow({ siteCode }) {
    try {
      return await usgsLatest(siteCode, "00060");
    } catch (e) {
      return { ...synthetic(siteCode, "flow"), note: `USGS call failed (${e.message}); using fallback` };
    }
  },
};
