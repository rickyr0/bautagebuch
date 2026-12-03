"use strict";
/* ============================================================================
   Bautagebuch – läuft komplett offline. Alle Daten bleiben auf diesem Gerät
   (IndexedDB im Browser). Es gibt keinen Server, kein Konto, kein Tracking.
   Aufbau dieser Datei:
   1. Hilfsfunktionen   2. Datenbank   3. Verschlüsselung/Sperre   4. Navigation
   5. Ansichten (Start, Baustelle, Bericht, Einstellungen)   6. Fotos, Unterschrift
   7. Wetter, Diktat   8. Export, Druck, Sicherung   9. Start
   ============================================================================ */
const VERSION = "1.0.0";
const $app = document.getElementById("app");
const $print = document.getElementById("printArea");

/* ---------- 1. Hilfsfunktionen ---------- */
const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const pad2 = n => String(n).padStart(2, "0");
const todayISO = () => { const d = new Date(); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); };
const fmtDate = iso => { if (!iso) return ""; const [y, m, d] = iso.split("-"); return new Date(+y, m - 1, +d).toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }); };
const fmtDT = iso => iso ? new Date(iso).toLocaleString("de-DE") : "";
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = v => { const n = parseFloat(String(v == null ? "" : v).replace(",", ".")); return isNaN(n) ? null : n; };
const fmtH = n => n.toLocaleString("de-DE", { maximumFractionDigits: 2 });
const daysSince = iso => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 864e5) : null;
function isoWeek(iso) {
  const d = new Date(iso + "T00:00:00Z"); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3);
  const y = d.getUTCFullYear(), j = new Date(Date.UTC(y, 0, 4));
  return [y, 1 + Math.round(((d - j) / 864e5 - 3 + ((j.getUTCDay() + 6) % 7)) / 7)];
}
/* Baut ein HTML-Element. Texte werden immer als reiner Text eingesetzt (kein Einschleusen von Code). */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
}
function linkify(text) { // Telefonnummern antippbar machen
  const out = []; let last = 0; const re = /(\+?\d[\d ()\/-]{6,}\d)/g; let m;
  while ((m = re.exec(text))) { out.push(text.slice(last, m.index)); out.push(h("a", { href: "tel:" + m[1].replace(/[^\d+]/g, "") }, m[1])); last = m.index + m[1].length; }
  out.push(text.slice(last)); return out;
}
function toast(msg) { const t = h("div", { class: "toast", role: "status" }, msg); document.body.append(t); setTimeout(() => t.remove(), 3200); }
function modal(content, wide) { const m = h("div", { class: "modal", role: "dialog", "aria-modal": "true" }, h("div", { class: "box" + (wide ? " wide" : "") }, content)); document.body.append(m); return m; }
function ask(text, ok = "Löschen", danger = true) {
  return new Promise(res => { let m; const close = v => { m.remove(); res(v); };
    m = modal([h("p", { style: "margin:0;font-weight:600" }, text), h("div", { class: "acts" }, h("button", { onclick: () => close(false) }, "Abbrechen"), h("button", { class: danger ? "danger" : "primary", onclick: () => close(true) }, ok))]); });
}
function inform(title, paragraphs) {
  return new Promise(res => { let m; m = modal([h("h2", { style: "margin-bottom:10px" }, title), ...paragraphs.map(p => h("p", {}, p)), h("div", { class: "acts" }, h("button", { class: "primary", onclick: () => { m.remove(); res(); } }, "Verstanden"))]); });
}
function promptText(title, label, opts = {}) {
  return new Promise(res => { let m; const inp = h("input", { id: "pt-in", type: opts.password ? "password" : "text", autocomplete: "off", inputmode: opts.numeric ? "numeric" : null, value: opts.value || "" });
    const close = v => { m.remove(); res(v); };
    inp.addEventListener("keydown", e => { if (e.key === "Enter") close(inp.value); });
    m = modal([h("h2", { style: "margin-bottom:10px" }, title), opts.hint ? h("p", { class: "muted" }, opts.hint) : null, h("label", { for: "pt-in" }, label), inp,
      h("div", { class: "acts" }, h("button", { onclick: () => close(null) }, "Abbrechen"), h("button", { class: "primary", onclick: () => close(inp.value) }, opts.ok || "OK"))]);
    setTimeout(() => inp.focus(), 30); });
}
function dataToBlob(dataUrl) { // ohne fetch(), damit die Sicherheitsregeln streng bleiben können
  const [head, b64] = dataUrl.split(","); const mime = /data:([^;]+)/.exec(head)[1]; const bin = atob(b64); const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: mime });
}
const blobToData = b => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(b); });

/* ---------- 2. Datenbank (IndexedDB) ---------- */
const DB = (() => {
  let db;
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open("bautagebuch", 1);
    r.onupgradeneeded = () => { ["projects", "reports", "photos", "kv"].forEach(n => r.result.createObjectStore(n, { keyPath: "id" })); };
    r.onsuccess = () => { db = r.result; res(); }; r.onerror = () => rej(r.error);
  });
  const run = (store, mode, fn) => new Promise((res, rej) => {
    const t = db.transaction(store, mode); const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req ? req.result : undefined); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
  return { open, all: s => run(s, "readonly", o => o.getAll()), get: (s, id) => run(s, "readonly", o => o.get(id)),
    put: (s, v) => run(s, "readwrite", o => { o.put(v); }), del: (s, id) => run(s, "readwrite", o => { o.delete(id); }), clear: s => run(s, "readwrite", o => { o.clear(); }) };
})();

const DEFAULT_BAUSTEINE = ["Kabel verlegt", "Schlitze gestemmt", "Dosen gesetzt", "Leerrohre verlegt", "Zählerschrank montiert", "Verteiler verdrahtet",
  "Schalter und Steckdosen montiert", "Leuchten montiert", "Prüfung nach VDE 0100-600 durchgeführt", "Material gerichtet, aufgeräumt"];
const S = { projects: [], reports: [], settings: null, locked: false, open: { wetter: true, leistungen: true }, installEvt: null };
const PU = {}; // Foto-ID -> Adresse zum Anzeigen (nur im Arbeitsspeicher)
const pending = new Map(); let saveTimer = null;

function queueSave(store, obj) { pending.set(store + ":" + obj.id, [store, obj]); clearTimeout(saveTimer); saveTimer = setTimeout(flush, 500); }
async function flush() {
  for (const [k, [store, obj]] of [...pending]) { pending.delete(k); obj.updated = new Date().toISOString();
    try { await DB.put(store, obj); } catch (e) { toast("Speichern fehlgeschlagen. Ist der Speicher voll?"); } }
}
const saveR = r => queueSave("reports", r), saveP = p => queueSave("projects", p), saveSettings = () => queueSave("kv", S.settings);
addEventListener("pagehide", flush);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { flush(); S.hiddenAt = Date.now(); } else autoLockCheck(); });

async function loadAll() {
  S.projects = await DB.all("projects"); S.reports = await DB.all("reports");
  S.settings = Object.assign({ id: "settings", name: "", firma: "", logo: "", bausteine: DEFAULT_BAUSTEINE.slice(), theme: "auto", lastBackup: null, wetter: false, diktat: false, pin: null, hideInstall: false },
    await DB.get("kv", "settings") || {});
}
function applyTheme() { const t = S.settings.theme; if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t); else document.documentElement.removeAttribute("data-theme"); }
const proj = pid => S.projects.find(p => p.id === pid);
const reportsOf = pid => S.reports.filter(r => r.projectId === pid).sort((a, b) => b.date.localeCompare(a.date));
const defectsOf = pid => S.reports.filter(r => !pid || r.projectId === pid).flatMap(r => (r.maengel || []).map(m => ({ ...m, rid: r.id, pid: r.projectId, date: r.date })));
const openDefects = pid => defectsOf(pid).filter(m => m.status !== "erledigt");
async function loadPhotos(ids) {
  for (const id of ids) if (!PU[id]) { try { const x = await DB.get("photos", id); if (x && x.blob) PU[id] = URL.createObjectURL(x.blob); } catch (e) { } }
}

/* ---------- 3. Verschlüsselung und App-Sperre ---------- */
function toB64(buf) { const a = new Uint8Array(buf); let s = ""; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000)); return btoa(s); }
function fromB64(s) { const b = atob(s); const a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
async function pbkdf2Key(pw, salt, iter, usage) {
  const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" }, km, { name: "AES-GCM", length: 256 }, true, usage);
}
async function encryptText(text, pw) { // AES-256-GCM, Schlüssel aus Passwort (PBKDF2, 250000 Runden)
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), iter = 250000;
  const key = await pbkdf2Key(pw, salt, iter, ["encrypt"]);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  return JSON.stringify({ enc: 1, iter, salt: toB64(salt), iv: toB64(iv), data: toB64(ct) });
}
async function decryptText(o, pw) {
  const key = await pbkdf2Key(pw, fromB64(o.salt), o.iter, ["decrypt"]);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(o.iv) }, key, fromB64(o.data)));
}
async function pinHash(pin, saltB64) { return toB64(await crypto.subtle.exportKey("raw", await pbkdf2Key(pin, fromB64(saltB64), 150000, ["encrypt"]))); }
async function setPin() {
  const a = await promptText("App-Sperre einrichten", "PIN (mindestens 4 Ziffern)", { password: true, numeric: true, ok: "Weiter" }); if (a == null) return;
  if (!/^\d{4,}$/.test(a)) return toast("Die PIN braucht mindestens 4 Ziffern");
  const b = await promptText("PIN wiederholen", "PIN", { password: true, numeric: true, ok: "Speichern" }); if (b == null) return;
  if (a !== b) return toast("Die beiden PINs sind verschieden");
  const salt = toB64(crypto.getRandomValues(new Uint8Array(16))); S.settings.pin = { salt, hash: await pinHash(a, salt) }; saveSettings(); await flush(); toast("App-Sperre ist an"); render();
}
async function removePin() {
  const a = await promptText("App-Sperre ausschalten", "Aktuelle PIN", { password: true, numeric: true }); if (a == null) return;
  if (await pinHash(a, S.settings.pin.salt) !== S.settings.pin.hash) return toast("Falsche PIN");
  S.settings.pin = null; saveSettings(); await flush(); toast("App-Sperre ist aus"); render();
}
function autoLockCheck() { if (S.settings && S.settings.pin && S.hiddenAt && Date.now() - S.hiddenAt > 60000) { S.locked = true; render(); } }
let pinFails = 0, pinWait = 0;
function viewLock() {
  const inp = h("input", { id: "pin", type: "password", inputmode: "numeric", autocomplete: "off", "aria-label": "PIN" }); const msg = h("p", { class: "muted", role: "alert" }, "");
  const go = async () => {
    if (Date.now() < pinWait) { msg.textContent = "Bitte kurz warten und erneut versuchen."; return; }
    if (await pinHash(inp.value, S.settings.pin.salt) === S.settings.pin.hash) { S.locked = false; pinFails = 0; S.hiddenAt = null; render(); }
    else { pinFails++; inp.value = ""; msg.textContent = "Falsche PIN."; if (pinFails >= 5) { pinWait = Date.now() + 30000; pinFails = 0; msg.textContent = "Zu viele Versuche. 30 Sekunden Pause."; } }
  };
  inp.addEventListener("keydown", e => { if (e.key === "Enter") go(); });
  setTimeout(() => inp.focus(), 50);
  return h("div", { class: "lockscreen" }, h("h1", { style: "font:700 28px var(--f-display);text-transform:uppercase" }, "Bautagebuch"), h("p", { class: "muted" }, "Gesperrt. PIN eingeben."), inp, msg, h("button", { class: "primary", style: "width:100%", onclick: go }, "Entsperren"));
}

/* ---------- 4. Navigation ---------- */
const nav = { view: "home", pid: null, rid: null, tab: "berichte", q: "", gq: "", month: todayISO().slice(0, 7) };
function go(view, pid, rid) { nav.view = view; if (pid !== undefined) nav.pid = pid; if (rid !== undefined) nav.rid = rid; render(false); window.scrollTo(0, 0); }
let renderToken = 0;
async function render(keepScroll = true) {
  const t = ++renderToken, y = window.scrollY;
  let el;
  try {
    if (S.locked) el = viewLock();
    else if (nav.view === "project") el = viewProject();
    else if (nav.view === "report") el = await viewReport();
    else if (nav.view === "settings") el = viewSettings();
    else if (nav.view === "privacy") el = viewPrivacy();
    else el = viewHome();
  } catch (e) { console.error(e); el = h("div", { class: "notice alert" }, "Anzeigefehler: " + e.message, h("br"), h("button", { onclick: () => go("home") }, "Zur Startseite")); }
  if (t !== renderToken) return;
  $app.replaceChildren(el); if (keepScroll) window.scrollTo(0, y);
}
function topbar(title, back, ...extra) {
  return h("header", { class: "top" }, back ? h("button", { class: "small", "aria-label": "Zurück", onclick: back }, "‹ Zurück") : null, h("h1", {}, title),
    navigator.onLine ? null : h("span", { class: "pill lock", title: "Kein Netz. Die App funktioniert trotzdem." }, "offline"), ...extra);
}

/* ---------- 5a. Startseite ---------- */
function viewHome() {
  const root = h("div");
  root.append(topbar("Bautagebuch", null, S.settings.pin ? h("button", { class: "small", onclick: () => { S.locked = true; render(); } }, "Sperren") : null, h("button", { class: "small", onclick: () => go("settings") }, "Einstellungen")));
  const all = openDefects();
  root.append(h("div", { class: "stats" }, h("div", { class: "stat" }, h("b", {}, String(S.projects.length)), "Baustellen"), h("div", { class: "stat" }, h("b", {}, String(S.reports.length)), "Berichte"),
    h("div", { class: "stat" }, h("b", { style: all.length ? "color:var(--warn)" : "" }, String(all.length)), "offene Mängel")));
  const d = daysSince(S.settings.lastBackup);
  if (S.reports.length && (d == null || d > 14)) root.append(h("div", { class: "notice alert" }, d == null ? "Du hast noch keine Sicherung gemacht. Die Daten liegen nur auf diesem Gerät." : "Die letzte Sicherung ist " + d + " Tage alt.", h("div", { style: "margin-top:8px" }, h("button", { class: "small primary", onclick: exportBackup }, "Jetzt sichern"))));
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (!standalone && !S.settings.hideInstall) root.append(h("div", { class: "notice" }, "Tipp: Installiere die App auf dem Startbildschirm, dann läuft sie wie eine normale App ohne Netz. iPhone: Teilen, „Zum Home-Bildschirm“. Android: Browser-Menü, „App installieren“.",
    h("div", { style: "margin-top:8px;display:flex;gap:8px;flex-wrap:wrap" }, S.installEvt ? h("button", { class: "small primary", onclick: () => S.installEvt.prompt() }, "App installieren") : null, h("button", { class: "small", onclick: () => { S.settings.hideInstall = true; saveSettings(); render(); } }, "Hinweis ausblenden"))));
  const gq = h("input", { type: "search", placeholder: "In allen Berichten suchen …", value: nav.gq, "aria-label": "In allen Berichten suchen" }); const gres = h("div");
  const drawG = () => { gres.replaceChildren(); nav.gq = gq.value; const s = gq.value.trim().toLowerCase(); if (s.length < 2) return;
    const hit = S.reports.filter(r => reportText(r).includes(s)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
    if (!hit.length) gres.append(h("div", { class: "empty" }, "Keine Treffer."));
    hit.forEach(r => gres.append(h("button", { class: "list-item", onclick: () => go("report", r.projectId, r.id) }, h("span", {}, h("div", { class: "t" }, fmtDate(r.date)), h("div", { class: "muted" }, (proj(r.projectId) || {}).name || "")), h("span", { class: "muted" }, "›")))); };
  gq.addEventListener("input", drawG); root.append(gq, gres); drawG();
  root.append(h("div", { style: "display:flex;justify-content:space-between;align-items:center;margin:18px 0 6px" }, h("h2", {}, "Baustellen"), h("button", { class: "primary", onclick: () => editProject() }, "+ Neue Baustelle")));
  if (!S.projects.length) root.append(h("div", { class: "empty" }, "Noch keine Baustelle. Lege die erste an, dann kannst du Tagesberichte schreiben."));
  S.projects.slice().sort((a, b) => (b.created || "").localeCompare(a.created || "")).forEach(p => {
    const rs = reportsOf(p.id), od = openDefects(p.id).length;
    root.append(h("button", { class: "list-item", onclick: () => { nav.tab = "berichte"; nav.q = ""; go("project", p.id); } },
      h("span", {}, h("div", { class: "t" }, p.name), h("div", { class: "muted" }, [p.adresse, rs.length + " Berichte"].filter(Boolean).join(" · "))),
      od ? h("span", { class: "pill open" }, od + " offen") : h("span", { class: "muted" }, "›")));
  });
  root.append(h("p", { class: "muted", style: "font-size:13px;margin-top:24px" }, "Alle Daten bleiben auf diesem Gerät. Version " + VERSION + "."));
  return root;
}
function reportText(r) {
  return JSON.stringify([r.date, r.leistungen, r.personal, r.geraete, r.lieferungen, r.zaehler, r.besonderes, r.anordnungen, r.maengel, (r.fotos || []).map(f => f.note), r.pruef && r.pruef.rows]).toLowerCase();
}

/* ---------- 5b. Baustelle ---------- */
function editProject(p) {
  const isNew = !p; p = p || { kind: "project", id: "p" + uid(), name: "", adresse: "", auftraggeber: "", bauleiter: S.settings.name || "", kontakte: "", created: new Date().toISOString() };
  const f = {}; const fld = (k, lab, ph) => h("div", {}, h("label", { for: "pf-" + k }, lab), (f[k] = h("input", { id: "pf-" + k, value: p[k] || "", placeholder: ph || "" })));
  f.kontakte = h("textarea", { id: "pf-kontakte", placeholder: "Name, Rolle, Telefon (eine Zeile pro Person)" }); f.kontakte.value = p.kontakte || "";
  let m; m = modal([h("h2", { style: "margin-bottom:12px" }, isNew ? "Neue Baustelle" : "Baustelle bearbeiten"),
    h("div", { class: "grid", style: "grid-template-columns:1fr" }, fld("name", "Bezeichnung", "z. B. Zwei-Zimmer-Wohnung Musterstr. 5"), fld("adresse", "Adresse"), fld("auftraggeber", "Auftraggeber"), fld("bauleiter", "Bauleiter / Ersteller"), h("div", {}, h("label", { for: "pf-kontakte" }, "Kontakte"), f.kontakte)),
    h("div", { class: "acts" }, h("button", { onclick: () => m.remove() }, "Abbrechen"), h("button", { class: "primary", onclick: () => {
      const name = f.name.value.trim(); if (!name) { f.name.focus(); return toast("Bitte eine Bezeichnung eingeben"); }
      for (const k in f) p[k] = f[k].value.trim(); if (isNew) S.projects.push(p); saveP(p); flush().then(() => { m.remove(); render(); }); } }, "Speichern"))]);
  f.name.focus();
}
function viewProject() {
  const p = proj(nav.pid); if (!p) { nav.view = "home"; return viewHome(); }
  const root = h("div"); root.append(topbar(p.name, () => go("home"), h("button", { class: "small", onclick: () => editProject(p) }, "Bearbeiten")));
  const info = [p.adresse, p.auftraggeber && "AG: " + p.auftraggeber, p.bauleiter && "BL: " + p.bauleiter].filter(Boolean).join(" · "); if (info) root.append(h("p", { class: "muted", style: "margin:8px 0 0" }, info));
  if (p.kontakte) root.append(h("p", { style: "white-space:pre-line;font-size:14px;margin:8px 0 0" }, ...linkify(p.kontakte)));
  const rs = reportsOf(p.id), td = todayISO(), todays = rs.find(r => r.date === td);
  root.append(h("div", { style: "display:flex;gap:8px;margin:12px 0;flex-wrap:wrap" },
    h("button", { class: "primary", style: "flex:1 1 200px", onclick: () => todays ? go("report", p.id, todays.id) : newReport(p, td) }, todays ? "Heutigen Bericht öffnen" : "+ Bericht für heute"),
    h("button", { style: "flex:1 1 140px", onclick: () => pickDate(p) }, "Anderes Datum")));
  const tabs = h("div", { class: "chips", role: "tablist", style: "margin:14px 0 10px" });
  [["berichte", "Berichte (" + rs.length + ")"], ["maengel", "Mängel (" + openDefects(p.id).length + ")"], ["auswertung", "Auswertung"]].forEach(([k, l]) =>
    tabs.append(h("button", { role: "tab", "aria-selected": nav.tab === k ? "true" : "false", class: "small" + (nav.tab === k ? " active" : ""), onclick: () => { nav.tab = k; render(false); } }, l)));
  root.append(tabs);
  if (nav.tab === "maengel") {
    const all = defectsOf(p.id).sort((a, b) => (a.status === "erledigt") - (b.status === "erledigt") || b.date.localeCompare(a.date));
    if (!all.length) root.append(h("div", { class: "empty" }, "Keine Mängel erfasst."));
    all.forEach(m => root.append(h("button", { class: "list-item", onclick: () => go("report", p.id, m.rid) }, h("span", {}, h("div", { class: "t" }, m.text || "(ohne Text)"),
      h("div", { class: "muted" }, [fmtDate(m.date), m.verantw && "Verantw.: " + m.verantw, m.frist && "Frist " + fmtDate(m.frist)].filter(Boolean).join(" · "))), h("span", { class: "pill " + (m.status === "erledigt" ? "done" : "open") }, m.status === "erledigt" ? "erledigt" : "offen"))));
  } else if (nav.tab === "auswertung") root.append(viewStats(p));
  else {
    const q = h("input", { type: "search", placeholder: "Suchen in Berichten …", value: nav.q, "aria-label": "Berichte durchsuchen" }); const list = h("div");
    const draw = () => { list.replaceChildren(); nav.q = q.value; const s = q.value.trim().toLowerCase(); const hit = rs.filter(r => !s || reportText(r).includes(s));
      if (!hit.length) list.append(h("div", { class: "empty" }, rs.length ? "Keine Treffer." : "Noch kein Bericht. Starte mit „Bericht für heute“."));
      hit.forEach(r => list.append(h("button", { class: "list-item", onclick: () => go("report", p.id, r.id) }, h("span", {}, h("div", { class: "t" }, fmtDate(r.date)),
        h("div", { class: "muted" }, [wLabel(r.weather), (r.personal || []).length + " Pers.", (r.fotos || []).length + " Fotos"].filter(Boolean).join(" · "))), r.locked ? h("span", { class: "pill lock" }, "abgeschlossen") : h("span", { class: "muted" }, "›")))); };
    q.addEventListener("input", draw); root.append(q, h("div", { style: "height:8px" }), list); draw();
    if (rs.length) root.append(h("div", { style: "margin-top:14px" }, h("button", { onclick: () => exportCSV(p) }, "Alle Berichte als CSV (Excel)")));
  }
  root.append(h("div", { style: "margin-top:28px" }, h("button", { class: "danger small", onclick: async () => {
    if (!(await ask("Baustelle „" + p.name + "“ mit allen Berichten und Fotos endgültig löschen?"))) return;
    for (const r of reportsOf(p.id)) await deleteReport(r); await DB.del("projects", p.id); S.projects = S.projects.filter(x => x.id !== p.id); go("home"); } }, "Baustelle löschen")));
  return root;
}
function pickDate(p) {
  const i = h("input", { type: "date", id: "nd", value: todayISO() }); let m;
  m = modal([h("label", { for: "nd" }, "Datum des Berichts"), i, h("div", { class: "acts" }, h("button", { onclick: () => m.remove() }, "Abbrechen"), h("button", { class: "primary", onclick: () => {
    const d = i.value; if (!d) return; m.remove(); const ex = S.reports.find(r => r.projectId === p.id && r.date === d); ex ? go("report", p.id, ex.id) : newReport(p, d); } }, "Öffnen"))]);
}
function newReport(p, date) {
  const r = { kind: "report", id: "r" + uid(), projectId: p.id, date, weather: { cond: "", tmin: "", tmax: "", wind: "" }, von: "07:00", bis: "16:00", personal: [], geraete: [], leistungen: "", lieferungen: [], zaehler: [],
    pruef: { geraet: "", netz: "TN-S", pruefer: S.settings.name || "", rows: [] }, besonderes: "", anordnungen: "", maengel: [], fotos: [], signBL: null, signAG: null, locked: false, created: new Date().toISOString() };
  S.reports.push(r); saveR(r); flush().then(() => go("report", p.id, r.id));
}
async function deleteReport(r) { for (const f of r.fotos || []) { await DB.del("photos", f.id); if (PU[f.id]) { URL.revokeObjectURL(PU[f.id]); delete PU[f.id]; } } await DB.del("reports", r.id); pending.delete("reports:" + r.id); S.reports = S.reports.filter(x => x.id !== r.id); }

/* Auswertung: Stunden pro Person, pro Kalenderwoche */
function calcStats(pid, month) {
  const rs = S.reports.filter(r => r.projectId === pid && (!month || r.date.startsWith(month))); const persons = {}, weeks = {}; let total = 0;
  rs.forEach(r => { const [y, w] = isoWeek(r.date), wk = y + "-KW" + pad2(w); weeks[wk] = weeks[wk] || { days: 0, std: 0 }; weeks[wk].days++;
    (r.personal || []).forEach(x => { const s = num(x.std) || 0, n = (x.name || "(ohne Name)").trim(); persons[n] = persons[n] || { std: 0, days: new Set() }; persons[n].std += s; persons[n].days.add(r.date); weeks[wk].std += s; total += s; }); });
  return { rs, persons, weeks, total };
}
function viewStats(p) {
  const box = h("div"); const mi = h("input", { type: "month", id: "mon", value: nav.month, "aria-label": "Monat" }); mi.addEventListener("change", () => { nav.month = mi.value; render(); });
  const st = calcStats(p.id, nav.month);
  box.append(h("label", { for: "mon" }, "Monat"), mi, h("div", { class: "stats" }, h("div", { class: "stat" }, h("b", {}, String(st.rs.length)), "Berichte"), h("div", { class: "stat" }, h("b", {}, fmtH(st.total)), "Personenstunden")));
  const names = Object.keys(st.persons).sort();
  box.append(h("h3", {}, "Stunden pro Person"), names.length ? h("div", { class: "scroll-x" }, h("table", { class: "data" }, h("tr", {}, h("th", {}, "Name"), h("th", { class: "n" }, "Tage"), h("th", { class: "n" }, "Std.")),
    ...names.map(n => h("tr", {}, h("td", {}, n), h("td", { class: "n" }, String(st.persons[n].days.size)), h("td", { class: "n" }, fmtH(st.persons[n].std)))))) : h("div", { class: "empty" }, "Keine Stunden in diesem Monat."));
  const wk = Object.keys(st.weeks).sort();
  box.append(h("h3", {}, "Stunden pro Kalenderwoche"), wk.length ? h("div", { class: "scroll-x" }, h("table", { class: "data" }, h("tr", {}, h("th", {}, "Woche"), h("th", { class: "n" }, "Berichte"), h("th", { class: "n" }, "Std.")),
    ...wk.map(k => h("tr", {}, h("td", {}, k.replace("-", " ")), h("td", { class: "n" }, String(st.weeks[k].days)), h("td", { class: "n" }, fmtH(st.weeks[k].std)))))) : h("div", { class: "empty" }, "Keine Berichte."));
  box.append(h("div", { style: "margin-top:14px" }, h("button", { disabled: !names.length, onclick: () => {
    const rows = [["Datum", "Name", "Firma/Gewerk", "Stunden"]]; st.rs.slice().sort((a, b) => a.date.localeCompare(b.date)).forEach(r => (r.personal || []).forEach(x => rows.push([r.date, x.name, x.firma, x.std])));
    saveFile("Stundenzettel " + nav.month + ".csv", new Blob(["﻿" + rows.map(r => r.map(csvCell).join(";")).join("\r\n")], { type: "text/csv" })); } }, "Stundenzettel als CSV")));
  return box;
}

/* ---------- 5c. Bericht ---------- */
const WEATHER = ["Sonnig", "Heiter", "Bewölkt", "Regen", "Schauer", "Gewitter", "Schnee", "Frost", "Nebel", "Sturm"];
const TAGS = ["Fortschritt", "Mangel", "Aufmaß", "Sonstiges"];
function wLabel(w) { if (!w) return ""; return [w.cond, (w.tmin !== "" || w.tmax !== "") ? [w.tmin, w.tmax].filter(x => x !== "").join(" bis ") + " °C" : ""].filter(Boolean).join(", "); }
/* Messwerte grob prüfen. Nur ein Hinweis, ersetzt keine Prüfung nach VDE. */
function evalRow(x) {
  const issues = [], ri = num(x.riso), zs = num(x.zs), rc = num(x.rcd);
  if (ri != null && ri < 1) issues.push("Isolation unter 1 MΩ");
  if (rc != null && rc > 300) issues.push("RCD über 300 ms");
  const m = /^\s*([BCD])\s*(\d+(?:[.,]\d+)?)/i.exec(x.fuse || "");
  if (zs != null && m) { const max = 230 / ({ B: 5, C: 10, D: 20 }[m[1].toUpperCase()] * num(m[2])); if (zs > max) issues.push("Zs über " + max.toFixed(2).replace(".", ",") + " Ω"); }
  return { any: ri != null || zs != null || rc != null, issues };
}
async function viewReport() {
  const r = S.reports.find(x => x.id === nav.rid), p = r && proj(r.projectId); if (!r || !p) { nav.view = "home"; return viewHome(); }
  r.zaehler = r.zaehler || []; r.pruef = r.pruef || { geraet: "", netz: "TN-S", pruefer: "", rows: [] };
  await loadPhotos(r.fotos.map(f => f.id));
  const L = r.locked, root = h("div");
  const bind = (el, obj, key) => { el.addEventListener("input", () => { obj[key] = el.value; saveR(r); }); if (L) el.disabled = true; return el; };
  const inp = (obj, key, attrs) => bind(h("input", { ...attrs, value: obj[key] ?? "" }), obj, key);
  const area = (obj, key, ph, mic, baust) => {
    const t = bind(h("textarea", { placeholder: ph || "" }), obj, key); t.value = obj[key] || "";
    const tools = h("div", { class: "chips", style: "margin-top:6px" });
    if (!L && baust) S.settings.bausteine.forEach(b => tools.append(h("button", { class: "chip-btn", type: "button", onclick: () => { t.value += (t.value && !t.value.endsWith("\n") ? "\n" : "") + "• " + b; obj[key] = t.value; saveR(r); } }, "+ " + b)));
    if (!L && mic && S.settings.diktat && SR) tools.append(micBtn(t, obj, key, r));
    return h("div", {}, t, tools);
  };
  const sec = (key, title, badge, body, warn) => h("details", { class: "sec", open: S.open[key] ? true : null, ontoggle: e => { S.open[key] = e.target.open; } }, h("summary", {}, title, badge != null && badge !== "" ? h("span", { class: "badge" + (warn ? " warn" : "") }, String(badge)) : null), h("div", { class: "body" }, body));
  const del = (arr, i) => L ? null : h("button", { class: "small danger", "aria-label": "Zeile entfernen", onclick: () => { arr.splice(i, 1); saveR(r); render(); } }, "✕");
  const add = (arr, tmpl, label) => L ? null : h("button", { class: "small", onclick: () => { arr.push({ ...tmpl, id: uid() }); saveR(r); render(); } }, label);
  const emptyNote = (arr, t) => arr.length ? null : h("div", { class: "empty" }, t);

  root.append(topbar(fmtDate(r.date), () => go("project", p.id), L ? h("span", { class: "pill lock" }, "abgeschlossen") : null));
  root.append(h("p", { class: "muted", style: "margin:8px 0 0" }, p.name));
  if (L) root.append(h("div", { class: "notice" }, "Dieser Bericht ist abgeschlossen" + (r.lockedAt ? " (" + fmtDT(r.lockedAt) + ")" : "") + ". Zum Ändern erst wieder öffnen."));

  /* Wetter und Zeit */
  const wchips = h("div", { class: "chips pick", role: "radiogroup", "aria-label": "Wetter" });
  WEATHER.forEach(w => wchips.append(h("label", {}, h("input", { type: "radio", name: "wc", value: w, checked: r.weather.cond === w, disabled: L, onchange: () => { r.weather.cond = w; saveR(r); } }), w)));
  root.append(sec("wetter", "Wetter und Arbeitszeit", wLabel(r.weather), h("div", {}, wchips,
    h("div", { class: "grid", style: "margin-top:10px" },
      h("div", {}, h("label", { for: "tmin" }, "Temp. min °C"), inp(r.weather, "tmin", { id: "tmin", type: "number", inputmode: "decimal", step: "any" })),
      h("div", {}, h("label", { for: "tmax" }, "Temp. max °C"), inp(r.weather, "tmax", { id: "tmax", type: "number", inputmode: "decimal", step: "any" })),
      h("div", {}, h("label", { for: "wind" }, "Wind"), inp(r.weather, "wind", { id: "wind", placeholder: "z. B. schwach" })),
      h("div", {}, h("label", { for: "von" }, "Arbeitsbeginn"), inp(r, "von", { id: "von", type: "time" })), h("div", {}, h("label", { for: "bis" }, "Arbeitsende"), inp(r, "bis", { id: "bis", type: "time" }))),
    !L && S.settings.wetter ? h("button", { class: "small", style: "margin-top:10px", onclick: () => fetchWeather(r) }, "Wetter online abrufen") : null)));

  /* Personal */
  const pers = h("div"); r.personal.forEach((x, i) => pers.append(h("div", { class: "row" }, h("div", { class: "grow" }, h("label", {}, "Name"), inp(x, "name", { "aria-label": "Name" })), h("div", { class: "grow" }, h("label", {}, "Firma / Gewerk"), inp(x, "firma", { "aria-label": "Firma oder Gewerk" })),
    h("div", { class: "sm" }, h("label", {}, "Std."), inp(x, "std", { type: "number", inputmode: "decimal", step: "0.25", "aria-label": "Stunden" })), del(r.personal, i))));
  const sumStd = r.personal.reduce((a, x) => a + (num(x.std) || 0), 0);
  root.append(sec("personal", "Personal", r.personal.length ? r.personal.length + " · " + fmtH(sumStd) + " Std." : "", h("div", {}, pers, emptyNote(r.personal, "Noch niemand eingetragen."),
    h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, add(r.personal, { name: "", firma: "", std: "8" }, "+ Person"), L ? null : h("button", { class: "small", onclick: () => copyPrev(r, p) }, "Vom letzten Bericht übernehmen")))));

  /* Geräte */
  const ger = h("div"); r.geraete.forEach((x, i) => ger.append(h("div", { class: "row" }, h("div", { class: "grow" }, h("label", {}, "Gerät / Maschine"), inp(x, "name", { "aria-label": "Gerät" })), h("div", { class: "sm" }, h("label", {}, "Std."), inp(x, "std", { type: "number", inputmode: "decimal", step: "0.25", "aria-label": "Stunden" })), del(r.geraete, i))));
  root.append(sec("geraete", "Geräte und Maschinen", r.geraete.length || "", h("div", {}, ger, emptyNote(r.geraete, "Keine Geräte eingetragen."), add(r.geraete, { name: "", std: "" }, "+ Gerät"))));

  /* Leistungen */
  root.append(sec("leistungen", "Ausgeführte Leistungen", r.leistungen ? "ausgefüllt" : "", area(r, "leistungen", "Was wurde heute gemacht? Bereich, Raum, Stockwerk …", true, true)));

  /* Lieferungen */
  const lie = h("div"); r.lieferungen.forEach((x, i) => lie.append(h("div", { class: "row" }, h("div", { class: "grow" }, h("label", {}, "Material / Lieferung"), inp(x, "text", { "aria-label": "Lieferung" })), h("div", { class: "sm", style: "flex-basis:130px" }, h("label", {}, "Lieferschein"), inp(x, "nr", { "aria-label": "Lieferscheinnummer" })), del(r.lieferungen, i))));
  root.append(sec("lieferungen", "Lieferungen", r.lieferungen.length || "", h("div", {}, lie, emptyNote(r.lieferungen, "Keine Lieferungen."), add(r.lieferungen, { text: "", nr: "" }, "+ Lieferung"))));

  /* Zählerstände */
  const zae = h("div"); r.zaehler.forEach((x, i) => {
    const art = h("select", { "aria-label": "Art", disabled: L }, ...["Strom", "Wasser", "Gas", "Wärme", "Sonstiges"].map(a => h("option", { value: a }, a))); art.value = x.art || "Strom"; art.addEventListener("change", () => { x.art = art.value; saveR(r); });
    zae.append(h("div", { class: "row" }, h("div", { class: "sm", style: "flex-basis:110px" }, h("label", {}, "Art"), art), h("div", { class: "grow" }, h("label", {}, "Zählernummer"), inp(x, "nr", { "aria-label": "Zählernummer" })), h("div", { class: "grow" }, h("label", {}, "Stand"), inp(x, "stand", { inputmode: "decimal", "aria-label": "Zählerstand" })), del(r.zaehler, i)));
  });
  root.append(sec("zaehler", "Zählerstände", r.zaehler.length || "", h("div", {}, zae, emptyNote(r.zaehler, "Keine Zählerstände."), add(r.zaehler, { art: "Strom", nr: "", stand: "" }, "+ Zählerstand"))));

  /* Messprotokoll */
  const pr = r.pruef, rowsBox = h("div"); let badWarn = 0;
  pr.rows.forEach((x, i) => {
    const bd = h("span", { class: "pill" }, ""); const upd = () => { const e = evalRow(x); bd.className = "pill " + (!e.any ? "" : e.issues.length ? "open" : "done"); bd.textContent = !e.any ? "" : e.issues.length ? "prüfen: " + e.issues.join(", ") : "i. O."; };
    const m = (k, lab, a) => h("div", {}, h("label", {}, lab), (() => { const el = inp(x, k, { "aria-label": lab, ...a }); el.addEventListener("input", upd); return el; })());
    upd(); if (evalRow(x).issues.length) badWarn++;
    rowsBox.append(h("div", { class: "mrow" }, h("div", { class: "grid" }, m("kreis", "Stromkreis"), m("leitung", "Leitung", { placeholder: "NYM-J 3x1,5" }), m("fuse", "Sicherung", { placeholder: "B16" }), m("riso", "Riso MΩ", { inputmode: "decimal" }), m("zs", "Zs Ω", { inputmode: "decimal" }), m("rcd", "RCD ms", { inputmode: "decimal" }), m("rpe", "RPE Ω", { inputmode: "decimal" })),
      h("div", { style: "display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap" }, bd, del(pr.rows, i))));
  });
  root.append(sec("pruef", "Messprotokoll Elektro", pr.rows.length ? pr.rows.length + " Stromkreise" : "", h("div", {},
    h("div", { class: "grid", style: "margin-bottom:10px" }, h("div", {}, h("label", { for: "mg" }, "Messgerät"), inp(pr, "geraet", { id: "mg", placeholder: "Typ, Seriennummer" })), h("div", {}, h("label", { for: "nf" }, "Netzform"), inp(pr, "netz", { id: "nf" })), h("div", {}, h("label", { for: "pf" }, "Prüfer"), inp(pr, "pruefer", { id: "pf" }))),
    rowsBox, emptyNote(pr.rows, "Keine Messwerte."), add(pr.rows, { kreis: "", leitung: "", fuse: "", riso: "", zs: "", rcd: "", rpe: "" }, "+ Stromkreis"),
    h("p", { class: "muted", style: "font-size:13px" }, "Die Hinweise sind nur eine grobe Orientierung (Isolation mindestens 1 MΩ, RCD höchstens 300 ms bei 1 × IΔn, Zs höchstens 230 V geteilt durch Auslösestrom bei B = 5, C = 10, D = 20 mal Nennstrom). Sie ersetzen keine Prüfung nach VDE 0100-600.")), badWarn > 0));

  /* Besonderes, Anordnungen */
  root.append(sec("besonderes", "Behinderungen und Besonderheiten", r.besonderes ? "ausgefüllt" : "", area(r, "besonderes", "z. B. Stromausfall, Wasserschaden, Verzug durch Vorgewerk, Unfall, Besucher …", true)));
  root.append(sec("anordnungen", "Anordnungen und Absprachen", r.anordnungen ? "ausgefüllt" : "", area(r, "anordnungen", "Wer hat was angeordnet? Änderungswünsche des Auftraggebers …", true)));

  /* Mängel */
  const mae = h("div"); r.maengel.forEach((x, i) => {
    const st = h("select", { "aria-label": "Status", disabled: L }, h("option", { value: "offen" }, "offen"), h("option", { value: "erledigt" }, "erledigt")); st.value = x.status || "offen"; st.addEventListener("change", () => { x.status = st.value; saveR(r); render(); });
    mae.append(h("div", { class: "row mrow" }, h("div", { style: "flex:1 1 100%" }, h("label", {}, "Mangel / Aufgabe"), inp(x, "text", { "aria-label": "Mangel" })), h("div", { class: "grow" }, h("label", {}, "Verantwortlich"), inp(x, "verantw", { "aria-label": "Verantwortlich" })),
      h("div", { class: "grow" }, h("label", {}, "Frist"), inp(x, "frist", { type: "date", "aria-label": "Frist" })), h("div", { class: "grow" }, h("label", {}, "Status"), st), del(r.maengel, i)));
  });
  root.append(sec("maengel", "Mängel und offene Punkte", r.maengel.length ? r.maengel.filter(m => m.status !== "erledigt").length + " offen" : "", h("div", {}, mae, emptyNote(r.maengel, "Keine Mängel."), add(r.maengel, { text: "", verantw: "", frist: "", status: "offen" }, "+ Mangel")), r.maengel.some(m => m.status !== "erledigt")));

  /* Fotos */
  const ph = h("div", { class: "photos" });
  r.fotos.forEach((f, i) => {
    const tag = h("select", { "aria-label": "Art des Fotos", disabled: L }, ...TAGS.map(t => h("option", { value: t }, t))); tag.value = f.tag || "Fortschritt"; tag.addEventListener("change", () => { f.tag = tag.value; saveR(r); });
    ph.append(h("div", { class: "photo" }, h("img", { src: PU[f.id] || "", alt: f.note || "Baustellenfoto", onclick: () => viewPhoto(f) }), h("div", { class: "b" }, tag, inp(f, "note", { placeholder: "Notiz zum Foto", "aria-label": "Fotonotiz" }),
      L ? null : h("div", { style: "display:flex;gap:6px" }, h("button", { class: "small", style: "flex:1", onclick: () => annotate(f, r) }, "Markieren"), h("button", { class: "small danger", "aria-label": "Foto entfernen", onclick: async () => { if (!(await ask("Foto entfernen?"))) return; await DB.del("photos", f.id); delete PU[f.id]; r.fotos.splice(i, 1); saveR(r); render(); } }, "✕")))));
  });
  const camIn = h("input", { type: "file", accept: "image/*", capture: "environment", style: "display:none", "aria-hidden": "true", onchange: e => addPhotos(r, [...e.target.files]) });
  const galIn = h("input", { type: "file", accept: "image/*", multiple: true, style: "display:none", "aria-hidden": "true", onchange: e => addPhotos(r, [...e.target.files]) });
  root.append(sec("fotos", "Fotos", r.fotos.length || "", h("div", {}, r.fotos.length ? ph : emptyNote(r.fotos, "Noch keine Fotos."), camIn, galIn,
    L ? null : h("div", { style: "margin-top:10px;display:flex;gap:8px;flex-wrap:wrap" }, h("button", { class: "primary", onclick: () => camIn.click() }, "+ Foto aufnehmen"), h("button", { onclick: () => galIn.click() }, "Aus Galerie wählen")),
    h("p", { class: "muted", style: "font-size:13px" }, "Fotos werden verkleinert gespeichert. Dabei fallen Standort und andere Kamera-Daten (EXIF) weg."))));

  /* Unterschriften */
  root.append(sec("sign", "Unterschriften", r.signBL || r.signAG ? (r.signBL ? "BL" : "") + (r.signBL && r.signAG ? " + " : "") + (r.signAG ? "AG" : "") : "", h("div", { class: "grid" }, sigPad(r, "signBL", "Bauleiter / Ersteller", L), sigPad(r, "signAG", "Auftraggeber / Bauherr", L))));

  root.append(h("div", { class: "bar" }, h("div", { class: "in" }, h("button", { onclick: () => printReport(r, p) }, "Drucken / PDF"), h("button", { onclick: () => shareReport(r, p) }, "Teilen"),
    L ? h("button", { onclick: async () => { if (await ask("Bericht wieder zur Bearbeitung öffnen? Die Unterschriften bleiben erhalten.", "Öffnen", false)) { r.locked = false; saveR(r); render(); } } }, "Öffnen")
      : h("button", { class: "primary", onclick: async () => { if (!r.signBL) { S.open.sign = true; render(); return toast("Bitte zuerst als Bauleiter unterschreiben"); } if (await ask("Bericht abschließen? Danach sind keine Änderungen mehr möglich, bis du ihn wieder öffnest.", "Abschließen", false)) { r.locked = true; r.lockedAt = new Date().toISOString(); saveR(r); render(); } } }, "Abschließen"),
    h("button", { class: "danger", "aria-label": "Bericht löschen", onclick: async () => { if (await ask("Diesen Bericht mit allen Fotos endgültig löschen?")) { await deleteReport(r); go("project", p.id); } } }, "Löschen"))));
  return root;
}
function copyPrev(r, p) {
  const prev = reportsOf(p.id).find(x => x.id !== r.id && x.date < r.date && (x.personal || []).length) || reportsOf(p.id).find(x => x.id !== r.id && (x.personal || []).length);
  if (!prev) return toast("Kein früherer Bericht mit Personal gefunden");
  r.personal = prev.personal.map(x => ({ ...x, id: uid() })); r.geraete = (prev.geraete || []).map(x => ({ ...x, id: uid() })); saveR(r); render(); toast("Personal und Geräte übernommen");
}

/* ---------- 6. Fotos und Unterschrift ---------- */
function shrink(file, max, q, type = "image/jpeg") { // Neu zeichnen entfernt EXIF/GPS-Daten
  return new Promise((res, rej) => { const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { const s = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      const x = c.getContext("2d"); if (type === "image/jpeg") { x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); } x.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); c.toBlob(b => b ? res(b) : rej(new Error("Foto nicht lesbar")), type, q); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("Foto nicht lesbar")); }; img.src = url; });
}
async function addPhotos(r, files) {
  if (!files.length) return; toast(files.length + " Foto(s) werden gespeichert …"); let ok = 0;
  for (const f of files) { try { const blob = await shrink(f, 1600, 0.82), id = "f" + uid(); await DB.put("photos", { id, blob }); r.fotos.push({ id, note: "", tag: "Fortschritt", time: new Date().toISOString() }); ok++; }
    catch (e) { toast("Foto konnte nicht gespeichert werden: " + (e.message || e.name)); } }
  saveR(r); await flush(); S.open.fotos = true; render();
}
async function viewPhoto(f) {
  let m; m = modal([h("img", { src: PU[f.id], alt: f.note || "Foto", style: "max-width:100%;display:block;margin:0 auto" }), f.note ? h("p", {}, f.note) : null, h("div", { class: "acts" }, h("button", { class: "primary", onclick: () => m.remove() }, "Schließen"))], true);
}
async function annotate(f, r) {
  const rec = await DB.get("photos", f.id); if (!rec) return; const bmp = await createImageBitmap(rec.blob);
  const cv = h("canvas", { width: bmp.width, height: bmp.height, style: "width:100%;touch-action:none;background:#000;display:block", "aria-label": "Foto zum Markieren" }); const ctx = cv.getContext("2d");
  const strokes = []; let color = "#e53935", cur = null; const lw = Math.max(4, Math.round(bmp.width / 120));
  const redraw = () => { ctx.drawImage(bmp, 0, 0); ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.lineWidth = lw; strokes.forEach(s => { ctx.strokeStyle = s.c; ctx.beginPath(); s.p.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); if (s.p.length === 1) ctx.lineTo(s.p[0][0] + .1, s.p[0][1]); ctx.stroke(); }); };
  const pos = e => { const b = cv.getBoundingClientRect(); return [(e.clientX - b.left) * cv.width / b.width, (e.clientY - b.top) * cv.height / b.height]; };
  cv.addEventListener("pointerdown", e => { cv.setPointerCapture(e.pointerId); cur = { c: color, p: [pos(e)] }; strokes.push(cur); redraw(); });
  cv.addEventListener("pointermove", e => { if (!cur) return; cur.p.push(pos(e)); redraw(); }); const end = () => { cur = null; }; cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end); redraw();
  const cols = h("div", { class: "chips", style: "margin:10px 0" }); [["#e53935", "Rot"], ["#fdd835", "Gelb"], ["#1e88e5", "Blau"], ["#ffffff", "Weiß"]].forEach(([c, n]) => cols.append(h("button", { class: "small", onclick: () => { color = c; } }, n)));
  cols.append(h("button", { class: "small", onclick: () => { strokes.pop(); redraw(); } }, "Rückgängig"));
  let m; m = modal([cv, cols, h("div", { class: "acts" }, h("button", { onclick: () => m.remove() }, "Abbrechen"), h("button", { class: "primary", onclick: async () => {
    const blob = await new Promise(res => cv.toBlob(res, "image/jpeg", 0.85)); await DB.put("photos", { id: f.id, blob }); URL.revokeObjectURL(PU[f.id]); PU[f.id] = URL.createObjectURL(blob); m.remove(); render(); } }, "Speichern"))], true);
}
function sigPad(r, key, label, locked) {
  const wrap = h("div"), cv = h("canvas", { class: "sig", width: 600, height: 240, role: "img", "aria-label": "Unterschriftsfeld " + label }), ctx = cv.getContext("2d");
  const blank = () => { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 600, 240); ctx.lineWidth = 4; ctx.lineCap = "round"; ctx.strokeStyle = "#111"; }; blank();
  if (r[key]) { const im = new Image(); im.onload = () => ctx.drawImage(im, 0, 0, 600, 240); im.src = r[key]; }
  let draw = false, dirty = false; const pos = e => { const b = cv.getBoundingClientRect(); return [(e.clientX - b.left) * 600 / b.width, (e.clientY - b.top) * 240 / b.height]; };
  if (!locked) {
    cv.addEventListener("pointerdown", e => { draw = true; cv.setPointerCapture(e.pointerId); const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + .1, y + .1); ctx.stroke(); dirty = true; });
    cv.addEventListener("pointermove", e => { if (!draw) return; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); });
    const end = () => { if (!draw) return; draw = false; if (dirty) { r[key] = cv.toDataURL("image/png"); r[key + "At"] = new Date().toISOString(); saveR(r); dirty = false; } };
    cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
  }
  wrap.append(h("label", {}, label), cv, locked ? null : h("button", { class: "small", style: "margin-top:6px", onclick: () => { blank(); r[key] = null; r[key + "At"] = null; saveR(r); render(); } }, "Löschen"),
    r[key + "At"] ? h("div", { class: "muted", style: "font-size:13px;margin-top:4px" }, "Unterschrieben " + fmtDT(r[key + "At"])) : null);
  return wrap;
}

/* ---------- 7. Wetter (freiwillig) und Diktat (freiwillig) ---------- */
function wmo(c) { if (c === 0) return "Sonnig"; if (c <= 2) return "Heiter"; if (c === 3) return "Bewölkt"; if (c === 45 || c === 48) return "Nebel"; if (c >= 95) return "Gewitter"; if (c >= 80 && c <= 82) return "Schauer"; if ((c >= 71 && c <= 77) || c === 85 || c === 86) return "Schnee"; return "Regen"; }
async function fetchWeather(r) {
  if (!navigator.onLine) return toast("Kein Netz. Wetter bitte von Hand eintragen.");
  if (!(await ask("Dein ungefährer Standort (auf etwa 1 km gerundet) wird jetzt an open-meteo.com geschickt, um das Wetter zu holen. Fortfahren?", "Abrufen", false))) return;
  toast("Standort wird bestimmt …");
  navigator.geolocation.getCurrentPosition(async pos => {
    try { const lat = pos.coords.latitude.toFixed(2), lon = pos.coords.longitude.toFixed(2);
      const res = await fetch("https://api.open-meteo.com/v1/forecast?latitude=" + lat + "&longitude=" + lon + "&daily=weather_code,temperature_2m_max,temperature_2m_min,wind_speed_10m_max&timezone=auto&start_date=" + r.date + "&end_date=" + r.date, { referrerPolicy: "no-referrer", credentials: "omit" });
      if (!res.ok) throw new Error("Server meldet " + res.status); const d = (await res.json()).daily;
      r.weather.cond = wmo(d.weather_code[0]); r.weather.tmin = String(Math.round(d.temperature_2m_min[0])); r.weather.tmax = String(Math.round(d.temperature_2m_max[0]));
      const w = d.wind_speed_10m_max[0]; r.weather.wind = (w < 20 ? "schwach" : w < 40 ? "mäßig" : w < 60 ? "stark" : "Sturm") + " (" + Math.round(w) + " km/h)"; saveR(r); render(); toast("Wetter eingetragen");
    } catch (e) { toast("Wetter-Abruf fehlgeschlagen: " + e.message); }
  }, err => toast("Standort nicht verfügbar: " + err.message), { timeout: 12000, maximumAge: 600000 });
}
const SR = window.SpeechRecognition || window.webkitSpeechRecognition; let rec = null;
function micBtn(t, obj, key, r) {
  const b = h("button", { class: "small", type: "button" }, "Diktieren");
  b.addEventListener("click", () => {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = "de-DE"; rec.continuous = true; rec.interimResults = false; b.textContent = "Stopp";
    rec.onresult = e => { for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) { t.value = (t.value && !/\s$/.test(t.value) ? t.value + " " : t.value) + e.results[i][0].transcript.trim(); obj[key] = t.value; saveR(r); } };
    rec.onerror = ev => toast("Diktat nicht möglich: " + ev.error); rec.onend = () => { rec = null; b.textContent = "Diktieren"; }; try { rec.start(); } catch (e) { rec = null; b.textContent = "Diktieren"; }
  });
  return b;
}

/* ---------- 8. Export, Druck, Sicherung ---------- */
async function saveFile(name, blob) {
  try { const file = new File([blob], name, { type: blob.type }); if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; } } catch (e) { if (e.name === "AbortError") return; }
  const a = h("a", { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
const csvCell = v => { v = String(v == null ? "" : v).replace(/\r?\n/g, " "); return /[;"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
function exportCSV(p) {
  const rows = [["Datum", "Wetter", "Arbeitsbeginn", "Arbeitsende", "Personal (Std.)", "Personenstunden", "Geräte", "Leistungen", "Lieferungen", "Zählerstände", "Besonderheiten", "Anordnungen", "Mängel offen", "Mängel gesamt", "Fotos", "Abgeschlossen"]];
  reportsOf(p.id).slice().reverse().forEach(r => rows.push([r.date, wLabel(r.weather), r.von, r.bis, (r.personal || []).map(x => x.name + " " + (x.std || "")).join(", "), (r.personal || []).reduce((a, x) => a + (num(x.std) || 0), 0), (r.geraete || []).map(x => x.name).join(", "), r.leistungen,
    (r.lieferungen || []).map(x => x.text + (x.nr ? " LS " + x.nr : "")).join(", "), (r.zaehler || []).map(x => x.art + " " + x.nr + ": " + x.stand).join(", "), r.besonderes, r.anordnungen, (r.maengel || []).filter(m => m.status !== "erledigt").length, (r.maengel || []).length, (r.fotos || []).length, r.locked ? "ja" : "nein"]));
  saveFile("Bautagebuch " + p.name.replace(/[^\wäöüÄÖÜß .-]/g, "") + ".csv", new Blob(["﻿" + rows.map(r => r.map(csvCell).join(";")).join("\r\n")], { type: "text/csv" }));
}
function reportHTML(r, p, standalone) { // Druckansicht. Fotos nur als blob:-Adresse (bleibt auf dem Gerät)
  const li = a => { a = a.filter(x => x.name || x.text); return a.length ? "<ul>" + a.map(x => "<li>" + esc(x.name || x.text) + (x.firma ? " (" + esc(x.firma) + ")" : "") + (x.std ? " – " + esc(x.std) + " Std." : "") + (x.nr ? " – LS " + esc(x.nr) : "") + "</li>").join("") + "</ul>" : "<p class=m>–</p>"; };
  const txt = s => s ? "<p>" + esc(s).replace(/\n/g, "<br>") + "</p>" : "<p class=m>–</p>";
  const tbl = (head, rows) => rows.length ? "<table><tr>" + head.map(x => "<th>" + esc(x) + "</th>").join("") + "</tr>" + rows.map(c => "<tr>" + c.map(x => "<td>" + esc(x) + "</td>").join("") + "</tr>").join("") + "</table>" : "<p class=m>–</p>";
  const s = S.settings, pr = r.pruef || { rows: [] };
  return (s.logo ? '<img class="logo" src="' + s.logo + '" alt="">' : "") + "<h1>Bautagesbericht</h1><p><b>" + esc(p.name) + "</b><br>" + esc([p.adresse, p.auftraggeber && "Auftraggeber: " + p.auftraggeber, p.bauleiter && "Bauleiter: " + p.bauleiter, s.firma].filter(Boolean).join(" · ")) + "</p>" +
    "<table><tr><th>Datum</th><td>" + esc(fmtDate(r.date)) + "</td><th>Arbeitszeit</th><td>" + esc(r.von) + " – " + esc(r.bis) + "</td></tr><tr><th>Wetter</th><td>" + esc(wLabel(r.weather) || "–") + "</td><th>Wind</th><td>" + esc(r.weather.wind || "–") + "</td></tr></table>" +
    "<h2>Personal</h2>" + li(r.personal) + "<h2>Geräte und Maschinen</h2>" + li(r.geraete) + "<h2>Ausgeführte Leistungen</h2>" + txt(r.leistungen) + "<h2>Lieferungen</h2>" + li(r.lieferungen) +
    ((r.zaehler || []).some(x => x.nr || x.stand) ? "<h2>Zählerstände</h2>" + tbl(["Art", "Zähler-Nr.", "Stand"], r.zaehler.filter(x => x.nr || x.stand).map(x => [x.art, x.nr, x.stand])) : "") +
    (pr.rows.length ? "<h2>Messprotokoll</h2><p>Messgerät: " + esc(pr.geraet || "–") + " · Netzform: " + esc(pr.netz || "–") + " · Prüfer: " + esc(pr.pruefer || "–") + "</p>" + tbl(["Stromkreis", "Leitung", "Sicherung", "Riso MΩ", "Zs Ω", "RCD ms", "RPE Ω", "Hinweis"], pr.rows.map(x => { const e = evalRow(x); return [x.kreis, x.leitung, x.fuse, x.riso, x.zs, x.rcd, x.rpe, !e.any ? "" : e.issues.length ? e.issues.join(", ") : "i. O."]; })) : "") +
    "<h2>Behinderungen und Besonderheiten</h2>" + txt(r.besonderes) + "<h2>Anordnungen und Absprachen</h2>" + txt(r.anordnungen) +
    "<h2>Mängel und offene Punkte</h2>" + tbl(["Mangel", "Verantwortlich", "Frist", "Status"], (r.maengel || []).filter(m => m.text).map(m => [m.text, m.verantw, m.frist ? fmtDate(m.frist) : "", m.status])) +
    "<h2>Fotos</h2>" + ((r.fotos || []).length ? '<div class="ph">' + r.fotos.map(f => PU[f.id] ? '<figure><img src="' + PU[f.id] + '" alt=""><figcaption>' + esc([f.tag, f.note].filter(Boolean).join(": ")) + "</figcaption></figure>" : "").join("") + "</div>" : "<p class=m>–</p>") +
    '<h2>Unterschriften</h2><div class="sg"><div>' + (r.signBL ? '<img src="' + r.signBL + '" alt="">' : "<br><br>") + "<br>Bauleiter / Ersteller" + (r.signBLAt ? "<br><small>" + esc(fmtDT(r.signBLAt)) + "</small>" : "") + "</div><div>" + (r.signAG ? '<img src="' + r.signAG + '" alt="">' : "<br><br>") + "<br>Auftraggeber" + (r.signAGAt ? "<br><small>" + esc(fmtDT(r.signAGAt)) + "</small>" : "") + "</div></div>" +
    '<p class="m"><small>Erstellt ' + esc(fmtDT(r.created)) + (r.lockedAt ? ", abgeschlossen " + esc(fmtDT(r.lockedAt)) : "") + ".</small></p>";
}
async function printReport(r, p) {
  await flush(); await loadPhotos(r.fotos.map(f => f.id)); $print.innerHTML = reportHTML(r, p);
  await Promise.all([...$print.querySelectorAll("img")].map(i => i.decode ? i.decode().catch(() => { }) : null));
  document.body.classList.add("printing"); const done = () => { document.body.classList.remove("printing"); $print.replaceChildren(); removeEventListener("afterprint", done); }; addEventListener("afterprint", done); setTimeout(() => window.print(), 50);
}
async function shareReport(r, p) { // fertige Datei zum Weitergeben (HTML, lässt sich überall öffnen und drucken)
  await flush(); const imgs = {}; for (const f of r.fotos) { const x = await DB.get("photos", f.id); if (x) imgs[f.id] = await blobToData(x.blob); }
  const saved = { ...PU }; Object.keys(imgs).forEach(k => PU[k] = imgs[k]); const body = reportHTML(r, p, true); Object.keys(imgs).forEach(k => PU[k] = saved[k]);
  const html = '<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bautagebuch ' + esc(r.date) + " " + esc(p.name) + '</title><style>body{max-width:780px;margin:20px auto;padding:0 16px}.pa,body{font:14px/1.45 Arial,sans-serif;color:#111}h1{font-size:22px;margin:0 0 4px;border-bottom:3px solid #d4570a;padding-bottom:6px}h2{font-size:12px;text-transform:uppercase;letter-spacing:.05em;background:#eee;padding:4px 8px;margin:16px 0 6px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #aaa;padding:4px 6px;text-align:left;vertical-align:top}.m{color:#666}.ph{display:grid;grid-template-columns:1fr 1fr;gap:8px}figure{margin:0;break-inside:avoid}figure img{width:100%}.sg{display:flex;gap:20px}.sg>div{flex:1}.sg img{max-width:100%;border-bottom:1px solid #111}.logo{max-height:48px;float:right}</style></head><body>' + body + "</body></html>";
  await saveFile("Bautagebuch " + r.date + " " + p.name.replace(/[^\wäöüÄÖÜß .-]/g, "") + ".html", new Blob([html], { type: "text/html" }));
}
async function exportBackup() {
  const pw = await promptText("Sicherung erstellen", "Passwort zum Verschlüsseln", { password: true, ok: "Sichern", hint: "Empfohlen: Die Sicherung enthält Namen, Fotos und Unterschriften. Mit Passwort wird sie verschlüsselt (AES-256). Ohne Passwort ist sie lesbar. Das Passwort kann nicht wiederhergestellt werden." }); if (pw == null) return;
  await flush(); toast("Sicherung wird erstellt …");
  const parts = ['{"v":1,"exported":' + JSON.stringify(new Date().toISOString()) + ',"projects":' + JSON.stringify(S.projects) + ',"reports":' + JSON.stringify(S.reports) + ',"settings":' + JSON.stringify(S.settings) + ',"photos":['];
  const photos = await DB.all("photos"); for (let i = 0; i < photos.length; i++) parts.push((i ? "," : "") + JSON.stringify({ id: photos[i].id, data: await blobToData(photos[i].blob) })); parts.push("]}");
  let out = parts.join(""); if (pw) out = await encryptText(out, pw);
  await saveFile("Bautagebuch-Sicherung-" + todayISO() + (pw ? ".verschluesselt" : "") + ".json", new Blob([out], { type: "application/json" }));
  S.settings.lastBackup = new Date().toISOString(); saveSettings(); await flush(); render();
}
async function importBackup(file) {
  try {
    let o = JSON.parse(await file.text());
    if (o.enc) { const pw = await promptText("Sicherung entschlüsseln", "Passwort", { password: true, ok: "Öffnen" }); if (pw == null) return; try { o = JSON.parse(await decryptText(o, pw)); } catch (e) { return toast("Falsches Passwort oder beschädigte Datei"); } }
    if (!o.reports || !o.projects) return toast("Das ist keine Bautagebuch-Sicherung");
    if (!(await ask("Sicherung einlesen? Es sind " + o.projects.length + " Baustellen und " + o.reports.length + " Berichte enthalten. Bestehende Einträge mit gleicher Kennung werden überschrieben, alles andere bleibt.", "Einlesen", false))) return;
    for (const p of o.projects) await DB.put("projects", p); for (const r of o.reports) await DB.put("reports", r);
    for (const f of o.photos || []) await DB.put("photos", { id: f.id, blob: dataToBlob(f.data) });
    if (o.settings) { const keep = { pin: S.settings.pin, lastBackup: S.settings.lastBackup }; await DB.put("kv", { ...o.settings, ...keep, id: "settings" }); }
    Object.keys(PU).forEach(k => { URL.revokeObjectURL(PU[k]); delete PU[k]; }); await loadAll(); applyTheme(); toast("Sicherung eingelesen"); render();
  } catch (e) { toast("Einlesen fehlgeschlagen: " + e.message); }
}

/* ---------- 5d. Einstellungen und Datenschutz ---------- */
function viewSettings() {
  const root = h("div"), s = S.settings; root.append(topbar("Einstellungen", () => go("home")));
  const card = (t, ...c) => h("section", { class: "card" }, h("h2", { style: "margin-bottom:10px" }, t), ...c);
  const nm = h("input", { id: "s-name", value: s.name, placeholder: "Dein Name" }), fi = h("input", { id: "s-firma", value: s.firma, placeholder: "Betrieb" });
  nm.addEventListener("input", () => { s.name = nm.value; saveSettings(); }); fi.addEventListener("input", () => { s.firma = fi.value; saveSettings(); });
  const logoIn = h("input", { type: "file", accept: "image/*", style: "display:none", onchange: async e => { const f = e.target.files[0]; if (!f) return; try { s.logo = await blobToData(await shrink(f, 400, 0.9, "image/png")); saveSettings(); await flush(); render(); } catch (x) { toast(x.message); } } });
  root.append(card("Du und dein Betrieb", h("p", { class: "muted" }, "Erscheint im Bericht und als Standard bei neuen Baustellen."), h("label", { for: "s-name" }, "Name"), nm, h("div", { style: "height:8px" }), h("label", { for: "s-firma" }, "Firma"), fi,
    h("div", { style: "margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap" }, s.logo ? h("img", { src: s.logo, alt: "Logo", style: "max-height:44px;background:#fff;border:1px solid var(--line)" }) : null, logoIn, h("button", { class: "small", onclick: () => logoIn.click() }, s.logo ? "Logo ändern" : "Logo hinzufügen"), s.logo ? h("button", { class: "small danger", onclick: () => { s.logo = ""; saveSettings(); flush().then(() => render()); } }, "Logo entfernen") : null)));
  const bt = h("textarea", { id: "s-bt", "aria-label": "Textbausteine" }); bt.value = s.bausteine.join("\n"); bt.addEventListener("input", () => { s.bausteine = bt.value.split("\n").map(x => x.trim()).filter(Boolean); saveSettings(); });
  root.append(card("Textbausteine", h("p", { class: "muted" }, "Schnelltasten im Feld „Ausgeführte Leistungen“. Eine Zeile pro Baustein."), bt));
  const th = h("select", { id: "s-th", "aria-label": "Darstellung" }, h("option", { value: "auto" }, "Wie das Handy"), h("option", { value: "light" }, "Hell"), h("option", { value: "dark" }, "Dunkel")); th.value = s.theme; th.addEventListener("change", () => { s.theme = th.value; saveSettings(); applyTheme(); });
  root.append(card("Darstellung", th));
  const opt = (key, label, info, why) => { const cb = h("input", { type: "checkbox", id: "o-" + key, checked: s[key] ? true : null }); cb.addEventListener("change", async () => { if (cb.checked) { await inform(label, why); } s[key] = cb.checked; saveSettings(); await flush(); });
    return h("div", { style: "margin:10px 0" }, h("label", { for: "o-" + key, style: "display:flex;gap:10px;align-items:flex-start;text-transform:none;font-size:15px;color:var(--ink);letter-spacing:0" }, cb, h("span", {}, h("b", {}, label), h("br"), h("span", { class: "muted", style: "font-weight:400" }, info)))); };
  root.append(card("Freiwillige Online-Funktionen", h("p", { class: "muted" }, "Standardmäßig aus. Ohne diese Haken verlässt nichts dein Gerät."),
    opt("wetter", "Wetter online abrufen", "Schickt bei jedem Abruf deinen auf etwa 1 km gerundeten Standort an open-meteo.com.", ["Beim Abruf werden gerundete Koordinaten und das Datum an open-meteo.com gesendet. Der Dienst sieht dabei technisch auch deine IP-Adresse. Es gibt kein Konto und keinen Schlüssel. Du wirst vor jedem Abruf noch einmal gefragt."]),
    opt("diktat", "Diktieren", SR ? "Sprache wird zu Text. Das macht dein Browser, nicht diese App." : "Dein Browser unterstützt das Diktieren nicht.", ["Das Diktieren übernimmt dein Browser oder Betriebssystem. Je nach Hersteller wird die Aufnahme dafür an dessen Server geschickt (zum Beispiel Apple oder Google). Diese App selbst speichert oder sendet keine Sprache. Diktiere keine Namen oder sensiblen Angaben, wenn du das nicht möchtest."])));
  root.append(card("App-Sperre", h("p", { class: "muted" }, "Fragt beim Öffnen und nach einer Minute im Hintergrund nach einer PIN. Das schützt vor neugierigen Blicken. Die Daten werden dadurch nicht verschlüsselt. Dafür sorgt die Sperre deines Handys (Code, Face ID, Fingerabdruck)."),
    s.pin ? h("button", { onclick: removePin }, "App-Sperre ausschalten") : h("button", { class: "primary", onclick: setPin }, "App-Sperre einrichten")));
  const imp = h("input", { type: "file", accept: ".json,application/json", style: "display:none", onchange: e => { const f = e.target.files[0]; if (f) importBackup(f); e.target.value = ""; } }); const dd = daysSince(s.lastBackup);
  root.append(card("Sicherung", h("p", { class: "muted" }, "Deine Daten liegen nur auf diesem Gerät. Geht das Handy verloren oder wird der Browser-Speicher gelöscht, sind sie weg. Sichere regelmäßig und lege die Datei an einem sicheren Ort ab." + (dd != null ? " Letzte Sicherung: vor " + dd + " Tagen." : " Noch nie gesichert.")),
    h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, h("button", { class: "primary", onclick: exportBackup }, "Sicherung erstellen"), imp, h("button", { onclick: () => imp.click() }, "Sicherung einlesen"))));
  const mem = h("p", { class: "muted" }, "Speicher wird geprüft …");
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => { const per = navigator.storage.persisted ? navigator.storage.persisted() : Promise.resolve(false); per.then(pv => { mem.textContent = "Belegt: " + (e.usage / 1048576).toFixed(1) + " MB von etwa " + Math.round(e.quota / 1048576) + " MB. Dauerhafter Speicher: " + (pv ? "ja" : "nein, der Browser kann bei Platzmangel aufräumen. Eine Sicherung ist daher wichtig.") }); });
  root.append(card("Speicher", mem), card("Datenschutz und Hilfe", h("button", { onclick: () => go("privacy") }, "Datenschutz-Hinweise lesen")),
    card("Alle Daten löschen", h("p", { class: "muted" }, "Entfernt alle Baustellen, Berichte, Fotos und Einstellungen von diesem Gerät. Das kann nicht rückgängig gemacht werden."), h("button", { class: "danger", onclick: async () => {
      if (!(await ask("Wirklich ALLE Daten auf diesem Gerät löschen?", "Weiter"))) return; if (!(await ask("Letzte Rückfrage: Alles löschen? Hast du eine Sicherung?", "Alles löschen"))) return;
      for (const st of ["projects", "reports", "photos", "kv"]) await DB.clear(st); Object.keys(PU).forEach(k => { URL.revokeObjectURL(PU[k]); delete PU[k]; }); pending.clear(); await loadAll(); applyTheme(); toast("Alle Daten gelöscht"); go("home"); } }, "Alle Daten löschen")),
    h("p", { class: "muted", style: "font-size:13px" }, "Version " + VERSION));
  return root;
}
function viewPrivacy() {
  const root = h("div"), li = (t, ...c) => h("section", { class: "card" }, h("h2", { style: "margin-bottom:8px" }, t), ...c);
  root.append(topbar("Datenschutz", () => go("settings")),
    li("Wo liegen meine Daten?", h("p", {}, "Nur auf diesem Gerät, im Speicher deines Browsers (IndexedDB). Es gibt keinen Server, kein Konto und keine Cloud. Der Entwickler und GitHub sehen deine Berichte nicht.")),
    li("Was verlässt das Gerät?", h("p", {}, "Ohne deine Zustimmung nichts. Die App lädt keine Schriften, Skripte oder Bilder von fremden Servern und enthält keine Statistik und kein Tracking. Das erzwingt eine Sicherheitsregel im Code. Nur wenn du „Wetter online abrufen“ einschaltest und bestätigst, geht ein gerundeter Standort an open-meteo.com. Wenn du „Diktieren“ einschaltest, verarbeitet dein Browser die Sprache, eventuell über Server des Herstellers. Beim Teilen und Sichern entscheidest du selbst, wohin die Datei geht.")),
    li("Personenbezogene Daten anderer", h("p", {}, "Namen von Kollegen, Kunden und Unterschriften sind personenbezogene Daten. Für dich privat oder im Betrieb gilt: Nur das Nötige eintragen, Sicherungen verschlüsseln und sicher ablegen, nicht mehr benötigte Berichte löschen, Fotos möglichst ohne erkennbare Personen machen. Klär den Einsatz im Betrieb mit deinem Chef, bevor du Firmendaten einträgst.")),
    li("Fotos", h("p", {}, "Fotos werden beim Speichern neu berechnet und verkleinert. Dabei fallen Standort und andere Kamera-Metadaten weg.")),
    li("Schutz auf dem Gerät", h("p", {}, "Die Daten sind nicht extra verschlüsselt. Es schützen der Gerätecode deines Handys und, falls du sie einschaltest, die App-Sperre. Sicherungsdateien kannst du mit Passwort verschlüsseln (AES-256).")),
    li("Löschen", h("p", {}, "In den Einstellungen kannst du jederzeit einzelne Berichte, Baustellen oder alle Daten löschen. Deinstallierst du die App oder löschst die Browserdaten, sind die Daten ebenfalls weg.")));
  return root;
}

/* ---------- 9. Start ---------- */
addEventListener("online", () => render()); addEventListener("offline", () => render());
addEventListener("beforeinstallprompt", e => { e.preventDefault(); S.installEvt = e; if (nav.view === "home" && !S.locked) render(); });
(async function start() {
  try {
    await DB.open(); await loadAll(); applyTheme(); if (S.settings.pin) S.locked = true;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => { });
    await render(false);
  } catch (e) { $app.replaceChildren(h("div", { class: "notice alert" }, "Der Speicher des Browsers ist nicht verfügbar (" + (e && e.message) + "). Im privaten Modus kann die App keine Daten sichern. Öffne sie in einem normalen Browserfenster.")); return; }
  if ("serviceWorker" in navigator) {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) document.body.append(h("div", { class: "toast", style: "display:flex;gap:10px;align-items:center" }, "Neue Version bereit.", h("button", { class: "small", onclick: () => location.reload() }, "Neu laden"))); });
    navigator.serviceWorker.register("sw.js").catch(() => { });
  }
})();
