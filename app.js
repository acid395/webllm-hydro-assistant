// app.js
// Loads a WebLLM engine in the browser and runs a small tool-calling loop:
//   user message -> model picks a tool -> we run it -> feed result back -> model answers.

import * as webllm from "https://esm.run/@mlc-ai/web-llm";
import { toolDefs, toolImpls } from "./tools.js";

const $ = (id) => document.getElementById(id);
const statusEl = $("status");
const barEl = $("bar");
const logEl = $("log");

let engine = null;

const history = [
  {
    role: "system",
    content:
      "You are a hydrology assistant with tools for USGS streamgage data. " +
      "When the user asks about water level, gage height, streamflow, or which stations exist, " +
      "call the appropriate tool. If you need a site code you do not know, call list_stations first. " +
      "After a tool returns, reply in one or two plain sentences and state the value, its unit, and the observation time.",
  },
];

function addBubble(role, text) {
  const div = document.createElement("div");
  div.className = `bubble ${role}`;
  div.textContent = text;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
  return div;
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
    statusEl.textContent = `Ready: ${model}`;
    $("chat").hidden = false;
    $("input").focus();
  } catch (e) {
    statusEl.textContent =
      `Load failed: ${e.message}. This needs WebGPU — use desktop Chrome or Edge (chrome://gpu should show WebGPU enabled).`;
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
    await runTurn(bubble);
  } catch (e) {
    bubble.textContent = `Error: ${e.message}`;
  }
});

async function runTurn(bubble) {
  let reply = await engine.chat.completions.create({
    messages: history,
    tools: toolDefs,
    tool_choice: "auto",
  });
  let msg = reply.choices[0].message;

  // Allow a few sequential tool calls (e.g. list_stations -> get_gage_height).
  for (let hop = 0; hop < 4 && msg.tool_calls?.length; hop++) {
    history.push(msg);

    for (const call of msg.tool_calls) {
      const name = call.function.name;
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        /* leave args empty on malformed JSON */
      }
      bubble.textContent = `calling ${name}(${JSON.stringify(args)}) …`;

      let result;
      try {
        result = toolImpls[name] ? await toolImpls[name](args) : { error: `unknown tool: ${name}` };
      } catch (e) {
        result = { error: e.message };
      }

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

  history.push({ role: "assistant", content: msg.content ?? "" });
  bubble.textContent = msg.content?.trim() || "(no answer)";
}

function logToolCall(name, args, result) {
  const div = document.createElement("div");
  div.className = "bubble tool";
  div.textContent = `[tool] ${name}(${JSON.stringify(args)}) -> ${JSON.stringify(result)}`;
  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
}
