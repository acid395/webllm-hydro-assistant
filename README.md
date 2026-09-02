# WebLLM Hydro Assistant

A minimal, build-free web app that runs a large language model **entirely in your
browser** ([WebLLM](https://github.com/mlc-ai/web-llm) + WebGPU) and gives it
**tool calling** over several public, key-free water and weather APIs. Ask a
plain-English question about a river, rainfall, or a flood watch; the model picks
a tool, the app runs it, and the model answers with the number.

This is a starting point for the larger idea of a browser agent for
**hydroinformatics on `.gov` sites** — see [Notes on the `.gov` goal](#notes-on-the-gov-goal).

## What's here

| File | Purpose |
|------|---------|
| `index.html` | UI: model picker, load button, chat log |
| `app.js` | Loads the WebLLM engine, runs the user → tool → answer loop, renders tool-result cards |
| `tools.js` | Tool schemas + implementations (real API calls, graceful fallbacks) |
| `charts.js` | Small dependency-free inline-SVG bar/line charts with hover tooltips |
| `styles.css` | Styling |

No bundler, no `npm install`. WebLLM is loaded from a CDN (`esm.run`); model
weights are downloaded from the MLC/HuggingFace CDN on first use and cached in the
browser.

## Tools / data sources

All key-free and callable from the browser. If a call fails (offline, CORS, an
outage) the tool returns `{ "error": ... }` and the model says so; the USGS
streamgage tools additionally fall back to synthetic values.

| Tool | Data | Source |
|------|------|--------|
| `search_stations` | USGS streamgages in a state, filter by river/place name | `waterservices.usgs.gov/nwis/site` |
| `get_gage_height` | latest gage height (ft) | USGS NWIS instantaneous values |
| `get_streamflow` | latest discharge (ft³/s) | USGS NWIS instantaneous values |
| `get_water_temperature` | latest water temp (°C) | USGS NWIS instantaneous values |
| `geocode_place` | place name → lat/lon/timezone | Open-Meteo geocoding |
| `get_precipitation` | total rainfall over last N days, cross-checked against two independent sources + wettest day | Open-Meteo forecast API + archive (ERA5) API |
| `get_weather` | current temp / precip / humidity / wind | Open-Meteo forecast API |
| `get_flood_alerts` | active flood watches/warnings for a state | NWS `api.weather.gov/alerts` |
| `get_river_discharge_forecast` | nearest-river discharge: recent + 7-day forecast + trend | Open-Meteo Flood API (GloFAS) |

`get_precipitation` is the one tool that queries two genuinely different models
(a near-real-time analysis blend, and ERA5 reanalysis) in a single call and
reports an `agreement` verdict — useful because rainfall totals from different
providers can legitimately diverge by a lot (verified live: two Open-Meteo
endpoints differed by ~35% for the same Baltimore window). The other tools use
the single best free, key-free, CORS-open source available for that data; there
isn't a second independent one to cross-check against without an API key.

To add another tool, add one entry to `toolDefs` and one function to
`toolImpls` in `tools.js` — nothing else changes.

## Requirements

- **Desktop Chrome or Edge** (WebGPU). Check `chrome://gpu` — "WebGPU" should say
  *Enabled*. Firefox/Safari support is partial and not reliable for this yet.
- A discrete GPU or a recent integrated GPU. The 1.5B model needs ~1.5 GB of free
  VRAM/RAM; the 8B model needs ~6 GB.
- First model load downloads 1–5 GB. It is cached afterward (Cache Storage), so
  later loads take seconds.
- Must be served over `http://localhost` or `https://` — **not** `file://**.

## Run it locally

From the project folder:

```bash
# Python (any 3.x)
python3 -m http.server 8000
```

or

```bash
# Node, no install
npx serve -l 8000
```

Then open <http://localhost:8000>, pick a model, click **Load model**, wait for
the download, and ask something like:

- `Find Sacramento River stations in CA` → then `gage height at that site`
- `What is the current gage height on the Potomac near Washington?` (state DC or MD)
- `How much water is flowing in the Mississippi at St. Louis right now?`
- `How much rain has Fremont, CA had in the last 30 days?`
- `Are there any flood warnings in TX right now?`
- `Is the river at St. Louis, MO rising or falling this week?`
- `What's the weather in Sutton, WV?`

Each tool call shows up as a small card: a plain-English summary line, a chart
when the data is a time series (daily rainfall, the discharge forecast), and the
raw JSON tucked behind a "raw data" toggle rather than dumped into the chat.
Questions outside these tools (snowpack, reservoir storage, historical monthly
normals, etc.) are not wired in — the model should say so rather than guess.

## UI & performance notes

- **"Thinking…" replaces the raw tool dump.** While a turn is in flight the
  status line updates with what's happening ("Checking gage height…"); the old
  always-visible `[tool] name(args) -> {json}` block is gone. Full request/response
  JSON is still available per call via the card's "raw data" toggle.
- **Charts are for people, not the model.** `get_precipitation` and
  `get_river_discharge_forecast` attach a `_chart` field to their result with the
  series data. `app.js` strips any `_`-prefixed field before the result goes back
  into the conversation (`toModelJson`), so the chart data never inflates what the
  small model has to read — it only sees the compact summary fields.
- **`max_tokens` is capped** (400) on every completion call. Tool-selection JSON
  and the 1–2 sentence answers never need more, and capping avoids a model
  rambling or looping, which is the main source of a slow-feeling turn — actual
  model *load* time is dominated by the weight download and isn't something the
  app can speed up.

## How the tool-calling loop works

There are two paths, picked from the chosen model:

**Native** (`Hermes-*` only — current WebLLM restricts the `tools` parameter to
these): `engine.chat.completions.create({ messages, tools, tool_choice: "auto" })`
returns `message.tool_calls`; the app runs each and appends a `role: "tool"`
result, then calls again (up to 6 hops).

**Prompt** (`Qwen2.5-*`, `Llama-3.2-*`): the tool specs go in the system prompt
and the model is asked to reply with one JSON object per turn —
`{"tool":"get_gage_height","arguments":{"siteCode":"01646500"}}` to call a tool,
`{"tool":"final","answer":"..."}` to answer. The app parses it, runs the tool,
feeds the result back as a `TOOL_RESULT` message, and loops (up to 7 hops).

Either way, to add a capability you add one entry to `toolDefs` and one function
to `toolImpls` in `tools.js` — nothing else changes.

## Model notes

| Model | Size | Tool mode | Notes |
|-------|------|-----------|-------|
| `Qwen2.5-3B-Instruct` | ~2 GB | prompt | Recommended default with this ~9-tool set |
| `Llama-3.2-3B-Instruct` | ~2 GB | prompt | Similar |
| `Qwen2.5-1.5B-Instruct` | ~1.1 GB | prompt | Fastest, but invents arguments once there are many tools |
| `Hermes-2-Pro-Llama-3-8B` | ~5 GB | native | Best structured tool calls, slow to load |
| `Hermes-3-Llama-3.1-8B` | ~5 GB | native | Same |

Small in-browser models degrade quickly as the number of tools and the nesting of
arguments grow. With ~9 tools, 1.5B is noticeably worse than 3B; if you can
afford the download, the Hermes 8B models in native mode are the most reliable.

## Push it to GitHub

```bash
cd webllm-hydro-assistant

# if not already a repo
git init
git add -A
git commit -m "WebLLM hydro assistant: in-browser LLM with USGS tool calling"
git branch -M main
```

Create the remote and push. With the GitHub CLI:

```bash
gh repo create webllm-hydro-assistant --public --source=. --remote=origin --push
```

Or manually: create an empty repo on github.com (no README), then:

```bash
git remote add origin https://github.com/<you>/webllm-hydro-assistant.git
git push -u origin main
```

### Host it on GitHub Pages (optional)

The app is fully static, so Pages can serve it:

1. Repo **Settings → Pages**.
2. **Source: Deploy from a branch**, **Branch: `main` / `/ (root)`**, Save.
3. Wait ~1 minute; it appears at `https://<you>.github.io/webllm-hydro-assistant/`.

Pages is served over HTTPS, which WebGPU requires, so it works the same as
localhost.

## Notes on the `.gov` goal

The eventual aim is a browser extension that lets you *ask* a government
hydroinformatics site for data instead of clicking through its navigation.

- **WebMCP is not a shortcut here.** WebMCP tools only exist if the site itself
  registers them (`document.modelContext`). Essentially no `.gov` site does today,
  and the API is still in a Chrome origin trial. Don't build on the assumption
  that target sites expose tools.
- **The robust path is documented APIs.** Most US water data already has stable,
  key-free, CORS-enabled services (USGS NWIS used here; also NOAA/NWS, the National
  Water Model). Wrap those as tools — like `tools.js` does — and the assistant
  works regardless of which page the user is on.
- **Then treat page-provided WebMCP tools as one extra source** to merge in when a
  site happens to offer them.

## License

MIT — see `LICENSE`. Uses [WebLLM](https://github.com/mlc-ai/web-llm) (Apache-2.0)
and public USGS data (public domain).
