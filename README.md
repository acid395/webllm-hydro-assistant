# WebLLM Hydro Assistant

A minimal, build-free web app that runs a large language model **entirely in your
browser** ([WebLLM](https://github.com/mlc-ai/web-llm) + WebGPU) and gives it
**tool calling** over public [USGS Water Services](https://waterservices.usgs.gov/)
data. Ask a plain-English question about a river; the model picks a tool, the app
runs it, and the model answers with the number.

This is a starting point for the larger idea of a browser agent for
**hydroinformatics on `.gov` sites** — see [Notes on the `.gov` goal](#notes-on-the-gov-goal).

## What's here

| File | Purpose |
|------|---------|
| `index.html` | UI: model picker, load button, chat log |
| `app.js` | Loads the WebLLM engine, runs the user → tool → answer loop |
| `tools.js` | Tool schemas + implementations (real USGS API calls, synthetic fallback) |
| `styles.css` | Styling |

No bundler, no `npm install`. WebLLM is loaded from a CDN (`esm.run`); model
weights are downloaded from the MLC/HuggingFace CDN on first use and cached in the
browser.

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

- `List the stations you know about in TX`
- `What is the current gage height on the Potomac near Washington?`
- `How much water is flowing in the Mississippi at St. Louis right now?`

The dark boxes in the log show the exact tool call and the raw result, so you can
see what the model decided to do.

## How the tool-calling loop works

1. The user message is added to `history`.
2. `engine.chat.completions.create({ messages, tools, tool_choice: "auto" })` —
   the model may return `tool_calls` instead of text.
3. For each tool call, `app.js` runs the matching function in `tools.js` and
   appends a `role: "tool"` message with the JSON result.
4. The model is called again; it either calls another tool (up to 4 hops) or
   returns the final answer.

To add a capability, add one entry to `toolDefs` and one function to `toolImpls`
in `tools.js` — nothing else changes.

## Model notes

| Model | Size | Tool-calling reliability |
|-------|------|--------------------------|
| `Qwen2.5-1.5B-Instruct` | ~1.1 GB | OK on this small tool set; occasional bad args |
| `Qwen2.5-3B-Instruct` | ~2 GB | Good |
| `Llama-3.2-3B-Instruct` | ~2 GB | Good |
| `Hermes-2-Pro-Llama-3-8B` | ~5 GB | Best, slowest to load |

Small in-browser models degrade quickly as the number of tools and the nesting of
arguments grow. Keep the tool surface flat and small.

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
