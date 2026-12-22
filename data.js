// Reads the GhatCast Data Register (Google Sheet) and rebuilds the table.
// If the sheet is not shared for viewing, the saved table stays.
const SHEET = "1RNOy6_lebmc0h6F0tUqGD6IfTST7h9CwdC3UgyjD-v4";
const CSS = { "in hand": "have", "partial": "part", "requested": "part", "needed": "need" };
function esc(t) { return String(t ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
function parseCSV(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
async function load() {
  const note = document.getElementById("dp-src");
  try {
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${SHEET}/gviz/tq?tqx=out:csv&sheet=Sheet1`);
    if (!r.ok) throw new Error(r.status);
    const text = await r.text();
    if (text.trim().startsWith("<")) throw new Error("not shared");
    const rows = parseCSV(text).slice(1).filter(r => r[0]);
    if (!rows.length) throw new Error("empty");
    document.getElementById("dp-rows").innerHTML = rows.map(([name, why, src, owner, status, events, folder, lic, notes]) => {
      const cls = CSS[(status || "").trim().toLowerCase()] || "part";
      const extra = [events, lic, notes].filter(Boolean).map(esc).join(" · ");
      return `<tr><td>${esc(name)}${folder ? ` <a href="${esc(folder)}" title="Upload folder">↗</a>` : ""}</td><td>${esc(why)}</td><td>${esc(src)}</td><td>${esc(owner)}</td><td><span class="st ${cls}">${esc(status)}</span>${extra ? `<br><small>${extra}</small>` : ""}</td></tr>`;
    }).join("");
    note.innerHTML = `<small>Live from the data register (${rows.length} datasets).</small>`;
  } catch (e) {
    note.innerHTML = "<small>Showing the saved plan. The live register opens for project members.</small>";
  }
}
load();
