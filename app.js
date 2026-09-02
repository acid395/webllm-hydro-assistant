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

let engine = null;
let toolMode = "prompt"; // set on load
let history = [];

// --- system prompts -------------------------------------------------------------

const NATIVE_SYSTEM =
  "You are a hydrology assistant. Use the tools to answer questions about rivers, water levels, " +
  "streamflow, water temperature, rainfall, current weather, flood alerts, and river forecasts. " +
  "For USGS gage/flow/temperature tools you need an 8-digit site code — if you do not have one, call " +
  "search_stations with the US state first. For rainfall use get_precipitation; for flood watches use " +
  "get_flood_alerts. If a tool returns an 'error' field, tell the user that data source is unavailable " +
  "rather than guessing. After tools return, answer in one or two plain sentences with the value, unit, and time.";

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
  "- For rainfall use get_precipitation. For flood watches use get_flood_alerts.\n" +
  '- If a tool result has an "error" key, do not retry blindly — answer that the data source is unavailable.\n' +
  '- Once you have the answer, reply with {"tool":"final","answer":"..."} stating the value, unit, and time.';

function resetHistory() {
  history = [{ role: "system", content: toolMode === "native" ? NATIVE_SYSTEM : PROMPT_SYSTEM }];
}

// --- ui helpers ---------------------------------------------------------------

function addBubble(role, text) {
  const div = document.createElement("div");
  div.className = `bubble ${role}`;
  div.textContent = text;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
  return div;
}

function logToolCall(name, args, result) {
  const div = document.createElement("div");
  div.className = "bubble tool";
  div.textContent = `[tool] ${name}(${JSON.stringify(args)}) -> ${JSON.stringify(result)}`;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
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
  addBubble("user", text);
  history.push({ role: "user", content: text });

  const bubble = addBubble("assistant", "…");
  try {
    if (toolMode === "native") await runTurnNative(bubble);
    else await runTurnPrompt(bubble);
  } catch (e) {
    bubble.textContent = `Error: ${e.message}`;
  }
});

// Native path: WebLLM returns message.tool_calls.
async function runTurnNative(bubble) {
  let reply = await engine.chat.completions.create({
    messages: history,
    tools: toolDefs,
    tool_choice: "auto",
  });
  let msg = reply.choices[0].message;

  for (let hop = 0; hop < 6 && msg.tool_calls?.length; hop++) {
    history.push(msg);
    for (const call of msg.tool_calls) {
      const name = call.function.name;
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {}
      bubble.textContent = `calling ${name}(${JSON.stringify(args)}) …`;
      const result = await runTool(name, args);
      logToolCall(name, args, result);
      history.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
    reply = await engine.chat.completions.create({
      messages: history,
      tools: toolDefs,
      tool_choice: "auto",
    });
    msg = reply.choices[0].message;
  }

  const answer = (msg.content ?? "").trim();
  history.push({ role: "assistant", content: answer });
  bubble.textContent = answer || "(no answer)";
}

// Prompt path: the model replies with a JSON action object each turn.
async function runTurnPrompt(bubble) {
  for (let hop = 0; hop < 7; hop++) {
    const reply = await engine.chat.completions.create({ messages: history, temperature: 0 });
    const content = reply.choices[0].message.content ?? "";
    const action = extractJson(content);

    // No parseable action, or an explicit final answer -> we're done.
    if (!action || action.tool == null || action.tool === "final") {
      const answer = (action?.answer ?? action?.response ?? content).toString().trim();
      history.push({ role: "assistant", content: answer });
      bubble.textContent = answer || "(no answer)";
      return;
    }

    const name = action.tool;
    const args = action.arguments ?? action.args ?? {};
    history.push({ role: "assistant", content: JSON.stringify(action) });
    bubble.textContent = `calling ${name}(${JSON.stringify(args)}) …`;

    const result = await runTool(name, args);
    logToolCall(name, args, result);
    history.push({
      role: "user",
      content:
        `TOOL_RESULT ${name}: ${JSON.stringify(result)}\n\n` +
        'Reply with the next JSON action, or {"tool":"final","answer":"..."} to answer the user.',
    });
  }
  bubble.textContent = "(stopped after too many steps)";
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
