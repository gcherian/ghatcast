"use strict";
const LAT0 = 8.25, LAT1 = 12.75, LON0 = 75.75, LON1 = 77.5, STEP = 0.25;
const SITES = [
  ["Kootickal", 9.62, 76.84], ["Mundakkayam", 9.54, 76.88], ["Erumely", 9.48, 76.84],
  ["Idukki", 9.85, 76.97], ["Munnar", 10.09, 77.06], ["Pathanamthitta", 9.26, 76.78],
  ["Nilambur", 11.28, 76.23], ["Mundakkai (Wayanad)", 11.47, 76.15], ["Kalpetta", 11.61, 76.08],
  ["Thiruvananthapuram", 8.52, 76.94], ["Kochi", 9.97, 76.28], ["Kozhikode", 11.26, 75.78]
];
const BINS = [[0.1, "#c6e9f5"], [1, "#7cc6e8"], [2.5, "#3b8fd6"], [5, "#2a5cc4"], [10, "#7b3fc4"], [20, "#c43fa8"], [40, "#e0303a"]];
const el = id => document.getElementById(id);
const color = mm => { let c = null; for (const [t, col] of BINS) if (mm >= t) c = col; return c; };

const map = L.map("lv-map", { zoomControl: true }).setView([10.3, 76.7], 8);
L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", { maxZoom: 15, attribution: "© OpenStreetMap, SRTM | OpenTopoMap" }).addTo(map);
const gridLayer = L.layerGroup().addTo(map);
let radarLayer = null, data = null, times = [], nowIdx = 0, timer = null;

el("lv-legend").innerHTML = "mm per hour: " + BINS.map(([t, c]) => `<span style="background:${c}"></span>${t}+`).join(" ");

function points() {
  const lat = [], lon = [];
  for (let a = LAT0; a <= LAT1 + 1e-9; a += STEP) for (let o = LON0; o <= LON1 + 1e-9; o += STEP) {
    // keep a band roughly along Kerala: west coast to the ghats crest
    const coast = 76.95 - (a - 8.3) * 0.28, crest = coast + 1.05;
    if (o >= coast - 0.3 && o <= crest) { lat.push(+a.toFixed(2)); lon.push(+o.toFixed(2)); }
  }
  return { lat, lon };
}

async function fetchMeteo(lat, lon) {
  const u = "https://api.open-meteo.com/v1/forecast?latitude=" + lat.join(",") + "&longitude=" + lon.join(",") +
    "&hourly=precipitation,precipitation_probability&past_hours=24&forecast_hours=6&timezone=Asia%2FKolkata";
  const r = await fetch(u);
  if (!r.ok) throw new Error("Rainfall service answered " + r.status);
  const j = await r.json();
  return Array.isArray(j) ? j : [j];
}

function draw(i) {
  gridLayer.clearLayers();
  const h = STEP / 2;
  data.grid.forEach(g => {
    const mm = g.hourly.precipitation[i] || 0, c = color(mm);
    if (!c) return;
    L.rectangle([[g.latitude - h, g.longitude - h], [g.latitude + h, g.longitude + h]], { stroke: false, fillColor: c, fillOpacity: 0.6 })
      .bindTooltip(mm.toFixed(1) + " mm in this hour").addTo(gridLayer);
  });
  const t = times[i], tag = i < nowIdx ? "past" : i === nowIdx ? "now" : "forecast";
  el("lv-clock").textContent = t.replace("T", " ") + " IST (" + tag + ")";
}

function sites() {
  el("lv-sites").innerHTML = data.sites.map((s, k) => {
    const p = s.hourly.precipitation, q = s.hourly.precipitation_probability;
    const past = p.slice(0, nowIdx).reduce((a, b) => a + (b || 0), 0);
    const next = p.slice(nowIdx).reduce((a, b) => a + (b || 0), 0);
    const prob = Math.max(0, ...q.slice(nowIdx).map(x => x || 0));
    return `<tr><td>${SITES[k][0]}</td><td class="n">${past.toFixed(1)}</td><td class="n">${next.toFixed(1)}</td><td class="n">${prob}%</td></tr>`;
  }).join("");
}

async function radar(on) {
  if (radarLayer) { map.removeLayer(radarLayer); radarLayer = null; }
  if (!on) return;
  const j = await (await fetch("https://api.rainviewer.com/public/weather-maps.json")).json();
  const f = j.radar.past[j.radar.past.length - 1];
  radarLayer = L.tileLayer(j.host + f.path + "/256/{z}/{x}/{y}/2/1_1.png", { opacity: 0.7, maxNativeZoom: 7, maxZoom: 15, attribution: "Radar © RainViewer" }).addTo(map);
}

async function load() {
  try {
    const { lat, lon } = points();
    const [grid, sitesData] = await Promise.all([
      fetchMeteo(lat, lon),
      fetchMeteo(SITES.map(s => s[1]), SITES.map(s => s[2]))
    ]);
    data = { grid, sites: sitesData };
    times = grid[0].hourly.time;
    const now = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 13);
    nowIdx = Math.max(0, times.findIndex(t => t.slice(0, 13) === now));
    const slider = el("lv-hour");
    slider.max = times.length - 1;
    if (!timer) slider.value = nowIdx;
    draw(+slider.value);
    sites();
    el("lv-status").textContent = "Updated " + new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST · " + grid.length + " grid cells. Refreshes every 15 minutes.";
  } catch (e) {
    el("lv-status").textContent = "Could not load live rainfall: " + e.message;
  }
}

el("lv-hour").addEventListener("input", e => draw(+e.target.value));
el("lv-radar").addEventListener("change", e => radar(e.target.checked).catch(() => { el("lv-status").textContent = "Radar layer unavailable right now."; }));
el("lv-play").addEventListener("click", () => {
  if (timer) { clearInterval(timer); timer = null; el("lv-play").textContent = "Play"; return; }
  el("lv-play").textContent = "Pause";
  timer = setInterval(() => { const s = el("lv-hour"); s.value = (+s.value + 1) % times.length; draw(+s.value); }, 600);
});
load();
setInterval(load, 15 * 60e3);
