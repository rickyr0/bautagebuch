"use strict";
/* ============================================================================
   Bautagebuch – läuft komplett offline. Alle Daten bleiben auf diesem Gerät
   (IndexedDB im Browser). Es gibt keinen Server, kein Konto, kein Tracking.
   Aufbau dieser Datei:
   1. Hilfsfunktionen   2. Datenbank   3. Verschlüsselung/Sperre   4. Navigation
   5. Ansichten (Start, Baustelle, Bericht, Einstellungen)   6. Fotos, Unterschrift
   7. Wetter, Diktat   8. Export, Druck, Sicherung   9. Start
   ============================================================================ */
const VERSION = "1.9.1";
const $app = document.getElementById("app");

/* ---------- 1. Hilfsfunktionen ---------- */
const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const NOHIDE = ["personal", "leistungen", "sign"]; // diese Abschnitte lassen sich nicht ausblenden
const maengelOf = r => (r.maengel || []).filter(m => m.text && m.text.trim()), openCount = r => maengelOf(r).filter(m => m.status !== "erledigt").length;
const fixPhotoIds = r => (r.maengel || []).flatMap(m => (m.fix && m.fix.fotos) || []);
const firmLabel = () => (S && S.settings && S.settings.firma) || "Firma", omName = r => { const o = (r.personal || []).find(x => x.om && x.name); return o ? o.name : ""; };
/* Leere Zeilen: Felder, die hinzugefügt, aber nie ausgefüllt wurden */
const PR_KEYS = ["kreis", "bez", "leitung", "fiArt", "fiTyp", "fiIn", "fiIdn", "lsChar", "lsIn", "rpe", "riso", "rcdMs", "rcdMa", "zs"];
const EMPTY_RULES = { personal: x => !(x.name || "").trim(), geraete: x => !(x.name || "").trim(), lieferungen: x => !(x.text || "").trim(), zaehler: x => !(x.nr || "").trim() && !(x.stand || "").toString().trim(), maengel: x => !(x.text || "").trim() };
const emptyRows = r => { const o = []; for (const k in EMPTY_RULES) (r[k] || []).forEach(x => { if (EMPTY_RULES[k](x)) o.push([k, x]); }); ((r.pruef && r.pruef.rows) || []).forEach(x => { if (PR_KEYS.every(k => !String(x[k] || "").trim())) o.push(["pruef", x]); }); return o; };
const cleanEmpty = r => { const e = emptyRows(r).map(a => a[1]); if (!e.length) return 0; for (const k in EMPTY_RULES) r[k] = (r[k] || []).filter(x => !e.includes(x)); if (r.pruef) r.pruef.rows = r.pruef.rows.filter(x => !e.includes(x)); saveR(r); return e.length; };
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
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { flush(); S.hiddenAt = Date.now(); lastAct = Date.now(); } else { autoLockCheck(); lastAct = Date.now(); } });
/* App-Sperre: sperrt nach X Minuten ohne Bedienung oder wenn die App X Minuten im Hintergrund war. Kurzes Verlassen sperrt nicht. */
let lastAct = Date.now();
["pointerdown", "touchstart", "keydown", "scroll", "input"].forEach(ev => addEventListener(ev, () => { lastAct = Date.now(); }, { passive: true, capture: true }));
setInterval(() => { if (!document.hidden && S.settings && S.settings.pin && !S.locked && Date.now() - lastAct > lockMs()) lockNow(); }, 5000);

async function loadAll() {
  S.projects = await DB.all("projects"); S.reports = (await DB.all("reports")).map(migrate);
  S.settings = Object.assign({ id: "settings", name: "", firma: "", logo: "", eigeneTaetigkeiten: [], messgeraete: ["HT Combi G3"], fiArt: ["RCCB", "RCBO", "PRCD", "MRCD"], fiTyp: ["A", "B", "B+", "F"], lsChar: ["B", "C", "D", "K"], theme: "auto", lastBackup: null, wetter: false, diktat: false, pin: null, rec: null, faceId: null, lockMin: 1, hideInstall: false },
    await DB.get("kv", "settings") || {});
}
function applyTheme() { const t = S.settings.theme; if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t); else document.documentElement.removeAttribute("data-theme"); }
const proj = pid => S.projects.find(p => p.id === pid);
const reportsOf = pid => S.reports.filter(r => r.projectId === pid).sort((a, b) => b.date.localeCompare(a.date));
const defectsOf = pid => S.reports.filter(r => !pid || r.projectId === pid).flatMap(r => (r.maengel || []).filter(m => m.text && m.text.trim()).map(m => ({ ...m, rid: r.id, pid: r.projectId, date: r.date })));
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
async function encryptBytes(u8, pw, kind) { // gleiche Verschlüsselung für ganze Dateien (ZIP)
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), iter = 250000, key = await pbkdf2Key(pw, salt, iter, ["encrypt"]);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, u8); return JSON.stringify({ enc: 1, kind, iter, salt: toB64(salt), iv: toB64(iv), data: toB64(ct) });
}
async function decryptBytes(o, pw) { const key = await pbkdf2Key(pw, fromB64(o.salt), o.iter, ["decrypt"]); return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(o.iv) }, key, fromB64(o.data))); }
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
  const salt = toB64(crypto.getRandomValues(new Uint8Array(16))); S.settings.pin = { salt, hash: await pinHash(a, salt) }; saveSettings(); await flush(); toast("App-Sperre ist an"); render(); await makeRecovery();
}
/* Wiederherstellungscode: einzige Möglichkeit, eine vergessene PIN zu umgehen (ohne Datenverlust). Gespeichert wird nur ein Hash. */
const REC_AL = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", recNorm = c => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
function newRecCode() { const b = crypto.getRandomValues(new Uint8Array(12)); let t = ""; b.forEach((x, i) => { t += REC_AL[x % 32]; if (i % 4 === 3 && i < 11) t += "-"; }); return t; }
async function makeRecovery() {
  const code = newRecCode(), salt = toB64(crypto.getRandomValues(new Uint8Array(16)));
  S.settings.rec = { salt, hash: await pinHash(recNorm(code), salt) }; saveSettings(); await flush();
  await new Promise(res => { let m; const cp = h("button", { onclick: async () => { try { await navigator.clipboard.writeText(code); toast("Code kopiert"); } catch (e) { toast("Kopieren nicht möglich. Bitte abschreiben."); } } }, "Code kopieren");
    m = modal([h("h2", { style: "margin-bottom:8px" }, "Wiederherstellungscode"), h("p", {}, "Wenn du die PIN vergisst, kommst du nur mit diesem Code wieder in die App, ohne Daten zu verlieren. Schreibe ihn auf oder speichere ihn an einem sicheren Ort, zum Beispiel in einem Passwortmanager. Er wird nur jetzt angezeigt."),
      h("p", { style: "font:700 24px/1.3 monospace;letter-spacing:.06em;text-align:center;margin:14px 0", "aria-label": "Wiederherstellungscode" }, code), h("p", { class: "muted", style: "font-size:13px" }, "Wer den Code hat, kann die App-Sperre aufheben. Gib ihn nicht weiter."),
      h("div", { class: "acts" }, cp, h("button", { class: "primary", onclick: () => { m.remove(); res(); } }, "Habe ich gesichert"))]); });
}
async function newRecoveryWithPin() {
  const a = await promptText("Neuer Wiederherstellungscode", "Aktuelle PIN", { password: true, numeric: true }); if (a == null) return;
  if (await pinHash(a, S.settings.pin.salt) !== S.settings.pin.hash) return toast("Falsche PIN"); await makeRecovery(); render();
}
/* Face ID / Touch ID über den Browser (WebAuthn). Die Prüfung macht das Betriebssystem. Es werden keine Daten gesendet. */
const bioAvail = async () => !!(window.PublicKeyCredential && PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false));
async function bioEnable() {
  const opts = (res) => ({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { id: location.hostname, name: "Bautagebuch" }, user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "bautagebuch", displayName: "Bautagebuch" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }], authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: res }, attestation: "none", timeout: 120000 } });
  let c, err;
  for (const res of ["preferred", "discouraged"]) { try { c = await navigator.credentials.create(opts(res)); break; } catch (e) { err = e; if (e && e.name === "NotAllowedError" && /gesture|activated/i.test(e.message || "")) break; } }
  if (c) { S.settings.faceId = toB64(c.rawId); saveSettings(); await flush(); toast("Face ID ist eingerichtet"); render(); return; }
  const txt = (err && err.name || "Fehler") + (err && err.message ? ": " + err.message : ""); let m;
  m = modal([h("h2", { style: "margin-bottom:8px" }, "Face ID konnte nicht eingerichtet werden"), h("p", {}, "Prüfe auf dem iPhone: Einstellungen > dein Name > iCloud > Passwörter und Schlüsselbund muss an sein, und Face ID muss für Passwörter erlaubt sein. Öffne die App danach neu und versuche es noch einmal."),
    h("p", { class: "muted", style: "font-size:13px;word-break:break-word" }, "Technische Meldung: " + txt), h("p", { class: "muted", style: "font-size:13px" }, "Wenn es weiter nicht geht, bleibt die PIN. Die Sperre deines Handys schützt zusätzlich."), h("div", { class: "acts" }, h("button", { class: "primary", onclick: () => m.remove() }, "OK"))]);
}
async function bioUnlock() { try { await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ type: "public-key", id: fromB64(S.settings.faceId), transports: ["internal"] }], userVerification: "required", timeout: 60000 } }); return true; } catch (e) { return false; } }
async function wipeAll() { for (const st of ["projects", "reports", "photos", "kv"]) await DB.clear(st); Object.keys(PU).forEach(k => { URL.revokeObjectURL(PU[k]); delete PU[k]; }); pending.clear(); await loadAll(); applyTheme(); }
function forgotPin() {
  let m; const inp = h("input", { id: "rc", autocomplete: "off", autocapitalize: "characters", placeholder: "XXXX-XXXX-XXXX", "aria-label": "Wiederherstellungscode" }), msg = h("p", { class: "muted", role: "alert" }, "");
  const useCode = async () => { if (!S.settings.rec) { msg.textContent = "Für diese Sperre wurde kein Code erstellt."; return; } if (Date.now() < pinWait) { msg.textContent = "Bitte kurz warten und erneut versuchen."; return; }
    if (await pinHash(recNorm(inp.value), S.settings.rec.salt) === S.settings.rec.hash) { S.settings.pin = null; S.settings.rec = null; S.settings.faceId = null; saveSettings(); await flush(); S.locked = false; m.remove(); toast("App-Sperre ist aus. Du kannst sie in den Einstellungen neu einrichten."); render(); }
    else { pinFails++; msg.textContent = "Der Code stimmt nicht."; if (pinFails >= 5) { pinWait = Date.now() + 30000; pinFails = 0; msg.textContent = "Zu viele Versuche. 30 Sekunden Pause."; } } };
  m = modal([h("h2", { style: "margin-bottom:8px" }, "PIN vergessen"), h("label", { for: "rc" }, "Wiederherstellungscode"), inp, msg, h("button", { class: "primary", style: "width:100%", onclick: useCode }, "Mit Code entsperren"),
    h("hr", { style: "margin:16px 0" }), h("p", { class: "muted", style: "font-size:13px" }, "Kein Code mehr? Dann bleibt nur, alle Daten auf diesem Gerät zu löschen und neu zu starten. Danach kannst du eine Sicherung einlesen."),
    h("button", { class: "danger", style: "width:100%", onclick: async () => { if (!(await ask("Alle Baustellen, Berichte und Fotos auf diesem Gerät löschen und die Sperre zurücksetzen?", "Weiter"))) return; if (!(await ask("Letzte Rückfrage: Wirklich alles löschen? Das geht nicht rückgängig, außer du hast eine Sicherung.", "Alles löschen"))) return;
      await wipeAll(); S.locked = false; m.remove(); toast("Alles gelöscht. Die App-Sperre ist aus."); go("home"); } }, "Alle Daten löschen und neu starten"),
    h("div", { class: "acts" }, h("button", { onclick: () => m.remove() }, "Abbrechen"))]);
  setTimeout(() => inp.focus(), 50);
}
async function removePin() {
  const a = await promptText("App-Sperre ausschalten", "Aktuelle PIN", { password: true, numeric: true }); if (a == null) return;
  if (await pinHash(a, S.settings.pin.salt) !== S.settings.pin.hash) return toast("Falsche PIN");
  S.settings.pin = null; S.settings.rec = null; S.settings.faceId = null; saveSettings(); await flush(); toast("App-Sperre ist aus"); render();
}
const lockMs = () => Math.max(1, Number(S.settings && S.settings.lockMin) || 1) * 60000;
function lockNow() { if (!S.settings || !S.settings.pin || S.locked) return; flush(); document.querySelectorAll(".modal,.fs").forEach(e => e.remove()); document.body.style.overflow = ""; S.locked = true; render(); }
function autoLockCheck() { if (S.settings && S.settings.pin && S.hiddenAt && Date.now() - S.hiddenAt > lockMs()) lockNow(); S.hiddenAt = null; }
let pinFails = 0, pinWait = 0;
function viewLock() {
  const inp = h("input", { id: "pin", type: "password", inputmode: "numeric", autocomplete: "off", "aria-label": "PIN" }); const msg = h("p", { class: "muted", role: "alert" }, "");
  const go = async () => {
    if (Date.now() < pinWait) { msg.textContent = "Bitte kurz warten und erneut versuchen."; return; }
    if (await pinHash(inp.value, S.settings.pin.salt) === S.settings.pin.hash) { S.locked = false; pinFails = 0; S.hiddenAt = null; lastAct = Date.now(); render(); }
    else { pinFails++; inp.value = ""; msg.textContent = "Falsche PIN."; if (pinFails >= 5) { pinWait = Date.now() + 30000; pinFails = 0; msg.textContent = "Zu viele Versuche. 30 Sekunden Pause."; } }
  };
  inp.addEventListener("keydown", e => { if (e.key === "Enter") go(); });
  const bio = async () => { if (await bioUnlock()) { S.locked = false; pinFails = 0; S.hiddenAt = null; lastAct = Date.now(); render(); } };
  const hasBio = !!S.settings.faceId; if (hasBio) setTimeout(() => { if (S.locked && !document.hidden) bio(); }, 400); else setTimeout(() => inp.focus(), 50);
  return h("div", { class: "lockscreen" }, h("h1", { style: "font:700 28px var(--f-display);text-transform:uppercase" }, "Bautagebuch"), h("p", { class: "muted" }, "Gesperrt. PIN eingeben" + (hasBio ? " oder mit Face ID entsperren." : ".")), inp, msg, h("button", { class: "primary", style: "width:100%", onclick: go }, "Entsperren"),
    hasBio ? h("button", { style: "width:100%;margin-top:8px", onclick: bio }, "Mit Face ID entsperren") : null, h("button", { style: "width:100%;margin-top:8px;border-color:transparent;background:none;text-decoration:underline", onclick: forgotPin }, "PIN vergessen?"));
}

/* ---------- 4. Navigation ---------- */
const nav = { view: "home", pid: null, rid: null, tab: "berichte", q: "", gq: "", month: todayISO().slice(0, 7) };
function go(view, pid, rid, mode) {
  const r0 = nav.view === "report" && S.reports.find(x => x.id === nav.rid);
  if (r0 && !r0.locked && nav.mode !== "maengel" && !(view === "report" && rid === nav.rid)) { const n = emptyRows(r0).length;
    if (n) { ask(n + (n === 1 ? " leere Zeile wurde hinzugefügt, aber nichts eingetragen." : " leere Zeilen wurden hinzugefügt, aber nichts eingetragen.") + " Beim Verlassen werden sie gelöscht.", "Löschen und verlassen", false).then(async ok => { if (ok) { cleanEmpty(r0); await flush(); go(view, pid, rid, mode); } }); return; } }
  if (view !== "report") nav.from = null; go2(view, pid, rid, mode);
}
function go2(view, pid, rid, mode) { nav.mode = mode || null; nav.view = view; if (pid !== undefined) nav.pid = pid; if (rid !== undefined) nav.rid = rid; render(false); window.scrollTo(0, 0); }
let renderToken = 0;
async function render(keepScroll = true) {
  const t = ++renderToken, y = window.scrollY;
  let el;
  try {
    if (S.locked) el = viewLock();
    else if (nav.view === "project") el = viewProject();
    else if (nav.view === "report") el = await viewReport();
    else if (nav.view === "settings") el = viewSettings();
    else if (nav.view === "maengel") el = viewMaengelAll();
    else if (nav.view === "privacy") el = viewPrivacy();
    else el = viewHome();
  } catch (e) { console.error(e); el = h("div", { class: "notice alert" }, "Anzeigefehler: " + e.message, h("br"), h("button", { onclick: () => go("home") }, "Zur Startseite")); }
  if (t !== renderToken) return;
  $app.replaceChildren(el); if (keepScroll) window.scrollTo(0, y);
}
function iconBtn(label, path, fn) { const b = h("button", { class: "back", "aria-label": label, title: label, onclick: fn }); b.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + "</svg>"; return b; }
function gearBtn() { const b = h("button", { class: "back", "aria-label": "Einstellungen", onclick: () => go("settings") }); b.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>'; return b; }
function backBtn(fn) { const b = h("button", { class: "back", "aria-label": "Zurück", onclick: fn }); b.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>'; return b; }
function topbar(title, back, ...extra) {
  return h("header", { class: "top" }, back ? backBtn(back) : null, h("h1", {}, title),
    navigator.onLine ? null : h("span", { class: "pill lock", title: "Kein Netz. Die App funktioniert trotzdem." }, "offline"), ...extra);
}

/* ---------- 5a. Startseite ---------- */
function viewHome() {
  const root = h("div");
  root.append(topbar("Bautagebuch", null, S.settings.pin ? h("button", { class: "small", onclick: () => lockNow() }, "Sperren") : null, gearBtn()));
  const all = openDefects();
  root.append(h("div", { class: "stats" }, h("div", { class: "stat" }, h("b", {}, String(S.projects.length)), "Baustellen"), h("div", { class: "stat" }, h("b", {}, String(S.reports.length)), "Berichte"),
    h("button", { class: "stat", style: "text-align:left;font:inherit;color:inherit;min-height:0", "aria-label": all.length + " offene Mängel anzeigen", onclick: () => go("maengel") }, h("b", { style: all.length ? "color:var(--warn)" : "" }, String(all.length)), "offene Mängel ›")));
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
function maengelChoice(p, m, from) { // Mangel angetippt: Bericht ansehen oder direkt beheben
  let md; md = modal([h("h2", { style: "margin-bottom:6px" }, "Mangel"), h("p", { style: "font-weight:700;margin:0 0 4px" }, m.text), h("p", { class: "muted", style: "font-size:13px;margin:0 0 14px" }, [p.name, "Bericht vom " + fmtDate(m.date), m.verantw && "Verantwortlich: " + m.verantw, m.frist && "Frist " + fmtDate(m.frist)].filter(Boolean).join(" · ")),
    h("button", { class: "primary", style: "width:100%;margin-bottom:8px", onclick: () => { md.remove(); const r = S.reports.find(x => x.id === m.rid); if (r) fixDialog(r, p, m.id); } }, "Mangel beheben"),
    h("button", { style: "width:100%", onclick: () => { md.remove(); nav.from = from; go("report", p.id, m.rid, "maengel"); } }, "Dazugehörigen Tagesbericht ansehen"),
    h("div", { class: "acts" }, h("button", { onclick: () => md.remove() }, "Abbrechen"))]);
}
function viewMaengelAll() { // alle offenen Mängel, nach Baustelle gruppiert, je Baustelle nach Datum
  const root = h("div"); root.append(topbar("Offene Mängel", () => go("home"), gearBtn())); const all = openDefects();
  if (!all.length) root.append(h("div", { class: "empty" }, "Keine offenen Mängel."));
  S.projects.slice().sort((a, b) => (a.name || "").localeCompare(b.name || "", "de")).forEach(p => { const l = all.filter(m => m.pid === p.id).sort((a, b) => a.date.localeCompare(b.date)); if (!l.length) return;
    root.append(h("h3", { class: "gal-h" }, p.name + " (" + l.length + ")"));
    l.forEach(m => root.append(h("button", { class: "list-item", onclick: () => maengelChoice(p, m, "maengel") }, h("span", {}, h("div", { class: "t" }, m.text),
      h("div", { class: "muted" }, [fmtDate(m.date), m.verantw && "Verantw.: " + m.verantw, m.frist && "Frist " + fmtDate(m.frist)].filter(Boolean).join(" · "))), h("span", { class: "pill open" }, "offen")))); });
  return root;
}
function viewProject() {
  const p = proj(nav.pid); if (!p) { nav.view = "home"; return viewHome(); }
  const root = h("div"); root.append(topbar(p.name, () => go("home"), iconBtn("Baustelle bearbeiten", '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>', () => editProject(p))));
  const info = [p.adresse, p.auftraggeber && "AG: " + p.auftraggeber, p.bauleiter && "BL: " + p.bauleiter].filter(Boolean).join(" · "); if (info) root.append(h("p", { class: "muted", style: "margin:8px 0 0" }, info));
  if (p.kontakte) root.append(h("p", { style: "white-space:pre-line;font-size:14px;margin:8px 0 0" }, ...linkify(p.kontakte)));
  const rs = reportsOf(p.id), td = todayISO(), todays = rs.find(r => r.date === td);
  root.append(h("div", { style: "display:flex;gap:8px;margin:12px 0;flex-wrap:wrap" },
    h("button", { class: "primary", style: "flex:1 1 200px", onclick: () => todays ? go("report", p.id, todays.id) : newReport(p, td) }, todays ? "Heutigen Bericht öffnen" : "+ Bericht für heute"),
    h("button", { style: "flex:1 1 140px", onclick: () => pickDate(p) }, "Anderes Datum")));
  const tabs = h("div", { class: "chips", role: "tablist", style: "margin:14px 0 10px" });
  [["berichte", "Berichte (" + rs.length + ")"], ["maengel", "Mängel (" + openDefects(p.id).length + ")"], ["bilder", "Bilder (" + rs.reduce((a, r) => a + (r.fotos || []).length, 0) + ")"], ["auswertung", "Auswertung"]].forEach(([k, l]) =>
    tabs.append(h("button", { role: "tab", "aria-selected": nav.tab === k ? "true" : "false", class: "small" + (nav.tab === k ? " active" : ""), onclick: () => { nav.tab = k; render(false); } }, l)));
  root.append(tabs);
  if (nav.tab === "maengel") {
    const all = defectsOf(p.id).filter(m => m.text).sort((a, b) => b.date.localeCompare(a.date)), open = all.filter(m => m.status !== "erledigt"), done = all.filter(m => m.status === "erledigt");
    if (!all.length) root.append(h("div", { class: "empty" }, "Keine Mängel erfasst."));
    const item = (m, isDone) => h("button", { class: "list-item", onclick: () => { nav.from = null; isDone ? fixDetail(m) : maengelChoice(p, m, null); } }, h("span", {}, h("div", { class: "t" }, m.text),
      h("div", { class: "muted" }, [fmtDate(m.date), m.verantw && "Verantw.: " + m.verantw, !isDone && m.frist && "Frist " + fmtDate(m.frist), isDone && m.fix && m.fix.date && "behoben am " + fmtDate(m.fix.date)].filter(Boolean).join(" · "))), h("span", { class: "pill " + (isDone ? "done" : "open") }, isDone ? "behoben" : "offen"));
    if (open.length) { root.append(h("h3", { class: "gal-h" }, "Offen (" + open.length + ")")); open.forEach(m => root.append(item(m, false))); }
    if (done.length) { root.append(h("h3", { class: "gal-h" }, "Behoben (" + done.length + ")")); done.forEach(m => root.append(item(m, true))); }
  } else if (nav.tab === "bilder") {
    const box = h("div"), withPh = rs.filter(r => (r.fotos || []).length); root.append(box);
    if (!withPh.length) box.append(h("div", { class: "empty" }, "Noch keine Fotos."));
    else loadPhotos(withPh.flatMap(r => r.fotos.map(f => f.id))).then(() => withPh.forEach(r => { box.append(h("h3", { class: "gal-h" }, fmtDate(r.date)));
      box.append(h("div", { class: "gal" }, ...r.fotos.map(f => h("button", { class: "gal-i", "aria-label": "Foto ansehen" + (f.note ? ": " + f.note : ""), onclick: () => viewPhoto(f) }, h("img", { src: PU[f.id] || "", alt: f.note || "Baustellenfoto" }))))); }));
  } else if (nav.tab === "auswertung") root.append(viewStats(p));
  else {
    const q = h("input", { type: "search", placeholder: "Suchen in Berichten …", value: nav.q, "aria-label": "Berichte durchsuchen" }); const list = h("div");
    const draw = () => { list.replaceChildren(); nav.q = q.value; const s = q.value.trim().toLowerCase(); const hit = rs.filter(r => !s || reportText(r).includes(s));
      if (!hit.length) list.append(h("div", { class: "empty" }, rs.length ? "Keine Treffer." : "Noch kein Bericht. Starte mit „Bericht für heute“."));
      hit.forEach(r => list.append(h("button", { class: "list-item", onclick: () => go("report", p.id, r.id) }, h("span", {}, h("div", { class: "t" }, fmtDate(r.date)),
        h("div", { class: "muted" }, [wLabel(r.weather), (r.personal || []).length + " Pers.", (r.fotos || []).length + " Fotos"].filter(Boolean).join(" · "))), h("span", { style: "display:flex;gap:6px;align-items:center;flex-wrap:wrap;justify-content:flex-end" }, openCount(r) ? h("span", { class: "pill open" }, "Mängel: " + openCount(r) + "/" + maengelOf(r).length + " offen") : null, r.locked ? h("span", { class: "pill lock" }, "abgeschlossen") : h("span", { class: "muted" }, "›"))))); };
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
  const r = { kind: "report", id: "r" + uid(), projectId: p.id, date, weather: { cond: "", tmin: "", tmax: "", wind: "" }, von: "07:00", bis: "16:00", personal: [], geraete: [], leistungen: [{ id: uid(), text: "" }, { id: uid(), text: "" }, { id: uid(), text: "" }], lieferungen: [], zaehler: [],
    pruef: { geraet: "", netz: "TN-S", pruefer: S.settings.name || "", rows: [] }, besonderes: "", anordnungen: "", maengel: [], fotos: [], signBL: null, signAG: null, locked: false, created: new Date().toISOString() };
  S.reports.push(r); saveR(r); flush().then(() => go("report", p.id, r.id));
}
async function deleteReport(r) { for (const id of fixPhotoIds(r)) { try { await DB.del("photos", id); } catch (e) { } if (PU[id]) { URL.revokeObjectURL(PU[id]); delete PU[id]; } } for (const f of r.fotos || []) { await DB.del("photos", f.id); if (PU[f.id]) { URL.revokeObjectURL(PU[f.id]); delete PU[f.id]; } } await DB.del("reports", r.id); pending.delete("reports:" + r.id); S.reports = S.reports.filter(x => x.id !== r.id); }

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
    const rows = [["Datum", "Name", "Obermonteur", "Stunden"]]; st.rs.slice().sort((a, b) => a.date.localeCompare(b.date)).forEach(r => (r.personal || []).forEach(x => rows.push([r.date, x.name, x.om ? "ja" : "", x.std])));
    saveFile("Stundenzettel " + nav.month + ".csv", new Blob(["﻿" + rows.map(r => r.map(csvCell).join(";")).join("\r\n")], { type: "text/csv" })); } }, "Stundenzettel als CSV")));
  return box;
}

/* ---------- 5c. Bericht ---------- */
const WEATHER = ["Sonnig", "Heiter", "Bewölkt", "Regen", "Schauer", "Gewitter", "Schnee", "Frost", "Nebel", "Sturm"];
const TAGS = ["Fortschritt", "Mangel", "Aufmaß", "Sonstiges"];
const NETZ = ["TN-S", "TN-C", "TN-C-S", "TT", "IT"], FI_ART = ["RCCB", "RCBO", "PRCD", "MRCD"], FI_TYP = ["A", "B", "B+", "F"], LS_CHAR = ["B", "C", "D", "K"];
const EINHEITEN = ["Wh", "kWh", "MWh"], LIEF_EINH = ["Stk.", "m", "Rolle", "Pack", "Set", "Paar", "Karton", "kg", "l"];
const GERAETE_DEF = ["Bohrhammer", "Akku-Schrauber", "Schlitzfräse", "Kernbohrmaschine", "Stemmhammer", "Leiter", "Rollgerüst", "Hubarbeitsbühne", "Kabeltrommel", "Baustrahler", "Messgerät", "Kabeleinziehgerät", "Pressgerät", "Staubsauger"];
const LEITUNG_DEF = ["NYM-J 3x1,5", "NYM-J 3x2,5", "NYM-J 5x1,5", "NYM-J 5x2,5", "NYM-J 5x4", "NYM-J 5x6", "NYM-J 5x10", "NYY-J 5x16", "NYY-J 5x25", "H07V-K 1,5", "H07V-K 2,5", "H07V-K 16"];
const DEFAULT_TAETIGKEITEN = ["Kabel verlegt", "Leerrohre verlegt", "Schlitze gestemmt", "Schlitze verschlossen / verputzt", "Kernbohrung / Durchbruch gesetzt", "Geräteeinbaudosen gesetzt", "Abzweigdosen gesetzt",
  "Kabeltrasse / Kabelrinne montiert", "Brandschott gesetzt", "Leitungen eingezogen", "Leitungen abgesetzt und aufgelegt", "Zählerschrank montiert", "Zählerplatz verdrahtet", "Unterverteiler montiert", "Verteiler verdrahtet", "Verteiler beschriftet",
  "Potentialausgleich installiert", "Fundamenterder / Erdung angeschlossen", "Schalter montiert", "Steckdosen montiert", "Leuchten montiert", "Außenleuchten montiert", "Bewegungsmelder installiert", "Netzwerkdosen / Datenleitung installiert",
  "Antennen- / TV-Dosen montiert", "Klingel / Türsprechanlage installiert", "Rauchmelder montiert", "Herdanschluss hergestellt", "Geräteanschluss hergestellt", "Wallbox installiert", "PV-Anlage / Wechselrichter angeschlossen", "KNX / Smart-Home programmiert",
  "Sichtprüfung durchgeführt", "Messungen nach VDE 0100-600 durchgeführt", "Messungen durchgeführt nach DIN VDE 0105-100", "Prüfprotokoll erstellt", "Fehlersuche durchgeführt", "Aufmaß genommen", "Material gerichtet", "Baustelle aufgeräumt", "Einweisung / Übergabe"];
function wLabel(w) { if (!w) return ""; return [w.cond, (w.tmin !== "" || w.tmax !== "") ? [w.tmin, w.tmax].filter(x => x !== "").join(" bis ") + " °C" : ""].filter(Boolean).join(", "); }
const leistungenList = r => (Array.isArray(r.leistungen) ? r.leistungen : []).map(x => (x.text || "").trim()).filter(Boolean);
function deviceText(x) {
  const fi = [x.fiArt, x.fiTyp && "Typ " + x.fiTyp, x.fiIn && x.fiIn + " A", x.fiIdn && x.fiIdn + " mA"].filter(Boolean).join(" "), ls = x.lsChar || x.lsIn ? (x.lsChar || "") + (x.lsIn || "") : "";
  return [fi && "FI " + fi, ls && "LS " + ls].filter(Boolean).join(" / ");
}
function migrate(r) { // ältere Berichte auf das neue Format bringen
  if (!r || r.kind !== "report") return r;
  if (typeof r.leistungen === "string") r.leistungen = r.leistungen.split("\n").map(t => t.replace(/^\s*[•\-]\s*/, "").trim()).filter(Boolean).map(t => ({ id: uid(), text: t }));
  if (!Array.isArray(r.leistungen)) r.leistungen = [];
  r.pruef = r.pruef || { geraet: "", netz: "TN-S", pruefer: "", rows: [] }; r.pruef.rows = r.pruef.rows || [];
  r.pruef.rows.forEach(x => { if (x.fuse !== undefined && x.lsChar === undefined) { const m = /^\s*([BCDK])\s*(\d+)/i.exec(x.fuse || ""); x.lsChar = m ? m[1].toUpperCase() : ""; x.lsIn = m ? m[2] : ""; delete x.fuse; } if (x.rcd !== undefined && x.rcdMs === undefined) { x.rcdMs = x.rcd; delete x.rcd; } });
  r.zaehler = r.zaehler || []; r.zaehler.forEach(z => { if (!EINHEITEN.includes(z.einheit)) z.einheit = "kWh"; if (z.typ === undefined) z.typ = ""; });
  r.personal = r.personal || []; r.geraete = r.geraete || []; r.lieferungen = r.lieferungen || []; r.maengel = r.maengel || []; r.maengel.forEach(m => { if (!m.id) m.id = uid(); }); r.fotos = r.fotos || []; return r;
}
/* Messwerte grob prüfen (Obergrenzen der Auslösebereiche). Nur ein Hinweis, ersetzt keine Prüfung nach VDE. */
function evalRow(x) {
  const issues = [], ri = num(x.riso), zs = num(x.zs), ms = num(x.rcdMs), ma = num(x.rcdMa), idn = num(x.fiIdn), ln = num(x.lsIn);
  if (ri != null && ri < 1) issues.push("Isolation unter 1 MΩ");
  if (ms != null && ms > 300) issues.push("RCD-Zeit über 300 ms");
  if (ma != null && idn != null && (ma > idn || ma < idn * 0.5)) issues.push("Auslösestrom nicht zwischen 50 und 100 % von IΔn");
  const k = { B: 5, C: 10, D: 20, K: 14 }[x.lsChar]; if (zs != null && k && ln) { const max = 230 / (k * ln); if (zs > max) issues.push("Zs über " + max.toFixed(2).replace(".", ",") + " Ω"); }
  return { any: [ri, zs, ms, ma, num(x.rpe)].some(v => v != null), issues };
}
/* Auswahl-Listen gelten pro Baustelle: es erscheint, was in Berichten dieser Baustelle schon verwendet wurde */
const projVals = (pid, get) => { const c = {}; S.reports.filter(r => r.projectId === pid).forEach(r => get(r).forEach(v => { v = String(v || "").trim(); if (v) c[v] = (c[v] || 0) + 1; })); return Object.keys(c).sort((a, b) => c[b] - c[a] || a.localeCompare(b)); };
const projNames = pid => { const firm = {}; S.reports.filter(r => r.projectId === pid).forEach(r => (r.personal || []).forEach(x => { if (x.name && x.firma) firm[x.name.trim()] = x.firma; })); return { list: projVals(pid, r => (r.personal || []).map(x => x.name)), firm }; };
const projGeraete = pid => [...new Set([...projVals(pid, r => (r.geraete || []).map(x => x.name)), ...GERAETE_DEF])];
const projLeitungen = pid => [...new Set([...projVals(pid, r => ((r.pruef || {}).rows || []).map(x => x.leitung)), ...LEITUNG_DEF])];
const taetigkeiten = () => [...new Set([...(S.settings.eigeneTaetigkeiten || []), ...DEFAULT_TAETIGKEITEN])];
function pick(title, options, cur, numeric) { // Auswahlfenster mit Suche. Neue Einträge einfach eintippen.
  return new Promise(res => { let m; const q = h("input", { type: "search", placeholder: "Suchen oder neu eingeben", autocomplete: "off", inputmode: numeric ? "decimal" : "text", "aria-label": "Suchen oder neu eingeben" }), list = h("div", { class: "picklist" });
    const close = v => { m.remove(); res(v); };
    const draw = () => { list.replaceChildren(); const t = q.value.trim(), tl = t.toLowerCase();
      if (t && !options.some(o => o.toLowerCase() === tl)) list.append(h("button", { class: "list-item new", onclick: () => close(t) }, "+ „" + t + "“ neu hinzufügen"));
      options.filter(o => !tl || o.toLowerCase().includes(tl)).forEach(o => list.append(h("button", { class: "list-item" + (o === cur ? " sel" : ""), onclick: () => close(o) }, o))); };
    q.addEventListener("input", draw); q.addEventListener("keydown", e => { if (e.key === "Enter" && q.value.trim()) close(q.value.trim()); });
    m = modal([h("h2", { style: "margin-bottom:10px" }, title), q, list, h("div", { class: "acts" }, cur ? h("button", { class: "danger", onclick: () => close("") }, "Leeren") : null, h("button", { onclick: () => close(null) }, "Abbrechen"))]); draw(); });
}
function pickInput(r, obj, key, title, opts, o = {}) { // Feld, das beim Antippen das Auswahlfenster öffnet
  const el = h("input", { readonly: "readonly", class: "pickbtn", value: obj[key] || "", placeholder: o.ph || "Antippen zum Auswählen", "aria-label": o.label || title, inputmode: "none" });
  el.addEventListener("click", async () => { el.blur(); const v = await pick(title, typeof opts === "function" ? opts() : opts, obj[key], o.numeric); if (v == null) return; obj[key] = v; el.value = v; saveR(r); if (o.onchange) o.onchange(v); });
  return el;
}
function zaehlerOk(nr) { return !nr || /^\d{8,14}$/.test(nr.replace(/[\s-]/g, "")); }

async function viewReport() {
  const r = S.reports.find(x => x.id === nav.rid), p = r && proj(r.projectId); if (!r || !p) { nav.view = "home"; return viewHome(); }
  migrate(r); await loadPhotos([...r.fotos.map(f => f.id), ...fixPhotoIds(r)]); const root = h("div");
  if (r.locked || nav.mode === "maengel") return viewDocument(r, p, root, nav.mode === "maengel");
  const EYE = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>', EYE_OFF = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><path d="M1 1l22 22"/></svg>';
  const sec = (key, title, badge, body, warn) => { r.hidden = r.hidden || {}; const canHide = !NOHIDE.includes(key), eye = h("button", { class: "eye", type: "button" }), det = h("details", { class: "sec" + (r.hidden[key] ? " off" : ""), open: S.open[key] ? true : null, ontoggle: e => { S.open[key] = e.target.open; } });
    const paint = () => { eye.innerHTML = r.hidden[key] ? EYE_OFF : EYE; eye.setAttribute("aria-label", r.hidden[key] ? "Im Bericht einblenden" : "Im abgeschlossenen Bericht ausblenden"); det.classList.toggle("off", !!r.hidden[key]); };
    eye.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); r.hidden[key] = !r.hidden[key]; saveR(r); paint(); toast(r.hidden[key] ? "„" + title + "“ wird im Bericht und PDF nicht angezeigt" : "„" + title + "“ wird wieder angezeigt"); }); paint();
    det.append(h("summary", {}, h("span", { class: "st" }, title), badge != null && badge !== "" ? h("span", { class: "badge" + (warn ? " warn" : "") }, String(badge)) : null, canHide ? eye : null), h("div", { class: "body" }, body)); return det; };
  const bind = (el, obj, key) => { el.addEventListener("input", () => { obj[key] = el.value; saveR(r); }); return el; };
  const inp = (obj, key, attrs) => bind(h("input", { ...attrs, value: obj[key] ?? "" }), obj, key);
  const sel = (obj, key, opts, label, blank) => { const s = h("select", { "aria-label": label }, blank != null ? h("option", { value: "" }, blank) : null, ...opts.map(o => h("option", { value: o }, o))); s.value = obj[key] || ""; s.addEventListener("change", () => { obj[key] = s.value; saveR(r); }); return s; };
  const del = (arr, i) => h("button", { class: "small danger", "aria-label": "Zeile entfernen", onclick: () => { arr.splice(i, 1); saveR(r); render(); } }, "✕");
  const add = (arr, tmpl, label) => h("button", { class: "small", onclick: () => { arr.push({ ...tmpl, id: uid() }); saveR(r); render(); } }, label);
  const empty = (arr, t) => arr.length ? null : h("div", { class: "empty" }, t), fld = (lab, el, cls) => h("div", { class: cls || "grow" }, h("label", {}, lab), el);
  root.append(topbar(fmtDate(r.date), () => go("project", p.id)), h("p", { class: "muted", style: "margin:8px 0 0" }, p.name));
  if (S.settings.diktat && SR) { const segs = []; root.append(h("div", { style: "margin:12px 0" }, dictate(t => segs.push(t), () => { if (segs.length) diktatReview(r, p, segs.splice(0).join(". ")); }, "Ganzen Bericht diktieren", "primary"))); }

  const wchips = h("div", { class: "chips pick", role: "radiogroup", "aria-label": "Wetter" });
  WEATHER.forEach(w => wchips.append(h("label", {}, h("input", { type: "radio", name: "wc", value: w, checked: r.weather.cond === w, onchange: () => { r.weather.cond = w; saveR(r); } }), w)));
  root.append(sec("wetter", "Wetter und Arbeitszeit", wLabel(r.weather), h("div", {}, wchips, h("div", { class: "grid", style: "margin-top:10px" },
    fld("Temp. min °C", inp(r.weather, "tmin", { type: "number", inputmode: "decimal", step: "any", "aria-label": "Temperatur min" }), ""), fld("Temp. max °C", inp(r.weather, "tmax", { type: "number", inputmode: "decimal", step: "any", "aria-label": "Temperatur max" }), ""),
    fld("Wind", inp(r.weather, "wind", { placeholder: "z. B. schwach", "aria-label": "Wind" }), ""), fld("Arbeitsbeginn", inp(r, "von", { type: "time", "aria-label": "Arbeitsbeginn" }), ""), fld("Arbeitsende", inp(r, "bis", { type: "time", "aria-label": "Arbeitsende" }), "")),
    S.settings.wetter ? h("button", { class: "small", style: "margin-top:10px", onclick: () => fetchWeather(r) }, "Wetter online abrufen") : null)));

  const pers = h("div"); r.personal.forEach((x, i) => { const nm = pickInput(r, x, "name", "Person auswählen", () => projNames(p.id).list, { ph: "Name wählen", label: "Name" });
    const om = h("button", { class: "small om" + (x.om ? " on" : ""), type: "button", "aria-pressed": x.om ? "true" : "false", "aria-label": "Obermonteur", title: "Als Obermonteur markieren", onclick: () => { const old = omName(r), was = x.om; r.personal.forEach(y => { y.om = false; }); x.om = !was; const nw = omName(r); if (!r.nameMF || r.nameMF === old) r.nameMF = nw; saveR(r); render(); } }, "OM");
    pers.append(h("div", { class: "row" }, fld("Name", nm), fld("Std.", inp(x, "std", { type: "number", inputmode: "decimal", step: "0.25", "aria-label": "Stunden" }), "sm"), om, del(r.personal, i))); });
  const sumStd = r.personal.reduce((a, x) => a + (num(x.std) || 0), 0);
  root.append(sec("personal", "Personal", r.personal.length ? r.personal.length + " · " + fmtH(sumStd) + " Std." : "", h("div", {}, pers, empty(r.personal, "Noch niemand eingetragen."),
    h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, add(r.personal, { name: "", std: "8" }, "+ Person"), h("button", { class: "small", onclick: () => copyPrev(r, p, "personal") }, "Personal vom letzten Bericht"), h("span", { class: "muted", style: "font-size:13px;align-self:center" }, "OM = Obermonteur")))));

  const ger = h("div"); r.geraete.forEach((x, i) => ger.append(h("div", { class: "row" }, fld("Gerät / Maschine", pickInput(r, x, "name", "Gerät auswählen", () => projGeraete(p.id), { ph: "Gerät wählen", label: "Gerät" })), fld("Std.", inp(x, "std", { type: "number", inputmode: "decimal", step: "0.25", "aria-label": "Stunden" }), "sm"), del(r.geraete, i))));
  root.append(sec("geraete", "Geräte und Maschinen", r.geraete.length || "", h("div", {}, ger, empty(r.geraete, "Keine Geräte eingetragen."), h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, add(r.geraete, { name: "", std: "" }, "+ Gerät"), h("button", { class: "small", onclick: () => copyPrev(r, p, "geraete") }, "Geräte vom letzten Bericht")))));

  while (r.leistungen.length < 3) r.leistungen.push({ id: uid(), text: "" });
  const lei = h("div"); r.leistungen.forEach((x, i) => { const t = pickInput(r, x, "text", "Tätigkeit auswählen", taetigkeiten, { ph: "Tätigkeit wählen", label: "Tätigkeit " + (i + 1), onchange: v => { if (v && !taetigkeiten().some(o => o.toLowerCase() === v.toLowerCase())) { (S.settings.eigeneTaetigkeiten = S.settings.eigeneTaetigkeiten || []).push(v); saveSettings(); } } });
    lei.append(h("div", { class: "row" }, h("div", { class: "grow" }, t), r.leistungen.length > 1 ? del(r.leistungen, i) : null)); });
  root.append(sec("leistungen", "Ausgeführte Leistungen", leistungenList(r).length || "", h("div", {}, lei, add(r.leistungen, { text: "" }, "+ Tätigkeit"), h("p", { class: "muted", style: "font-size:13px" }, "Neue Tätigkeiten merkt sich die App nur auf diesem Gerät."), S.settings.diktat && SR ? h("div", {}, h("p", { class: "muted", style: "font-size:13px;margin:6px 0 4px" }, "Diktat fügt eine neue Tätigkeit hinzu:"), micAdd(r)) : null)));

  const lie = h("div"); r.lieferungen.forEach((x, i) => lie.append(h("div", { class: "mrow" }, h("div", {}, h("label", {}, "Material"), inp(x, "text", { "aria-label": "Material" })),
    h("div", { class: "grid", style: "margin-top:8px" }, fld("Menge", inp(x, "menge", { type: "number", inputmode: "decimal", step: "any", "aria-label": "Menge" }), ""), fld("Einheit", sel(x, "einheit", LIEF_EINH, "Einheit", "—"), "")),
    h("div", { style: "margin-top:8px" }, h("label", {}, "Lieferschein-Nr."), inp(x, "nr", { "aria-label": "Lieferscheinnummer" })), h("div", { style: "margin-top:8px" }, del(r.lieferungen, i)))));
  root.append(sec("lieferungen", "Material", r.lieferungen.length || "", h("div", {}, lie, empty(r.lieferungen, "Kein Material eingetragen."), add(r.lieferungen, { text: "", menge: "", einheit: "Stk.", nr: "" }, "+ Material"))));

  const zae = h("div"); r.zaehler.forEach((x, i) => { const warn = h("div", { class: "warn-text" }, ""), chk = () => { warn.textContent = zaehlerOk(x.nr) ? "" : "Zählernummern haben meist 8 bis 14 Ziffern. Bitte prüfen."; };
    const nr = inp(x, "nr", { inputmode: "numeric", autocomplete: "off", "aria-label": "Zählernummer" }), ein = sel(x, "einheit", EINHEITEN, "Einheit", "—"); nr.addEventListener("input", chk); chk();
    zae.append(h("div", { class: "mrow" }, h("div", { class: "grid" }, fld("Zählernummer", nr, ""), fld("Zählertyp", inp(x, "typ", { "aria-label": "Zählertyp", placeholder: "z. B. Zweirichtung" }), "")), warn, h("div", { class: "grid", style: "margin-top:8px" }, fld("Zählerstand", inp(x, "stand", { inputmode: "decimal", "aria-label": "Zählerstand" }), ""), fld("Einheit", ein, "")), h("div", { style: "margin-top:8px" }, del(r.zaehler, i)))); });
  root.append(sec("zaehler", "Zählerstände", r.zaehler.length || "", h("div", {}, zae, empty(r.zaehler, "Keine Zählerstände."), add(r.zaehler, { typ: "", nr: "", stand: "", einheit: "kWh" }, "+ Zählerstand"))));
  return viewReport2(r, p, root, { sec, bind, inp, sel, del, add, empty, fld });
}
function viewReport2(r, p, root, u) {
  const { sec, bind, inp, sel, del, add, empty, fld } = u, pr = r.pruef;
  /* Messprotokoll */
  if (!pr.geraet && S.settings.messgeraete[0]) pr.geraet = S.settings.messgeraete[0];
  const mg = h("select", { "aria-label": "Messgerät" }, ...[...new Set([...S.settings.messgeraete, pr.geraet].filter(Boolean))].map(o => h("option", { value: o }, o)), h("option", { value: "__neu" }, "+ Neues Gerät hinzufügen …")); mg.value = pr.geraet || "";
  mg.addEventListener("change", async () => { if (mg.value === "__neu") { const n = await promptText("Neues Messgerät", "Name / Typ", { ok: "Hinzufügen" }); if (n && n.trim()) { S.settings.messgeraete.push(n.trim()); saveSettings(); pr.geraet = n.trim(); saveR(r); } render(); } else { pr.geraet = mg.value; saveR(r); } });
  const rowsBox = h("div"); let bad = 0;
  pr.rows.forEach((x, i) => {
    const bd = h("span", { class: "pill" }, ""), upd = () => { const e = evalRow(x); bd.className = "pill " + (!e.any ? "" : e.issues.length ? "open" : "done"); bd.textContent = !e.any ? "" : e.issues.length ? "prüfen: " + e.issues.join(", ") : "i. O."; };
    const m = (k, lab, a) => { const el = inp(x, k, { "aria-label": lab, inputmode: "decimal", ...a }); el.addEventListener("input", upd); return fld(lab, el, ""); }, mp = (k, lab, list) => fld(lab, pickInput(r, x, k, lab, list, { numeric: true, ph: "wählen", onchange: upd }), ""), ms = (k, lab, opts, blank) => { const el = sel(x, k, [...new Set([...opts, x[k]].filter(Boolean))], lab, blank); el.addEventListener("change", upd); return fld(lab, el, ""); };
    upd(); if (evalRow(x).issues.length) bad++;
    rowsBox.append(h("div", { class: "mrow" }, h("h4", {}, "Stromkreis " + (i + 1)), h("div", { class: "grid" }, fld("Kreis (z. B. F1)", inp(x, "kreis", { "aria-label": "Stromkreis", inputmode: "text" }), ""), fld("Leitung", pickInput(r, x, "leitung", "Leitung auswählen", () => projLeitungen(p.id), { ph: "Leitung wählen", label: "Leitung" }), "")),
      h("div", { style: "margin-top:8px" }, h("label", {}, "Bezeichnung"), inp(x, "bez", { "aria-label": "Bezeichnung", inputmode: "text", placeholder: "z. B. Steckdosen Wohnzimmer" })),
      h("div", { class: "sub" }, "FI (RCD)"), h("div", { class: "grid" }, ms("fiArt", "Art", S.settings.fiArt, "—"), ms("fiTyp", "Typ", S.settings.fiTyp, "—"), mp("fiIn", "Nennstrom A", ["16", "25", "40", "63"]), mp("fiIdn", "Fehlerstrom mA", ["10", "30", "100", "300", "500"])),
      x.fiArt === "RCBO" ? h("div", { class: "muted", style: "font-size:12px;margin-top:4px" }, "RCBO ist FI und LS in einem Gerät. Die LS-Daten bitte trotzdem eintragen.") : null,
      h("div", { class: "sub" }, "Sicherung (LS)"), h("div", { class: "grid" }, ms("lsChar", "Charakteristik", S.settings.lsChar, "—"), mp("lsIn", "Nennstrom A", ["6", "10", "13", "16", "20", "25", "32", "40", "50", "63"])),
      h("div", { class: "sub" }, "Messwerte"), h("div", { class: "grid" }, m("rpe", "R(PE) Ω"), m("riso", "R(ISO) MΩ"), m("rcdMs", "RCD ms (1× IΔn)"), m("rcdMa", "RCD mA (Auslösestrom)"), m("zs", "Z(S) Ω")),
      h("div", { style: "display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap" }, bd, del(pr.rows, i))));
  });
  root.append(sec("pruef", "Messprotokoll Elektro", pr.rows.length ? pr.rows.length + " Stromkreise" : "", h("div", {},
    h("div", { class: "grid", style: "margin-bottom:10px" }, fld("Messgerät", mg, ""), fld("Netzform", sel(pr, "netz", NETZ, "Netzform"), ""), fld("Prüfer", inp(pr, "pruefer", { "aria-label": "Prüfer" }), "")),
    h("div", { class: "grid", style: "margin-bottom:10px" }, fld("Anlage / Verteilung", inp(pr, "anlage", { "aria-label": "Anlagenname", placeholder: "z. B. UV Wohnung 3" }), ""), fld("Ort", inp(pr, "ort", { "aria-label": "Ort", placeholder: "z. B. Flur EG" }), "")),
    rowsBox, empty(pr.rows, "Keine Stromkreise."), add(pr.rows, { kreis: "", bez: "", leitung: "", fiArt: "", fiTyp: "", fiIn: "", fiIdn: "", lsChar: "", lsIn: "", rpe: "", riso: "", rcdMs: "", rcdMa: "", zs: "" }, "+ Stromkreis"),
    h("p", { class: "muted", style: "font-size:13px" }, "Die Hinweise sind nur eine grobe Orientierung: Isolation mindestens 1 MΩ, RCD-Zeit höchstens 300 ms, Auslösestrom zwischen 50 und 100 % von IΔn, Zs höchstens 230 V geteilt durch den Auslösestrom (B = 5, C = 10, D = 20, K = 14 mal Nennstrom). Sie ersetzen keine Prüfung nach VDE 0100-600."), null), bad > 0));

  const sigRow = defs => h("div", {}, ...defs.map(([k, n, lab]) => h("div", { style: "margin-top:12px" }, h("label", {}, "Name (" + lab + ")"), inp(r, n, { "aria-label": "Name " + lab, placeholder: "Name" }), h("div", { style: "height:8px" }), sigField(r, k, lab))));
  const area = (obj, key, ph) => { const t = bind(h("textarea", { placeholder: ph }), obj, key); t.value = obj[key] || ""; return h("div", {}, t, S.settings.diktat && SR ? h("div", { class: "chips", style: "margin-top:6px" }, micBtn(t, obj, key, r)) : null); };
  const anmBox = () => { if (r.anmP1 === undefined) r.anmP1 = S.settings.firma || ""; if (r.anmP2 === undefined) r.anmP2 = "";
    const cb = h("input", { type: "checkbox", id: "anm-sig", checked: r.anmSig ? true : null }); cb.addEventListener("change", () => { r.anmSig = cb.checked; saveR(r); render(); });
    const chk = h("label", { for: "anm-sig", style: "display:flex;gap:10px;align-items:center;text-transform:none;font-size:15px;letter-spacing:0;color:var(--ink);margin-top:12px" }, cb, "Unterschriften benötigt");
    if (!r.anmSig) return h("div", {}, chk);
    const p1 = inp(r, "anmP1", { "aria-label": "Firma 1", placeholder: "Firma 1" }), p2 = inp(r, "anmP2", { "aria-label": "Firma 2", placeholder: "Firma 2" }); p1.addEventListener("change", render); p2.addEventListener("change", render);
    return h("div", {}, chk, h("p", { class: "muted", style: "font-size:13px;margin:10px 0 4px" }, "Zwischen welchen Firmen findet das statt?"), h("div", { class: "grid" }, fld("Firma 1", p1, ""), fld("Firma 2", p2, "")), sigRow([["signA1", "nameA1", r.anmP1 || "Firma 1"], ["signA2", "nameA2", r.anmP2 || "Firma 2"]])); };
  root.append(sec("besonderes", "Anmerkungen", r.besonderes ? "ausgefüllt" : "", h("div", {}, area(r, "besonderes", "z. B. Stromausfall, Wasserschaden, Verzug durch Vorgewerk, Unfall, Besucher …"), anmBox())));
  root.append(sec("anordnungen", "Anordnungen und Absprachen", r.anordnungen ? "ausgefüllt" : "", h("div", {}, area(r, "anordnungen", "Wer hat was angeordnet? Änderungswünsche des Auftraggebers …"), h("p", { class: "muted", style: "font-size:13px;margin:12px 0 0" }, "Wer hat die Anordnung gegeben?"), sigRow([["signAO", "nameAO", "Anordnender"]]))));

  const mae = h("div"); r.maengel.forEach((x, i) => { const done = x.status === "erledigt";
    mae.append(h("div", { class: "mrow" }, h("div", {}, h("label", {}, "Mangel / Aufgabe"), inp(x, "text", { "aria-label": "Mangel" })), h("div", { class: "grid", style: "margin-top:8px" }, fld("Verantwortlich", inp(x, "verantw", { "aria-label": "Verantwortlich" }), ""), fld("Frist", inp(x, "frist", { type: "date", "aria-label": "Frist" }), "")),
      h("div", { style: "display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap" }, h("span", { class: "pill " + (done ? "done" : "open") }, done ? "behoben" + (x.fix && x.fix.date ? " am " + fmtDate(x.fix.date) : "") : "offen"), del(r.maengel, i)))); });
  if (!r.nameMF) { r.nameMF = omName(r); }
  root.append(sec("maengel", "Mängel und offene Punkte", r.maengel.length ? openCount(r) + " offen" : "", h("div", {}, mae, empty(r.maengel, "Keine Mängel."), add(r.maengel, { text: "", verantw: "", frist: "", status: "offen" }, "+ Mangel"), h("p", { class: "muted", style: "font-size:13px;margin:12px 0 0" }, "Bestätigung: beide Seiten haben von den Mängeln erfahren"), sigRow([["signMK", "nameMK", "Kunde"], ["signMF", "nameMF", firmLabel()]])), r.maengel.some(m => m.status !== "erledigt")));

  const ph = h("div", { class: "photos" }); r.fotos.forEach((f, i) => ph.append(h("div", { class: "photo" }, h("img", { src: PU[f.id] || "", alt: f.note || "Baustellenfoto", onclick: () => viewPhoto(f) }),
    h("div", { class: "b" }, sel(f, "tag", TAGS, "Art des Fotos"), inp(f, "note", { placeholder: "Notiz zum Foto", "aria-label": "Fotonotiz" }), h("div", { style: "display:flex;gap:6px" }, h("button", { class: "small", style: "flex:1", onclick: () => annotate(f, r) }, "Markieren"),
      h("button", { class: "small danger", "aria-label": "Foto entfernen", onclick: async () => { if (!(await ask("Foto entfernen?"))) return; await DB.del("photos", f.id); delete PU[f.id]; r.fotos.splice(i, 1); saveR(r); render(); } }, "✕"))))));
  const camIn = h("input", { type: "file", accept: "image/*", capture: "environment", style: "display:none", "aria-hidden": "true", onchange: e => addPhotos(r, [...e.target.files]) }), galIn = h("input", { type: "file", accept: "image/*", multiple: true, style: "display:none", "aria-hidden": "true", onchange: e => addPhotos(r, [...e.target.files]) });
  root.append(sec("fotos", "Fotos", r.fotos.length || "", h("div", {}, r.fotos.length ? ph : empty(r.fotos, "Noch keine Fotos."), camIn, galIn, h("div", { style: "margin-top:10px;display:flex;gap:8px;flex-wrap:wrap" }, h("button", { class: "primary", onclick: () => camIn.click() }, "+ Foto aufnehmen"), h("button", { onclick: () => galIn.click() }, "Aus Galerie wählen")),
    h("p", { class: "muted", style: "font-size:13px" }, "Fotos werden verkleinert gespeichert. Standort und andere Kamera-Daten (EXIF) fallen dabei weg."))));

  root.append(sec("sign", "Unterschriften", r.signBL ? "unterschrieben" : "", h("div", {}, sigField(r, "signBL", "Obermonteur"))));
  root.append(h("div", { class: "bar" }, h("div", { class: "in" }, h("button", { onclick: () => pdfReport(r, p) }, "PDF"),
    h("button", { class: "primary", onclick: async () => { if (!r.signBL) { S.open.sign = true; render(); return toast("Bitte zuerst als Obermonteur unterschreiben"); } if (await ask("Bericht abschließen? Danach sind keine Änderungen mehr möglich, bis du die Bearbeitung wieder aktivierst.", "Abschließen", false)) { cleanEmpty(r); r.locked = true; r.lockedAt = new Date().toISOString(); saveR(r); render(); } } }, "Abschließen"),
    h("button", { class: "danger", "aria-label": "Bericht löschen", onclick: async () => { if (await ask("Diesen Bericht mit allen Fotos endgültig löschen?")) { await deleteReport(r); go("project", p.id); } } }, "Löschen"))));
  return root;
}
function viewDocument(r, p, root, mm) { // abgeschlossener Bericht: sieht aus wie ein Dokument. mm = geöffnet aus dem Mängel-Tab
  root.append(topbar(fmtDate(r.date), () => nav.from === "maengel" ? go("maengel") : go("project", p.id), r.locked ? h("span", { class: "pill lock" }, "abgeschlossen") : null));
  const doc = h("article", { class: "doc" }); doc.innerHTML = reportHTML(r, p); doc.querySelectorAll("img[data-fid]").forEach(im => { im.style.cursor = "zoom-in"; im.addEventListener("click", () => viewPhoto({ id: im.dataset.fid })); }); root.append(doc);
  if (mm) root.append(h("div", { class: "bar" }, h("div", { class: "in" }, h("button", { class: "primary", onclick: () => fixDialog(r, p) }, "Mängel beheben" + (openCount(r) ? " (" + openCount(r) + " offen)" : "")))));
  else root.append(h("div", { class: "bar" }, h("div", { class: "in" }, h("button", { class: "primary", onclick: () => pdfReport(r, p) }, "PDF"),
    h("button", { onclick: async () => { if (await ask("Bearbeitung aktivieren? Der Bericht ist dann nicht mehr abgeschlossen. Die Unterschriften bleiben erhalten.", "Bearbeiten", false)) { r.locked = false; saveR(r); render(); } } }, "Bearbeiten aktivieren"))));
  return root;
}
/* ---------- Mängel beheben ---------- */
function fixDialog(r, p, pre) {
  const list = maengelOf(r); if (!openCount(r)) return toast("Alle Mängel dieses Berichts sind bereits behoben");
  const box = h("div"); let m, cur = null, fix = null;
  const cancelFix = async () => { if (fix) for (const id of fix.fotos) { try { await DB.del("photos", id); } catch (e) { } delete PU[id]; } fix = null; cur = null; };
  const pick = x => { cur = x; fix = { note: "", date: todayISO(), fotos: [], nameF: omName(r), nameK: "" }; drawForm(); };
  const drawList = () => { box.replaceChildren(h("h2", { style: "margin-bottom:6px" }, "Mängel beheben"), h("p", { class: "muted", style: "font-size:13px" }, "Wähle den Mangel, den du behoben hast. Behobene Mängel erscheinen im Tab „Mängel“ unter „Behoben“."));
    list.forEach(x => box.append(h("button", { class: "list-item", disabled: x.status === "erledigt" ? "disabled" : null, style: x.status === "erledigt" ? "opacity:.55" : "", onclick: () => pick(x) },
      h("span", {}, h("div", { class: "t" }, x.text), h("div", { class: "muted" }, [x.verantw && "Verantwortlich: " + x.verantw, x.frist && "Frist " + fmtDate(x.frist)].filter(Boolean).join(" · "))), h("span", { class: "pill " + (x.status === "erledigt" ? "done" : "open") }, x.status === "erledigt" ? "behoben" : "offen"))));
    box.append(h("div", { class: "acts" }, h("button", { onclick: () => m.remove() }, "Schließen"))); };
  const drawForm = () => { const note = h("textarea", { "aria-label": "Wie wurde der Mangel behoben?", placeholder: "z. B. Dose neu gesetzt und ausgerichtet" }); note.value = fix.note; note.addEventListener("input", () => { fix.note = note.value; });
    const dt = h("input", { type: "date", value: fix.date, "aria-label": "Datum" }); dt.addEventListener("input", () => { fix.date = dt.value; });
    const nf = h("input", { value: fix.nameF, "aria-label": "Name " + firmLabel(), placeholder: "Name" }); nf.addEventListener("input", () => { fix.nameF = nf.value; }); const nk = h("input", { value: fix.nameK, "aria-label": "Name Kunde", placeholder: "Name" }); nk.addEventListener("input", () => { fix.nameK = nk.value; });
    const cam = h("input", { type: "file", accept: "image/*", capture: "environment", style: "display:none", onchange: e => add([...e.target.files]) }), gal = h("input", { type: "file", accept: "image/*", multiple: true, style: "display:none", onchange: e => add([...e.target.files]) });
    const add = async files => { for (const f of files) { try { const blob = await shrink(f, 1600, 0.82), id = "f" + uid(); await DB.put("photos", { id, blob }); fix.fotos.push(id); } catch (e) { toast("Foto konnte nicht gespeichert werden"); } } await loadPhotos(fix.fotos); drawForm(); };
    const ph = h("div", { class: "gal" }, ...fix.fotos.map(id => h("button", { class: "gal-i", type: "button", "aria-label": "Foto ansehen", onclick: () => viewPhoto({ id }) }, h("img", { src: PU[id] || "", alt: "Foto der Behebung" }))));
    box.replaceChildren(h("h2", { style: "margin-bottom:6px" }, "Mangel beheben"), h("p", { style: "font-weight:700;margin:0 0 10px" }, cur.text), h("label", {}, "Wie wurde der Mangel behoben?"), note, S.settings.diktat && SR ? h("div", { style: "margin-top:6px" }, micBtn(note, fix, "note", r)) : null,
      h("div", { style: "height:10px" }), h("label", {}, "Behoben am"), dt, h("div", { style: "height:10px" }), h("label", {}, "Fotos"), fix.fotos.length ? ph : null, cam, gal, h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;margin-top:8px" }, h("button", { class: "small", onclick: () => cam.click() }, "+ Foto aufnehmen"), h("button", { class: "small", onclick: () => gal.click() }, "Aus Galerie")),
      h("div", { style: "height:12px" }), h("label", {}, "Name (" + firmLabel() + ")"), nf, h("div", { style: "height:8px" }), sigField(r, "signF", firmLabel(), fix, drawForm), h("div", { style: "height:12px" }), h("label", {}, "Name (Kunde)"), nk, h("div", { style: "height:8px" }), sigField(r, "signK", "Kunde", fix, drawForm),
      h("div", { class: "acts" }, h("button", { onclick: async () => { await cancelFix(); pre ? m.remove() : drawList(); } }, pre ? "Abbrechen" : "Zurück"), h("button", { class: "primary", onclick: async () => {
        if (!fix.note.trim()) return toast("Bitte kurz notieren, wie der Mangel behoben wurde"); if (!fix.signF || !fix.signK) return toast("Bitte beide Unterschriften einholen (" + firmLabel() + " und Kunde)");
        cur.fix = { ...fix, at: new Date().toISOString() }; cur.status = "erledigt"; const done = cur; saveR(r); await flush(); fix = null; m.remove(); render(); fixDone(r, p, done); } }, "Als behoben speichern"))); };
  m = modal([box], true); const closeOrig = m.remove.bind(m); m.remove = () => { cancelFix(); closeOrig(); };
  const first = pre && list.find(x => x.id === pre && x.status !== "erledigt"); first ? pick(first) : drawList();
}
function fixDone(r, p, mg) { // nach dem Beheben: PDFs anbieten. Das Speichern braucht auf dem iPhone einen Tipp, deshalb als Knopf.
  let m; const left = openCount(r);
  m = modal([h("h2", { style: "margin-bottom:6px" }, "Mangel behoben"), h("p", {}, left ? "Noch " + left + " Mangel" + (left === 1 ? "" : "e") + " in diesem Bericht offen." : "Alle Mängel dieses Berichts sind behoben. Der Bericht ist mängelfrei."),
    h("button", { class: "primary", style: "width:100%;margin-bottom:8px", onclick: () => pdfReport(r, p) }, "Bericht als PDF speichern"), h("button", { style: "width:100%", onclick: () => pdfFix(r, p, mg) }, "Nur die Behebung als PDF speichern"),
    h("div", { class: "acts" }, h("button", { onclick: () => m.remove() }, "Schließen"))]);
}
async function pdfFix(r, p, mg) { try { toast("PDF wird erstellt …"); await saveFile("Mängelbehebung " + fmtDate(mg.fix.date || r.date).replace(/\./g, "-") + " " + safeName(p.name) + ".pdf", await buildFixPdf(r, p, mg)); } catch (e) { console.error(e); toast("PDF fehlgeschlagen: " + e.message); } }
async function fixDetail(mg) { // behobener Mangel: Notiz, Fotos, Unterschriften
  const f = mg.fix || {}; await loadPhotos(f.fotos || []); let m;
  m = modal([h("h2", { style: "margin-bottom:6px" }, "Behobener Mangel"), h("p", { style: "font-weight:700;margin:0 0 6px" }, mg.text), h("p", { class: "muted", style: "font-size:13px;margin:0 0 10px" }, "Gemeldet im Bericht vom " + fmtDate(mg.date) + (f.date ? " · behoben am " + fmtDate(f.date) : "")),
    h("label", {}, "Behebung"), h("p", { style: "white-space:pre-line;margin:4px 0 10px" }, f.note || "–"), (f.fotos || []).length ? h("div", { class: "gal" }, ...f.fotos.map(id => h("button", { class: "gal-i", type: "button", "aria-label": "Foto ansehen", onclick: () => viewPhoto({ id }) }, h("img", { src: PU[id] || "", alt: "Foto der Behebung" })))) : null,
    h("div", { class: "grid", style: "margin-top:12px" }, ...[["signF", "nameF", firmLabel()], ["signK", "nameK", "Kunde"]].map(([k, n, lab]) => h("div", {}, h("label", {}, lab), h("div", { class: "sigprev" }, f[k] ? h("img", { src: f[k], alt: "Unterschrift " + lab }) : "–"), h("div", { class: "muted", style: "font-size:13px" }, [f[n], f[k + "At"] && fmtDT(f[k + "At"])].filter(Boolean).join(" · "))))),
    h("div", { class: "acts" }, h("button", { onclick: () => { const rr = S.reports.find(x => (x.maengel || []).some(y => y.id === mg.id)); if (rr) pdfFix(rr, proj(rr.projectId) || { name: "Baustelle" }, rr.maengel.find(y => y.id === mg.id)); } }, "Als PDF speichern"), h("button", { class: "danger", onclick: async () => { if (!(await ask("Behebung löschen? Der Mangel ist danach wieder offen und kann neu behoben werden, mit neuen Unterschriften.", "Behebung löschen"))) return;
      for (const id of f.fotos || []) { try { await DB.del("photos", id); } catch (e) { } if (PU[id]) { URL.revokeObjectURL(PU[id]); delete PU[id]; } }
      const rr = S.reports.find(x => (x.maengel || []).some(y => y.id === mg.id)), real = rr && rr.maengel.find(y => y.id === mg.id); if (real) { delete real.fix; real.status = "offen"; saveR(rr); await flush(); }
      m.remove(); render(); toast("Behebung gelöscht. Der Mangel ist wieder offen."); } }, "Behebung löschen"), h("button", { class: "primary", onclick: () => m.remove() }, "Schließen"))], true);
}
function copyPrev(r, p, what) {
  const has = x => (x[what] || []).some(e => e.name), prev = reportsOf(p.id).find(x => x.id !== r.id && x.date < r.date && has(x)) || reportsOf(p.id).find(x => x.id !== r.id && has(x));
  if (!prev) return toast("Kein früherer Bericht gefunden");
  r[what] = prev[what].map(x => ({ ...x, id: uid() })); saveR(r); render(); toast(what === "personal" ? "Personal übernommen" : "Geräte übernommen");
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
/* ---------- 7. Wetter (freiwillig) und Diktat (freiwillig) ---------- */
function wmo(c) { if (c === 0) return "Sonnig"; if (c <= 2) return "Heiter"; if (c === 3) return "Bewölkt"; if (c === 45 || c === 48) return "Nebel"; if (c >= 95) return "Gewitter"; if (c >= 80 && c <= 82) return "Schauer"; if ((c >= 71 && c <= 77) || c === 85 || c === 86) return "Schnee"; return "Regen"; }
async function fetchWeather(r) { // Daten des Deutschen Wetterdienstes (DWD), geliefert über die freie Schnittstelle api.brightsky.dev. Nur für Orte in Deutschland.
  if (!navigator.onLine) return toast("Kein Netz. Wetter bitte von Hand eintragen.");
  if (!(await ask("Dein ungefährer Standort (auf etwa 1 km gerundet) und das Datum werden jetzt an api.brightsky.dev geschickt, um DWD-Wetterdaten zu holen. Das funktioniert nur in Deutschland. Fortfahren?", "Abrufen", false))) return;
  toast("Standort wird bestimmt …");
  navigator.geolocation.getCurrentPosition(async pos => {
    try { const lat = pos.coords.latitude.toFixed(2), lon = pos.coords.longitude.toFixed(2), d2 = new Date(r.date + "T12:00:00"); d2.setDate(d2.getDate() + 1); const next = d2.getFullYear() + "-" + pad2(d2.getMonth() + 1) + "-" + pad2(d2.getDate());
      const res = await fetch("https://api.brightsky.dev/weather?lat=" + lat + "&lon=" + lon + "&date=" + r.date + "&last_date=" + next + "&tz=Europe/Berlin", { referrerPolicy: "no-referrer", credentials: "omit" });
      if (!res.ok) throw new Error("Server meldet " + res.status);
      const all = ((await res.json()).weather || []).filter(x => x.timestamp && x.timestamp.slice(0, 10) === r.date); if (!all.length) throw new Error("Keine DWD-Daten für diesen Tag und Ort");
      const cs = {}; all.forEach(x => { cs[x.source_id] = (cs[x.source_id] || 0) + 1; }); const main = Object.keys(cs).sort((a, b) => cs[b] - cs[a])[0], rows = all.filter(x => String(x.source_id) === main); // eine Messquelle, keine Mischung aus Stationen und Vorhersage
      const tv = rows.map(x => x.temperature).filter(v => v != null), day = rows.filter(x => { const hr = +x.timestamp.slice(11, 13); return hr >= 6 && hr <= 18; }), use = day.length ? day : rows;
      const wv = use.map(x => x.wind_speed).filter(v => v != null), cl = use.map(x => x.cloud_cover).filter(v => v != null), cloud = cl.length ? cl.reduce((a, b) => a + b, 0) / cl.length : null, tmax = tv.length ? Math.max(...tv) : null;
      const wet = use.filter(x => (x.precipitation || 0) >= 0.2), mm = use.reduce((a, x) => a + (x.precipitation || 0), 0), cnt = k => use.filter(x => x.condition === k).length;
      let cond = ""; if (cnt("thunderstorm") >= 1) cond = "Gewitter"; else if (wet.length >= 2 && (cnt("snow") + cnt("sleet")) >= wet.length / 2) cond = "Schnee"; else if (wet.length >= 5 && mm >= 2) cond = "Regen"; else if (wet.length >= 2 && mm >= 0.5) cond = "Schauer"; else if (cnt("fog") >= 3) cond = "Nebel";
      else if (tmax != null && tmax < 0) cond = "Frost"; else if (cloud != null) cond = cloud < 30 ? "Sonnig" : cloud < 60 ? "Heiter" : "Bewölkt";
      if (cond) r.weather.cond = cond; if (tv.length) { r.weather.tmin = String(Math.round(Math.min(...tv))); r.weather.tmax = String(Math.round(Math.max(...tv))); }
      if (wv.length) { const w = wv.reduce((a, b) => a + b, 0) / wv.length; r.weather.wind = (w < 20 ? "schwach" : w < 40 ? "mäßig" : w < 60 ? "stark" : "Sturm") + " (Ø " + Math.round(w) + " km/h)"; }
      saveR(r); render(); toast("Wetter eingetragen (Quelle: DWD)");
    } catch (e) { toast("Wetter-Abruf fehlgeschlagen: " + e.message); }
  }, err => toast("Standort nicht verfügbar: " + err.message), { timeout: 12000, maximumAge: 600000 });
}
const SR = window.SpeechRecognition || window.webkitSpeechRecognition; let rec = null;
let SRI = null; // iOS: dieselbe Aufnahme-Instanz immer wieder verwenden. Neue Instanzen liefern dort nach dem ersten Stopp oft nichts mehr.
function dictate(onText, onDone, idle = "Diktieren", cls = "small") { // läuft, bis du auf Stopp tippst
  const b = h("button", { class: cls, type: "button" }, idle); let active = false, n = 0, fails = 0, ended = true, stopTimer = null, pend = "";
  const label = () => { b.textContent = active ? "Stopp (" + n + ") " + (pend ? "… " + pend.slice(-22) : "") : idle; };
  const flushPend = () => { if (pend) { const t = pend; pend = ""; n++; onText(t); } }; // noch nicht abgeschlossenen Satz nicht verlieren
  const finish = () => { flushPend(); clearTimeout(stopTimer); active = false; ended = true; rec = null; label(); document.removeEventListener("visibilitychange", vis); if (SRI) { SRI.onresult = SRI.onerror = SRI.onend = null; } if (onDone) onDone(n); };
  const stop = () => { active = false; label(); try { SRI.stop(); } catch (e) { finish(); return; } stopTimer = setTimeout(() => { try { SRI.abort(); } catch (e) { } if (!ended) finish(); }, 1500); };
  const vis = () => { if (document.visibilityState === "hidden" && active) stop(); };
  const begin = (retry) => { const x = SRI || (SRI = new SR()); rec = x; x.lang = "de-DE"; x.continuous = true; x.interimResults = true; x.maxAlternatives = 1;
    x.onresult = e => { fails = 0; for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript.trim(); if (e.results[i].isFinal) { pend = ""; if (t) { n++; label(); onText(t); } } else { pend = t; label(); } } };
    x.onerror = ev => { if (ev.error === "no-speech" || ev.error === "aborted") return; active = false; toast("Diktat nicht möglich: " + ev.error); };
    x.onend = () => { ended = true; flushPend(); if (active && fails++ < 8) setTimeout(() => { if (active) begin(0); }, 250); else finish(); }; // iOS beendet die Aufnahme zwischendurch: neu starten
    try { ended = false; x.start(); } catch (e) { ended = true; if (!retry) { try { x.abort(); } catch (q) { } setTimeout(() => { if (active) begin(1); }, 300); } else finish(); } };
  b.addEventListener("click", () => { if (active) { stop(); return; } if (!ended) return; active = true; n = 0; fails = 0; document.addEventListener("visibilitychange", vis); label(); begin(0); });
  return b;
}
const micBtn = (t, obj, key, r) => dictate(txt => { obj[key] = (obj[key] ? obj[key].replace(/\s*$/, " ") : "") + txt; t.value = obj[key]; saveR(r); });
/* ---------- 8. Export, Druck, Sicherung ---------- */
async function saveFile(name, blob) {
  try { const file = new File([blob], name, { type: blob.type }); if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; } } catch (e) { if (e.name === "AbortError") return; }
  const a = h("a", { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
const csvCell = v => { v = String(v == null ? "" : v).replace(/\r?\n/g, " "); return /[;"]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
/* ---------- PDF-Erzeugung (eigener Mini-Schreiber, keine Fremdbibliothek) ---------- */
// Breiten der Standardschrift Helvetica (Zeichen 32 bis 126, in 1/1000 der Schriftgröße)
const HW = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const WIN = { "€": 0x80, "…": 0x85, "•": 0x95, "–": 0x96, "—": 0x97, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "„": 0x84 };
function pdfClean(s) { return String(s == null ? "" : s).replace(/Ω/g, "Ohm").replace(/Δ/g, "D").replace(/[ -​]/g, " ").replace(/[^\x00-\xFF€…•–—‘’“”„]/g, "?"); }
function pdfHex(s) { let o = ""; for (const ch of pdfClean(s)) { const c = WIN[ch] || ch.charCodeAt(0); o += (c < 16 ? "0" : "") + c.toString(16); } return "<" + o + ">"; }
class PdfDoc {
  constructor() { this.W = 595.28; this.H = 841.89; this.M = 42; this.pages = []; this.imgs = []; this.newPage(); }
  get cw() { return this.W - 2 * this.M; }
  newPage() { this.cur = { ops: [], imgs: new Set() }; this.pages.push(this.cur); this.y = this.M; }
  ensure(h) { if (this.y + h > this.H - this.M - 14) this.newPage(); }
  tw(s, size, bold) { let w = 0; for (const ch of pdfClean(s)) { const c = ch.charCodeAt(0); w += (c >= 32 && c <= 126 ? HW[c - 32] : 556); } return w * size / 1000 * (bold ? 1.06 : 1); }
  wrap(text, width, size, bold) {
    const out = [];
    for (const para of String(text == null ? "" : text).split(/\r?\n/)) {
      let line = ""; for (let word of para.split(" ")) {
        while (this.tw(word, size, bold) > width && word.length > 1) { let k = word.length - 1; while (k > 1 && this.tw(word.slice(0, k), size, bold) > width) k--; if (line) { out.push(line); line = ""; } out.push(word.slice(0, k)); word = word.slice(k); }
        const t = line ? line + " " + word : word; if (this.tw(t, size, bold) <= width || !line) line = t; else { out.push(line); line = word; }
      } out.push(line);
    } return out;
  }
  text(s, x, y, size, bold, gray) { const g = gray == null ? 0 : gray; this.cur.ops.push("BT /F" + (bold ? 2 : 1) + " " + size + " Tf " + g + " g " + x.toFixed(2) + " " + (this.H - y).toFixed(2) + " Td " + pdfHex(s) + " Tj ET"); }
  rect(x, y, w, h, fill, stroke) { const o = []; if (fill != null) o.push(fill + " g"); if (stroke != null) o.push(stroke + " G 0.5 w"); o.push(x.toFixed(2) + " " + (this.H - y - h).toFixed(2) + " " + w.toFixed(2) + " " + h.toFixed(2) + " re " + (fill != null && stroke != null ? "B" : fill != null ? "f" : "S")); this.cur.ops.push(o.join(" ")); }
  line(x1, y1, x2, y2, w, rgb) { this.cur.ops.push((rgb || "0 G") + " " + w + " w " + x1.toFixed(2) + " " + (this.H - y1).toFixed(2) + " m " + x2.toFixed(2) + " " + (this.H - y2).toFixed(2) + " l S"); }
  image(img, x, y, w, h) { if (!img.name) { img.name = "Im" + (this.imgs.length + 1); this.imgs.push(img); } this.cur.imgs.add(img); this.cur.ops.push("q " + w.toFixed(2) + " 0 0 " + h.toFixed(2) + " " + x.toFixed(2) + " " + (this.H - y - h).toFixed(2) + " cm /" + img.name + " Do Q"); }
  para(s, size, opts = {}) { const ind = opts.indent || 0, lh = size * 1.35; for (const l of this.wrap(s, this.cw - ind, size, opts.bold)) { this.ensure(lh); this.text(l, this.M + ind, this.y + size, size, opts.bold, opts.gray); this.y += lh; } this.y += opts.after == null ? 2 : opts.after; }
  section(title) { this.ensure(40); this.y += 8; this.rect(this.M, this.y, this.cw, 15, 0.92); this.text(title.toUpperCase(), this.M + 5, this.y + 10.5, 8.5, true); this.y += 21; }
  bullets(items, size = 9.5) { items = items.filter(Boolean); if (!items.length) return this.para("–", size, { gray: 0.5 }); items.forEach(t => this.para("• " + t, size, { indent: 4, after: 1 })); }
  table(fr, head, rows, size = 8.5) {
    const lh = size * 1.3, pad = 3, ws = fr.map(f => f * this.cw), draw = (cells, bold, fill) => {
      const lines = cells.map((c, i) => this.wrap(c, ws[i] - 2 * pad, size, bold)), h = Math.max(...lines.map(l => l.length)) * lh + 2 * pad; this.ensure(h);
      let x = this.M; cells.forEach((c, i) => { this.rect(x, this.y, ws[i], h, fill, 0.6); lines[i].forEach((l, k) => this.text(l, x + pad, this.y + pad + size + k * lh - 1, size, bold)); x += ws[i]; }); this.y += h;
    };
    if (head) draw(head, true, 0.9); rows.forEach(r => draw(r, false, null)); this.y += 4;
  }
  build(footer) {
    const n = this.pages.length; this.pages.forEach((pg, i) => { this.cur = pg; this.text(footer + "  ·  Seite " + (i + 1) + " von " + n, this.M, this.H - 24, 7.5, false, 0.45); });
    const enc = new TextEncoder(), chunks = [], offs = []; let off = 0;
    const push = x => { const b = typeof x === "string" ? enc.encode(x) : x; chunks.push(b); off += b.length; };
    const obj = (id, body) => { offs[id] = off; push(id + " 0 obj\n" + body + "\nendobj\n"); };
    const stream = (id, dict, bytes) => { offs[id] = off; push(id + " 0 obj\n<< " + dict + " /Length " + bytes.length + " >>\nstream\n"); push(bytes); push("\nendstream\nendobj\n"); };
    const base = 5, nimg = this.imgs.length, first = base + nimg; push("%PDF-1.4\n");
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, "<< /Type /Pages /Kids [" + this.pages.map((_, i) => (first + 2 * i) + " 0 R").join(" ") + "] /Count " + n + " >>");
    obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"); obj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    this.imgs.forEach((im, i) => stream(base + i, "/Type /XObject /Subtype /Image /Width " + im.w + " /Height " + im.h + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", im.bytes));
    this.pages.forEach((pg, i) => { const id = first + 2 * i, xo = [...pg.imgs].map(im => "/" + im.name + " " + (base + this.imgs.indexOf(im)) + " 0 R").join(" ");
      obj(id, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + this.W + " " + this.H + "] /Contents " + (id + 1) + " 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << " + xo + " >> >> >>");
      stream(id + 1, "", enc.encode(pg.ops.join("\n"))); });
    const total = first + 2 * n, xref = off; push("xref\n0 " + total + "\n0000000000 65535 f \n"); for (let i = 1; i < total; i++) push(String(offs[i]).padStart(10, "0") + " 00000 n \n");
    push("trailer\n<< /Size " + total + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF"); return new Blob(chunks, { type: "application/pdf" });
  }
}
async function jpegFromBlob(blob) { const bmp = await createImageBitmap(blob); return { bytes: new Uint8Array(await blob.arrayBuffer()), w: bmp.width, h: bmp.height }; }
async function jpegFromData(dataUrl, maxW) { // PNG oder JPEG-Adresse in ein JPEG auf weißem Grund umwandeln
  const bmp = await createImageBitmap(dataToBlob(dataUrl)), s = Math.min(1, maxW / bmp.width), c = document.createElement("canvas"); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(bmp, 0, 0, c.width, c.height);
  return jpegFromBlob(await new Promise(r => c.toBlob(r, "image/jpeg", 0.9)));
}
async function pdfLogo(d, s) { if (!s.logo) return 0; try { const im = await jpegFromData(s.logo, 400), h = 38, w = Math.min(150, h * im.w / im.h); d.image(im, d.W - d.M - w, d.M - 4, w, w * im.h / im.w); return d.M - 4 + w * im.h / im.w + 4; } catch (e) { return 0; } }
async function pdfSigs(d, o, defs) { const list = defs.filter(([k, n]) => o[k] || o[n]); for (let i = 0; i < list.length; i += 2) { d.ensure(92); const sw = (d.cw - 20) / 2, y0 = d.y;
    for (let j = 0; j < 2 && i + j < list.length; j++) { const [key, nm, lab] = list[i + j], x = d.M + j * (sw + 20);
      if (o[key]) { try { const im = await jpegFromData(o[key], 600), hh = Math.min(60, sw * im.h / im.w); d.image(im, x, y0, hh * im.w / im.h, hh); } catch (e) { } }
      d.line(x, y0 + 64, x + sw, y0 + 64, 0.7); d.text((o[nm] ? o[nm] + "  ·  " : "") + lab + (o[key + "At"] ? "  ·  " + fmtDT(o[key + "At"]) : ""), x, y0 + 75, 8, false, 0.3); }
    d.y = y0 + 88; } }
async function buildFixPdf(r, p, mg) { // eigene PDF für eine einzelne Mängelbehebung
  const d = new PdfDoc(), s = S.settings, f = mg.fix || {}; d.cur.ops.length = 0; const lb = await pdfLogo(d, s);
  d.para("Mängelbehebung", 20, { bold: true, after: 3 }); d.y = Math.max(d.y, lb); d.line(d.M, d.y, d.W - d.M, d.y, 2, "0.83 0.34 0.04 RG"); d.y += 8;
  d.para(p.name, 11, { bold: true, after: 1 }); d.para([p.adresse, p.auftraggeber && "Auftraggeber: " + p.auftraggeber, s.firma].filter(Boolean).join("  ·  "), 9, { gray: 0.3, after: 6 });
  d.section("Mangel"); d.para(mg.text || "–", 10.5, { bold: true }); d.para(["Festgestellt im Bericht vom " + fmtDate(r.date), mg.verantw && "Verantwortlich: " + mg.verantw, mg.frist && "Frist: " + fmtDate(mg.frist)].filter(Boolean).join("   ·   "), 9, { gray: 0.3 });
  d.section("Behebung"); d.para("Behoben am " + (f.date ? fmtDate(f.date) : "–"), 9, { gray: 0.3 }); d.para(f.note || "–", 9.5);
  const fotos = []; for (const id of f.fotos || []) { const x = await DB.get("photos", id); if (x) { try { fotos.push(await jpegFromBlob(x.blob)); } catch (e) { } } }
  if (fotos.length) { d.section("Fotos"); const gap = 10, w = (d.cw - gap) / 2; for (let i = 0; i < fotos.length; i += 2) { const row = fotos.slice(i, i + 2).map(im => ({ im, h: w * im.h / im.w })), hh = Math.max(...row.map(x => x.h)) + 8; d.ensure(hh); row.forEach((x, k) => d.image(x.im, d.M + k * (w + gap), d.y, w, x.h)); d.y += hh; } }
  d.section("Bestätigung"); await pdfSigs(d, f, [["signF", "nameF", firmLabel()], ["signK", "nameK", "Kunde"]]);
  d.para("Erstellt " + fmtDT(new Date().toISOString()), 8, { gray: 0.5 });
  return d.build(p.name + "  ·  Mängelbehebung " + (f.date ? fmtDate(f.date) : fmtDate(r.date)));
}
async function buildReportPdf(r, p) {
  const d = new PdfDoc(), s = S.settings, pr = r.pruef || { rows: [] }; d.cur.ops.length = 0; let logoBottom = 0;
  if (s.logo) { try { const im = await jpegFromData(s.logo, 400), h = 38, w = Math.min(150, h * im.w / im.h); d.image(im, d.W - d.M - w, d.M - 4, w, w * im.h / im.w); logoBottom = d.M - 4 + w * im.h / im.w + 4; } catch (e) { } }
  d.para("Bautagesbericht", 20, { bold: true, after: 3 }); d.y = Math.max(d.y, logoBottom); d.line(d.M, d.y, d.W - d.M, d.y, 2, "0.83 0.34 0.04 RG"); d.y += 8;
  d.para(p.name, 11, { bold: true, after: 1 }); d.para([p.adresse, p.auftraggeber && "Auftraggeber: " + p.auftraggeber, p.bauleiter && "Bauleiter: " + p.bauleiter, s.firma].filter(Boolean).join("  ·  "), 9, { gray: 0.3, after: 6 });
  const hid = k => !NOHIDE.includes(k) && (r.hidden || {})[k];
  d.table([0.2, 0.3, 0.2, 0.3], null, hid("wetter") ? [["Datum", fmtDate(r.date), "", ""]] : [["Datum", fmtDate(r.date), "Arbeitszeit", (r.von || "") + " – " + (r.bis || "")], ["Wetter", wLabel(r.weather) || "–", "Wind", r.weather.wind || "–"]], 9);
  if (!hid("personal")) { d.section("Personal"); d.bullets((r.personal || []).filter(x => x.name).map(x => x.name + (x.om ? " (Obermonteur)" : "") + (x.std ? " – " + x.std + " Std." : ""))); }
  if (!hid("geraete")) { d.section("Geräte und Maschinen"); d.bullets((r.geraete || []).filter(x => x.name).map(x => x.name + (x.std ? " – " + x.std + " Std." : ""))); }
  if (!hid("leistungen")) { d.section("Ausgeführte Leistungen"); d.bullets(leistungenList(r)); }
  if (!hid("lieferungen")) { d.section("Material"); d.bullets((r.lieferungen || []).filter(x => x.text).map(x => x.text + (x.menge ? " – " + x.menge + " " + (x.einheit || "") : "") + (x.nr ? " – Lieferschein " + x.nr : ""))); }
  const zs = (r.zaehler || []).filter(x => x.nr || x.stand); if (zs.length && !hid("zaehler")) { d.section("Zählerstände"); d.table([0.42, 0.28, 0.3], ["Zählernummer", "Zählertyp", "Stand"], zs.map(x => [x.nr, x.typ, (x.stand || "") + " " + (x.einheit || "")]), 9); }
  if (pr.rows.length && !hid("pruef")) { d.section("Messprotokoll"); d.para("Messgerät: " + (pr.geraet || "–") + "   ·   Netzform: " + (pr.netz || "–") + "   ·   Prüfer: " + (pr.pruefer || "–") + (pr.anlage || pr.ort ? "\nAnlage: " + (pr.anlage || "–") + "   ·   Ort: " + (pr.ort || "–") : ""), 9, { after: 4 });
    d.table([0.13, 0.13, 0.17, 0.12, 0.09, 0.09, 0.09, 0.08, 0.1], ["Stromkreis", "Leitung", "FI / LS", "R(PE) Ω", "R(ISO) MΩ", "RCD ms", "RCD mA", "Z(S) Ω", "Hinweis"],
      pr.rows.map(x => { const e = evalRow(x); return [[x.kreis, x.bez].filter(Boolean).join(" "), x.leitung, deviceText(x), x.rpe, x.riso, x.rcdMs, x.rcdMa, x.zs, !e.any ? "" : e.issues.length ? e.issues.join("; ") : "i. O."]; }), 7.5); }
  const drawSigs = async (defs, o) => { o = o || r; const list = defs.filter(([k, n]) => o[k] || o[n]); for (let i = 0; i < list.length; i += 2) { d.ensure(92); const sw = (d.cw - 20) / 2, y0 = d.y;
      for (let j = 0; j < 2 && i + j < list.length; j++) { const [key, nm, lab] = list[i + j], x = d.M + j * (sw + 20);
        if (o[key]) { try { const im = await jpegFromData(o[key], 600), hh = Math.min(60, sw * im.h / im.w); d.image(im, x, y0, hh * im.w / im.h, hh); } catch (e) { } }
        d.line(x, y0 + 64, x + sw, y0 + 64, 0.7); d.text((o[nm] ? o[nm] + "  ·  " : "") + lab + (o[key + "At"] ? "  ·  " + fmtDT(o[key + "At"]) : ""), x, y0 + 75, 8, false, 0.3); }
      d.y = y0 + 88; } };
  if (!hid("besonderes")) { d.section("Anmerkungen"); d.para(r.besonderes || "–", 9.5); if (r.anmSig) { d.para("Bestätigung zwischen: " + (r.anmP1 || "Firma 1") + " und " + (r.anmP2 || "Firma 2"), 9, { gray: 0.3, after: 4 }); await drawSigs([["signA1", "nameA1", r.anmP1 || "Firma 1"], ["signA2", "nameA2", r.anmP2 || "Firma 2"]]); } }
  if (!hid("anordnungen")) { d.section("Anordnungen und Absprachen"); d.para(r.anordnungen || "–", 9.5); await drawSigs([["signAO", "nameAO", "Anordnender"]]); }
  if (!hid("maengel")) { d.section("Mängel und offene Punkte"); const mm = (r.maengel || []).filter(m => m.text); if (mm.length) d.table([0.5, 0.2, 0.16, 0.14], ["Mangel", "Verantwortlich", "Frist", "Status"], mm.map(m => [m.text, m.verantw, m.frist ? fmtDate(m.frist) : "", m.status === "erledigt" ? "behoben" : "offen"]), 9); else d.para("–", 9.5, { gray: 0.5 }); await drawSigs([["signMK", "nameMK", "Kunde"], ["signMF", "nameMF", firmLabel()]]);
    for (const m of mm.filter(x => x.status === "erledigt" && x.fix)) { const f = m.fix; d.ensure(60); d.para("Behoben: " + m.text + (f.date ? " (am " + fmtDate(f.date) + ")" : ""), 9.5, { bold: true, after: 2 }); d.para(f.note || "–", 9.5);
      for (const id of f.fotos || []) { const x = await DB.get("photos", id); if (x) { try { const im = await jpegFromBlob(x.blob), hh = Math.min(110, 200 * im.h / im.w); d.ensure(hh + 10); d.image(im, d.M, d.y, hh * im.w / im.h, hh); d.y += hh + 6; } catch (e) { } } }
      await drawSigs([["signF", "nameF", firmLabel()], ["signK", "nameK", "Kunde"]], f); } }
  const fotos = []; if (!hid("fotos")) for (const f of r.fotos || []) { const x = await DB.get("photos", f.id); if (x) { try { fotos.push({ im: await jpegFromBlob(x.blob), cap: [f.tag, f.note].filter(Boolean).join(": ") }); } catch (e) { } } }
  if (fotos.length) { d.section("Fotos"); const gap = 10, w = (d.cw - gap) / 2;
    for (let i = 0; i < fotos.length; i += 2) { const row = fotos.slice(i, i + 2).map(f => ({ ...f, h: w * f.im.h / f.im.w })), hh = Math.max(...row.map(f => f.h)) + 22; d.ensure(hh);
      row.forEach((f, k) => { const x = d.M + k * (w + gap); d.image(f.im, x, d.y, w, f.h); d.wrap(f.cap, w, 8, false).slice(0, 2).forEach((l, j) => d.text(l, x, d.y + f.h + 9 + j * 10, 8, false, 0.3)); }); d.y += hh; } }
  if (!hid("sign")) { d.section("Unterschrift"); await drawSigs([["signBL", "", "Obermonteur"], ["signAG", "", "Auftraggeber"]]); if (!r.signBL && !r.signAG) { d.ensure(80); d.line(d.M, d.y + 50, d.M + 200, d.y + 50, 0.7); d.text("Obermonteur", d.M, d.y + 61, 8, false, 0.3); d.y += 70; } }
  const y0 = d.y;
  d.para("Erstellt " + fmtDT(r.created) + (r.lockedAt ? ", abgeschlossen " + fmtDT(r.lockedAt) : ""), 8, { gray: 0.5 });
  return d.build(p.name + "  ·  " + fmtDate(r.date));
}

/* ---------- ZIP und Excel (eigener Code, keine Fremdbibliothek) ---------- */
const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
/* AES-256 für ZIP (WinZip-AES, "AE-2"): wird von 7-Zip, Keka, The Unarchiver, WinRAR und libarchive geöffnet. Eigener Code, keine Fremdbibliothek. */
const AESX = (() => {
  const sb = new Uint8Array(256), te = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], rot = (x, n) => ((x << n) | (x >>> (8 - n))) & 255;
  let p = 1, q = 1; do { p = p ^ ((p << 1) & 255) ^ (p & 128 ? 27 : 0); q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 255; if (q & 128) q ^= 9; sb[p] = (q ^ rot(q, 1) ^ rot(q, 2) ^ rot(q, 3) ^ rot(q, 4) ^ 99) & 255; } while (p !== 1); sb[0] = 99;
  for (let i = 0; i < 256; i++) { const x = sb[i], x2 = (x << 1) ^ (x & 128 ? 27 : 0), w = ((x2 & 255) << 24) | (x << 16) | (x << 8) | ((x2 ^ x) & 255); te[0][i] = w >>> 0; te[1][i] = ((w >>> 8) | (w << 24)) >>> 0; te[2][i] = ((w >>> 16) | (w << 16)) >>> 0; te[3][i] = ((w >>> 24) | (w << 8)) >>> 0; }
  const expand = key => { const w = new Uint32Array(60), sub = t => ((sb[t >>> 24] << 24) | (sb[(t >>> 16) & 255] << 16) | (sb[(t >>> 8) & 255] << 8) | sb[t & 255]) >>> 0; let rc = 1;
    for (let i = 0; i < 8; i++) w[i] = ((key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3]) >>> 0;
    for (let i = 8; i < 60; i++) { let t = w[i - 1]; if (i % 8 === 0) { t = (sub(((t << 8) | (t >>> 24)) >>> 0) ^ (rc << 24)) >>> 0; rc = (rc << 1) ^ (rc & 128 ? 27 : 0); } else if (i % 8 === 4) t = sub(t); w[i] = (w[i - 8] ^ t) >>> 0; } return w; };
  // CTR wie bei WinZip: 16-Byte-Zähler, Little-Endian, beginnt bei 1. data wird an Ort und Stelle ver- bzw. entschlüsselt (gleiche Operation).
  const ctr = (key, data) => { const rk = expand(key), [t0, t1, t2, t3] = te, n = data.length; let c = 1;
    for (let o = 0; o < n; o += 16, c++) {
      let s0 = (((c & 255) << 24) | (((c >>> 8) & 255) << 16) | (((c >>> 16) & 255) << 8) | ((c >>> 24) & 255)) ^ rk[0], s1 = rk[1], s2 = rk[2], s3 = rk[3], a, b, d, e;
      for (let r = 1; r < 14; r++) { const k = 4 * r;
        a = t0[s0 >>> 24] ^ t1[(s1 >>> 16) & 255] ^ t2[(s2 >>> 8) & 255] ^ t3[s3 & 255] ^ rk[k]; b = t0[s1 >>> 24] ^ t1[(s2 >>> 16) & 255] ^ t2[(s3 >>> 8) & 255] ^ t3[s0 & 255] ^ rk[k + 1];
        d = t0[s2 >>> 24] ^ t1[(s3 >>> 16) & 255] ^ t2[(s0 >>> 8) & 255] ^ t3[s1 & 255] ^ rk[k + 2]; e = t0[s3 >>> 24] ^ t1[(s0 >>> 16) & 255] ^ t2[(s1 >>> 8) & 255] ^ t3[s2 & 255] ^ rk[k + 3]; s0 = a; s1 = b; s2 = d; s3 = e; }
      const f0 = ((sb[s0 >>> 24] << 24) | (sb[(s1 >>> 16) & 255] << 16) | (sb[(s2 >>> 8) & 255] << 8) | sb[s3 & 255]) ^ rk[56], f1 = ((sb[s1 >>> 24] << 24) | (sb[(s2 >>> 16) & 255] << 16) | (sb[(s3 >>> 8) & 255] << 8) | sb[s0 & 255]) ^ rk[57],
        f2 = ((sb[s2 >>> 24] << 24) | (sb[(s3 >>> 16) & 255] << 16) | (sb[(s0 >>> 8) & 255] << 8) | sb[s1 & 255]) ^ rk[58], f3 = ((sb[s3 >>> 24] << 24) | (sb[(s0 >>> 16) & 255] << 16) | (sb[(s1 >>> 8) & 255] << 8) | sb[s2 & 255]) ^ rk[59];
      const m = Math.min(16, n - o), ks = [f0 >>> 24, f0 >>> 16, f0 >>> 8, f0, f1 >>> 24, f1 >>> 16, f1 >>> 8, f1, f2 >>> 24, f2 >>> 16, f2 >>> 8, f2, f3 >>> 24, f3 >>> 16, f3 >>> 8, f3];
      for (let i = 0; i < m; i++) data[o + i] ^= ks[i] & 255; } return data; };
  return { ctr };
})();
async function zipKeys(pw, salt) { // PBKDF2-HMAC-SHA1, 1000 Runden (so schreibt es das ZIP-Format vor): 32 Byte AES, 32 Byte HMAC, 2 Byte Prüfwert
  const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]), bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 1000, hash: "SHA-1" }, km, 528));
  return { aes: bits.slice(0, 32), mac: bits.slice(32, 64), pv: bits.slice(64, 66) };
}
const hmac10 = async (keyBytes, data) => new Uint8Array(await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]), data)).slice(0, 10);
async function zipStore(files, password) { // ZIP ohne Kompression (Fotos und PDFs sind schon komprimiert). Mit Passwort: jede Datei AES-256-verschlüsselt.
  const enc = new TextEncoder(), chunks = [], central = [], dt = new Date(); let off = 0;
  const time = (dt.getHours() << 11) | (dt.getMinutes() << 5) | (dt.getSeconds() >> 1), date = ((dt.getFullYear() - 1980) << 9) | ((dt.getMonth() + 1) << 5) | dt.getDate();
  for (const f of files) {
    const name = enc.encode(f.name); let data = f.data, crc = crc32(f.data), method = 0, flags = 0x0800, extra = new Uint8Array(0), ver = 20;
    if (password) { const salt = crypto.getRandomValues(new Uint8Array(16)), k = await zipKeys(password, salt), ct = AESX.ctr(k.aes, f.data.slice()), mac = await hmac10(k.mac, ct);
      data = new Uint8Array(16 + 2 + ct.length + 10); data.set(salt, 0); data.set(k.pv, 16); data.set(ct, 18); data.set(mac, 18 + ct.length);
      extra = new Uint8Array([0x01, 0x99, 7, 0, 2, 0, 0x41, 0x45, 3, 0, 0]); method = 99; flags |= 1; crc = 0; ver = 51; }
    const sz = data.length, lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, ver, true); lh.setUint16(6, flags, true); lh.setUint16(8, method, true); lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true); lh.setUint32(18, sz, true); lh.setUint32(22, f.data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, extra.length, true);
    chunks.push(new Uint8Array(lh.buffer), name, extra, data);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, ver, true); ch.setUint16(6, ver, true); ch.setUint16(8, flags, true); ch.setUint16(10, method, true); ch.setUint16(12, time, true); ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, sz, true); ch.setUint32(24, f.data.length, true); ch.setUint16(28, name.length, true); ch.setUint16(30, extra.length, true); ch.setUint32(42, off, true); central.push(new Uint8Array(ch.buffer), name, extra); off += 30 + name.length + extra.length + sz;
  }
  let csz = 0; central.forEach(c => csz += c.length); const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, csz, true); end.setUint32(16, off, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}
async function zipIsEncrypted(file) { const buf = new Uint8Array(await file.slice(0, 40).arrayBuffer()); return buf.length > 8 && (buf[6] & 1) === 1; }
async function zipRead(file, password) { // liest ZIP (gespeichert, deflate, AES-verschlüsselt). Wirft "PASSWORD", wenn das Passwort fehlt oder falsch ist.
  const buf = new Uint8Array(await file.arrayBuffer()), dv = new DataView(buf.buffer), dec = new TextDecoder(), out = {}; let e = buf.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--; if (e < 0) throw new Error("Das ist keine ZIP-Datei");
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true);
  for (let i = 0; i < n; i++) {
    let method = dv.getUint16(p + 10, true); const flags = dv.getUint16(p + 8, true), csz = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nl)), start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true); let data = buf.subarray(start, start + csz);
    if (flags & 1) { if (method !== 99) throw new Error("Dieses Passwort-Verfahren wird nicht unterstützt (nur AES-256)"); if (!password) throw new Error("PASSWORD");
      let ex = p + 46 + nl, actual = -1; for (const exEnd = ex + xl; ex + 4 <= exEnd;) { const id = dv.getUint16(ex, true), sz = dv.getUint16(ex + 2, true); if (id === 0x9901) { if (dv.getUint8(ex + 8) !== 3) throw new Error("Nur AES-256 wird unterstützt"); actual = dv.getUint16(ex + 9, true); } ex += 4 + sz; } if (actual < 0) throw new Error("Beschädigte ZIP-Datei");
      const salt = data.subarray(0, 16), k = await zipKeys(password, salt); if (k.pv[0] !== data[16] || k.pv[1] !== data[17]) throw new Error("PASSWORD");
      const ct = data.slice(18, data.length - 10), mac = await hmac10(k.mac, ct); for (let t = 0; t < 10; t++) if (mac[t] !== data[data.length - 10 + t]) throw new Error("PASSWORD");
      data = AESX.ctr(k.aes, ct); method = actual; }
    if (method === 8) { const ds = new DecompressionStream("deflate-raw"), w = ds.writable.getWriter(); w.write(data); w.close(); data = new Uint8Array(await new Response(ds.readable).arrayBuffer()); } else if (method !== 0) throw new Error("ZIP-Verfahren wird nicht unterstützt");
    out[name] = data; p += 46 + nl + xl + cl;
  } return out;
}
const xmlEsc = s => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function colName(i) { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
async function makeXlsx(sheets) { // sheets: [{name, rows:[[Zelle,...]]}], erste Zeile = Überschrift. Zahlen bleiben Zahlen.
  const enc = new TextEncoder(), files = [], add = (n, t) => files.push({ name: n, data: enc.encode(t) }), X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', NS = "http://schemas.openxmlformats.org/";
  add("[Content_Types].xml", X + '<Types xmlns="' + NS + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' + sheets.map((_, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("") + "</Types>");
  add("_rels/.rels", X + '<Relationships xmlns="' + NS + 'package/2006/relationships"><Relationship Id="rId1" Type="' + NS + 'officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  add("xl/workbook.xml", X + '<workbook xmlns="' + NS + 'spreadsheetml/2006/main" xmlns:r="' + NS + 'officeDocument/2006/relationships"><sheets>' + sheets.map((s, i) => '<sheet name="' + xmlEsc(s.name.replace(/[\\\/?*\[\]:]/g, "").slice(0, 31)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join("") + "</sheets></workbook>");
  add("xl/_rels/workbook.xml.rels", X + '<Relationships xmlns="' + NS + 'package/2006/relationships">' + sheets.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + NS + 'officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join("") + '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + NS + 'officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  add("xl/styles.xml", X + '<styleSheet xmlns="' + NS + 'spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>');
  sheets.forEach((sh, si) => {
    const widths = []; sh.rows.forEach(r => r.forEach((v, i) => { widths[i] = Math.min(60, Math.max(widths[i] || 8, String(v == null ? "" : v).length + 2)); }));
    const rows = sh.rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) => { const ref = colName(ci) + (ri + 1), st = ri === 0 ? ' s="1"' : ""; if (v === "" || v == null) return ""; return typeof v === "number" && isFinite(v) ? '<c r="' + ref + '"' + st + "><v>" + v + "</v></c>" : '<c r="' + ref + '"' + st + ' t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(v) + "</t></is></c>"; }).join("") + "</row>").join("");
    add("xl/worksheets/sheet" + (si + 1) + ".xml", X + '<worksheet xmlns="' + NS + 'spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>' + widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join("") + "</cols><sheetData>" + rows + "</sheetData></worksheet>");
  });
  return await zipStore(files);
}

/* ---------- Sicherung: verschlüsselt (Passwort) oder lesbares ZIP ---------- */
const safeName = s => String(s || "").replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, "").trim().slice(0, 60) || "Baustelle";
function dataJson() { return { v: 2, exported: new Date().toISOString(), projects: S.projects, reports: S.reports, settings: S.settings }; }
function excelSheets() {
  const pn = id => (proj(id) || {}).name || "", rs = S.reports.slice().sort((a, b) => pn(a.projectId).localeCompare(pn(b.projectId)) || a.date.localeCompare(b.date));
  const hrs = r => (r.personal || []).reduce((a, x) => a + (num(x.std) || 0), 0), over = [["Baustelle", "Datum", "Wetter", "Beginn", "Ende", "Personenstunden", "Leistungen", "Anmerkungen", "Anordnungen", "Mängel offen", "Fotos", "Abgeschlossen"]];
  const pers = [["Baustelle", "Datum", "Name", "Obermonteur", "Stunden"]], mess = [["Baustelle", "Datum", "Anlage", "Ort", "Kreis", "Bezeichnung", "Leitung", "FI Art", "FI Typ", "FI Nennstrom A", "FI Fehlerstrom mA", "LS Charakteristik", "LS Nennstrom A", "R(PE) Ω", "R(ISO) MΩ", "RCD ms", "RCD mA", "Z(S) Ω", "Hinweis"]];
  const mang = [["Baustelle", "Datum", "Mangel", "Verantwortlich", "Frist", "Status", "Behoben am", "Behebung"]], zae = [["Baustelle", "Datum", "Zählertyp", "Zählernummer", "Stand", "Einheit"]];
  rs.forEach(r => { const P = pn(r.projectId);
    over.push([P, r.date, wLabel(r.weather), r.von, r.bis, hrs(r), leistungenList(r).join("; "), r.besonderes, r.anordnungen, (r.maengel || []).filter(m => m.status !== "erledigt").length, (r.fotos || []).length, r.locked ? "ja" : "nein"]);
    (r.personal || []).forEach(x => pers.push([P, r.date, x.name, x.om ? "ja" : "", num(x.std) == null ? x.std : num(x.std)]));
    ((r.pruef || {}).rows || []).forEach(x => { const e = evalRow(x), n = k => num(x[k]) == null ? x[k] : num(x[k]); mess.push([P, r.date, (r.pruef || {}).anlage, (r.pruef || {}).ort, x.kreis, x.bez, x.leitung, x.fiArt, x.fiTyp, n("fiIn"), n("fiIdn"), x.lsChar, n("lsIn"), n("rpe"), n("riso"), n("rcdMs"), n("rcdMa"), n("zs"), e.issues.join("; ")]); });
    (r.maengel || []).forEach(m => mang.push([P, r.date, m.text, m.verantw, m.frist, m.status, m.fix ? m.fix.date : "", m.fix ? m.fix.note : ""])); (r.zaehler || []).forEach(z => zae.push([P, r.date, z.typ, z.nr, num(z.stand) == null ? z.stand : num(z.stand), z.einheit]));
  });
  return [{ name: "Berichte", rows: over }, { name: "Personal", rows: pers }, { name: "Messwerte", rows: mess }, { name: "Mängel", rows: mang }, { name: "Zählerstände", rows: zae }];
}
const exportBackup = () => backupZip();
async function backupDone() { S.settings.lastBackup = new Date().toISOString(); saveSettings(); await flush(); render(); }
async function buildBackupZip(password) { // alles in einer ZIP: Wiederherstellungsdaten, Excel, Bilder / Berichte / Mängelbehebungen je Baustelle und Datum
  await flush(); const enc = new TextEncoder(), files = [], used = new Set(); let i = 0;
  const uniq = n => { let k = n, c = 2; while (used.has(k)) k = n.replace(/(\.\w+)$/, "_" + c++ + "$1"); used.add(k); return k; };
  const rs = S.reports.slice().sort((a, b) => a.date.localeCompare(b.date)), blobBytes = async b => new Uint8Array(await b.arrayBuffer());
  files.push({ name: "bautagebuch-daten.json", data: enc.encode(JSON.stringify(dataJson())) });
  files.push({ name: "Auswertung.xlsx", data: await blobBytes(await makeXlsx(excelSheets())) });
  for (const r of rs) { i++; toast("Bericht " + i + " von " + rs.length + " …"); const p = proj(r.projectId) || { name: "Baustelle" }, dir = safeName(p.name);
    files.push({ name: uniq("Berichte/" + dir + "/" + r.date + ".pdf"), data: await blobBytes(await buildReportPdf(r, p)) });
    for (const m of maengelOf(r).filter(x => x.status === "erledigt" && x.fix)) files.push({ name: uniq("Mängelbehebungen/" + dir + "/" + (m.fix.date || r.date) + "_" + safeName(m.text).slice(0, 40) + ".pdf"), data: await blobBytes(await buildFixPdf(r, p, m)) });
    for (const id of fixPhotoIds(r)) { const x = await DB.get("photos", id); if (x) files.push({ name: "Bilder/" + dir + "/" + r.date + "/Mangel_" + id + ".jpg", data: await blobBytes(x.blob) }); }
    let n = 0; for (const f of r.fotos || []) { const x = await DB.get("photos", f.id); if (x) files.push({ name: "Bilder/" + dir + "/" + r.date + "/" + pad2(++n) + "_" + f.id + ".jpg", data: await blobBytes(x.blob) }); } }
  files.push({ name: "Lies-mich.txt", data: enc.encode("Bautagebuch-Sicherung vom " + fmtDT(new Date().toISOString()) + "\r\n\r\nbautagebuch-daten.json   Daten zum Wiederherstellen in der Bautagebuch-App (Einstellungen, Sicherung einlesen). Bitte nicht ändern.\r\nAuswertung.xlsx   Übersicht, Personal, Messwerte, Mängel, Zählerstände (Excel)\r\nBerichte/   Alle Berichte als PDF, je Baustelle, nach Datum\r\nMängelbehebungen/   Behobene Mängel als PDF, je Baustelle, nach Datum\r\nBilder/   Alle Fotos, je Baustelle und Datum\r\n\r\nDiese ZIP-Datei ist mit AES-256 verschlüsselt. Öffnen mit 7-Zip, Keka, The Unarchiver oder WinRAR.\r\n") });
  toast("Sicherung wird verschlüsselt …"); return await zipStore(files, password);
}
async function backupZip() { // einzige Sicherungsart: eine ZIP, mit Passwort (AES-256)
  const a = await promptText("Passwort für die Sicherung", "Passwort (mindestens 10 Zeichen)", { password: true, ok: "Weiter", hint: "Ohne dieses Passwort lässt sich die Sicherung nicht öffnen und nicht wiederherstellen. Es kann nicht zurückgesetzt werden. Nimm am besten einen langen Satz." }); if (a == null) return;
  if (a.length < 10) return toast("Das Passwort braucht mindestens 10 Zeichen");
  const b = await promptText("Passwort wiederholen", "Passwort", { password: true, ok: "Sichern" }); if (b == null) return; if (a !== b) return toast("Die beiden Passwörter sind verschieden");
  try { const zip = await buildBackupZip(a); await saveFile("Bautagebuch-Sicherung-" + todayISO() + ".zip", zip); await backupDone(); } catch (e) { console.error(e); toast("Sicherung fehlgeschlagen: " + e.message); }
}
async function importBackup(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer()); let o, photos = [], zipSrc = null;
    let zpw = null;
    if (head[0] === 0x50 && head[1] === 0x4b) { zipSrc = file; if (await zipIsEncrypted(file)) { zpw = await promptText("Sicherung entschlüsseln", "Passwort", { password: true, ok: "Öffnen" }); if (zpw == null) return; } } // ZIP
    else { const t = JSON.parse(await file.text()); if (t.enc && t.kind === "zip") { const pw = await promptText("Sicherung entschlüsseln", "Passwort", { password: true, ok: "Öffnen" }); if (pw == null) return; try { zipSrc = new Blob([await decryptBytes(t, pw)]); } catch (e) { return toast("Falsches Passwort oder beschädigte Datei"); } } }
    if (zipSrc) {
      let z; try { z = await zipRead(zipSrc, zpw); } catch (e) { return toast(e.message === "PASSWORD" ? "Falsches Passwort oder beschädigte Datei" : "Einlesen fehlgeschlagen: " + e.message); } const j = z["bautagebuch-daten.json"] || z["Sicherung/bautagebuch-daten.json"]; if (!j) return toast("In dieser ZIP-Datei fehlen die Wiederherstellungsdaten");
      o = JSON.parse(new TextDecoder().decode(j)); for (const [n, d] of Object.entries(z)) { const m = /^(?:Fotos|Bilder)\/.*_(f[a-z0-9]+)\.jpg$/.exec(n); if (m) photos.push({ id: m[1], blob: new Blob([d], { type: "image/jpeg" }) }); }
    } else {
      o = JSON.parse(await file.text());
      if (o.enc) { const pw = await promptText("Sicherung entschlüsseln", "Passwort", { password: true, ok: "Öffnen" }); if (pw == null) return; try { o = JSON.parse(await decryptText(o, pw)); } catch (e) { return toast("Falsches Passwort oder beschädigte Datei"); } }
      photos = (o.photos || []).map(f => ({ id: f.id, blob: dataToBlob(f.data) }));
    }
    if (!o.reports || !o.projects) return toast("Das ist keine Bautagebuch-Sicherung");
    if (!(await ask("Sicherung einlesen? Es sind " + o.projects.length + " Baustellen und " + o.reports.length + " Berichte enthalten. Einträge mit gleicher Kennung werden überschrieben, alles andere bleibt.", "Einlesen", false))) return;
    for (const p of o.projects) await DB.put("projects", p); for (const r of o.reports) await DB.put("reports", migrate(r)); for (const f of photos) await DB.put("photos", f);
    if (o.settings) { const keep = { pin: S.settings.pin, lastBackup: S.settings.lastBackup }; await DB.put("kv", { ...o.settings, ...keep, id: "settings" }); }
    Object.keys(PU).forEach(k => { URL.revokeObjectURL(PU[k]); delete PU[k]; }); await loadAll(); applyTheme(); toast("Sicherung eingelesen"); render();
  } catch (e) { toast("Einlesen fehlgeschlagen: " + e.message); }
}

/* ---------- 6b. Unterschrift (Vollbild), Foto-Ansicht mit Zoom, Diktat ---------- */
function sigField(r, key, label, obj, done) { // kleines Feld zeigt nur die Vorschau. Unterschreiben geht nur im Vollbild.
  const o = obj || r, again = done || render;
  const prev = h("div", { class: "sigprev", role: "button", tabindex: "0", "aria-label": "Unterschreiben: " + label, onclick: () => sigFull(r, key, label, o, again) }, o[key] ? h("img", { src: o[key], alt: "Unterschrift " + label }) : "Antippen zum Unterschreiben");
  return h("div", {}, h("label", {}, label), prev, o[key] ? h("button", { class: "small", style: "margin-top:6px", onclick: async () => { if (await ask("Unterschrift löschen?")) { o[key] = null; o[key + "At"] = null; saveR(r); again(); } } }, "Löschen") : null,
    o[key + "At"] ? h("div", { class: "muted", style: "font-size:13px;margin-top:4px" }, "Unterschrieben " + fmtDT(o[key + "At"])) : null);
}
function sigFull(r, key, label, obj, done) {
  const o = obj || r, cv = h("canvas", { "aria-label": "Unterschriftsfeld " + label }), wrap = h("div", { class: "cvwrap" }, cv); let dirty = false, strokes = [], cur = null, ctx;
  const size = () => { const b = wrap.getBoundingClientRect(), dpr = 2; cv.width = Math.max(200, Math.round((b.width - 20) * dpr)); cv.height = Math.max(100, Math.round((b.height - 20) * dpr)); paint(); };
  const paint = () => { ctx = cv.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height); ctx.lineWidth = 5; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#111";
    strokes.forEach(s => { ctx.beginPath(); s.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); if (s.length === 1) ctx.lineTo(s[0][0] + .1, s[0][1]); ctx.stroke(); }); };
  const pos = e => { const b = cv.getBoundingClientRect(); return [(e.clientX - b.left) * cv.width / b.width, (e.clientY - b.top) * cv.height / b.height]; };
  cv.addEventListener("pointerdown", e => { e.preventDefault(); cv.setPointerCapture(e.pointerId); cur = [pos(e)]; strokes.push(cur); dirty = true; paint(); });
  cv.addEventListener("pointermove", e => { if (!cur) return; cur.push(pos(e)); paint(); });
  const end = () => { cur = null; }; cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
  const close = () => { removeEventListener("resize", size); ov.remove(); document.body.style.overflow = document.querySelector(".modal") ? "" : ""; };
  const ov = h("div", { class: "fs", style: "z-index:60", role: "dialog", "aria-modal": "true", "aria-label": "Unterschrift " + label }, h("div", { style: "padding:10px 12px 0;font-weight:700" }, "Unterschrift: " + label), wrap,
    h("div", { class: "acts" }, h("button", { onclick: close }, "Abbrechen"), h("button", { onclick: () => { strokes = []; dirty = false; paint(); } }, "Neu"),
      h("button", { class: "primary", onclick: () => { if (!dirty || !strokes.length) return toast("Bitte erst unterschreiben"); o[key] = cv.toDataURL("image/png"); o[key + "At"] = new Date().toISOString(); saveR(r); close(); (done || render)(); } }, "Bestätigen")));
  document.body.append(ov); document.body.style.overflow = "hidden"; addEventListener("resize", size); size();
}
async function viewPhoto(f) { // einziger Ort, an dem gezoomt werden darf. Das Bild kann nie aus dem Sichtfeld geschoben werden.
  let sc = 1, tx = 0, ty = 0, lastTap = 0, d0 = 0, s0 = 1, last = null; const pts = new Map(), img = h("img", { src: PU[f.id], alt: f.note || "Foto", draggable: "false" }), stage = h("div", { class: "stage" }, img);
  const geo = () => { const sw = stage.clientWidth, sh = stage.clientHeight, iw = img.clientWidth, ih = img.clientHeight; return { sw, sh, iw, ih, l0: (sw - iw) / 2, t0: (sh - ih) / 2 }; };
  const apply = () => { const g = geo(); if (sc <= 1) { sc = 1; tx = 0; ty = 0; } else { const w = g.iw * sc, hh = g.ih * sc;
      tx = w > g.sw ? Math.min(-g.l0, Math.max(g.sw - w - g.l0, tx)) : (g.sw - w) / 2 - g.l0; ty = hh > g.sh ? Math.min(-g.t0, Math.max(g.sh - hh - g.t0, ty)) : (g.sh - hh) / 2 - g.t0; }
    img.style.transform = "translate3d(" + tx + "px," + ty + "px,0) scale(" + sc + ")"; };
  const zoomTo = (ns, cx, cy) => { const g = geo(), b = stage.getBoundingClientRect(), px = cx - b.left - g.l0, py = cy - b.top - g.t0; ns = Math.min(8, Math.max(1, ns)); tx = px - (px - tx) * ns / sc; ty = py - (py - ty) * ns / sc; sc = ns; apply(); };
  stage.addEventListener("pointerdown", e => { stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); last = [e.clientX, e.clientY];
    if (pts.size === 2) { const [a, b] = [...pts.values()]; d0 = Math.hypot(a[0] - b[0], a[1] - b[1]); s0 = sc; }
    else if (pts.size === 1) { const t = Date.now(); if (t - lastTap < 300) zoomTo(sc > 1 ? 1 : 2.5, e.clientX, e.clientY); lastTap = t; } });
  stage.addEventListener("pointermove", e => { if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) { const [a, b] = [...pts.values()]; zoomTo(s0 * Math.hypot(a[0] - b[0], a[1] - b[1]) / (d0 || 1), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); }
    else if (sc > 1 && last) { tx += e.clientX - last[0]; ty += e.clientY - last[1]; apply(); } last = [e.clientX, e.clientY]; });
  const up = e => { pts.delete(e.pointerId); last = null; if (pts.size === 1) last = [...pts.values()][0]; }; stage.addEventListener("pointerup", up); stage.addEventListener("pointercancel", up);
  const close = () => { ov.remove(); document.body.style.overflow = ""; };
  const ov = h("div", { class: "fs photo", role: "dialog", "aria-modal": "true", "aria-label": "Foto" }, stage, f.note ? h("p", { style: "color:#fff;padding:0 12px;margin:6px 0" }, f.note) : null, h("div", { class: "acts" }, h("button", { class: "primary", onclick: close }, "Schließen")));
  document.body.append(ov); document.body.style.overflow = "hidden";
}
function micAdd(r) { // Diktat: jeder erkannte Satz wird eine neue Tätigkeit. Eingetragen wird beim Stopp.
  const got = []; return dictate(v => got.push(v), () => { if (!got.length) return; got.splice(0).forEach(v => { const e = r.leistungen.find(x => !x.text); if (e) e.text = v; else r.leistungen.push({ id: uid(), text: v }); }); saveR(r); render(); });
}
/* ---------- Diktat für den ganzen Bericht: komplett offline, einfache Regeln, du prüfst das Ergebnis vor dem Übernehmen ---------- */
const NUMW = { null: 0, eins: 1, eine: 1, ein: 1, zwei: 2, drei: 3, vier: 4, "fünf": 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, "zwölf": 12 };
const numWords = t => t.replace(/\b(null|eins|eine|ein|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf)(einhalb)?(?=\s+(?:stunden?|std\.?|uhr|grad|meter|stück|stk\.?|rollen?|mal)(?![a-zäöüß]))/gi, (m, w, hb) => String(NUMW[w.toLowerCase()] + (hb ? 0.5 : 0)));
const wordsOf = t => t.toLowerCase().replace(/c/g, "k").replace(/[^a-zäöüß0-9 ]/g, " ").split(/\s+/).filter(w => w.length >= 3 || /\d/.test(w)); // c wird wie k behandelt (Combi/Kombi)
const wmatch = (a, b) => a.includes(b.slice(0, 5)) || b.includes(a.slice(0, 5));
function bestMatch(text, list) { // nur ersetzen, wenn es genau einen klaren Treffer gibt
  const a = wordsOf(text); if (!a.length) return null; let best = 0, hit = [];
  list.forEach(o => { const b = wordsOf(o); if (!b.length) return; const sc = a.filter(w => b.some(v => wmatch(w, v))).length / Math.max(a.length, b.length) * (b.filter(v => a.some(w => wmatch(w, v))).length / b.length); if (sc > best + 1e-9) { best = sc; hit = [o]; } else if (Math.abs(sc - best) < 1e-9) hit.push(o); });
  return best >= 0.8 && hit.length === 1 ? hit[0] : null;
}
const cap = t => t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
const CATS = { personal: "Personal", taet: "Tätigkeit", geraet: "Gerät", messgeraet: "Messgerät", material: "Material", anmerkung: "Anmerkung", anordnung: "Anordnung", mangel: "Mangel" };
const splitNames = t => t.split(/\s*(?:,|\bund\b|\/|&)\s*/i).map(x => x.trim()).filter(Boolean);
function parseDiktat(raw, r, p) {
  const out = [], names = projNames(p.id).list, geraete = projGeraete(p.id), hh = (a, b) => pad2(+a) + ":" + (b || "00"), tw = taetigkeiten().flatMap(wordsOf), push = e => out.push({ on: true, ...e });
  let t = numWords(String(raw).replace(/[ \t]+/g, " ").trim());
  let m = /von\s+(\d{1,2})(?:[:.](\d{2}))?\s*(?:uhr)?\s+bis\s+(\d{1,2})(?:[:.](\d{2}))?\s*(?:uhr)?/i.exec(t);
  if (m) { push({ cat: "zeit", von: hh(m[1], m[2]), bis: hh(m[3], m[4]), text: hh(m[1], m[2]) + " bis " + hh(m[3], m[4]) + " Uhr" }); t = t.replace(m[0], " "); }
  const STOP = /^(heute|hat|haben|je|jeweils|waren|und|personal|mitarbeiter|monteur|monteure|wir|ich|insgesamt|stunden|std|dann|auch|noch|der|die|das|mit|von|bis|uhr|wetter)$/i;
  const segs = t.split(/[.!?;\n]+|\s+(?:punkt|nächster eintrag|nächster punkt|neuer eintrag)(?=\s|[.,!?]|$)|\s+(?:und dann|und danach|danach|außerdem|dann)\s+/i).map(x => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  const hoursOf = sg => [...sg.matchAll(/(\d+(?:[,.]\d+)?)\s*(?:std\b\.?|stunden)/gi)].map(x => x[1].replace(",", "."));
  const addPersons = (list, hrs) => { list.forEach((n, i) => push({ cat: "personal", text: n, std: hrs[hrs.length === list.length ? i : 0] || "8" })); };
  const addTaet = sg => { let c = sg.replace(/^(?:heute\s+)?(?:haben wir|wir haben|ich habe|habe ich|haben)\s+/i, "").replace(/\bheute\b/gi, "").replace(/\s+/g, " ").trim(); if (c.length < 3) return;
    let parts = c.split(/\s*(?:,|\bund\b)\s*/).filter(Boolean); if (parts.length < 2 || !parts.every(x => x.split(" ").length >= 2)) parts = [c]; parts.forEach(x => push({ cat: "taet", text: bestMatch(x, taetigkeiten()) || cap(x) })); };
  const addMaterial = sg => { const EH = { meter: "m", m: "m", "stück": "Stk.", stk: "Stk.", rolle: "Rolle", rollen: "Rolle", packung: "Pack", pack: "Pack", set: "Set", paar: "Paar", karton: "Karton", kg: "kg", liter: "l", l: "l" };
    const c = /(\d+(?:[,.]\d+)?)\s*(meter|m|stück|stk|rollen|rolle|packung|pack|set|paar|karton|kg|liter|l)\b\.?\s+(.+)/i.exec(sg), clean = x => cap(x.replace(/^(?:heute\s+)?(?:wurde[n]?\s+)?(?:material[:,]?\s*)/i, "").replace(/\b(?:wurde[n]?\s+)?geliefert\b/gi, "").replace(/\s+/g, " ").trim());
    push(c ? { cat: "material", text: clean(c[3]), menge: c[1].replace(",", "."), einheit: EH[c[2].toLowerCase()] || "Stk." } : { cat: "material", text: clean(sg), menge: "", einheit: "Stk." }); };
  const findDev = (sg, list) => list.filter(o => { const b = wordsOf(o), a = wordsOf(sg); return b.length && b.every(v => a.some(w => wmatch(w, v))); });
  segs.forEach(sg => { const sl = sg.toLowerCase(); let q;
    // 1) Ausdrücklich genannte Kategorie am Satzanfang, z. B. „Tätigkeit: Messen und prüfen“
    if ((q = /^(tätigkeit(?:en)?|leistung(?:en)?|personal|mitarbeiter|monteure?|messgeräte?|messgerät|geräte?|material|anmerkung(?:en)?|bemerkung(?:en)?|anordnung(?:en)?|absprache(?:n)?|mängel|mangel)\s*[:,]?\s+(.+)$/i.exec(sg))) {
      const k = q[1].toLowerCase(), rest = q[2].trim();
      if (/^(tätigkeit|leistung)/.test(k)) return addTaet(rest);
      if (/^(personal|mitarbeiter|monteur)/.test(k)) return addPersons(splitNames(rest.replace(/\d+(?:[,.]\d+)?\s*(?:std\b\.?|stunden)/gi, "").replace(/\b(?:je|jeweils|hat|haben)\b/gi, "")), hoursOf(rest));
      if (/^messger/.test(k)) { const f = findDev(rest, S.settings.messgeraete); return push({ cat: "messgeraet", text: f[0] || cap(rest) }); }
      if (/^gerät/.test(k)) { const f = findDev(rest, geraete); return f.length ? f.forEach(o => push({ cat: "geraet", text: o })) : push({ cat: "geraet", text: cap(rest) }); }
      if (/^material/.test(k)) return addMaterial(rest);
      if (/^(anmerk|bemerk)/.test(k)) return push({ cat: "anmerkung", text: cap(rest) });
      if (/^(anordn|absprach)/.test(k)) return push({ cat: "anordnung", text: cap(rest) });
      return push({ cat: "mangel", text: cap(rest) }); }
    // 2) Wetter
    if (/wetter/.test(sl)) { const wl = { sonnig: "Sonnig", heiter: "Heiter", "bewölkt": "Bewölkt", regen: "Regen", schauer: "Schauer", gewitter: "Gewitter", schnee: "Schnee", frost: "Frost", nebel: "Nebel", sturm: "Sturm" }, k = Object.keys(wl).find(w => sl.includes(w)), g = /(-?\d+(?:[,.]\d+)?)\s*grad/.exec(sl);
      if (k || g) return push({ cat: "wetter", cond: k ? wl[k] : "", tmax: g ? g[1].replace(",", ".") : "", text: [k && wl[k], g && g[1] + " °C"].filter(Boolean).join(", ") }); }
    // 3) Personal: Stunden im Satz, bekannte Namen oder nur Namen
    const hrs = hoursOf(sg), known = names.filter(n => sl.includes(n.toLowerCase()));
    if (hrs.length || (/personal|mitarbeiter|monteur|kollege|waren da|vor ort/.test(sl) && known.length)) {
      const c0 = hrs.length ? sg.search(/\d+(?:[,.]\d+)?\s*(?:std\b|stunden)/i) : sg.length, caps = (sg.slice(0, c0).match(/[A-ZÄÖÜ][\wäöüß-]+/g) || []).filter(w => !STOP.test(w)), nm = [...new Set([...known, ...caps])];
      if (nm.length) return addPersons(nm, hrs); }
    const nl = splitNames(sg); if (nl.length >= 1 && nl.every(n => /^[A-ZÄÖÜ][a-zäöüß-]+$/.test(n)) && (nl.length >= 2 || known.length) && !nl.some(n => tw.some(w => wmatch(wordsOf(n)[0] || "", w)))) return addPersons(nl, []);
    // 4) Übrige Stichwörter
    if (/anordnung|angeordnet|absprache|vereinbart|abgesprochen|änderungswunsch/.test(sl)) return push({ cat: "anordnung", text: cap(sg) });
    if (/mangel|mängel|defekt|beschädigt|nachbessern|nachbesserung/.test(sl)) return push({ cat: "mangel", text: cap(sg) });
    if (/stromausfall|wasserschaden|verzug|unfall|behinderung|verzögerung|verspätet|nicht zugänglich|gesperrt/.test(sl)) return push({ cat: "anmerkung", text: cap(sg) });
    if (/geliefert|lieferung|lieferschein|^material/.test(sl)) return addMaterial(sg);
    const md = findDev(sg, S.settings.messgeraete); if (md.length) return push({ cat: "messgeraet", text: md[0] });
    if (/verwendet|eingesetzt|benutzt|genutzt|gebraucht|gerät|maschine/.test(sl)) { const gf = findDev(sg, geraete); if (gf.length) return gf.forEach(o => push({ cat: "geraet", text: o })); }
    addTaet(sg); });
  return out;
}
function applyDiktat(r, p, list) {
  let n = 0; const fm = projNames(p.id).firm;
  list.filter(e => e.on).forEach(e => { n++;
    if (e.cat === "personal") { if (e.text.trim() && !r.personal.some(x => (x.name || "").trim().toLowerCase() === e.text.trim().toLowerCase())) { r.personal.push({ id: uid(), name: e.text.trim(), std: e.std || "8" }); S.open.personal = true; } }
    else if (e.cat === "taet") { const f = r.leistungen.find(x => !x.text); if (f) f.text = e.text; else r.leistungen.push({ id: uid(), text: e.text }); S.open.leistungen = true; }
    else if (e.cat === "geraet") { if (!r.geraete.some(x => x.name === e.text)) r.geraete.push({ id: uid(), name: e.text, std: "" }); S.open.geraete = true; }
    else if (e.cat === "material") { r.lieferungen.push({ id: uid(), text: e.text, menge: e.menge || "", einheit: e.einheit || "Stk.", nr: "" }); S.open.lieferungen = true; }
    else if (e.cat === "anmerkung") { r.besonderes = (r.besonderes ? r.besonderes + "\n" : "") + e.text; S.open.besonderes = true; }
    else if (e.cat === "anordnung") { r.anordnungen = (r.anordnungen ? r.anordnungen + "\n" : "") + e.text; S.open.anordnungen = true; }
    else if (e.cat === "mangel") { r.maengel.push({ id: uid(), text: e.text, verantw: "", frist: "", status: "offen" }); S.open.maengel = true; }
    else if (e.cat === "messgeraet") { if (e.text.trim()) { r.pruef.geraet = e.text.trim(); if (!S.settings.messgeraete.includes(r.pruef.geraet)) { S.settings.messgeraete.push(r.pruef.geraet); saveSettings(); } S.open.pruef = true; } }
    else if (e.cat === "wetter") { if (e.cond) r.weather.cond = e.cond; if (e.tmax) r.weather.tmax = e.tmax; }
    else if (e.cat === "zeit") { r.von = e.von; r.bis = e.bis; } });
  saveR(r); return n;
}
function diktatReview(r, p, raw) {
  const ta = h("textarea", { rows: 5, "aria-label": "Erkannter Text" }), box = h("div"); ta.value = raw; let list = [], m;
  const setCat = (e, cat) => { const i = list.indexOf(e); e.cat = cat; if (cat === "personal") { const nm = splitNames(e.text); if (nm.length) { e.text = nm[0]; e.std = e.std || "8"; list.splice(i + 1, 0, ...nm.slice(1).map(n => ({ on: e.on, cat: "personal", text: n, std: "8" }))); } } draw(); };
  const draw = () => { box.replaceChildren(); if (!list.length) box.append(h("div", { class: "empty" }, "Nichts erkannt. Du kannst den Text oben ändern und neu auswerten."));
    list.forEach(e => { const cb = h("input", { type: "checkbox", checked: e.on ? true : null, "aria-label": "Übernehmen" }); cb.addEventListener("change", () => { e.on = cb.checked; });
      const fixed = e.cat === "wetter" || e.cat === "zeit";
      const sel = fixed ? h("span", { class: "pill", style: "min-width:92px;text-align:center" }, e.cat === "wetter" ? "Wetter" : "Arbeitszeit") : h("select", { "aria-label": "Zuordnen zu", style: "width:128px;flex:0 0 128px;padding:6px" }, ...Object.entries(CATS).map(([k, v]) => h("option", { value: k }, v)));
      if (!fixed) { sel.value = e.cat; sel.addEventListener("change", () => setCat(e, sel.value)); }
      const inp = fixed ? h("div", { style: "flex:1" }, e.text) : h("input", { value: e.text, "aria-label": CATS[e.cat], style: "flex:1;min-width:0" }); if (!fixed) inp.addEventListener("input", () => { e.text = inp.value; });
      const std = e.cat === "personal" ? h("input", { value: e.std || "8", inputmode: "decimal", "aria-label": "Stunden", style: "width:56px;flex:0 0 56px" }) : null; if (std) std.addEventListener("input", () => { e.std = std.value; });
      const mg = e.cat === "material" && e.menge ? h("span", { class: "muted", style: "font-size:13px;white-space:nowrap" }, e.menge + " " + e.einheit) : null;
      box.append(h("div", { style: "display:flex;gap:6px;align-items:center;margin:8px 0;flex-wrap:wrap" }, h("div", { style: "display:flex;gap:8px;align-items:center" }, cb, sel), h("div", { style: "display:flex;gap:6px;align-items:center;flex:1 1 180px;min-width:0" }, inp, std, mg))); }); };
  const run = () => { list = parseDiktat(ta.value, r, p); draw(); }; run();
  m = modal([h("h2", { style: "margin-bottom:6px" }, "Das habe ich verstanden"), h("p", { class: "muted", style: "font-size:13px" }, "Wähle bei jedem Eintrag, wohin er gehört. Erst „Übernehmen“ schreibt ihn in den Bericht. Tipp: Beginne einen Satz mit „Personal“, „Tätigkeit“, „Material“ oder „Anmerkung“, dann ordnet die App ihn sicher zu."), h("label", {}, "Erkannter Text (ein Satz pro Zeile möglich)"), ta,
    h("button", { class: "small", style: "margin:8px 0", onclick: run }, "Text neu auswerten (setzt die Zuordnung zurück)"), box,
    h("div", { class: "acts" }, h("button", { onclick: () => m.remove() }, "Abbrechen"), h("button", { class: "primary", onclick: () => { const n = applyDiktat(r, p, list); m.remove(); render(); toast(n + " Einträge übernommen"); } }, "Übernehmen"))], true);
}
/* ---------- 8b. Dokument-Ansicht und PDF ---------- */
function reportHTML(r, p) { // Dokumentansicht. Fotos und Unterschriften bleiben auf dem Gerät (blob:/data:)
  const li = a => { a = a.filter(x => x.name || x.text); return a.length ? "<ul>" + a.map(x => "<li>" + esc(x.name || x.text) + (x.om ? " (Obermonteur)" : "") + (x.std ? " – " + esc(x.std) + " Std." : "") + (x.menge ? " – " + esc(x.menge) + " " + esc(x.einheit || "") : "") + (x.nr ? " – LS " + esc(x.nr) : "") + "</li>").join("") + "</ul>" : "<p class=m>–</p>"; };
  const txt = s => s ? "<p>" + esc(s).replace(/\n/g, "<br>") + "</p>" : "<p class=m>–</p>";
  const tbl = (head, rows) => rows.length ? "<table" + (head.length > 5 ? ' class="wide"' : "") + "><tr>" + head.map(x => "<th>" + esc(x) + "</th>").join("") + "</tr>" + rows.map(c => "<tr>" + c.map(x => "<td>" + esc(x) + "</td>").join("") + "</tr>").join("") + "</table>" : "<p class=m>–</p>";
  const s = S.settings, pr = r.pruef || { rows: [] }, le = leistungenList(r), hid = k => !NOHIDE.includes(k) && (r.hidden || {})[k];
  const sigs = (defs, o) => { o = o || r; const l = defs.filter(([k, n]) => o[k] || o[n]); return l.length ? '<div class="sg">' + l.map(([k, n, lab]) => "<div>" + (o[k] ? '<img src="' + o[k] + '" alt="">' : "<br><br>") + "<br>" + esc((o[n] ? o[n] + " · " : "") + lab) + (o[k + "At"] ? "<br><small>" + esc(fmtDT(o[k + "At"])) + "</small>" : "") + "</div>").join("") + "</div>" : ""; };
  const sec = (k, title, body) => hid(k) ? "" : "<h2>" + title + "</h2>" + body;
  return (s.logo ? '<img class="logo" src="' + s.logo + '" alt="">' : "") + "<h1>Bautagesbericht</h1><p><b>" + esc(p.name) + "</b><br>" + esc([p.adresse, p.auftraggeber && "Auftraggeber: " + p.auftraggeber, p.bauleiter && "Bauleiter: " + p.bauleiter, s.firma].filter(Boolean).join(" · ")) + "</p>" +
    (hid("wetter") ? "<table><tr><th>Datum</th><td>" + esc(fmtDate(r.date)) + "</td></tr></table>" : "<table><tr><th>Datum</th><td>" + esc(fmtDate(r.date)) + "</td><th>Arbeitszeit</th><td>" + esc(r.von) + " – " + esc(r.bis) + "</td></tr><tr><th>Wetter</th><td>" + esc(wLabel(r.weather) || "–") + "</td><th>Wind</th><td>" + esc(r.weather.wind || "–") + "</td></tr></table>") +
    sec("personal", "Personal", li(r.personal)) + sec("geraete", "Geräte und Maschinen", li(r.geraete)) + sec("leistungen", "Ausgeführte Leistungen", le.length ? "<ul>" + le.map(x => "<li>" + esc(x) + "</li>").join("") + "</ul>" : "<p class=m>–</p>") + sec("lieferungen", "Material", li(r.lieferungen)) +
    ((r.zaehler || []).some(x => x.nr || x.stand) ? sec("zaehler", "Zählerstände", tbl(["Zähler-Nr.", "Zählertyp", "Stand"], r.zaehler.filter(x => x.nr || x.stand).map(x => [x.nr, x.typ, (x.stand || "") + (x.einheit ? " " + x.einheit : "")]))) : "") +
    (pr.rows.length ? sec("pruef", "Messprotokoll", "<p>Messgerät: " + esc(pr.geraet || "–") + " · Netzform: " + esc(pr.netz || "–") + " · Prüfer: " + esc(pr.pruefer || "–") + (pr.anlage || pr.ort ? "<br>Anlage: " + esc(pr.anlage || "–") + " · Ort: " + esc(pr.ort || "–") : "") + "</p>" + tbl(["Kreis", "Schutz", "R(PE) Ω", "R(ISO) MΩ", "RCD ms", "RCD mA", "Z(S) Ω", "Hinweis"], pr.rows.map(x => { const e = evalRow(x); return [[x.kreis, x.bez, x.leitung].filter(Boolean).join(" · "), deviceText(x), x.rpe, x.riso, x.rcdMs, x.rcdMa, x.zs, !e.any ? "" : e.issues.length ? e.issues.join(", ") : "i. O."]; }))) : "") +
    sec("besonderes", "Anmerkungen", txt(r.besonderes) + (r.anmSig ? "<p class=m>Bestätigung zwischen: " + esc(r.anmP1 || "Firma 1") + " und " + esc(r.anmP2 || "Firma 2") + "</p>" + sigs([["signA1", "nameA1", r.anmP1 || "Firma 1"], ["signA2", "nameA2", r.anmP2 || "Firma 2"]]) : "")) + sec("anordnungen", "Anordnungen und Absprachen", txt(r.anordnungen) + sigs([["signAO", "nameAO", "Anordnender"]])) +
    sec("maengel", "Mängel und offene Punkte", tbl(["Mangel", "Verantwortlich", "Frist", "Status"], (r.maengel || []).filter(m => m.text).map(m => [m.text, m.verantw, m.frist ? fmtDate(m.frist) : "", m.status === "erledigt" ? "behoben" : "offen"])) + sigs([["signMK", "nameMK", "Kunde"], ["signMF", "nameMF", firmLabel()]]) + (r.maengel || []).filter(m => m.text && m.status === "erledigt" && m.fix).map(m => { const f = m.fix; return "<h3>Behoben: " + esc(m.text) + (f.date ? " (" + esc(fmtDate(f.date)) + ")" : "") + "</h3>" + txt(f.note) + ((f.fotos || []).length ? '<div class="ph">' + f.fotos.map(id => PU[id] ? '<figure><img data-fid="' + id + '" src="' + PU[id] + '" alt=""></figure>' : "").join("") + "</div>" : "") + sigs([["signF", "nameF", firmLabel()], ["signK", "nameK", "Kunde"]], f); }).join("")) +
    sec("fotos", "Fotos", (r.fotos || []).length ? '<div class="ph">' + r.fotos.map(f => PU[f.id] ? '<figure><img data-fid="' + f.id + '" src="' + PU[f.id] + '" alt=""><figcaption>' + esc([f.tag, f.note].filter(Boolean).join(": ")) + "</figcaption></figure>" : "").join("") + "</div>" : "<p class=m>–</p>") +
    sec("sign", "Unterschrift", sigs([["signBL", "", "Obermonteur"], ["signAG", "", "Auftraggeber"]]) || '<div class="sg"><div><br><br><br>Obermonteur</div></div>') +
    '<p class="m"><small>Erstellt ' + esc(fmtDT(r.created)) + (r.lockedAt ? ", abgeschlossen " + esc(fmtDT(r.lockedAt)) : "") + ".</small></p>";
}
async function pdfReport(r, p) { // echte PDF-Datei. Auf dem iPhone öffnet sich das Teilen-Menü (Drucken, Sichern, Senden)
  try { await flush(); toast("PDF wird erstellt …"); const blob = await buildReportPdf(r, p); await saveFile("Bautagebuch " + r.date + " " + safeName(p.name) + ".pdf", blob); } catch (e) { console.error(e); toast("PDF fehlgeschlagen: " + e.message); }
}
function exportCSV(p) {
  const rows = [["Datum", "Wetter", "Arbeitsbeginn", "Arbeitsende", "Personal (Std.)", "Personenstunden", "Geräte", "Leistungen", "Material", "Zählerstände", "Anmerkungen", "Anordnungen", "Mängel offen", "Mängel gesamt", "Fotos", "Abgeschlossen"]];
  reportsOf(p.id).slice().reverse().forEach(r => rows.push([r.date, wLabel(r.weather), r.von, r.bis, (r.personal || []).map(x => x.name + " " + (x.std || "")).join(", "), (r.personal || []).reduce((a, x) => a + (num(x.std) || 0), 0), (r.geraete || []).map(x => x.name).join(", "), leistungenList(r).join("; "),
    (r.lieferungen || []).map(x => x.text + (x.nr ? " LS " + x.nr : "")).join(", "), (r.zaehler || []).map(x => x.nr + (x.typ ? " (" + x.typ + ")" : "") + ": " + x.stand + " " + (x.einheit || "")).join(", "), r.besonderes, r.anordnungen, (r.maengel || []).filter(m => m.status !== "erledigt").length, (r.maengel || []).length, (r.fotos || []).length, r.locked ? "ja" : "nein"]));
  saveFile("Bautagebuch " + safeName(p.name) + ".csv", new Blob(["﻿" + rows.map(r => r.map(csvCell).join(";")).join("\r\n")], { type: "text/csv" }));
}
/* ---------- Zoom sperren (außer in der Foto-Ansicht) und Update-Hinweis ---------- */
["gesturestart", "gesturechange", "gestureend"].forEach(t => document.addEventListener(t, e => e.preventDefault())); // iOS: Zwei-Finger-Zoom
document.addEventListener("touchmove", e => { if (e.touches.length > 1 && !e.target.closest(".fs.photo")) e.preventDefault(); }, { passive: false });
let _lt = 0; document.addEventListener("touchend", e => { const n = Date.now(); if (n - _lt < 350 && !e.target.closest(".fs.photo") && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) e.preventDefault(); _lt = n; }, { passive: false });
let _sx = null, _sy = 0, _st = null; // Wischen nach rechts = zurück
document.addEventListener("touchstart", e => { if (e.touches.length !== 1) { _sx = null; return; } _sx = e.touches[0].clientX; _sy = e.touches[0].clientY; _st = e.target; }, { passive: true });
document.addEventListener("touchend", e => { if (_sx == null) return; const t = e.changedTouches[0], dx = t.clientX - _sx, dy = t.clientY - _sy; _sx = null;
  if (dx > 90 && Math.abs(dy) < 60 && dx > 2 * Math.abs(dy) && !document.querySelector(".fs,.modal") && !(_st && _st.closest && _st.closest("input,textarea,select,canvas,.chips"))) { const b = document.querySelector("header.top .back"); if (b) b.click(); } }, { passive: true });
async function checkUpdate() { // genau eine Abfrage beim Start. Es werden keine Daten gesendet, nur version.json von dieser App geladen
  try { const res = await fetch("version.json?t=" + Date.now(), { cache: "no-store" }); if (!res.ok) return; const j = await res.json(); const vn = s => String(s).split(".").map(Number);
    const a = vn(j.version), b = vn(VERSION); if (a.some((x, i) => x > b[i]) && (a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2]))))) {
      document.body.append(h("div", { class: "toast", style: "display:flex;gap:10px;align-items:center;flex-wrap:wrap", role: "status" }, "Neue Version " + j.version + " verfügbar.", h("button", { class: "small", onclick: async () => { try { for (const k of await caches.keys()) await caches.delete(k); const rg = await navigator.serviceWorker.getRegistration(); if (rg) await rg.unregister(); } catch (e) { } location.reload(); } }, "Jetzt aktualisieren"))); } } catch (e) { }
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
  const listCard = (title, info, key, ph) => { const ta = h("textarea", { "aria-label": title, placeholder: ph }); ta.value = (s[key] || []).join("\n"); ta.addEventListener("input", () => { s[key] = ta.value.split("\n").map(x => x.trim()).filter(Boolean); saveSettings(); }); return card(title, h("p", { class: "muted" }, info), ta); };
  root.append(listCard("Meine Tätigkeiten", "Zusätzlich zur Standardliste für Elektriker. Neue Tätigkeiten im Bericht landen automatisch hier. Eine Zeile pro Tätigkeit.", "eigeneTaetigkeiten", "z. B. Zähler gesetzt"), listCard("Meine Messgeräte", "Eine Zeile pro Gerät. Das erste ist die Vorauswahl im Messprotokoll.", "messgeraete", "HT Combi G3"), listCard("FI-Arten", "Auswahl im Messprotokoll. Eine Zeile pro Eintrag.", "fiArt", "RCCB"), listCard("FI-Typen", "Auswahl im Messprotokoll. Eine Zeile pro Eintrag.", "fiTyp", "A"), listCard("LS-Charakteristiken", "Auswahl im Messprotokoll. Eine Zeile pro Eintrag.", "lsChar", "B"));
  const th = h("select", { id: "s-th", "aria-label": "Darstellung" }, h("option", { value: "auto" }, "Wie das Handy"), h("option", { value: "light" }, "Hell"), h("option", { value: "dark" }, "Dunkel")); th.value = s.theme; th.addEventListener("change", () => { s.theme = th.value; saveSettings(); applyTheme(); });
  root.append(card("Darstellung", th));
  const opt = (key, label, info, why) => { const cb = h("input", { type: "checkbox", id: "o-" + key, checked: s[key] ? true : null }); cb.addEventListener("change", async () => { if (cb.checked) { await inform(label, why); } s[key] = cb.checked; saveSettings(); await flush(); });
    return h("div", { style: "margin:10px 0" }, h("label", { for: "o-" + key, style: "display:flex;gap:10px;align-items:flex-start;text-transform:none;font-size:15px;color:var(--ink);letter-spacing:0" }, cb, h("span", {}, h("b", {}, label), h("br"), h("span", { class: "muted", style: "font-weight:400" }, info)))); };
  root.append(card("Freiwillige Online-Funktionen", h("p", { class: "muted" }, "Standardmäßig aus. Ohne diese Haken verlässt nichts dein Gerät."),
    opt("wetter", "Wetter online abrufen", "Schickt bei jedem Abruf deinen auf etwa 1 km gerundeten Standort an api.brightsky.dev (DWD-Daten).", ["Beim Abruf werden gerundete Koordinaten und das Datum an api.brightsky.dev (DWD-Daten) gesendet. Der Dienst sieht dabei technisch auch deine IP-Adresse. Es gibt kein Konto und keinen Schlüssel. Du wirst vor jedem Abruf noch einmal gefragt."]),
    opt("diktat", "Diktieren", SR ? "Sprache wird zu Text. Das macht dein Browser, nicht diese App." : "Dein Browser unterstützt das Diktieren nicht.", ["Das Diktieren übernimmt dein Browser oder Betriebssystem. Je nach Hersteller wird die Aufnahme dafür an dessen Server geschickt (zum Beispiel Apple oder Google). Diese App selbst speichert oder sendet keine Sprache. Diktiere keine Namen oder sensiblen Angaben, wenn du das nicht möchtest."])));
  const lockSel = h("select", { "aria-label": "Sperren nach", onchange: e => { s.lockMin = Number(e.target.value); saveSettings(); } }, ...[1, 2, 5, 10, 15, 30].map(n => h("option", { value: String(n), selected: (s.lockMin || 1) === n ? "selected" : null }, n === 1 ? "1 Minute" : n + " Minuten")));
  const bioBox = h("div"); if (s.pin) bioAvail().then(ok => { if (!ok) return; bioBox.append(s.faceId ? h("div", { style: "display:flex;gap:8px;align-items:center;flex-wrap:wrap" }, h("span", {}, "Face ID ist an"), h("button", { class: "small", onclick: async () => { S.settings.faceId = null; saveSettings(); await flush(); render(); } }, "Ausschalten")) : h("button", { onclick: bioEnable }, "Mit Face ID entsperren einrichten")); });
  root.append(card("App-Sperre", h("p", { class: "muted" }, "Fragt beim Öffnen nach der PIN oder Face ID. Sie sperrt auch, wenn du eine Weile nichts bedienst oder die App eine Weile verlassen hast. Kurzes Verlassen sperrt nicht. Das schützt vor neugierigen Blicken. Die Daten werden dadurch nicht verschlüsselt. Dafür sorgt die Sperre deines Handys."),
    s.pin ? h("div", {}, h("label", {}, "Sperren nach"), lockSel, h("div", { style: "height:10px" }), bioBox, h("div", { style: "height:10px" }), h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, h("button", { onclick: newRecoveryWithPin }, s.rec ? "Neuen Wiederherstellungscode erstellen" : "Wiederherstellungscode erstellen"), h("button", { onclick: removePin }, "App-Sperre ausschalten")), s.rec ? null : h("p", { class: "notice alert", style: "margin-top:10px" }, "Für diese Sperre gibt es noch keinen Wiederherstellungscode. Ohne Code bleibt bei vergessener PIN nur das Löschen aller Daten.")) : h("button", { class: "primary", onclick: setPin }, "App-Sperre einrichten")));
  const imp = h("input", { type: "file", accept: ".zip,.json,application/zip,application/json", style: "display:none", onchange: e => { const f = e.target.files[0]; if (f) importBackup(f); e.target.value = ""; } }); const dd = daysSince(s.lastBackup);
  root.append(card("Sicherung", h("p", { class: "muted" }, "Deine Daten liegen nur auf diesem Gerät. Geht das Handy verloren oder wird der Browser-Speicher gelöscht, sind sie weg. Sichere regelmäßig und lege die Datei an einem sicheren Ort ab." + (dd != null ? " Letzte Sicherung: vor " + dd + " Tagen." : " Noch nie gesichert.")),
    h("div", { style: "display:flex;gap:8px;flex-wrap:wrap" }, h("button", { class: "primary", onclick: exportBackup }, "Sicherung erstellen"), imp, h("button", { onclick: () => imp.click() }, "Sicherung einlesen"))));
  const mem = h("p", { class: "muted" }, "Speicher wird geprüft …");
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => { const per = navigator.storage.persisted ? navigator.storage.persisted() : Promise.resolve(false); per.then(pv => { mem.textContent = "Belegt: " + (e.usage / 1048576).toFixed(1) + " MB von etwa " + Math.round(e.quota / 1048576) + " MB. Dauerhafter Speicher: " + (pv ? "ja" : "nein, der Browser kann bei Platzmangel aufräumen. Eine Sicherung ist daher wichtig.") }); });
  root.append(card("Speicher", mem), card("Datenschutz und Hilfe", h("button", { onclick: () => go("privacy") }, "Datenschutz-Hinweise lesen")),
    card("Alle Daten löschen", h("p", { class: "muted" }, "Entfernt alle Baustellen, Berichte, Fotos und Einstellungen von diesem Gerät. Das kann nicht rückgängig gemacht werden."), h("button", { class: "danger", onclick: async () => {
      if (!(await ask("Wirklich ALLE Daten auf diesem Gerät löschen?", "Weiter"))) return; if (!(await ask("Letzte Rückfrage: Alles löschen? Hast du eine Sicherung?", "Alles löschen"))) return;
      await wipeAll(); toast("Alle Daten gelöscht"); go("home"); } }, "Alle Daten löschen")),
    h("p", { class: "muted", style: "font-size:13px" }, "Version " + VERSION));
  return root;
}
function viewPrivacy() {
  const root = h("div"), li = (t, ...c) => h("section", { class: "card" }, h("h2", { style: "margin-bottom:8px" }, t), ...c);
  root.append(topbar("Datenschutz", () => go("settings")),
    li("Wo liegen meine Daten?", h("p", {}, "Nur auf diesem Gerät, im Speicher deines Browsers (IndexedDB). Es gibt keinen Server, kein Konto und keine Cloud. Der Entwickler und GitHub sehen deine Berichte nicht.")),
    li("Was verlässt das Gerät?", h("p", {}, "Ohne deine Zustimmung nichts. Die App lädt keine Schriften, Skripte oder Bilder von fremden Servern und enthält keine Statistik und kein Tracking. Das erzwingt eine Sicherheitsregel im Code. Nur wenn du „Wetter online abrufen“ einschaltest und bestätigst, geht ein gerundeter Standort an api.brightsky.dev (DWD-Daten). Wenn du „Diktieren“ einschaltest, verarbeitet dein Browser die Sprache, eventuell über Server des Herstellers. Beim Teilen und Sichern entscheidest du selbst, wohin die Datei geht.")),
    li("Personenbezogene Daten anderer", h("p", {}, "Namen von Kollegen, Kunden und Unterschriften sind personenbezogene Daten. Für dich privat oder im Betrieb gilt: Nur das Nötige eintragen, Sicherungen verschlüsseln und sicher ablegen, nicht mehr benötigte Berichte löschen, Fotos möglichst ohne erkennbare Personen machen. Klär den Einsatz im Betrieb mit deinem Chef, bevor du Firmendaten einträgst.")),
    li("Fotos", h("p", {}, "Fotos werden beim Speichern neu berechnet und verkleinert. Dabei fallen Standort und andere Kamera-Metadaten weg.")),
    li("Schutz auf dem Gerät", h("p", {}, "Die Daten sind nicht extra verschlüsselt. Es schützen der Gerätecode deines Handys und, falls du sie einschaltest, die App-Sperre. Sicherungen sind immer mit Passwort verschlüsselt (ZIP mit AES-256).")),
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
    await render(false); setTimeout(checkUpdate, 1500);
  } catch (e) { $app.replaceChildren(h("div", { class: "notice alert" }, "Der Speicher des Browsers ist nicht verfügbar (" + (e && e.message) + "). Im privaten Modus kann die App keine Daten sichern. Öffne sie in einem normalen Browserfenster.")); return; }
  if ("serviceWorker" in navigator) {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) document.body.append(h("div", { class: "toast", style: "display:flex;gap:10px;align-items:center" }, "Neue Version bereit.", h("button", { class: "small", onclick: () => location.reload() }, "Neu laden"))); });
    navigator.serviceWorker.register("sw.js").catch(() => { });
  }
})();
