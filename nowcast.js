"use strict";
// Storm nowcast demo: rebuild the rain field from gauges every 30 minutes, move it
// with a steering wind, and score the forecast against what the gauges recorded next.

const byId = id => document.getElementById(id);
const fmt = (v, d = 1) => Number.isFinite(v) ? v.toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: 0 }) : "–";
const M_PER_DEG = 111200;
const STEP_S = 1800;
const IDW_KM = 40, KNOWN_KM = 25;
const HEAVY = 5;            // mm per 30 minutes = 10 mm/h
const MAX_SHIFT = 8;        // cells searched when tracking motion
const LEADS = [1, 2, 3, 4];
const MIN_CASES = 300;      // gauge-half-hours needed before a score is shown
const MODES = { gfs: "Steering wind (GFS)", track: "Tracked from gauges", none: "None (persistence)" };
const CASES = {
  "kootickal-2021": {
    finding: "On the morning of 16 October 2021 the steering wind over central Kerala was almost calm (under 2 m/s in GFS). The rain did not arrive from somewhere else: it grew in place over the hills. Moving yesterday's rain along the wind cannot foresee that, so a simple nowcast does little better than assuming the rain stays put. Seeing storms form needs radar every few minutes (IMD Kochi and Thiruvananthapuram) and a model that learns how cells grow over terrain: that is GhatCast's AI nowcaster.",
  },
  "wayanad-2024": {
    finding: "On 29–30 July 2024 a strong westerly (12–15 m/s at 850 hPa) drove monsoon rain from the Arabian Sea onto the Wayanad hills. The rain that fell on the slide area was over the sea and the coastal plain an hour or two earlier, where there are no rain gauges, so the nowcast is blind exactly where it needs to look. No state gauge reported from the upper valley near the slide source. Radar and satellite rain over the sea would see the rain coming; that is the data GhatCast is built to use.",
  },
};

let D, N, rows, cols, fields, known, stationCell, motionTrack, skill;
let mapFc, mapOb, overFc, overOb, arrow, gaugesFc = [], gaugesOb = [];
let t0 = 0, timer = null;
const canvas = document.createElement("canvas");
const ctx = canvas.getContext("2d");

function stepTime(t) { return new Date(Date.parse(D.start + "Z") + t * D.step_minutes * 60000); }
function clockLabel(t, short = false) {
  const o = short ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }
    : { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" };
  return new Intl.DateTimeFormat("en-GB", o).format(stepTime(t));
}
const hhmm = t => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }).format(stepTime(t));
const lead = () => Number(byId("nc-lead").value);
const mode = () => document.querySelector("input[name=motion]:checked").value;
const cellLat = r => D.grid.north - (r + 0.5) * D.grid.cell_deg;
const cellLon = c => D.grid.west + (c + 0.5) * D.grid.cell_deg;
const midCos = () => Math.cos((D.grid.north + D.grid.south) / 2 * Math.PI / 180);

function km(a, b) {
  const dy = (a[0] - b[0]) * 111.2, dx = (a[1] - b[1]) * 111.2 * Math.cos((a[0] + b[0]) / 360 * Math.PI);
  return Math.hypot(dx, dy);
}

// Rain field for every half-hour from inverse-distance weighting of the gauges.
function buildFields() {
  rows = D.grid.rows; cols = D.grid.cols; N = rows * cols;
  const S = D.stations, T = D.steps;
  const weights = new Array(N);
  known = new Uint8Array(N);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c, at = [cellLat(r), cellLon(c)];
    const near = [];
    let nearest = Infinity;
    S.forEach((s, k) => {
      const d = km(at, s.at);
      nearest = Math.min(nearest, d);
      if (d <= IDW_KM) near.push([k, 1 / Math.max(d, 1) ** 2]);
    });
    known[i] = nearest <= KNOWN_KM ? 1 : 0;
    const sum = near.reduce((a, [, w]) => a + w, 0);
    weights[i] = near.map(([k, w]) => [k, w / sum]);
  }
  fields = [];
  for (let t = 0; t < T; t++) {
    const f = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (!known[i]) { f[i] = NaN; continue; }
      let v = 0;
      for (const [k, w] of weights[i]) v += w * S[k].rain[t];
      f[i] = v;
    }
    fields.push(f);
  }
  stationCell = S.map(s => {
    const r = Math.floor((D.grid.north - s.at[0]) / D.grid.cell_deg), c = Math.floor((s.at[1] - D.grid.west) / D.grid.cell_deg);
    return [Math.min(rows - 1, Math.max(0, r)), Math.min(cols - 1, Math.max(0, c))];
  });
}

// Motion, in metres per second (u east, v north).
function gfsWind(t) {
  const W = D.wind;
  if (!W.length) return [0, 0];
  if (t <= W[0].step) return [W[0].u, W[0].v];
  if (t >= W[W.length - 1].step) return [W[W.length - 1].u, W[W.length - 1].v];
  for (let i = 1; i < W.length; i++) {
    if (t <= W[i].step) {
      const f = (t - W[i - 1].step) / (W[i].step - W[i - 1].step);
      return [W[i - 1].u + f * (W[i].u - W[i - 1].u), W[i - 1].v + f * (W[i].v - W[i - 1].v)];
    }
  }
  return [0, 0];
}

function trackMotion() {
  // Shift (in cells) that best lines up field t-1 with field t, by correlation.
  const raw = [null];
  const cellM = D.grid.cell_deg * M_PER_DEG;
  for (let t = 1; t < D.steps; t++) {
    const a = fields[t - 1], b = fields[t];
    let ra = 0, n = 0;
    for (let i = 0; i < N; i++) if (known[i]) { ra += a[i] + b[i]; n++; }
    if (ra / n < 0.4) { raw.push(null); continue; }   // too little rain to track
    let best = -2, bd = [0, 0];
    for (let dr = -MAX_SHIFT; dr <= MAX_SHIFT; dr++) for (let dc = -MAX_SHIFT; dc <= MAX_SHIFT; dc++) {
      let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, m = 0;
      for (let r = 1; r < rows; r += 2) {
        const r0 = r - dr;
        if (r0 < 0 || r0 >= rows) continue;
        for (let c = 1; c < cols; c += 2) {
          const c0 = c - dc;
          if (c0 < 0 || c0 >= cols) continue;
          const x = a[r0 * cols + c0], y = b[r * cols + c];
          if (!(x === x && y === y)) continue;
          sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; m++;
        }
      }
      if (m < 30) continue;
      const cov = sxy / m - sx / m * sy / m, vx = sxx / m - (sx / m) ** 2, vy = syy / m - (sy / m) ** 2;
      const corr = vx > 0 && vy > 0 ? cov / Math.sqrt(vx * vy) : -2;
      if (corr > best + 1e-6) { best = corr; bd = [dr, dc]; }
    }
    raw.push([bd[1] * cellM * midCos() / STEP_S, -bd[0] * cellM / STEP_S]);
  }
  // Average over the last two hours of trackable steps.
  return raw.map((_, t) => {
    const win = raw.slice(Math.max(0, t - 3), t + 1).filter(Boolean);
    if (!win.length) return [0, 0];
    return [win.reduce((s, v) => s + v[0], 0) / win.length, win.reduce((s, v) => s + v[1], 0) / win.length];
  });
}

function motion(t, m) {
  if (m === "gfs") return gfsWind(t);
  if (m === "track") return motionTrack[t];
  return [0, 0];
}

// Value of the field at fractional row/column, bilinear; NaN if any corner is unknown.
function sample(f, rr, cc) {
  if (rr < 0 || cc < 0 || rr > rows - 1 || cc > cols - 1) return NaN;
  const r0 = Math.floor(rr), c0 = Math.floor(cc), r1 = Math.min(rows - 1, r0 + 1), c1 = Math.min(cols - 1, c0 + 1);
  const fr = rr - r0, fc = cc - c0;
  const v = f[r0 * cols + c0] * (1 - fr) * (1 - fc) + f[r0 * cols + c1] * (1 - fr) * fc + f[r1 * cols + c0] * fr * (1 - fc) + f[r1 * cols + c1] * fr * fc;
  return v;
}
function shiftCells(t, L, m) {
  const [u, v] = motion(t, m), sec = L * STEP_S, cellM = D.grid.cell_deg * M_PER_DEG;
  return [v * sec / cellM, u * sec / (cellM * midCos())];   // rows moved north, columns moved east
}
function forecastAt(t, L, m, r, c) {
  const [dn, de] = shiftCells(t, L, m);
  return sample(fields[t], r + dn, c - de);
}
function forecastField(t, L, m) {
  const out = new Float32Array(N);
  const [dn, de] = shiftCells(t, L, m);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out[r * cols + c] = sample(fields[t], r + dn, c - de);
  return out;
}

function basinMean(get) {
  let s = 0, n = 0;
  for (const i of D.catchment.cells) {
    const v = get(Math.floor(i / cols), i % cols);
    if (v === v) { s += v; n++; }
  }
  return n ? s / n : NaN;
}

function scoreAll() {
  // Score every method on the same gauge-times: those where all of them have a forecast.
  const modes = Object.keys(MODES);
  skill = {};
  for (const m of modes) skill[m] = {};
  for (const L of LEADS) {
    const acc = Object.fromEntries(modes.map(m => [m, { h: 0, mi: 0, fa: 0, ae: 0 }]));
    let n = 0, skipped = 0;
    for (let t = 0; t + L < D.steps; t++) {
      D.stations.forEach((s, k) => {
        const obs = s.rain[t + L];
        const [r, c] = stationCell[k];
        const fc = modes.map(m => forecastAt(t, L, m, r, c));
        if (fc.some(v => v !== v)) { skipped++; return; }
        n++;
        modes.forEach((m, j) => {
          const o = obs >= HEAVY, f = fc[j] >= HEAVY, a = acc[m];
          if (o && f) a.h++; else if (o) a.mi++; else if (f) a.fa++;
          a.ae += Math.abs(fc[j] - obs) * 2;
        });
      });
    }
    for (const m of modes) {
      const a = acc[m];
      skill[m][L] = { csi: a.h + a.mi + a.fa ? a.h / (a.h + a.mi + a.fa) : NaN, hits: a.h, misses: a.mi, fa: a.fa, mae: a.ae / n, n, skipped };
    }
  }
}

// ----- drawing -----
function lerp(a, b, f) { return a.map((v, i) => Math.round(v + (b[i] - v) * f)); }
const RAMP = [[0, [198, 225, 245]], [0.25, [78, 154, 214]], [0.5, [38, 84, 180]], [0.75, [120, 40, 150]], [1, [190, 20, 80]]];
function ramp(x) {
  x = Math.max(0, Math.min(1, x));
  for (let i = 1; i < RAMP.length; i++) if (x <= RAMP[i][0]) return lerp(RAMP[i - 1][1], RAMP[i][1], (x - RAMP[i - 1][0]) / (RAMP[i][0] - RAMP[i - 1][0]));
  return RAMP[RAMP.length - 1][1];
}
const rainColor = mmh => ramp(Math.sqrt(mmh / 40));

function paint(f) {
  canvas.width = cols; canvas.height = rows;
  const img = ctx.createImageData(cols, rows);
  for (let i = 0; i < N; i++) {
    const v = f[i] * 2;
    if (v !== v) { img.data.set([110, 118, 120, 95], i * 4); continue; }
    if (v < 0.5) continue;
    const [R, G, B] = rainColor(v);
    img.data.set([R, G, B, Math.round(120 + 110 * Math.min(1, v / 20))], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

function compass(u, v) {
  const deg = (Math.atan2(u, v) * 180 / Math.PI + 360) % 360;
  return ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"][Math.round(deg / 45) % 8];
}

function metric(label, value) {
  const b = document.createElement("div"); b.className = "metric";
  const l = document.createElement("span"); l.className = "metric-label"; l.textContent = label;
  const v = document.createElement("strong"); v.className = "metric-value"; v.textContent = value;
  b.append(l, v); return b;
}

function render() {
  const L = lead(), m = mode(), tv = t0 + L;
  byId("nc-time").max = D.steps - 1 - L;
  if (t0 > D.steps - 1 - L) t0 = D.steps - 1 - L;
  byId("nc-time").value = t0;
  byId("nc-clock").textContent = `Forecast made ${clockLabel(t0)} · ${D.clock}`;
  const fc = forecastField(t0, L, m);
  overFc.setUrl(paint(fc));
  overOb.setUrl(paint(fields[tv]));
  const ahead = L === 1 ? "30 minutes" : L === 2 ? "1 hour" : L === 3 ? "90 minutes" : "2 hours";
  byId("cap-fc").textContent = `Nowcast: rain expected at ${hhmm(tv)}, made at ${hhmm(t0)} (${ahead} ahead)`;
  byId("cap-ob").textContent = `What the gauges recorded at ${hhmm(tv)}`;
  if (SAT && byId("nc-sat").checked && SAT.frames[tv]) {
    satOver.setUrl(paintSat(SAT.frames[tv])).setOpacity(0.8); overOb.setOpacity(0);
    byId("cap-ob").textContent = `What NASA's IMERG satellite estimate showed at ${hhmm(tv)} (gauges as dots)`;
  } else if (satOver) { satOver.setOpacity(0); overOb.setOpacity(0.85); }

  const [u, v] = motion(t0, m), spd = Math.hypot(u, v);
  const sec = L * STEP_S, start = D.event_marker;
  const end = [start[0] + v * sec / M_PER_DEG, start[1] + u * sec / (M_PER_DEG * Math.cos(start[0] * Math.PI / 180))];
  arrow.setLatLngs(spd > 0.2 ? [[start, end]] : []);

  D.stations.forEach((s, k) => {
    const now = s.rain[t0] * 2, then = s.rain[tv] * 2;
    const style = x => ({ radius: 3 + Math.min(9, Math.sqrt(x) * 1.6), fillColor: x >= 0.5 ? `rgb(${rainColor(x)})` : "#fff" });
    gaugesFc[k].setStyle(style(now)).setTooltipContent(`${s.label}: ${fmt(now)} mm/h at ${hhmm(t0)}`);
    gaugesOb[k].setStyle(style(then)).setTooltipContent(`${s.label}: ${fmt(then)} mm/h at ${hhmm(tv)}`);
  });

  let h = 0, mi = 0, fa = 0;
  D.stations.forEach((s, k) => {
    const [r, c] = stationCell[k], f = fc[r * cols + c];
    if (f !== f) return;
    const o = s.rain[tv] >= HEAVY, p = f >= HEAVY;
    if (o && p) h++; else if (o) mi++; else if (p) fa++;
  });
  const bf = basinMean((r, c) => fc[r * cols + c]) * 2, bo = basinMean((r, c) => fields[tv][r * cols + c]) * 2;
  const box = byId("nc-metrics"); box.replaceChildren(
    metric("Storm motion", m === "none" ? "held still" : spd < 0.5 ? "almost calm" : `${fmt(spd)} m/s toward the ${compass(u, v)}`),
    metric(`Catchment rain at ${hhmm(tv)}`, `forecast ${fmt(bf)} · actual ${fmt(bo)} mm/h`),
    metric("Heavy rain at gauges", `${h} caught · ${mi} missed · ${fa} false`),
    metric("Gauges reporting", `${D.stations.length}`));
  drawChart();
}

function setupCanvas(el) {
  const w = el.clientWidth, h = el.clientHeight, s = window.devicePixelRatio || 1;
  el.width = Math.round(w * s); el.height = Math.round(h * s);
  const c = el.getContext("2d"); c.setTransform(s, 0, 0, s, 0, 0); c.clearRect(0, 0, w, h); c.font = "11px Arial, sans-serif";
  return [c, w, h];
}

function drawChart() {
  const el = byId("nc-chart"), [c, w, h] = setupCanvas(el);
  const L = lead(), m = mode(), T = D.steps, left = 46, right = w - 14, top = 12, bottom = h - 24;
  const x = t => left + (right - left) * t / T;
  const obs = [], fc = [], pers = [];
  for (let t = 0; t < T; t++) {
    obs.push(basinMean((r, cc) => fields[t][r * cols + cc]) * 2);
    fc.push(t >= L ? basinMean((r, cc) => forecastAt(t - L, L, m, r, cc)) * 2 : NaN);
    pers.push(t >= L ? obs[t - L] : NaN);
  }
  const max = Math.max(10, ...obs.filter(Number.isFinite), ...fc.filter(Number.isFinite)) * 1.1;
  const y = v => bottom - (bottom - top) * v / max;
  const perDay = 48;
  c.textAlign = "center"; c.textBaseline = "top"; c.fillStyle = "#49646a";
  for (let t = 0; t <= T; t += 24) {
    c.strokeStyle = t % perDay ? "#ecf2ef" : "#cfdcd6"; c.beginPath(); c.moveTo(x(t), top); c.lineTo(x(t), bottom); c.stroke();
    if (t % perDay === 0 && t < T) c.fillText(clockLabel(t, true).split(",")[0], x(t + 24), bottom + 6);
  }
  c.textAlign = "right"; c.textBaseline = "middle";
  for (const v of [0, max / 2, max]) { c.fillText(fmt(v, 0), left - 6, y(v)); }
  c.save(); c.translate(12, (top + bottom) / 2); c.rotate(-Math.PI / 2); c.textAlign = "center"; c.fillText("mm/h", 0, 0); c.restore();
  const bw = Math.max(1, (right - left) / T - 1);
  c.fillStyle = "#7fb2de";
  obs.forEach((v, t) => { if (v > 0) c.fillRect(x(t), y(v), bw, bottom - y(v)); });
  const line = (arr, color, dash) => {
    c.strokeStyle = color; c.lineWidth = 2; c.setLineDash(dash); c.beginPath(); let on = false;
    arr.forEach((v, t) => { if (!Number.isFinite(v)) { on = false; return; } const X = x(t) + bw / 2; on ? c.lineTo(X, y(v)) : c.moveTo(X, y(v)); on = true; });
    c.stroke(); c.setLineDash([]);
  };
  line(pers, "#9aa5a8", [4, 3]);
  if (m !== "none") line(fc, "#0b5b52", []);
  c.strokeStyle = "#102e34"; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x(t0 + L) + bw / 2, top); c.lineTo(x(t0 + L) + bw / 2, bottom); c.stroke();
  byId("chart-eyebrow").textContent = `Over the ${D.catchment.name} catchment (${D.catchment.km2} km²)`;
  byId("chart-note").textContent = `Blue bars: rain the gauges put over the catchment. Green line: the nowcast for each half-hour, made ${L * 30} minutes earlier with the selected motion. Dashed grey: "rain stays put" (persistence). The vertical line marks the selected forecast time.`;
}

function drawSkill() {
  const t = document.createElement("table"); t.className = "nc-skill";
  t.innerHTML = `<thead><tr><th>Storm motion</th>${LEADS.map(L => `<th>${L * 30} min ahead</th>`).join("")}</tr></thead>`;
  const body = document.createElement("tbody");
  const best = {};
  for (const L of LEADS) best[L] = skill.none[L].n < MIN_CASES ? NaN : Math.max(...Object.keys(MODES).map(m => skill[m][L].csi).filter(Number.isFinite));
  for (const [m, label] of Object.entries(MODES)) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${label}</td>` + LEADS.map(L => {
      const s = skill[m][L];
      if (s.n < MIN_CASES) return `<td><small>too few cases with a gauge upwind (${s.n})</small></td>`;
      return `<td class="${s.csi === best[L] ? "best" : ""}">CSI ${fmt(s.csi, 2)}<br><small>${s.hits} hit · ${s.misses} miss · ${s.fa} false · error ${fmt(s.mae)} mm/h</small></td>`;
    }).join("");
    body.append(tr);
  }
  t.append(body);
  const note = document.createElement("p"); note.className = "source-note";
  note.textContent = `Scored on ${LEADS.map(L => `${skill.none[L].n.toLocaleString("en-IN")}`).join(" / ")} gauge-half-hours (30 min to 2 h). Cases where the moved rain came from an unknown area (no gauge upwind) were left out for every method alike: ${LEADS.map(L => skill.none[L].skipped.toLocaleString("en-IN")).join(" / ")}.`;
  byId("nc-skill").replaceChildren(t, note);
  byId("nc-skill").dataset.skill = JSON.stringify(skill);

  const g = skill.gfs[2], p = skill.none[2], tr = skill.track[2];
  const cmp = (a, b) => a > b + 0.02 ? "better than" : a < b - 0.02 ? "worse than" : "about the same as";
  const items = [
    `One hour ahead, moving the rain with the steering wind scored CSI ${fmt(g.csi, 2)}, ${cmp(g.csi, p.csi)} assuming the rain stays put (${fmt(p.csi, 2)}). Tracking the motion from the gauges scored ${fmt(tr.csi, 2)}.`,
    `Across the event, the simple nowcast missed ${g.misses} heavy-rain half-hours at gauges one hour ahead and caught ${g.hits}. Skill falls quickly with look-ahead time: CSI ${LEADS.filter(L => skill.gfs[L].n >= MIN_CASES).map(L => `${fmt(skill.gfs[L].csi, 2)} at ${L * 30} min`).join(", ")}.${LEADS.some(L => skill.gfs[L].n < MIN_CASES) ? " Beyond that, the rain arriving at most gauges came from where no gauge was, so it cannot be scored at all." : ""}`,
    CASES[D.case].finding,
  ];
  if (D.excluded && D.excluded.length) items.push(`Dropped as faulty: ${D.excluded.map(e => `${e.label} (${e.reason})`).join("; ")}.`);
  const ul = document.createElement("ul"); items.forEach(s => { const li = document.createElement("li"); li.textContent = s; ul.append(li); });
  byId("nc-findings").replaceChildren(ul);
}

let SAT = null, satOver = null;
function paintSat(frame) {
  const c = document.createElement("canvas"); c.width = SAT.cols; c.height = SAT.rows;
  const x = c.getContext("2d"), img = x.createImageData(SAT.cols, SAT.rows);
  frame.forEach((v, i) => { const mmh = v / 10; if (mmh < 0.5) return; const [r, g, b] = rainColor(mmh); img.data.set([r, g, b, 230], i * 4); });
  x.putImageData(img, 0, 0); return c.toDataURL();
}
async function loadSat(caseId) {
  try {
    const r = await fetch(`sim/imerg-${caseId}.json`); if (!r.ok) return;
    SAT = await r.json();
    satOver = L.imageOverlay(paintSat(SAT.frames.find(f => f) || []), [[SAT.south, SAT.west], [SAT.north, SAT.east]], { opacity: 0 }).addTo(mapOb);
    satOver.getElement().style.imageRendering = "pixelated";
    byId("nc-sat-wrap").hidden = false;
    byId("nc-sat").addEventListener("change", render);
    if (new URLSearchParams(location.search).get("sat") === "1") byId("nc-sat").checked = true;
    byId("nc-credits").textContent += " Satellite rain: " + SAT.credits + ".";
  } catch (e) { /* layer is optional */ }
}

function buildMaps() {
  const b = L.latLngBounds([[D.grid.south, D.grid.west], [D.grid.north, D.grid.east]]);
  const make = id => {
    const map = L.map(id, { scrollWheelZoom: false });
    L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", { maxZoom: 17, opacity: 0.8,
      attribution: "Map data © OpenStreetMap contributors, SRTM · Style © OpenTopoMap (CC-BY-SA)" }).addTo(map);
    L.control.scale({ imperial: false }).addTo(map);
    const over = L.imageOverlay(paint(fields[0]), b, { opacity: 0.85 }).addTo(map);
    L.polyline(D.catchment.outline, { color: "#102e34", weight: 2, interactive: false }).addTo(map);
    L.circleMarker(D.event_marker, { radius: 5, color: "#c8191e", weight: 2, fill: false }).bindTooltip("Disaster site").addTo(map);
    const gauges = D.stations.map(s => L.circleMarker(s.at, { radius: 4, color: "#102e34", weight: 1, fillColor: "#fff", fillOpacity: 0.95 }).bindTooltip(s.label).addTo(map));
    map.fitBounds(b);
    return [map, over, gauges];
  };
  [mapFc, overFc, gaugesFc] = make("map-fc");
  [mapOb, overOb, gaugesOb] = make("map-ob");
  arrow = L.polyline([], { color: "#0b5b52", weight: 4, opacity: 0.9 }).bindTooltip("Where the storm is carried in the look-ahead time").addTo(mapFc);
  let syncing = false;
  const sync = (a, z) => a.on("moveend", () => { if (syncing) return; syncing = true; z.setView(a.getCenter(), a.getZoom(), { animate: false }); syncing = false; });
  sync(mapFc, mapOb); sync(mapOb, mapFc);
  const legend = L.control({ position: "bottomright" });
  legend.onAdd = () => {
    const d = document.createElement("div"); d.className = "sim-legend";
    const grad = [0, 0.25, 0.5, 0.75, 1].map(f => `rgb(${ramp(f)}) ${f * 100}%`).join(",");
    d.innerHTML = `<b>Rain, mm/h</b><div class="bar" style="background:linear-gradient(90deg,${grad})"></div><div class="ends"><span>0.5</span><span>10</span><span>40+</span></div><span style="color:#6e7678">■</span> unknown (no gauge)`;
    return d;
  };
  legend.addTo(mapOb);
}

function play() {
  if (timer) { clearInterval(timer); timer = null; byId("nc-play").textContent = "Play"; return; }
  if (t0 >= D.steps - 1 - lead()) t0 = 0;
  byId("nc-play").textContent = "Pause";
  timer = setInterval(() => { if (t0 >= D.steps - 1 - lead()) { play(); return; } t0++; render(); }, Number(byId("nc-speed").value));
}

async function start() {
  try {
    const wanted = new URLSearchParams(location.search).get("case");
    const caseId = CASES[wanted] ? wanted : "kootickal-2021";
    document.querySelectorAll(".sim-cases a").forEach(a => a.toggleAttribute("aria-current", a.dataset.case === caseId));
    const r = await fetch(`sim/nowcast-${caseId}.json`, { cache: "no-store" });
    if (!r.ok) throw new Error("Nowcast inputs missing. Run tools/build_storm_nowcast.py.");
    D = await r.json();
    document.title = `${D.title} · GhatCast`;
    byId("title").textContent = D.title;
    byId("nc-lede").textContent = `Every flood and landslide forecast starts with rain. This page asks a simple question for ${D.period}: using the ${D.stations.length} Kerala telemetry gauges within 130 km and a steering wind, how well could we have said where heavy rain would fall in the next 30 minutes to 2 hours?`;
    byId("nc-status").textContent = "Rebuilding rain fields and scoring every forecast…";
    await new Promise(res => setTimeout(res, 30));
    buildFields();
    motionTrack = trackMotion();
    scoreAll();
    byId("nc-status").hidden = true;
    byId("nc-ui").hidden = false;
    buildMaps();
    // Open one hour before the half-hour of most rain over the catchment.
    let peak = 0, best = -1;
    for (let t = 0; t < D.steps; t++) { const v = basinMean((rr, cc) => fields[t][rr * cols + cc]); if (v > best) { best = v; peak = t; } }
    t0 = Math.max(0, peak - lead());
    byId("nc-time").addEventListener("input", e => { t0 = Number(e.target.value); render(); });
    byId("nc-lead").addEventListener("change", render);
    document.querySelectorAll("input[name=motion]").forEach(el => el.addEventListener("change", render));
    byId("nc-play").addEventListener("click", play);
    byId("nc-credits").textContent = D.credits + " " + D.wind_note + ".";
    mapFc.invalidateSize(); mapOb.invalidateSize();
    drawSkill();
    await loadSat(caseId);
    render();
    new ResizeObserver(drawChart).observe(byId("nc-chart"));
  } catch (error) {
    byId("nc-status").textContent = error.message;
  }
}

window.addEventListener("load", start);
