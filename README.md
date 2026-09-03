# WebLLM Hydro Assistant

A browser-only hydrology chat assistant. It runs a language model entirely on
your GPU via [WebLLM](https://github.com/mlc-ai/web-llm) — no server, no API
key — and gives it tool calling over live USGS, NWS, and Open-Meteo data. Ask
about river levels, streamflow, rainfall, or flood alerts in plain English and
it fetches the real numbers.

## Run it

Requires desktop Chrome or Edge with WebGPU enabled (check `chrome://gpu`).

```bash
git clone https://github.com/acid395/webllm-hydro-assistant.git
cd webllm-hydro-assistant
python3 -m http.server 8000
```

Open <http://localhost:8000>, pick a model, click **Load model** (downloads
and caches the weights on first use, 1–5 GB depending on model), and ask a
question.

## License

MIT. Water/weather data from USGS and NWS (public domain), and
[Open-Meteo](https://open-meteo.com/) ([CC BY 4.0](https://open-meteo.com/en/license)).
