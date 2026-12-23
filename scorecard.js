"use strict";
const MODES = { none: "Persistence", gfs: "Steering wind (GFS)", track: "Tracked from gauges" };
const el = id => document.getElementById(id);
const f2 = x => Number.isFinite(x) ? x.toFixed(2) : "–";
const pct = x => Number.isFinite(x) ? Math.round(x * 100) + "%" : "–";

function satHtml(c) {
  const I = c.imerg, ls = Object.keys(I.skill);
  const cell = L => { const s = I.skill[L]; if (!s.n) return "<td class=n>–</td>";
    const pod = s.hits / (s.hits + s.misses), far = s.fa / ((s.hits + s.fa) || 1);
    return `<td class="n">CSI ${f2(s.csi)}<br><small>POD ${pct(pod)} · FAR ${pct(far)}<br>${s.hits} hit · ${s.misses} miss · ${s.fa} false<br>${s.n.toLocaleString("en-IN")} checks</small></td>`; };
  return `<h3>Satellite rain (NASA IMERG, 0.1°) at the same gauges</h3>
    <p>Same heavy-rain test, using the satellite estimate at the gauge's 10 km cell. "Now" asks whether the satellite saw the heavy rain the gauge recorded; the other columns hold the satellite picture still (persistence). The satellite covers every gauge, so no case is left out.</p>
    <table class="sc"><thead><tr><th></th>${ls.map(L => `<th>${L == 0 ? "Now" : L * 30 + " min ahead"}</th>`).join("")}</tr></thead>
    <tbody><tr><td>IMERG</td>${ls.map(cell).join("")}</tr></tbody></table>
    <p><small>Event rain, mean over gauges: gauges ${I.totals.gauge_mean_mm} mm, satellite ${I.totals.imerg_mean_mm} mm; correlation of event totals across gauges ${I.totals.corr}.${I.missing_steps ? ` ${I.missing_steps} half-hours had no satellite file.` : ""}</small></p>`;
}

function modelHtml(c, leads, min) {
  const M = c.model, cell = L => { const s = M[L];
    if (s.n < min) return `<td class="n">–<br><small>${s.n} checks</small></td>`;
    return `<td class="n">CSI ${f2(s.csi)}<br><small>POD ${pct(s.hits / (s.hits + s.misses))} · FAR ${pct(s.fa / (s.hits + s.fa))}<br>${s.hits} hit · ${s.misses} miss · ${s.fa} false</small></td>`; };
  const diff = L => { const s = M[L]; if (s.n < min) return "<td class=n>–</td>";
    const [m, v] = Object.entries(s.minus).sort((a, b) => b[1].csi - a[1].csi)[0], [lo, hi] = v.range, sg = x => (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(2);
    return `<td class="n">${f2(v.csi)}<br><small>${MODES[m] || "Persistence, alarm level tuned"}<br>model minus this: ${sg(lo)} to ${sg(hi)}<br>${lo > 0 ? "model better" : hi < 0 ? "model worse" : "no clear difference"}</small></td>`; };
  return `<h3>First learned model, on the same checks</h3>
    <p>Trained on Kerala gauge records from 2021, 2022 and 2024 with this storm and the other one left out. It has never seen either.</p>
    <table class="sc"><thead><tr><th></th>${leads.map(L => `<th>${L * 30} min ahead</th>`).join("")}</tr></thead>
    <tbody><tr><td>Learned model</td>${leads.map(cell).join("")}</tr><tr><td>Best simple method</td>${leads.map(diff).join("")}</tr></tbody></table>`;
}
function archiveHtml(A) {
  const Ls = Object.keys(A.leads), row = (n, k) => `<tr><td>${n}</td>${Ls.map(L => `<td class="n">${A.leads[L][k].toFixed(3)}</td>`).join("")}</tr>`;
  return `<section class="replay-panel"><h2>Learned model across the whole gauge archive</h2>
    <p>${A.note}</p><table class="sc"><thead><tr><th>CSI</th>${Ls.map(L => `<th>${L * 30} min ahead</th>`).join("")}</tr></thead>
    <tbody>${row("Learned model", "model")}${row("Persistence, alarm level tuned", "persist")}
    <tr><td>Months where the model is ahead</td>${Ls.map(L => `<td class="n">${A.leads[L].wins} of ${A.leads[L].months}</td>`).join("")}</tr></tbody></table></section>`;
}

fetch("sim/scorecard.json", { cache: "no-store" }).then(r => r.json()).then(S => {
  el("sc-thresh").textContent = S.threshold + ".";
  el("sc-min").textContent = S.min_cases;
  const leads = Object.keys(Object.values(S.cases)[0].skill.none);
  el("sc-body").innerHTML = Object.values(S.cases).map(c => {
    const ok = L => c.skill.none[L].n >= S.min_cases;
    const best = {};
    leads.forEach(L => best[L] = ok(L) ? Math.max(...Object.keys(MODES).map(m => c.skill[m][L].csi).filter(Number.isFinite)) : NaN);
    const head = `<tr><th>Method</th>${leads.map(L => `<th>${L * 30} min ahead</th>`).join("")}</tr>`;
    const rows = Object.entries(MODES).map(([m, name]) => `<tr><td>${name}</td>${leads.map(L => {
      const s = c.skill[m][L];
      if (!ok(L)) return `<td class="n">–<br><small>${s.n} checks</small></td>`;
      const pod = s.hits / (s.hits + s.misses), far = s.fa / (s.hits + s.fa);
      return `<td class="n ${s.csi === best[L] ? "best" : ""}">CSI ${f2(s.csi)}<br><small>POD ${pct(pod)} · FAR ${pct(far)}<br>${s.hits} hit · ${s.misses} miss · ${s.fa} false<br>error ${s.mae.toFixed(1)} mm/h</small></td>`;
    }).join("")}</tr>`).join("");
    const g = leads.filter(ok);
    const bars = Object.entries(MODES).map(([m, name]) => `<div class="barrow"><span>${name}</span><div class="bar" style="width:${Math.max(1, c.skill[m][g[0]].csi * 200)}%"></div><span>${f2(c.skill[m][g[0]].csi)}</span></div>`).join("");
    return `<section class="replay-panel"><h2>${c.title}</h2><p>${c.gauges} gauges · ${leads.map(L => c.skill.none[L].n.toLocaleString("en-IN")).join(" / ")} gauge-half-hours checked at 30 / 60 / 90 / 120 minutes ahead.</p>
      <h3>CSI ${g[0] * 30} minutes ahead</h3>${bars}
      <table class="sc"><thead>${head}</thead><tbody>${rows}</tbody></table>${c.model ? modelHtml(c, leads, S.min_cases) : ""}${c.imerg ? satHtml(c) : ""}</section>`;
  }).join("") + (S.archive ? archiveHtml(S.archive) : "") + `<section class="replay-panel"><h2>What this tells us</h2><ul>
    <li>All three simple methods score CSI 0.25–0.32 half an hour ahead and fall to about 0.15–0.2 by 90 minutes. No simple method clearly wins.</li>
    <li>Most heavy rain at 90–120 minutes ahead comes from places with no gauge upwind, so it cannot even be forecast this way. In Wayanad 2024 only a few hundred checks remain at 90 minutes.</li>
    <li>NASA's IMERG satellite rain covers every gauge, but at a single gauge it matches heavy rain poorly: CSI about 0.13–0.17 even for the same half-hour, and it under-reads event totals (Kootickal 82 mm against 140 mm at the gauges). Satellite and gauges must be merged and corrected for the hills, not used alone.</li>
    <li>The first learned model is steadily better than persistence over ordinary rain in the archive, but on the two disaster storms it is not clearly better than the best simple method. It catches more of the heavy rain at the cost of more false alarms. Learning from gauges alone is not enough.</li>
    <li>That is the gap GhatCast's funded work targets: radar and satellite inputs to see rain before it reaches the gauges, and learned models to forecast its growth and decay, scored on this same benchmark.</li></ul></section>`;
  el("sc-status").textContent = "Scores from the Storm nowcast replay of both events.";
}).catch(e => { el("sc-status").textContent = "Could not load scores: " + e.message; });
