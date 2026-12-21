"use strict";
const MODES = { none: "Persistence", gfs: "Steering wind (GFS)", track: "Tracked from gauges" };
const el = id => document.getElementById(id);
const f2 = x => Number.isFinite(x) ? x.toFixed(2) : "–";
const pct = x => Number.isFinite(x) ? Math.round(x * 100) + "%" : "–";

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
      <table class="sc"><thead>${head}</thead><tbody>${rows}</tbody></table></section>`;
  }).join("") + `<section class="replay-panel"><h2>What this tells us</h2><ul>
    <li>All three simple methods score CSI 0.25–0.32 half an hour ahead and fall to about 0.15–0.2 by 90 minutes. No simple method clearly wins.</li>
    <li>Most heavy rain at 90–120 minutes ahead comes from places with no gauge upwind, so it cannot even be forecast this way. In Wayanad 2024 only a few hundred checks remain at 90 minutes.</li>
    <li>That is the gap GhatCast's funded work targets: radar and satellite inputs to see rain before it reaches the gauges, and learned models to forecast its growth and decay, scored on this same benchmark.</li></ul></section>`;
  el("sc-status").textContent = "Scores from the Storm nowcast replay of both events.";
}).catch(e => { el("sc-status").textContent = "Could not load scores: " + e.message; });
