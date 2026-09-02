// charts.js
// Small, dependency-free inline-SVG charts for tool-result cards.
// Single series only (per-tool call), so no legend is needed — the card's
// title already names what's plotted. Bars for daily totals (precipitation),
// a line for a trend with an observed point + a projected/forecast tail
// (river discharge).

const NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

function fmtNum(v) {
  if (v == null || Number.isNaN(v)) return "–";
  return Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : Math.round(v * 10) / 10;
}

// The API dates are plain "YYYY-MM-DD" calendar dates with no time-of-day
// meaning. `new Date("YYYY-MM-DD")` parses that as UTC midnight, and
// formatting it in a viewer's *local* timezone can then roll it back a
// calendar day for anyone west of UTC (all of the Americas). Parse the
// components and build the Date with the local-time constructor instead, so
// the label always matches the date the API actually reported.
function shortDate(iso) {
  const s = String(iso);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(5, 10);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// SVG clips anything outside its viewBox by default. A center-anchored label
// near either edge (e.g. the first date tick on a 30-point chart, where the
// slot is only ~17px wide) can start a few pixels before x=0 and get its
// left edge sliced off. Switch to a left/right anchor pinned a few px inside
// the edge once the label's center gets close to it.
function edgeAnchor(cx, totalWidth, margin = 4) {
  if (cx < totalWidth * 0.12) return { x: margin, anchor: "start" };
  if (cx > totalWidth * 0.88) return { x: totalWidth - margin, anchor: "end" };
  return { x: cx, anchor: "middle" };
}

// A top-rounded, square-baseline bar path (per the mark spec: 4px rounded
// data-end, square at the baseline).
function barPath(x, y, w, h, r) {
  if (h <= 0) return `M${x},${y} L${x + w},${y} Z`;
  const rr = Math.min(r, w / 2, h);
  return (
    `M${x},${y + h} L${x},${y + rr} ` +
    `Q${x},${y} ${x + rr},${y} ` +
    `L${x + w - rr},${y} Q${x + w},${y} ${x + w},${y + rr} ` +
    `L${x + w},${y + h} Z`
  );
}

// One shared hover tooltip element, reused by every chart on the page.
let tipEl = null;
function tooltip() {
  if (!tipEl) {
    tipEl = document.createElement("div");
    tipEl.className = "chart-tip";
    tipEl.hidden = true;
    document.body.appendChild(tipEl);
  }
  return tipEl;
}
function showTip(x, y, text) {
  const t = tooltip();
  t.textContent = text;
  t.style.left = `${x}px`;
  t.style.top = `${y}px`;
  t.hidden = false;
}
function hideTip() {
  if (tipEl) tipEl.hidden = true;
}

// points: [{ label, value }], unit: string. Highlights the max value directly.
export function barChart({ title, unit, points, width = 520, height = 96 }) {
  const root = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "chart", role: "img" });
  root.appendChild(svgEl("title")).textContent = title || "";

  const top = 18,
    bottom = 16;
  const plotH = height - top - bottom;
  const baseline = top + plotH;
  const n = Math.max(points.length, 1);
  const slot = width / n;
  const barW = Math.max(4, Math.min(22, slot * 0.6));
  const max = Math.max(...points.map((p) => p.value ?? 0), 0.0001);
  const maxIdx = points.reduce((mi, p, i) => (p.value > (points[mi]?.value ?? -Infinity) ? i : mi), 0);

  root.appendChild(svgEl("line", { x1: 0, y1: baseline, x2: width, y2: baseline, class: "chart-axis" }));

  points.forEach((p, i) => {
    const x = i * slot + (slot - barW) / 2;
    const h = ((p.value ?? 0) / max) * plotH;
    const y = baseline - h;
    const bar = svgEl("path", { d: barPath(x, y, barW, h, 4), class: "chart-bar" });
    root.appendChild(bar);

    if (i === maxIdx && p.value > 0) {
      const { x: lx, anchor } = edgeAnchor(x + barW / 2, width);
      const lbl = svgEl("text", { x: lx, y: y - 5, class: "chart-label", "text-anchor": anchor });
      lbl.textContent = `${fmtNum(p.value)}`;
      root.appendChild(lbl);
    }

    // Invisible wide hit target for hover, independent of the (often thin) bar.
    const hit = svgEl("rect", { x: i * slot, y: top, width: slot, height: plotH + bottom, class: "chart-hit" });
    hit.addEventListener("pointermove", (ev) => {
      showTip(ev.clientX + 12, ev.clientY + 12, `${shortDate(p.label)}: ${fmtNum(p.value)} ${unit}`);
    });
    hit.addEventListener("pointerleave", hideTip);
    root.appendChild(hit);
  });

  const first = points[0],
    last = points[points.length - 1];
  if (first) {
    const { x: lx, anchor } = edgeAnchor(slot / 2, width);
    const t1 = svgEl("text", { x: lx, y: height - 2, class: "chart-tick", "text-anchor": anchor });
    t1.textContent = shortDate(first.label);
    root.appendChild(t1);
  }
  if (last && last !== first) {
    const { x: lx, anchor } = edgeAnchor((points.length - 1) * slot + slot / 2, width);
    const t2 = svgEl("text", { x: lx, y: height - 2, class: "chart-tick", "text-anchor": anchor });
    t2.textContent = shortDate(last.label);
    root.appendChild(t2);
  }

  return root;
}

// points: [{ label, value, kind: "observed"|"forecast" }]. Draws a solid
// segment through the observed point(s) and a dashed segment through the
// forecast tail — same hue, so the distinction is certainty, not identity.
export function lineChart({ title, unit, points, width = 520, height = 96 }) {
  const root = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "chart", role: "img" });
  root.appendChild(svgEl("title")).textContent = title || "";

  const top = 18,
    bottom = 16,
    pad = 6;
  const plotH = height - top - bottom;
  const vals = points.map((p) => p.value ?? 0);
  const min = Math.min(...vals),
    max = Math.max(...vals);
  const span = max - min || 1;
  const n = Math.max(points.length - 1, 1);

  const x = (i) => pad + (i * (width - 2 * pad)) / n;
  const y = (v) => top + plotH - ((v - min) / span) * plotH;

  const splitIndex = Math.max(
    0,
    points.findIndex((p) => p.kind === "forecast") - 1
  );

  const seg = (from, to) =>
    points
      .slice(from, to + 1)
      .map((p, i) => `${i === 0 ? "M" : "L"}${x(from + i)},${y(p.value)}`)
      .join(" ");

  if (splitIndex > 0) {
    root.appendChild(svgEl("path", { d: seg(0, splitIndex), class: "chart-line" }));
  }
  root.appendChild(svgEl("path", { d: seg(splitIndex, points.length - 1), class: "chart-line chart-line-forecast" }));

  points.forEach((p, i) => {
    const cx = x(i),
      cy = y(p.value);
    const isEnd = i === points.length - 1 || i === 0;
    if (isEnd) {
      root.appendChild(svgEl("circle", { cx, cy, r: 6, class: "chart-dot-ring" }));
      root.appendChild(svgEl("circle", { cx, cy, r: 4, class: "chart-dot" }));
    }
    const hit = svgEl("circle", { cx, cy, r: 10, class: "chart-hit" });
    hit.addEventListener("pointermove", (ev) => {
      showTip(ev.clientX + 12, ev.clientY + 12, `${shortDate(p.label)}: ${fmtNum(p.value)} ${unit}`);
    });
    hit.addEventListener("pointerleave", hideTip);
    root.appendChild(hit);
  });

  const first = points[0],
    last = points[points.length - 1];
  // Skip the "today" label when there's only one point — it would sit on
  // top of the end label below instead of at a separate start position.
  if (first && points.length > 1) {
    const l1 = svgEl("text", { x: x(0), y: y(first.value) - 10, class: "chart-label", "text-anchor": "start" });
    l1.textContent = `today ${fmtNum(first.value)}`;
    root.appendChild(l1);
  }
  if (last) {
    const l2 = svgEl("text", {
      x: x(points.length - 1),
      y: y(last.value) - 10,
      class: "chart-label",
      "text-anchor": "end",
    });
    l2.textContent = `${fmtNum(last.value)} ${unit}`;
    root.appendChild(l2);
  }

  return root;
}

export function renderChart(spec) {
  if (!spec || !Array.isArray(spec.points) || !spec.points.length) return null;
  return spec.type === "line" ? lineChart(spec) : barChart(spec);
}
