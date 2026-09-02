// app.js
// Loads a WebLLM engine in the browser and runs a tool-calling loop:
//   user message -> model picks a tool -> we run it -> feed result back -> model answers.
//
// Two tool-calling paths, chosen from the model:
//   * "native"  - pass `tools` to the API (only Hermes models support this in WebLLM).
//   * "prompt"  - put the tool specs in the system prompt; the model replies with
//                 JSON actions that we parse. Works with small models (Qwen, Llama 3.2).

import * as webllm from "https://esm.run/@mlc-ai/web-llm";
import { toolDefs, toolImpls } from "./tools.js";
import { renderChart } from "./charts.js";

const $ = (id) => document.getElementById(id);
const statusEl = $("status");
const barEl = $("bar");
const logEl = $("log");
const modeEl = $("mode");

// Model ids that accept the OpenAI-style `tools` parameter in current WebLLM.
const NATIVE_TOOL_MODELS = new Set([
  "Hermes-2-Pro-Llama-3-8B-q4f16_1-MLC",
  "Hermes-3-Llama-3.1-8B-q4f16_1-MLC",
]);

// Capping generation length keeps each round-trip fast: the JSON action /
// tool-call round never needs more than this, and answers are instructed to
// stay to a sentence or two.
const MAX_TOKENS = 400;

// Friendly copy for the "thinking" status line and the tool-result card,
// so the user sees plain English instead of raw function names.
const TOOL_LABEL = {
  geocode_place: "Looking up location",
  search_stations: "Searching stations",
  get_gage_height: "Checking gage height",
  get_streamflow: "Checking streamflow",
  get_water_temperature: "Checking water temperature",
  get_precipitation: "Checking rainfall",
  get_weather: "Checking weather",
  get_flood_alerts: "Checking flood alerts",
  get_river_discharge_forecast: "Checking river forecast",
};

let engine = null;
let toolMode = "prompt"; // set on load
let history = [];

// --- system prompts -------------------------------------------------------------

// WebLLM's Hermes native function-calling template synthesizes its own system
// prompt whenever `tools` is passed and throws if we also supply one ("cannot
// specify customized system prompt"). So native mode gets no system message at
// all — the tool *descriptions* in tools.js already carry most of the behavior
// guidance — and this short line is appended to each user turn instead.
const NATIVE_REMINDER =
  "(Use a tool for any water/weather data rather than answering from memory. Pass place names exactly as the " +
  "user said them — don't substitute a specific city for a state-level question. Only state values that came " +
  'from a tool result; if a result has an "error" field, say that data source is unavailable. Describe the ' +
  "period using the tool's own result (e.g. periodDays), not the user's wording — a 30-day result is \"30 " +
  "days\", never \"the last week\" just because that's how it was asked. get_precipitation already cross-checks " +
  "two independent sources per call and reports whether they agree — one call is definitive, don't call it " +
  "again with a different 'days' value hoping for a different number. If you already called a tool with " +
  "these exact arguments earlier in this reply, don't call it again — answer with what you already have.)";

function toolListText() {
  return toolDefs
    .map((t) => {
      const f = t.function;
      const props = Object.entries(f.parameters?.properties ?? {})
        .map(([k, v]) => `${k}: ${v.type}`)
        .join(", ");
      return `- ${f.name}(${props}): ${f.description}`;
    })
    .join("\n");
}

const PROMPT_SYSTEM =
  "You are a hydrology assistant. You answer questions about rivers, water levels, streamflow, water " +
  "temperature, rainfall, current weather, flood alerts, and river forecasts by calling tools.\n\n" +
  "Available tools (call with the exact name and only the listed arguments):\n" +
  toolListText() +
  "\n\nOn each turn, reply with ONE JSON object and nothing else — no prose, no code fences, no extra keys.\n" +
  'To call a tool: {"tool":"get_gage_height","arguments":{"siteCode":"01646500"}}\n' +
  'To answer the user: {"tool":"final","answer":"..."}\n\n' +
  "Rules:\n" +
  "- USGS gage/flow/temperature tools need an 8-digit siteCode. If you do not have one, call " +
  "search_stations with the state first.\n" +
  "- For rainfall use get_precipitation. It already cross-checks two independent sources in one call and " +
  "reports whether they agree — one call is definitive; do not call it again with a different 'days' value " +
  "hoping for a different number.\n" +
  "- For flood watches use get_flood_alerts.\n" +
  "- Pass place names exactly as the user said them — don't substitute a specific city for a state-level " +
  "question (e.g. for 'rainfall in Louisiana', pass place: \"Louisiana\", not a city in it).\n" +
  '- If a tool result has an "error" key, do not retry blindly — answer that the data source is unavailable.\n' +
  "- Never state a number that did not come from a tool result.\n" +
  "- Describe the period using the tool's own result (e.g. its periodDays, or its fromDate-toDate), never the " +
  "user's wording — if they said 'weekly' but the tool covered 30 days, say 30 days, not 'the last week'.\n" +
  "- Never call a tool with the exact same name and arguments you already called this turn — use that result.\n" +
  '- Once you have the answer, reply with {"tool":"final","answer":"..."} stating the value, unit, and time.';

function resetHistory() {
  // Native mode: no system message — see the NATIVE_REMINDER comment above.
  history = toolMode === "native" ? [] : [{ role: "system", content: PROMPT_SYSTEM }];
}

// --- chat bubbles ---------------------------------------------------------------

function addBubble(role, text) {
  const div = document.createElement("div");
  div.className = `bubble ${role}`;
  div.textContent = text;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
  return div;
}

// A "Thinking…" placeholder whose label can be updated turn-by-turn
// (e.g. "Checking gage height…") instead of dumping raw tool-call JSON.
function addPendingBubble() {
  const div = document.createElement("div");
  div.className = "bubble assistant pending";
  const label = document.createElement("span");
  label.className = "pending-label";
  label.textContent = "Thinking";
  const dots = document.createElement("span");
  dots.className = "dots";
  for (let i = 0; i < 3; i++) dots.appendChild(document.createElement("span")).textContent = ".";
  div.append(label, dots);
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
  return div;
}

function setPendingLabel(bubble, text) {
  const label = bubble.querySelector(".pending-label");
  if (label) label.textContent = text;
  logEl.scrollTop = logEl.scrollHeight;
}

function finalizeBubble(bubble, text) {
  bubble.classList.remove("pending");
  bubble.textContent = text;
  // The bubble was created (and placed right after the user's message) before
  // any tool cards existed. Move it to the end now so the reply reads after
  // the evidence that produced it, instead of floating above it.
  logEl.appendChild(bubble);
  logEl.scrollTop = logEl.scrollHeight;
}

// Key for spotting when the model repeats the exact same tool call again —
// small models sometimes retry a failed call with cosmetic tweaks (a typo'd
// respelling, an invented extra argument), or just call an already-answered
// tool again instead of finalizing. We only refuse the *identical* call a
// second time so we don't block legitimate retries with new arguments.
const callKey = (name, args) => `${name}:${JSON.stringify(args)}`;

// Message fed back in place of actually re-running a duplicate call.
function duplicateCallNote(hadError) {
  return hadError
    ? "already tried this exact call and it failed — do not repeat it verbatim; try different arguments or " +
        "tell the user the data isn't available"
    : "already called this exact tool with these exact arguments — the result is already above; do not call " +
        'it again, answer the user now (or in JSON mode, reply {"tool":"final","answer":"..."})';
}

// A compact card for a finished tool call: one plain-English summary line, a
// chart when the tool returned one, and the raw JSON tucked behind a toggle
// rather than always on screen.
function renderToolCard(name, args, result) {
  const card = document.createElement("div");
  card.className = "tool-card";

  const summary = document.createElement("div");
  summary.className = "tool-summary";
  const icon = document.createElement("span");
  icon.textContent = result?.error ? "⚠️" : "✅";
  const text = document.createElement("span");
  text.textContent = summarizeResult(name, result);
  summary.append(icon, text);
  card.appendChild(summary);

  const chart = result?._chart ? renderChart(result._chart) : null;
  if (chart) {
    // Belt-and-suspenders: the chart itself is edge-safe now, but wrap it in
    // its own horizontal scroller too, so a narrow viewport scrolls instead
    // of squeezing/clipping the chart no matter what.
    const wrap = document.createElement("div");
    wrap.className = "chart-wrap";
    wrap.appendChild(chart);
    card.appendChild(wrap);
  }

  const details = document.createElement("details");
  const detailsSummary = document.createElement("summary");
  detailsSummary.textContent = "raw data";
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify({ tool: name, args, result }, null, 2);
  details.append(detailsSummary, pre);
  card.appendChild(details);

  logEl.appendChild(card);
  logEl.scrollTop = logEl.scrollHeight;
}

function summarizeResult(name, result) {
  try {
    if (result?.error) return `${TOOL_LABEL[name] || name} — ${result.error}`;
    switch (name) {
      case "search_stations":
        return `Found ${result.count} station${result.count === 1 ? "" : "s"} in ${result.state}` +
          (result.query ? ` matching "${result.query}"` : "");
      case "get_gage_height":
      case "get_streamflow":
      case "get_water_temperature":
        return `${result.siteName}: ${result.value} ${result.unit} (${new Date(result.observedAt).toLocaleString()})`;
      case "geocode_place":
        return `${result.name} — ${result.lat.toFixed(3)}, ${result.lon.toFixed(3)}`;
      case "get_precipitation": {
        const p = result.totalPrecipitation;
        const other = result.sources?.recent && result.sources?.reanalysis
          ? (p === result.sources.recent.total ? result.sources.reanalysis.total : result.sources.recent.total)
          : null;
        const cross = other ? `, reanalysis: ${other.value} ${other.unit}` : "";
        return `${result.place}: ${p.value} ${p.unit} over ${result.periodDays} days${cross} — ${result.agreement}`;
      }
      case "get_weather":
        return `${result.place}: ${result.temperature.value}${result.temperature.unit}, wind ${result.windSpeed.value} ${result.windSpeed.unit}`;
      case "get_flood_alerts":
        return `${result.state}: ${result.count} active flood alert${result.count === 1 ? "" : "s"}`;
      case "get_river_discharge_forecast":
        return `${result.place}: ${result.latest.value} ${result.unit} now, ${result.trend}`;
      default:
        return `${TOOL_LABEL[name] || name} — done`;
    }
  } catch {
    return `${TOOL_LABEL[name] || name} — done`;
  }
}

// Strip UI-only fields (prefixed "_", e.g. chart data) before a tool result
// goes back into the conversation — keeps the model's context small and fast.
function toModelJson(result) {
  if (!result || typeof result !== "object") return JSON.stringify(result);
  const clean = {};
  for (const [k, v] of Object.entries(result)) if (!k.startsWith("_")) clean[k] = v;
  return JSON.stringify(clean);
}

async function runTool(name, args) {
  try {
    return toolImpls[name] ? await toolImpls[name](args) : { error: `unknown tool: ${name}` };
  } catch (e) {
    return { error: e.message };
  }
}

// --- model loading ----------------------------------------------------------

$("load").addEventListener("click", async () => {
  const model = $("model").value;
  $("load").disabled = true;
  $("model").disabled = true;
  try {
    engine = await webllm.CreateMLCEngine(model, {
      initProgressCallback: (p) => {
        statusEl.textContent = p.text;
        barEl.style.width = `${Math.round((p.progress ?? 0) * 100)}%`;
      },
    });
    toolMode = NATIVE_TOOL_MODELS.has(model) ? "native" : "prompt";
    resetHistory();
    statusEl.textContent = `Ready: ${model}`;
    modeEl.textContent =
      toolMode === "native"
        ? "tool mode: native (API tools parameter)"
        : "tool mode: prompt (model emits JSON actions)";
    $("chat").hidden = false;
    $("input").focus();
  } catch (e) {
    statusEl.textContent =
      `Load failed: ${e.message}. This needs WebGPU — use desktop Chrome or Edge (check chrome://gpu).`;
    $("load").disabled = false;
    $("model").disabled = false;
  }
});

// --- chat turn ------------------------------------------------------------------

$("composer").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const text = $("input").value.trim();
  if (!text || !engine) return;
  $("input").value = "";
  addBubble("user", text); // shown to the user verbatim, without the reminder below
  const modelText = toolMode === "native" ? `${text}\n\n${NATIVE_REMINDER}` : text;
  history.push({ role: "user", content: modelText });

  const bubble = addPendingBubble();
  try {
    if (toolMode === "native") await runTurnNative(bubble);
    else await runTurnPrompt(bubble);
  } catch (e) {
    finalizeBubble(bubble, `Error: ${e.message}`);
  }
});

// Native path: WebLLM returns message.tool_calls.
async function runTurnNative(bubble) {
  let reply = await engine.chat.completions.create({
    messages: history,
    tools: toolDefs,
    tool_choice: "auto",
    max_tokens: MAX_TOKENS,
  });
  let msg = reply.choices[0].message;
  const calledKeys = new Map(); // key -> { hadError }

  for (let hop = 0; hop < 6 && msg.tool_calls?.length; hop++) {
    history.push(msg);
    for (const call of msg.tool_calls) {
      const name = call.function.name;
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {}
      const key = callKey(name, args);

      if (calledKeys.has(key)) {
        history.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({ note: duplicateCallNote(calledKeys.get(key).hadError) }),
        });
        continue;
      }

      setPendingLabel(bubble, `${TOOL_LABEL[name] || name}…`);
      const result = await runTool(name, args);
      renderToolCard(name, args, result);
      calledKeys.set(key, { hadError: !!result?.error });
      history.push({ role: "tool", tool_call_id: call.id, content: toModelJson(result) });
    }
    reply = await engine.chat.completions.create({
      messages: history,
      tools: toolDefs,
      tool_choice: "auto",
      max_tokens: MAX_TOKENS,
    });
    msg = reply.choices[0].message;
  }

  const answer = (msg.content ?? "").trim();
  history.push({ role: "assistant", content: answer });
  finalizeBubble(bubble, answer || "(no answer)");
}

// Prompt path: the model replies with a JSON action object each turn.
async function runTurnPrompt(bubble) {
  const calledKeys = new Map(); // key -> { hadError }
  for (let hop = 0; hop < 7; hop++) {
    const reply = await engine.chat.completions.create({
      messages: history,
      temperature: 0,
      max_tokens: MAX_TOKENS,
    });
    const content = reply.choices[0].message.content ?? "";
    const action = extractJson(content);

    // Invalid JSON that was clearly *attempting* to be a tool call (starts
    // with { or [ but failed to parse — e.g. a stray duplicated key) must
    // not fall through to "show it as the answer": that would put broken
    // JSON like {"tool":"tool":"get_precipitation",...} in the chat as if it
    // were prose. Give the model one corrective turn instead.
    if (!action && /^\s*[{[]/.test(content)) {
      history.push({ role: "assistant", content });
      history.push({
        role: "user",
        content:
          "That reply was not valid JSON and could not be parsed. Reply again with exactly ONE valid JSON " +
          'object and nothing else: {"tool":"<name>","arguments":{...}} to call a tool, or ' +
          '{"tool":"final","answer":"..."} to answer.',
      });
      continue;
    }

    // No parseable action (genuine plain-text reply), or an explicit final answer -> we're done.
    if (!action || action.tool == null || action.tool === "final") {
      const answer = (action?.answer ?? action?.response ?? content).toString().trim();
      history.push({ role: "assistant", content: answer });
      finalizeBubble(bubble, answer || "(no answer)");
      return;
    }

    const name = action.tool;
    const args = action.arguments ?? action.args ?? {};
    const key = callKey(name, args);
    history.push({ role: "assistant", content: JSON.stringify(action) });

    if (calledKeys.has(key)) {
      history.push({ role: "user", content: duplicateCallNote(calledKeys.get(key).hadError) });
      continue;
    }

    setPendingLabel(bubble, `${TOOL_LABEL[name] || name}…`);
    const result = await runTool(name, args);
    renderToolCard(name, args, result);
    calledKeys.set(key, { hadError: !!result?.error });
    history.push({
      role: "user",
      content:
        `TOOL_RESULT ${name}: ${toModelJson(result)}\n\n` +
        'Reply with the next JSON action, or {"tool":"final","answer":"..."} to answer the user.',
    });
  }
  finalizeBubble(bubble, "(stopped after too many steps)");
}

// Pull the first balanced {...} object out of a string, tolerating code fences.
function extractJson(text) {
  if (!text) return null;
  const t = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = t.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < t.length; i++) {
    if (t[i] === "{") depth++;
    else if (t[i] === "}") {
      if (--depth === 0) {
        try {
          return JSON.parse(t.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
