"use strict";

const byId = id => document.getElementById(id);
const chart = byId("rain-chart");
const ctx = chart.getContext("2d");
const DAY = 24 * 60 * 60 * 1000;
const niceNumber = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
let snapshot, event, series, source;
let dots = [];
let map, mapLayer, hydrology, markers = new Map();

// Coordinates come from the source rows ("District · lat, lon · ..."); report stations without them are listed, not placed.
function coordsOf(candidate) {
  const record = candidate.peak || (candidate.records || [])[0];
  const match = record && /(-?\d+\.\d+), (-?\d+\.\d+)/.exec(record.note || "");
  return match ? [Number(match[1]), Number(match[2])] : null;
}

function rainColor(mm) {
  return mm >= 30 ? "#7a1f5c" : mm >= 15 ? "#c0392b" : mm >= 7.5 ? "#e67e22" : mm >= 2.5 ? "#2e86c1" : "#7fb3d5";
}

function drawMap() {
  const panel = byId("map-panel");
  if (typeof L === "undefined") { panel.hidden = true; return; }
  panel.hidden = false;
  if (!map) {
    map = L.map("map", { scrollWheelZoom: false });
    const topo = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
      maxZoom: 17, attribution: "Map data © OpenStreetMap contributors, SRTM · Style © OpenTopoMap (CC-BY-SA)" });
    const streets = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: "© OpenStreetMap contributors" });
    const imagery = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 18, attribution: "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community" });
    const labels = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 18, attribution: "Labels © Esri" });
    topo.addTo(map);
    const controls = L.control.layers({
      "Terrain": topo, "Satellite": imagery, "Satellite with labels": L.layerGroup([imagery, labels]), "Streets": streets
    }).addTo(map);
    if (window.GhatHydrology) hydrology = new window.GhatHydrology(map, controls);
    L.control.scale({ imperial: false }).addTo(map);
    const legend = L.control({ position: "bottomright" });
    legend.onAdd = () => {
      const box = element("div", undefined, "map-legend");
      box.innerHTML = "<b>Largest reading</b><br>" + [[30, "30+ mm"], [15, "15–30"], [7.5, "7.5–15"], [2.5, "2.5–7.5"], [0, "under 2.5"]]
        .map(([mm, text]) => '<i style="background:' + rainColor(mm) + '"></i>' + text).join("<br>");
      return box;
    };
    legend.addTo(map);
  }
  if (mapLayer) mapLayer.remove();
  mapLayer = L.layerGroup().addTo(map);
  markers = new Map();
  const centre = event.center;
  L.circle(centre, { radius: 40000, color: "#102e34", weight: 1, dashArray: "5 5", fill: false }).addTo(mapLayer);
  L.marker(centre, { title: event.area }).bindTooltip(event.name + " event marker · " + event.event_date, { direction: "top" }).addTo(mapLayer);
  const placed = [centre], unplaced = [];
  for (const candidate of event.series) {
    if (candidate.kind !== "gauge") { unplaced.push(candidate.label); continue; }
    const at = coordsOf(candidate);
    if (!at) { unplaced.push(candidate.label); continue; }
    placed.push(at);
    const mm = candidate.peak ? candidate.peak.rain_mm : 0;
    const marker = L.circleMarker(at, { radius: 6 + Math.sqrt(mm) * 1.6, color: "#fff", weight: 1.5,
      fillColor: rainColor(mm), fillOpacity: .88 })
      .bindTooltip(candidate.label + " · peak " + niceNumber.format(mm) + " mm" +
        (candidate.peak ? " at " + candidate.peak.observed.replace("T", " ") : "") + " · " + candidate.count + " readings", { direction: "top" })
      .on("click", () => { byId("series").value = candidate.id; renderSeries(); })
      .addTo(mapLayer);
    markers.set(candidate.id, marker);
  }
  map.fitBounds(L.latLngBounds(placed).pad(0.12));
  byId("map-caption").textContent = "Dashed ring: 40 km around the event marker used to select gauges; it is not a catchment. " +
    "Circle size and colour show each gauge's largest reading in the window. Click a gauge to plot it." +
    (unplaced.length ? " Not mapped (no coordinates in the source): " + unplaced.join(", ") + "." : "");
  highlightMarker();
  if (hydrology) hydrology.show(event.id);
}

function highlightMarker() {
  for (const [id, marker] of markers) {
    const on = series && id === series.id;
    marker.setStyle({ color: on ? "#102e34" : "#fff", weight: on ? 3.5 : 1.5 });
    if (on) marker.bringToFront();
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function rangeLabel(event) {
  return dayFormat.format(Date.parse(event.start)) + "–" + dayFormat.format(Date.parse(event.end)) +
    " " + event.end.slice(0, 4);
}

function dateValue(reported) {
  // A floating source time is placed on the source's own clock axis.
  // Adding Z here is only a plotting convention, with no timezone conversion.
  const value = reported.length > 10 && !/(Z|[+-]\d{2}:\d{2})$/.test(reported)
    ? reported + "Z"
    : reported;
  return Date.parse(value);
}

function metric(label, value) {
  const block = element("div", undefined, "metric");
  block.append(element("span", label, "metric-label"), element("strong", value, "metric-value"));
  return block;
}

function draw() {
  dots = [];
  if (!series || !ctx) return;
  const width = chart.clientWidth;
  const height = chart.clientHeight;
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  chart.width = Math.round(width * scale);
  chart.height = Math.round(height * scale);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const left = 48, right = width - 11, top = 22, bottom = height - 34;
  const start = Date.parse(event.start), end = Date.parse(event.end) + DAY;
  const span = end - start;
  const x = instant => left + (instant - start) / span * (right - left);
  const value = Math.max(1, series.peak.rain_mm);
  const base = 10 ** Math.floor(Math.log10(value / 4));
  const step = [1, 2, 5, 10].map(mult => mult * base).find(candidate => candidate * 4 >= value);
  const limit = step * 4;
  const y = rain => bottom - rain / limit * (bottom - top);
  const widthPerSample = series.cadence === "hour" ? (right - left) / (span / DAY * 24) : (right - left) / (span / DAY);
  const barWidth = Math.max(2, Math.min(28, widthPerSample * 0.72));

  ctx.font = "11px Arial, sans-serif";
  ctx.fillStyle = "#49646a";
  ctx.textBaseline = "middle";
  ctx.fillText("mm", 4, 9);
  ctx.textAlign = "right";
  for (let tick = 0; tick <= 4; tick++) {
    const lineY = y(tick * step);
    ctx.strokeStyle = "#dbe8e2";
    ctx.beginPath();
    ctx.moveTo(left, lineY);
    ctx.lineTo(right, lineY);
    ctx.stroke();
    ctx.fillText(niceNumber.format(tick * step), left - 7, lineY);
  }

  const eventX = x(Date.parse(event.event_date) + DAY / 2);
  ctx.fillStyle = "#edf5f0";
  ctx.fillRect(eventX - (right - left) * DAY / span / 2, top, (right - left) * DAY / span, bottom - top);

  for (const record of series.records) {
    const timestamp = dateValue(record.observed) + (series.cadence === "day" ? DAY / 2 : 0);
    const pointX = x(timestamp);
    const pointY = y(record.rain_mm);
    ctx.fillStyle = series.kind === "grid" ? "#456e8c" : "#137967";
    ctx.fillRect(pointX - barWidth / 2, pointY, barWidth, Math.max(2, bottom - pointY));
    dots.push({ x: pointX, record });
  }

  ctx.fillStyle = "#49646a";
  ctx.textAlign = "center";
  const gap = Math.max(1, Math.ceil((span / DAY) / Math.max(3, Math.floor((right - left) / 67))));
  for (let day = 0; day < span / DAY; day += gap) {
    const stamp = start + day * DAY;
    ctx.fillText(dayFormat.format(stamp), x(stamp + DAY / 2), bottom + 17);
  }
  chart.setAttribute("aria-label", series.label + ", " + series.count + " values. " +
    "Largest reading " + niceNumber.format(series.peak.rain_mm) + " millimetres.");
}

function renderSeries() {
  series = event.series.find(candidate => candidate.id === byId("series").value);
  const has = Boolean(series);
  byId("no-records").hidden = has;
  for (const id of ["metrics", "plot", "chart-caption", "source-link", "download"]) byId(id).hidden = !has;
  document.querySelector(".records").hidden = !has;
  if (!has) {
    byId("chart-title").textContent = "Rainfall";
    byId("series-type").textContent = "";
    byId("evidence-body").replaceChildren(element("p", "No data source loaded."));
    byId("baseline").hidden = true;
    return;
  }

  source = snapshot.sources.find(candidate => candidate.id === series.source_id);
  byId("series-type").textContent = series.kind === "gauge" ? "Rain gauge" : "Regional grid estimate";
  byId("chart-title").textContent = series.label;
  byId("metrics").replaceChildren(
    metric("Peak reading", niceNumber.format(series.peak.rain_mm) + " mm"),
    metric("Records in window", String(series.count)),
    metric("Source cadence", series.cadence === "hour" ? "Hourly product" : "Daily")
  );
  byId("chart-caption").textContent = series.cadence === "hour"
    ? "Shading marks the event date. Times follow the station archive’s clock. Gaps represent unreported readings."
    : "Shading marks the event date. Blank positions have no reading. A small tick shows a reported zero.";
  const link = byId("source-link");
  link.href = source.url;
  byId("evidence-body").replaceChildren(element("p", source.name), element("p", source.note));
  byId("baseline").hidden = series.kind !== "grid" || series.cadence !== "day" || !series.persistence.pairs;
  byId("baseline-result").textContent = series.persistence.pairs
    ? niceNumber.format(series.persistence.mae_mm) + " mm mean absolute error across " + series.persistence.pairs + " adjacent-day pairs"
    : "";
  byId("record-summary").textContent = "Show " + series.count + " rainfall records";
  byId("record-rows").replaceChildren(...series.records.map(record => {
    const row = element("tr");
    row.append(element("td", record.observed.replace("T", " ")),
      element("td", niceNumber.format(record.rain_mm)), element("td", record.note));
    return row;
  }));
  draw();
  highlightMarker();
}

function chooseEvent(next) {
  event = next;
  for (const button of byId("events").children) {
    button.setAttribute("aria-pressed", String(button.dataset.event === event.id));
  }
  byId("case-area").textContent = event.area;
  byId("case-window").textContent = rangeLabel(event);
  byId("case-note").textContent = event.note;
  const groups = [
    ["Rain gauges", event.series.filter(candidate => candidate.kind === "gauge")],
    ["Gridded estimates", event.series.filter(candidate => candidate.kind === "grid")]
  ];
  const selector = byId("series");
  selector.replaceChildren();
  for (const [label, list] of groups) {
    if (!list.length) continue;
    const group = element("optgroup");
    group.label = label;
    for (const candidate of list) {
      const sourceName = snapshot.sources.find(item => item.id === candidate.source_id).name;
      const option = element("option", candidate.label + " · " + sourceName);
      option.value = candidate.id;
      group.append(option);
    }
    selector.append(group);
  }
  selector.disabled = !event.series.length;
  const preferred = event.series.find(candidate => candidate.id === event.preferred_series);
  if (preferred) selector.value = preferred.id;
  drawMap();
  renderSeries();
}

function renderSources() {
  const loaded = snapshot.sources.filter(item => item.records > 0).length;
  byId("inventory-total").textContent = snapshot.count + " rainfall records from " + loaded + " sources";
  byId("source-rows").replaceChildren(...snapshot.sources.map(item => {
    const row = element("tr");
    const name = element("td");
    const link = element("a", item.name + " ↗");
    link.href = item.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    name.append(link, element("p", item.note));
    const collection = element("td");
    if (item.sample) {
      const download = element("a", item.sample.label + " ↓");
      download.href = item.sample.path;
      download.download = "";
      collection.append(download);
      if (item.sample.metadata) {
        const metadata = element("a", "Metadata and licence");
        metadata.href = item.sample.metadata;
        collection.append(element("br"), metadata);
      }
    } else {
      collection.textContent = item.records ? item.records + " collected" : item.status;
    }
    row.append(name, element("td", item.cadence), collection);
    return row;
  }));
}

chart.addEventListener("pointermove", pointer => {
  if (!dots.length) return;
  const nearest = dots.reduce((best, dot) =>
    Math.abs(dot.x - pointer.offsetX) < Math.abs(best.x - pointer.offsetX) ? dot : best);
  const tip = byId("tooltip");
  if (Math.abs(nearest.x - pointer.offsetX) > 20) {
    tip.hidden = true;
    return;
  }
  tip.textContent = nearest.record.observed.replace("T", " ") + " · " + niceNumber.format(nearest.record.rain_mm) + " mm";
  tip.hidden = false;
  tip.style.left = Math.max(0, Math.min(nearest.x - 45, chart.clientWidth - tip.offsetWidth)) + "px";
});
chart.addEventListener("pointerleave", () => { byId("tooltip").hidden = true; });
byId("series").addEventListener("change", renderSeries);

byId("download").addEventListener("click", () => {
  if (!series) return;
  const csv = value => '"' + String(value).replaceAll('"', '""') + '"';
  const lines = ["event_id,series_id,observed,rain_mm,source_url,note"];
  for (const record of series.records) {
    lines.push([event.id, series.id, record.observed, record.rain_mm, source.url, record.note].map(csv).join(","));
  }
  const url = URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/csv;charset=utf-8" }));
  const link = element("a");
  link.href = url;
  link.download = event.id + "-" + series.id + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

async function start() {
  try {
    const response = await fetch("data.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Local data snapshot could not be read.");
    snapshot = await response.json();
    for (const item of snapshot.events) {
      const button = element("button", item.name + " " + item.start.slice(0, 4));
      button.type = "button";
      button.dataset.event = item.id;
      button.addEventListener("click", () => chooseEvent(item));
      byId("events").append(button);
    }
    byId("explorer").hidden = false;
    byId("sources").hidden = false;
    byId("status").hidden = true;
    chooseEvent(snapshot.events[0]);
    renderSources();
    new ResizeObserver(draw).observe(chart);
  } catch (error) {
    console.error(error);
    byId("status").textContent = "Could not load the archive. From the GhatCast folder, run python3 -m ghatcast serve.";
  }
}
start();
