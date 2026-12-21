import { defaults, fromRadarCsv, replay } from "./replay-model.mjs";

const el = id => document.getElementById(id);
const number = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const fmt = value => number.format(value);
const STAGE_URL = "https://nwdp.nwic.gov.in/dataset/river-water-level-telemetry-hourly-kerala-surface-water-department/resource/0af0acba-517c-4278-bf77-ff137eb3c2cf";
const references = {
  "kootickal-2021": ["KSDMA October 2021 event report", "https://sdma.kerala.gov.in/wp-content/uploads/2022/05/Event-report_October-2021.pdf"],
  "wayanad-2024": ["IMD 2024 monsoon report, including radar images", "https://mausam.imd.gov.in/imd_latest/monsoonreport2024.pdf#page=124"],
};
let dataset, stage, atmos;
let currentEvent, inputOptions = [], selected, series = [], index = 0, timer, imported;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function selectOptions(select, options) {
  const entries = options.map(({ id, label }) => {
    const option = node("option", label);
    option.value = id;
    return option;
  });
  select.replaceChildren(...entries);
}

function readyCanvas(canvas) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return null;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.font = "11px Arial, sans-serif";
  return { ctx, width, height };
}

function chartAxes(ctx, left, top, width, height, min, max, suffix) {
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "#dde8e3";
  ctx.fillStyle = "#49646a";
  for (let i = 0; i <= 4; i++) {
    const y = top + height - height * i / 4;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + width, y);
    ctx.stroke();
    ctx.fillText(fmt(min + (max - min) * i / 4) + suffix, left - 7, y);
  }
}

function drawModel() {
  const info = readyCanvas(el("hydro-chart"));
  if (!info || !series.length) return;
  const { ctx, width, height } = info;
  const left = 61, top = 16, graphWidth = width - left - 10, graphHeight = height - top - 26;
  const max = Math.max(1, ...series.map(row => Math.max(row.rain_mm, row.routed)));
  chartAxes(ctx, left, top, graphWidth, graphHeight, 0, max, "");
  const stepWidth = graphWidth / series.length;
  const bar = Math.min(stepWidth * .32, 20);
  series.forEach((row, i) => {
    const x = left + stepWidth * (i + .5);
    const bottom = top + graphHeight;
    const rain = graphHeight * row.rain_mm / max;
    const routed = graphHeight * row.routed / max;
    ctx.fillStyle = "#456e8c";
    ctx.fillRect(x - bar, bottom - rain, bar, rain);
    ctx.fillStyle = "#12816c";
    ctx.fillRect(x, bottom - routed, bar, routed);
  });
  ctx.strokeStyle = "#a76020";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(left + stepWidth * (index + .5), top);
  ctx.lineTo(left + stepWidth * (index + .5), top + graphHeight);
  ctx.stroke();
  ctx.fillStyle = "#49646a";
  ctx.textAlign = "left";
  ctx.fillText(series[0].time.slice(0, 10), left, height - 10);
  ctx.textAlign = "right";
  ctx.fillText(series.at(-1).time.slice(0, 10), left + graphWidth, height - 10);
}

function drawStage() {
  if (currentEvent?.id !== "kootickal-2021" || !stage.length) return;
  const info = readyCanvas(el("stage-chart"));
  if (!info) return;
  const { ctx, width, height } = info;
  const [first, last] = [stage[0].time, stage.at(-1).time].map(t => Date.parse(t + "Z"));
  const min = Math.floor(Math.min(...stage.map(row => row.level)));
  const max = Math.ceil(Math.max(...stage.map(row => row.level)));
  const peak = stage.reduce((a, b) => a.level > b.level ? a : b);
  const left = 47, top = 14, w = width - left - 11, h = height - top - 24;
  chartAxes(ctx, left, top, w, h, min, max, "");
  ctx.strokeStyle = "#456e8c";
  ctx.lineWidth = 2;
  ctx.beginPath();
  let previous;
  for (const row of stage) {
    const clock = Date.parse(row.time + "Z");
    const x = left + w * (clock - first) / (last - first);
    const y = top + h * (1 - (row.level - min) / (max - min));
    if (previous === undefined || clock - previous > 30 * 60 * 1000) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
    previous = clock;
  }
  ctx.stroke();
  ctx.fillStyle = "#49646a";
  ctx.textAlign = "left";
  ctx.fillText(stage[0].time.slice(0, 10), left, height - 8);
  ctx.textAlign = "right";
  ctx.fillText(stage.at(-1).time.slice(0, 10), left + w, height - 8);
  el("stage-chart").setAttribute("aria-label", "Observed Vallamkulam river stage. Peak " + fmt(peak.level) + " metres.");
}

function atmosphereFrames() {
  return atmos?.events?.[currentEvent.id] || [];
}

function nearestGridIndex() {
  if (!atmos?.grid || !currentEvent.center) return null;
  const { latitudes, longitudes } = atmos.grid;
  function nearest(values, target) {
    return values.reduce((best, value, i) => Math.abs(value - target) < Math.abs(values[best] - target) ? i : best, 0);
  }
  const lat = nearest(latitudes, currentEvent.center[0]);
  const lon = nearest(longitudes, currentEvent.center[1]);
  return { lat, lon, i: lat * longitudes.length + lon };
}

function drawWind(frame) {
  if (!frame || !atmos?.grid) return;
  const info = readyCanvas(el("wind-chart"));
  if (!info) return;
  const { ctx, width, height } = info;
  const { latitudes, longitudes } = atmos.grid;
  const w = width - 45, h = height - 23, pad = 29;
  const minLon = Math.min(...longitudes), maxLon = Math.max(...longitudes);
  const minLat = Math.min(...latitudes), maxLat = Math.max(...latitudes);
  const x = lon => pad + w * (lon - minLon) / (maxLon - minLon);
  const y = lat => 7 + h * (maxLat - lat) / (maxLat - minLat);
  const iceMax = Math.max(10, ...frame.cloud_ice_mgkg.filter(Number.isFinite));
  const maxWind = Math.max(4, ...frame.wind_east_ms.map((u, i) => Math.hypot(u, frame.wind_north_ms[i])));
  const arrow = Math.min(w / longitudes.length, h / latitudes.length) * .84;
  ctx.fillStyle = "#f1f7f4";
  ctx.fillRect(pad, 7, w, h);
  const gridStride = Math.max(1, Math.ceil(Math.max(latitudes.length, longitudes.length) / 18));
  for (let a = 0; a < latitudes.length; a += gridStride) {
    for (let b = 0; b < longitudes.length; b += gridStride) {
      const i = a * longitudes.length + b;
      const cx = x(longitudes[b]), cy = y(latitudes[a]);
      const ice = frame.cloud_ice_mgkg[i];
      if (ice > 0) {
        ctx.fillStyle = "rgba(132, 105, 184," + Math.min(.78, .10 + .68 * ice / iceMax) + ")";
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(2, arrow * .46), 0, 2 * Math.PI);
        ctx.fill();
      }
      const u = frame.wind_east_ms[i], v = frame.wind_north_ms[i];
      if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
      const dx = u / maxWind * arrow, dy = -v / maxWind * arrow;
      const length = Math.hypot(dx, dy);
      if (length < .8) continue;
      const heading = Math.atan2(dy, dx);
      const tx = cx + dx, ty = cy + dy;
      const point = Math.min(4, length / 2);
      ctx.strokeStyle = "#174b64";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(tx, ty);
      ctx.lineTo(tx - point * Math.cos(heading - .62), ty - point * Math.sin(heading - .62));
      ctx.moveTo(tx, ty);
      ctx.lineTo(tx - point * Math.cos(heading + .62), ty - point * Math.sin(heading + .62));
      ctx.stroke();
    }
  }
  const [lat, lon] = currentEvent.center;
  ctx.strokeStyle = "#a76020";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x(lon), y(lat), 5, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.fillStyle = "#49646a";
  ctx.textAlign = "left";
  ctx.fillText(fmt(minLon) + "°E", pad, height - 2);
  ctx.textAlign = "right";
  ctx.fillText(fmt(maxLon) + "°E", pad + w, height - 2);
  ctx.fillText(fmt(maxLat) + "°N", pad - 2, 15);
  ctx.fillText(fmt(minLat) + "°N", pad - 2, 7 + h);
}

function paintAtmosphere() {
  const frames = atmosphereFrames();
  const loc = nearestGridIndex();
  el("atmosphere-ui").hidden = !frames.length || !loc;
  if (!frames.length || !loc) {
    el("atmosphere-note").textContent = "No gridded wind-and-ice sample is loaded for this case.";
    return;
  }
  const clock = el("atmos-time");
  const frame = frames[Number(clock.value)] || frames[0];
  const u = frame.wind_east_ms[loc.i], v = frame.wind_north_ms[loc.i];
  const ice = frame.cloud_ice_mgkg[loc.i], rain = frame.rain_6h_mm[loc.i];
  el("atmosphere-values").replaceChildren(...[
    "850 hPa wind " + (Number.isFinite(u) && Number.isFinite(v) ? fmt(Math.hypot(u, v)) + " m/s" : "unavailable"),
    (atmos.fields?.cloud_ice_mgkg?.pressure_hpa || 400) + " hPa cloud ice " + (Number.isFinite(ice) ? fmt(ice) + " mg/kg" : "unavailable"),
    "6 h model rain " + (Number.isFinite(rain) ? fmt(rain) + " mm" : "unavailable"),
  ].map(label => node("span", label)));
  const source = node("a", "NOAA GFS");
  source.href = atmos.source?.url || "https://registry.opendata.aws/noaa-gfs-bdp-pds/";
  source.target = "_blank";
  source.rel = "noopener noreferrer";
  el("atmosphere-note").replaceChildren(source, document.createTextNode(
    " 0.25° forecast issued " + frame.issue_utc.replace("T", " ") +
    ". Values refer to the nearest model grid cell (" + fmt(atmos.grid.latitudes[loc.lat]) +
    "°N, " + fmt(atmos.grid.longitudes[loc.lon]) + "°E)."
  ));
  drawWind(frame);
}

function renderStep() {
  const step = series[index];
  if (!step) return;
  el("step-label").textContent = step.time.replace("T", " ") + " · interval " + (index + 1) + " of " + series.length;
  el("replay-time").value = index;
  const pair = (label, value) => {
    const metric = node("div", undefined, "metric");
    metric.append(node("span", label, "metric-label"), node("strong", value, "metric-value"));
    return metric;
  };
  el("replay-metrics").replaceChildren(
    pair("Rainfall", fmt(step.rain_mm) + " mm"),
    pair("Routed runoff", fmt(step.routed) + " mm"),
    pair("Surface storage", fmt(step.stored) + " mm"),
    pair("Slope factor", fmt(step.factor))
  );
  const slope = step.factor <= 1 ? "Below or at the stability threshold in this scenario." : "Above the stability threshold in this scenario.";
  el("scenario-note").textContent = "Soil wetness " + fmt(step.wetness * 100) + "%. " + slope +
    " Surface storage is basin-equivalent depth. River level and inundation require separate calibration.";
  el("hydro-chart").setAttribute("aria-label", "Historical rainfall and routed runoff scenario for " + currentEvent.name + ".");
  drawModel();
  if (selected.id === "gfs") {
    const frameIndex = atmosphereFrames().findIndex(frame => frame.valid_utc === step.time);
    if (frameIndex >= 0) {
      el("atmos-time").value = frameIndex;
      paintAtmosphere();
    }
  }
}

function stop() {
  clearInterval(timer);
  timer = null;
  el("step-play").textContent = "Play";
}

function runScenario() {
  try {
    const values = Object.fromEntries(Object.keys(defaults).map(key => [key, el(key).valueAsNumber]));
    series = replay(selected.rows, selected.hours, values);
    index = Math.min(index, series.length - 1);
    el("replay-time").max = series.length - 1;
    el("scenario-error").hidden = true;
    renderStep();
  } catch (error) {
    stop();
    el("scenario-error").hidden = false;
    el("scenario-error").textContent = error.message;
  }
}

function switchInput() {
  stop();
  selected = inputOptions.find(option => option.id === el("replay-input").value);
  if (!selected) return;
  index = 0;
  el("input-note").textContent = selected.note;
  runScenario();
}

function dailyInput(record, label, note) {
  if (!record || record.records.some((row, i) =>
    i && Date.parse(row.observed) - Date.parse(record.records[i - 1].observed) !== 86400000)) return null;
  return { id: record.id, label, note, hours: 24,
    rows: record.records.map(row => ({ time: row.observed, rain_mm: row.rain_mm })) };
}

function gfsInput(frames) {
  const closest = nearestGridIndex();
  if (!closest || frames.length < 2) return null;
  const rows = frames.map(frame => ({ time: frame.valid_utc, rain_mm: frame.rain_6h_mm[closest.i] }));
  const contiguous = rows.every((row, i) => Number.isFinite(row.rain_mm) &&
    (!i || Date.parse(row.time) - Date.parse(rows[i - 1].time) === 21600000));
  return contiguous ? {
    id: "gfs", label: "NOAA GFS · 6 h issued forecast",
    note: "Successive NOAA GFS first six-hour forecast accumulations at the nearest native grid cell. Cycle and valid time are archived. Arrival time is unverified.",
    hours: 6, rows,
  } : null;
}

function switchCase() {
  currentEvent = dataset.events.find(event => event.id === el("replay-case").value);
  const frames = atmosphereFrames();
  inputOptions = [
    dailyInput(currentEvent.series.find(ser => ser.id === "gpcp"), "NOAA GPCP · daily grid estimate",
      "Daily regional GPCP estimate from the SPICE cache. This replay preserves the one-day product interval."),
    dailyInput(currentEvent.series.find(ser => ser.id === "vyttiri"), "Vyttiri IMD · daily gauge",
      "IMD Vyttiri reported rainfall for 29–31 July 2024, with days ending 08:30 IST. These are point gauge observations."),
    dailyInput(currentEvent.series.find(ser => ser.id === "kalladi"), "Kalladi IDRB · reported daily gauge",
      "Two reported daily totals from the KSDMA Meppadi assessment. The report does not specify the daily gauge boundary."),
    gfsInput(frames),
    imported?.event === currentEvent.id ? imported : null,
  ].filter(Boolean);
  selectOptions(el("replay-input"), inputOptions);
  selectOptions(el("atmos-time"), frames.map((frame, i) => ({ id: i, label: frame.valid_utc.replace("T", " ") })));
  const measured = currentEvent.id === "kootickal-2021" && stage.length > 0;
  el("stage-wrap").hidden = !measured;
  el("stage-title").textContent = measured ? "Vallamkulam observed stage" : "Observed river level";
  el("stage-detail").textContent = measured
    ? "Downstream Manimala gauge. " + stage.length + " measurements from 14–19 October 2021. Time follows the NWDP archive clock. Gauge datum and timezone remain unverified."
    : "A suitable stage series for the Wayanad pilot catchment has yet to be established.";
  el("stage-link").hidden = !measured;
  el("stage-link").href = STAGE_URL;
  const reference = references[currentEvent.id];
  const link = node("a", reference[0]);
  link.href = reference[1];
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  el("case-reference").replaceChildren(link);
  switchInput();
  drawStage();
  paintAtmosphere();
}

function checkedFetch(url) {
  return fetch(url).then(response => {
    if (!response.ok) throw new Error("Could not load " + url + ".");
    return response;
  });
}

async function start() {
  try {
    [dataset, stage, atmos] = await Promise.all([
      checkedFetch("data.json").then(response => response.json()),
      checkedFetch("hydrology/vallamkulam-stage-2021.csv").then(response => response.text())
        .then(text => text.trim().split(/\r?\n/).slice(1).map(line => {
          const [time, level] = line.split(",");
          return { time, level: Number(level) };
        })).catch(() => []),
      checkedFetch("samples/gfs_event_fields.json").then(response => response.json()).catch(() => null),
    ]);
    selectOptions(el("replay-case"), dataset.events.map(event => ({ id: event.id, label: event.name + " " + event.start.slice(0, 4) })));
    for (const [key, value] of Object.entries(defaults)) {
      el(key).value = value;
      el(key).addEventListener("change", runScenario);
    }
    el("replay-ui").hidden = false;
    el("replay-status").hidden = true;
    switchCase();
    new ResizeObserver(() => { drawModel(); drawStage(); if (currentEvent) paintAtmosphere(); })
      .observe(el("replay-ui"));
  } catch (error) {
    el("replay-status").textContent = error.message;
    el("replay-status").hidden = false;
  }
}

el("replay-case").addEventListener("change", switchCase);
el("replay-input").addEventListener("change", switchInput);
el("atmos-time").addEventListener("change", () => paintAtmosphere());
el("replay-time").addEventListener("input", event => {
  index = Number(event.target.value);
  renderStep();
});
el("step-play").addEventListener("click", () => {
  if (timer) return stop();
  if (index >= series.length - 1) index = 0;
  renderStep();
  el("step-play").textContent = "Pause";
  timer = setInterval(() => {
    if (index >= series.length - 1) return stop();
    index++;
    renderStep();
  }, 700);
});
el("replay-file").addEventListener("change", async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 1000000) throw new Error("Radar CSV must be under 1 MB.");
    imported = { ...fromRadarCsv(await file.text()), id: "uploaded", event: currentEvent.id,
      label: "Imported radar rainfall", note: "Local CSV " + file.name + ". Interval end times in UTC. Verify the source, coverage and units before comparing outcomes." };
    switchCase();
    el("replay-input").value = imported.id;
    switchInput();
  } catch (error) {
    el("scenario-error").textContent = error.message;
    el("scenario-error").hidden = false;
  } finally {
    event.target.value = "";
  }
});
start();
