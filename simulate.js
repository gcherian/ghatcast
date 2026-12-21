"use strict";

// Kootickal storm simulation: gauge rainfall -> soil bucket -> D8 routing -> infinite-slope stability.
// All parameters are scenario assumptions; nothing here is calibrated.

const byId = id => document.getElementById(id);
const fmt = (v, d = 1) => Number.isFinite(v) ? v.toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: 0 }) : "–";
const SUBSTEP_S = 60;
const GAMMA_W = 9.81;
const GAMMA_S = 18;
const STEEP_DEG = 20;
const CHANNEL_SHOW_KM2 = 0.3;

const PARAMS = [
  ["soilCap", "Soil storage capacity, mm", 120, 40, 500, 10],
  ["initWet", "Soil wetness two days before, %", 80, 0, 100, 5],
  ["drainH", "Soil drainage time, h", 12, 2, 240, 1],
  ["vHill", "Hillslope flow speed, m/s", 0.3, 0.02, 1, 0.02],
  ["vChan", "Channel flow speed, m/s", 2.5, 0.3, 5, 0.1],
  ["chanKm2", "Channel starts at, km²", 0.5, 0.05, 5, 0.05],
  ["soilDepth", "Soil depth on slopes, m", 1.5, 0.5, 4, 0.1],
  ["cohesion", "Soil and root cohesion, kPa", 5, 0, 20, 0.5],
  ["phi", "Friction angle, °", 32, 20, 45, 1],
  ["trans", "Soil transmissivity, m²/day", 60, 5, 400, 5],
  ["wetWinH", "Rain window for slope wetness, h", 6, 3, 72, 3],
];

let D, N, cells, cellLat, cellLon, weights, rainField, params = {};
const CASES = {
  "kootickal-2021": {},
  "wayanad-2024": {
    note: "Only four state gauges reported, none in the upper valley; the nearest (Ambittampotty) is about 13 km away. The rain over the slide source is therefore a guess from distant gauges and almost certainly too low. The outlet is placed about 6 km down the debris-flow path from the source, near Chooralmala; check it against the mapped runout.",
  },
};
let result, map, overlay, outlineLayer, gaugeMarkers = [], timer = null, step = 0, stage = [];
const canvas = document.createElement("canvas");
const ctx2 = canvas.getContext("2d");

function stepTime(t) {
  return new Date(Date.parse(D.start + "Z") + t * D.step_minutes * 60000);
}
function clockLabel(t, short = false) {
  const d = stepTime(t);
  const opts = short ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }
    : { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" };
  return new Intl.DateTimeFormat("en-GB", opts).format(d);
}

function prepare() {
  const { rows, cols, bounds } = D.grid;
  N = rows * cols;
  const south = bounds[0][0], west = bounds[0][1], north = bounds[1][0], east = bounds[1][1];
  const dy = (north - south) / rows, dx = (east - west) / cols;
  cells = [];
  cellLat = new Float64Array(N);
  cellLon = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const r = Math.floor(i / cols), c = i % cols;
    cellLat[i] = north - (r + 0.5) * dy;
    cellLon[i] = west + (c + 0.5) * dx;
    if (D.mask[i]) cells.push(i);
  }
  // Inverse-distance weights (power 2) from every gauge to every basin cell.
  const G = D.gauges.length;
  weights = new Float32Array(cells.length * G);
  const kmLat = 111.195, kmLon = 111.195 * Math.cos(cellLat[cells[0]] * Math.PI / 180);
  cells.forEach((i, k) => {
    let sum = 0;
    D.gauges.forEach((g, j) => {
      const d = Math.max(0.5, Math.hypot((cellLat[i] - g.at[0]) * kmLat, (cellLon[i] - g.at[1]) * kmLon));
      const w = 1 / (d * d);
      weights[k * G + j] = w;
      sum += w;
    });
    for (let j = 0; j < G; j++) weights[k * G + j] /= sum;
  });
  rainField = new Float32Array(D.steps * cells.length);
  for (let t = 0; t < D.steps; t++) {
    for (let k = 0; k < cells.length; k++) {
      let v = 0;
      for (let j = 0; j < G; j++) v += weights[k * G + j] * D.gauges[j].rain[t];
      rainField[t * cells.length + k] = v;
    }
  }
}

function simulate() {
  const p = params, K = cells.length, T = D.steps;
  const cellArea = D.grid.cell_km2 * 1e6;
  const cellM = D.grid.cell_m;
  const cols = D.grid.cols;
  const dtStep = D.step_minutes * 60;
  const subs = Math.round(dtStep / SUBSTEP_S);
  const pos = new Int32Array(N).fill(-1);
  cells.forEach((i, k) => { pos[i] = k; });
  const recv = new Int32Array(K), frac = new Float32Array(K), isChan = new Uint8Array(K);
  cells.forEach((i, k) => {
    const r = D.receiver[i];
    recv[k] = r >= 0 ? pos[r] : -1;
    const areaKm2 = D.accumulation[i] * D.grid.cell_km2;
    isChan[k] = areaKm2 >= p.chanKm2 ? 1 : 0;
    const diag = r >= 0 && (Math.floor(r / cols) !== Math.floor(i / cols)) && (r % cols !== i % cols);
    const L = cellM * (diag ? Math.SQRT2 : 1);
    frac[k] = Math.min(1, (isChan[k] ? p.vChan : p.vHill) * SUBSTEP_S / L);
  });
  // Downstream-first order, so water moves at most one cell per substep.
  const order = D.order.map(i => pos[i]).reverse();
  const S = new Float32Array(K).fill(p.soilCap * p.initWet / 100);
  const V = new Float64Array(K);
  const soil = new Float32Array(T * K), flow = new Float32Array(T * K), fs = new Float32Array(T * K);
  const outletQ = new Float32Array(T), meanRain = new Float32Array(T), unstable = new Float32Array(T);
  const supply = new Float64Array(K), out = new Float64Array(K);
  const rain24 = new Float64Array(K);
  const win = Math.max(1, Math.round(p.wetWinH * 60 / D.step_minutes));
  const tanPhi = Math.tan(p.phi * Math.PI / 180);
  const steep = [];
  const geo = cells.map((i, k) => {
    const b = D.slope_deg[i] * Math.PI / 180;
    if (D.slope_deg[i] >= STEEP_DEG) steep.push(k);
    return { sin: Math.sin(b), cos: Math.cos(b), a: D.accumulation[i] * cellArea / cellM };
  });
  // Two dry warm-up days fill the river network from the starting soil store, so the
  // window does not open with an artificial drainage pulse. Results are kept from t = 0.
  const SPIN = Math.round(48 * 60 / D.step_minutes);
  for (let t = -SPIN; t < T; t++) {
    const keep = t >= 0;
    let rsum = 0;
    for (let k = 0; k < K; k++) {
      const P = keep ? rainField[t * K + k] : 0;
      rsum += P;
      if (keep) {
        rain24[k] += P;
        if (t >= win) rain24[k] -= rainField[(t - win) * K + k];
      }
      let s = S[k] + P;
      const R = Math.max(0, s - p.soilCap);
      s -= R;
      const Dr = s * Math.min(1, dtStep / (p.drainH * 3600));
      s -= Dr;
      S[k] = s;
      if (keep) soil[t * K + k] = s / p.soilCap;
      supply[k] = (R + Dr) / 1000 * cellArea / subs;
      out[k] = 0;
    }
    if (keep) meanRain[t] = rsum / K;
    let qOut = 0;
    for (let n = 0; n < subs; n++) {
      for (let k = 0; k < K; k++) V[k] += supply[k];
      for (const k of order) {
        const o = V[k] * frac[k];
        V[k] -= o;
        out[k] += o;
        if (recv[k] >= 0) V[recv[k]] += o; else qOut += o;
      }
    }
    if (!keep) continue;
    outletQ[t] = qOut / dtStep;
    for (let k = 0; k < K; k++) flow[t * K + k] = out[k] / dtStep;
    // Steady-state wetness from the last 24 h of rain (TOPMODEL / SHALSTAB form).
    let bad = 0;
    for (let k = 0; k < K; k++) fs[t * K + k] = NaN;
    for (const k of steep) {
      const g = geo[k];
      const recharge = rain24[k] / 1000 * (24 / p.wetWinH); // m/day over the window
      const hz = Math.min(1, recharge * g.a / (p.trans * g.sin));
      const z = p.soilDepth, h = hz * z;
      const F = (p.cohesion + (GAMMA_S * z - GAMMA_W * h) * g.cos * g.cos * tanPhi) / (GAMMA_S * z * g.sin * g.cos);
      fs[t * K + k] = F;
      if (F < 1) bad++;
    }
    unstable[t] = steep.length ? bad / steep.length * 100 : 0;
  }
  return { soil, flow, fs, outletQ, meanRain, unstable, isChan, steepCount: steep.length };
}

// ---------- colour ramps ----------
function lerp(a, b, f) { return a.map((v, i) => Math.round(v + (b[i] - v) * f)); }
function ramp(stops, x) {
  x = Math.max(0, Math.min(1, x));
  for (let i = 1; i < stops.length; i++) {
    if (x <= stops[i][0]) {
      const f = (x - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
      return lerp(stops[i - 1][1], stops[i][1], f);
    }
  }
  return stops[stops.length - 1][1];
}
const RAIN = [[0, [198, 225, 245]], [0.25, [78, 154, 214]], [0.5, [38, 84, 180]], [0.75, [120, 40, 150]], [1, [190, 20, 80]]];
const SOIL = [[0, [222, 196, 150]], [0.5, [150, 190, 160]], [0.85, [60, 130, 190]], [1, [20, 60, 150]]];
const FLOW = [[0, [150, 210, 240]], [0.5, [30, 120, 210]], [1, [10, 30, 120]]];
const LEGEND = {
  rain: { stops: RAIN, lo: "0", hi: "40+ mm/h", title: "Rainfall rate" },
  soil: { stops: SOIL, lo: "dry", hi: "full", title: "Soil storage filled" },
  flow: { stops: FLOW, lo: "0.1", hi: "500+ m³/s", title: "River flow (log scale)" },
  slope: { custom: true, title: "Slope safety factor" },
};

function render() {
  const { rows, cols } = D.grid;
  const K = cells.length;
  const layer = document.querySelector("input[name=layer]:checked").value;
  const img = ctx2.createImageData(cols, rows);
  const px = img.data;
  cells.forEach((i, k) => {
    let rgb = null, a = 0;
    if (layer === "rain") {
      const mmh = rainField[step * K + k] * (60 / D.step_minutes);
      if (mmh >= 0.2) { rgb = ramp(RAIN, mmh / 40); a = 200; }
    } else if (layer === "soil") {
      rgb = ramp(SOIL, result.soil[step * K + k]); a = 190;
    } else if (layer === "flow") {
      const area = D.accumulation[i] * D.grid.cell_km2;
      const q = result.flow[step * K + k];
      if (area >= CHANNEL_SHOW_KM2 && q > 0.05) {
        rgb = ramp(FLOW, (Math.log10(q) + 1) / Math.log10(5000)); a = 235;
      }
    } else {
      const F = result.fs[step * K + k];
      if (Number.isFinite(F)) {
        if (F < 1) { rgb = [200, 25, 30]; a = 235; }
        else if (F < 1.3) { rgb = [240, 150, 40]; a = 200; }
        else { rgb = [120, 170, 120]; a = 70; }
      }
    }
    if (rgb) { const o = i * 4; px[o] = rgb[0]; px[o + 1] = rgb[1]; px[o + 2] = rgb[2]; px[o + 3] = a; }
  });
  ctx2.putImageData(img, 0, 0);
  overlay.setUrl(canvas.toDataURL());

  const g0 = D.gauges.map(g => g.rain[step] * (60 / D.step_minutes));
  gaugeMarkers.forEach((m, j) => {
    m.setRadius(4 + Math.sqrt(g0[j]) * 1.8);
    m.setStyle({ fillColor: g0[j] >= 0.2 ? `rgb(${ramp(RAIN, g0[j] / 40)})` : "#fff" });
    m.setTooltipContent(`${D.gauges[j].label}: ${fmt(g0[j])} mm/h now · ${fmt(D.gauges[j].total_mm, 0)} mm in 3 days`);
  });

  byId("sim-clock").textContent = clockLabel(step) + " · " + D.clock;
  byId("sim-time").value = step;
  const peakG = g0.indexOf(Math.max(...g0));
  byId("sim-metrics").replaceChildren(
    metric("Catchment rain", fmt(result.meanRain[step] * (60 / D.step_minutes)) + " mm/h"),
    metric("Outlet flow", fmt(result.outletQ[step], 0) + " m³/s"),
    metric("Unstable steep land", fmt(result.unstable[step]) + "%"),
    metric("Wettest gauge now", g0[peakG] >= 0.2 ? `${D.gauges[peakG].label}, ${fmt(g0[peakG])} mm/h` : "dry"),
  );
  const notes = {
    rain: "Rainfall rate spread from the gauges (circles). Far from a gauge, the pattern is an interpolation, not a measurement: radar would show the real storm cells.",
    soil: "How full each cell's soil store is. Once full, further rain runs straight off.",
    flow: "Simulated discharge along the drainage network. The basin outlet is the black ring.",
    slope: `Red: safety factor below 1 (predicted failure in this scenario). Orange: 1–1.3 (marginal). Shown only for slopes of ${STEEP_DEG}° or more. Uncalibrated; the real landslide locations are not plotted.`,
  };
  byId("layer-note").textContent = notes[layer];
  drawChart();
  drawStage();
}

function metric(label, value) {
  const b = document.createElement("div");
  b.className = "metric";
  const l = document.createElement("span"); l.className = "metric-label"; l.textContent = label;
  const v = document.createElement("strong"); v.className = "metric-value"; v.textContent = value;
  b.append(l, v);
  return b;
}

function setupCanvas(el) {
  const w = el.clientWidth, h = el.clientHeight, s = window.devicePixelRatio || 1;
  el.width = Math.round(w * s); el.height = Math.round(h * s);
  const c = el.getContext("2d");
  c.setTransform(s, 0, 0, s, 0, 0);
  c.clearRect(0, 0, w, h);
  c.font = "11px Arial, sans-serif";
  return [c, w, h];
}

function dayTicks(c, x, top, bottom, n) {
  const perDay = 24 * 60 / D.step_minutes;
  c.fillStyle = "#49646a"; c.textAlign = "center"; c.textBaseline = "top";
  for (let t = 0; t <= n; t += perDay / 2) {
    const X = x(t);
    c.strokeStyle = t % perDay === 0 ? "#cfdcd6" : "#ecf2ef";
    c.beginPath(); c.moveTo(X, top); c.lineTo(X, bottom); c.stroke();
    if (t % perDay === 0 && t < n) c.fillText(clockLabel(t, true).split(",")[0], x(t + perDay / 2), bottom + 5);
  }
}

function drawChart() {
  const el = byId("sim-chart");
  const [c, w, h] = setupCanvas(el);
  const T = D.steps, left = 46, right = w - 50, top = 14, mid = h * 0.62, low = mid + 18, bottom = h - 22;
  const x = t => left + t / T * (right - left);
  const rMax = Math.max(1, ...result.meanRain) * 1.1;
  const qMax = Math.max(1, ...result.outletQ) * 1.1;
  const uMax = Math.max(5, ...result.unstable) * 1.1;
  dayTicks(c, x, top, bottom, T);
  const bw = (right - left) / T * 0.8;
  c.fillStyle = "#4e9ad6";
  for (let t = 0; t < T; t++) {
    const y = top + result.meanRain[t] / rMax * (mid - top);
    c.fillRect(x(t), top, bw, y - top);
  }
  c.strokeStyle = "#167a5c"; c.lineWidth = 2; c.beginPath();
  for (let t = 0; t < T; t++) { const y = mid - result.outletQ[t] / qMax * (mid - top); t ? c.lineTo(x(t + .5), y) : c.moveTo(x(t + .5), y); }
  c.stroke();
  c.strokeStyle = "#c0392b"; c.beginPath();
  for (let t = 0; t < T; t++) { const y = bottom - result.unstable[t] / uMax * (bottom - low); t ? c.lineTo(x(t + .5), y) : c.moveTo(x(t + .5), y); }
  c.stroke(); c.lineWidth = 1;
  c.fillStyle = "#49646a"; c.textBaseline = "middle"; c.textAlign = "right";
  c.fillText(fmt(rMax / (D.step_minutes / 60), 0) + " mm/h", left - 4, mid - 6);
  c.fillText("0", left - 4, top + 4);
  c.textAlign = "left";
  c.fillStyle = "#167a5c"; c.fillText(fmt(qMax, 0) + " m³/s", right + 4, top + 4);
  c.fillStyle = "#c0392b"; c.fillText(fmt(uMax, 0) + "%", right + 4, low + 4);
  c.fillText("0%", right + 4, bottom - 4);
  c.strokeStyle = "#102e34"; c.lineWidth = 1.5;
  c.beginPath(); c.moveTo(x(step + .5), top); c.lineTo(x(step + .5), bottom); c.stroke();
}

function drawStage() {
  const el = byId("sim-stage");
  const [c, w, h] = setupCanvas(el);
  if (!stage.length) { c.fillText("Stage record not available.", 10, 20); return; }
  const T = D.steps, left = 46, right = w - 14, top = 12, bottom = h - 22;
  const x = t => left + t / T * (right - left);
  const t0 = Date.parse(D.start + "Z"), stepMs = D.step_minutes * 60000;
  const pts = stage.map(s => [(Date.parse(s.t + "Z") - t0) / stepMs, s.m]).filter(p => p[0] >= 0 && p[0] <= T);
  const lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1]));
  const y = m => bottom - (m - lo) / Math.max(0.01, hi - lo) * (bottom - top);
  dayTicks(c, x, top, bottom, T);
  c.strokeStyle = "#1b7fa3"; c.lineWidth = 2; c.beginPath();
  pts.forEach((p, i) => i ? c.lineTo(x(p[0]), y(p[1])) : c.moveTo(x(p[0]), y(p[1])));
  c.stroke(); c.lineWidth = 1;
  c.fillStyle = "#49646a"; c.textAlign = "right"; c.textBaseline = "middle";
  c.fillText(fmt(hi, 2) + " m", left - 4, top + 4); c.fillText(fmt(lo, 2) + " m", left - 4, bottom - 4);
  c.strokeStyle = "#102e34"; c.lineWidth = 1.5;
  c.beginPath(); c.moveTo(x(step + .5), top); c.lineTo(x(step + .5), bottom); c.stroke();
}

function legendControl() {
  const ctl = L.control({ position: "bottomright" });
  ctl.onAdd = () => { const d = document.createElement("div"); d.className = "sim-legend"; d.id = "sim-legend"; return d; };
  ctl.addTo(map);
}
function updateLegend() {
  const layer = document.querySelector("input[name=layer]:checked").value;
  const L0 = LEGEND[layer], el = byId("sim-legend");
  if (L0.custom) {
    el.innerHTML = `<b>${L0.title}</b><br><span style="color:#c8191e">■</span> below 1, fails<br><span style="color:#f09628">■</span> 1–1.3, marginal<br><span style="color:#78aa78">■</span> 1.3+, stable`;
    return;
  }
  const grad = L0.stops.map(([f, c]) => `rgb(${c}) ${f * 100}%`).join(",");
  el.innerHTML = `<b>${L0.title}</b><div class="bar" style="background:linear-gradient(90deg,${grad})"></div><div class="ends"><span>${L0.lo}</span><span>${L0.hi}</span></div>`;
}

function buildMap() {
  map = L.map("sim-map", { scrollWheelZoom: false });
  const topo = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", { maxZoom: 17, opacity: 0.85,
    attribution: "Map data © OpenStreetMap contributors, SRTM · Style © OpenTopoMap (CC-BY-SA)" });
  const imagery = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 18, attribution: "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community" });
  topo.addTo(map);
  L.control.layers({ "Terrain": topo, "Satellite": imagery }).addTo(map);
  L.control.scale({ imperial: false }).addTo(map);
  const b = L.latLngBounds(D.grid.bounds);
  canvas.width = D.grid.cols; canvas.height = D.grid.rows;
  overlay = L.imageOverlay(canvas.toDataURL(), b, { opacity: 0.85 }).addTo(map);
  // Catchment outline from the mask edge.
  const { rows, cols } = D.grid, edge = document.createElement("canvas");
  edge.width = cols; edge.height = rows;
  const e = edge.getContext("2d"), im = e.createImageData(cols, rows);
  for (const i of cells) {
    const r = Math.floor(i / cols), c = i % cols;
    const inside = (rr, cc) => rr >= 0 && rr < rows && cc >= 0 && cc < cols && D.mask[rr * cols + cc];
    if (!(inside(r - 1, c) && inside(r + 1, c) && inside(r, c - 1) && inside(r, c + 1))) {
      im.data.set([16, 46, 52, 255], i * 4);
    }
  }
  e.putImageData(im, 0, 0);
  outlineLayer = L.imageOverlay(edge.toDataURL(), b, { interactive: false }).addTo(map);
  map.fitBounds(b.pad(0.25));
  L.circleMarker(D.outlet_latlon, { radius: 7, color: "#102e34", weight: 3, fill: false })
    .bindTooltip("Simulated outlet · " + D.catchment_km2 + " km² upstream").addTo(map);
  L.marker(D.event_marker, { title: "Event marker" }).bindTooltip(D.event_note || "Event marker").addTo(map);
  gaugeMarkers = D.gauges.map(g => L.circleMarker(g.at, { radius: 5, color: "#102e34", weight: 1.2, fillColor: "#fff", fillOpacity: 0.95 })
    .bindTooltip(g.label).addTo(map));
  legendControl();
}

function buildSettings() {
  const box = byId("sim-settings");
  box.replaceChildren();
  for (const [key, label, def, min, max, st] of PARAMS) {
    params[key] ??= def;
    const lab = document.createElement("label");
    lab.textContent = label;
    const inp = document.createElement("input");
    Object.assign(inp, { type: "number", min, max, step: st, value: params[key] });
    inp.addEventListener("change", () => {
      const v = Number(inp.value);
      if (!Number.isFinite(v) || v < min || v > max) { inp.value = params[key]; return; }
      params[key] = v;
      result = simulate();
      render();
    });
    lab.append(inp);
    box.append(lab);
  }
}

function play() {
  if (timer) { clearInterval(timer); timer = null; byId("sim-play").textContent = "Play"; return; }
  if (step >= D.steps - 1) step = 0;
  byId("sim-play").textContent = "Pause";
  timer = setInterval(() => {
    if (step >= D.steps - 1) { play(); return; }
    step++;
    render();
  }, Number(byId("sim-speed").value));
}

async function start() {
  try {
    const wanted = new URLSearchParams(location.search).get("case");
    const caseId = CASES[wanted] ? wanted : "kootickal-2021";
    document.querySelectorAll(".sim-cases a").forEach(a => a.toggleAttribute("aria-current", a.dataset.case === caseId));
    const r = await fetch(`sim/${caseId}.json`, { cache: "no-store" });
    if (!r.ok) throw new Error("Simulation inputs missing. Run tools/build_storm_sim.py.");
    D = await r.json();
    const info = CASES[caseId];
    document.title = `${D.title} · GhatCast`;
    byId("title").textContent = D.title;
    byId("sim-area").textContent = `Kerala Western Ghats · ${D.area}`;
    byId("sim-lede").textContent = `Observed gauge rainfall from ${D.period} drives a water-balance, river-routing and slope-stability model on every ${Math.round(D.grid.cell_m)} m cell of a ${D.catchment_km2} km² catchment.`;
    byId("gauge-count").textContent = D.gauges.length;
    if (info.note) { byId("sim-case-note").textContent = info.note; byId("sim-case-note").hidden = false; }
    byId("stage-panel").hidden = !(D.stage && D.stage[0]);
    if (D.stage && D.stage[0]) {
      const s = await fetch("hydrology/" + D.stage[0].sample).then(x => x.text());
      stage = s.trim().split("\n").slice(1).map(line => { const [t, m] = line.split(","); return { t, m: Number(m) }; });
      byId("stage-note").textContent = `Vallamkulam is far downstream of the simulated outlet, so its rise should lag the simulated flow. Gauge datum and clock are unverified; ${D.stage[0].count} readings, peak ${D.stage[0].peak_m} m at ${D.stage[0].peak_at.replace("T", " ")} (source clock).`;
    }
    prepare();
    for (const [key, , def] of PARAMS) params[key] = def;
    buildSettings();
    buildMap();
    result = simulate();
    const slider = byId("sim-time");
    slider.max = D.steps - 1;
    // Open on the half-hour of highest catchment rain.
    step = result.meanRain.indexOf(Math.max(...result.meanRain));
    slider.addEventListener("input", () => { step = Number(slider.value); render(); });
    document.querySelectorAll("input[name=layer]").forEach(el => el.addEventListener("change", () => { updateLegend(); render(); }));
    byId("sim-play").addEventListener("click", play);
    byId("sim-reset").addEventListener("click", () => { for (const [k, , d] of PARAMS) params[k] = d; buildSettings(); result = simulate(); render(); });
    byId("sim-credits").textContent = D.credits;
    byId("sim-status").hidden = true;
    byId("sim-ui").hidden = false;
    map.invalidateSize();
    map.fitBounds(L.latLngBounds(D.grid.bounds).pad(0.04));
    updateLegend();
    render();
    new ResizeObserver(() => { drawChart(); drawStage(); }).observe(byId("sim-chart"));
  } catch (err) {
    console.error(err);
    byId("sim-status").textContent = "Could not start the simulation: " + err.message;
  }
}
window.addEventListener("load", start);
