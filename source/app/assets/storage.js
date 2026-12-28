// Library storage: big content in IndexedDB, only names and small facts in localStorage.
//
// Rules this module keeps, because the old localStorage library broke them:
//  * a failed write never removes or shortens existing lectures;
//  * nothing is evicted silently - a full store raises StorageError('full') and names
//    the lecture that would have to go;
//  * the localStorage index is rebuilt from IndexedDB, never trimmed to fit.

export const CAP_BYTES = 200 * 1024 * 1024;   // hard ceiling for the whole library
export const WARN_RATIO = 0.85;               // start warning before the ceiling
export const LS_INDEX = 'a17.library.v2';
export const LS_DRAFT = 'a17.draft.v1';
export const LS_PERSIST = 'a17.persist.v1';
export const LS_BACKUP = 'a17.backup.v1';
const DB_NAME = 'mudarasa';
const DB_VERSION = 1;
const STORES = ['lectures', 'texts', 'drafts', 'meta'];

export class StorageError extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail || {};
  }
}

let dbPromise = null;

export function storageAvailable() {
  return typeof indexedDB !== 'undefined';
}

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!storageAvailable()) { reject(new StorageError('unavailable')); return; }
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(new StorageError('unavailable')); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      STORES.forEach((name) => {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
      });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new StorageError('unavailable', { message: req.error && req.error.message }));
    req.onblocked = () => reject(new StorageError('blocked'));
  }).catch((e) => { dbPromise = null; throw e; });
  return dbPromise;
}

function tx(db, names, mode) {
  return db.transaction(names, mode);
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('aborted'));
  });
}

// ---------- size accounting ----------
export function bytesOfText(text) {
  return new Blob([String(text || '')]).size;
}

function jsonBytes(value) {
  try { return new Blob([JSON.stringify(value || null)]).size; } catch (e) { return 0; }
}

export function recordBytes(record) {
  return (record.bytes || 0) + bytesOfText(record.text || '') + jsonBytes(record.blocks) + jsonBytes(record.outputs);
}

export function fmtBytes(n, lang) {
  const v = Number(n) || 0;
  const mb = v / (1024 * 1024);
  const txt = mb >= 1 ? `${mb.toFixed(mb >= 10 ? 0 : 1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`;
  if (lang !== 'ar') return txt;
  return txt.replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]).replace('.', '٫');
}

// ---------- localStorage index (names and small facts only) ----------
export function readIndex() {
  try {
    const raw = localStorage.getItem(LS_INDEX);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => x && x.id) : [];
  } catch (e) { return []; }
}

// Refuses to write an index that lost entries the database still holds, unless the caller
// is an explicit delete. A failed save must never shrink the library.
export function writeIndex(list, opts) {
  const allowRemove = !!(opts && opts.allowRemove);
  const prev = readIndex();
  if (!allowRemove) {
    const prevIds = new Set(prev.map((x) => x.id));
    const nextIds = new Set(list.map((x) => x.id));
    const dropped = [...prevIds].filter((id) => !nextIds.has(id));
    if (dropped.length) list = list.concat(prev.filter((x) => dropped.includes(x.id)));
  }
  try {
    localStorage.setItem(LS_INDEX, JSON.stringify(list));
    return true;
  } catch (e) {
    // Index too large for localStorage: keep the previous one rather than a partial list.
    return false;
  }
}

export function usageFromIndex() {
  const list = readIndex();
  const used = list.reduce((n, x) => n + (x.bytes || 0), 0);
  return { used, cap: CAP_BYTES, ratio: used / CAP_BYTES, count: list.length };
}

export async function browserQuota() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      if (est && est.quota) return { quota: est.quota, usage: est.usage || 0 };
    }
  } catch (e) { /* ignore */ }
  return null;
}

// ---------- reading ----------
export async function listFull() {
  const db = await openDb();
  const t = tx(db, ['lectures'], 'readonly');
  const rows = await reqToPromise(t.objectStore('lectures').getAll());
  return rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function getLecture(id) {
  const db = await openDb();
  const t = tx(db, ['lectures', 'texts'], 'readonly');
  const rec = await reqToPromise(t.objectStore('lectures').get(id));
  if (!rec) return null;
  const textRow = await reqToPromise(t.objectStore('texts').get(id));
  if (textRow && textRow.blob) {
    try { rec.text = await textRow.blob.text(); } catch (e) { rec.text = rec.text || ''; }
  }
  return rec;
}

// ---------- writing ----------
async function rebuildIndex() {
  const rows = await listFull();
  const list = rows.map((r) => ({
    id: r.id,
    title: r.title,
    createdAt: r.createdAt,
    chars: r.chars,
    sections: r.sections,
    bytes: recordBytes(r),
    mode: r.mode,
    keys: r.keys || [],
    source: r.source || ''
  }));
  writeIndex(list);
  return list;
}

export function evictionCandidate() {
  const list = readIndex();
  if (!list.length) return null;
  return list.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))[0];
}

// Saves one lecture. Either the whole record lands or nothing changes.
export async function saveLecture(record) {
  const size = recordBytes(record);
  const usage = usageFromIndex();
  if (usage.used + size > CAP_BYTES) {
    throw new StorageError('full', {
      needed: size,
      used: usage.used,
      cap: CAP_BYTES,
      victim: evictionCandidate()
    });
  }
  const db = await openDb();
  const row = Object.assign({}, record);
  delete row.text;
  row.bytes = size;
  const textBlob = new Blob([String(record.text || '')], { type: 'text/plain;charset=utf-8' });
  const t = tx(db, ['lectures', 'texts'], 'readwrite');
  const done = txDone(t);
  try {
    t.objectStore('lectures').put(row);
    t.objectStore('texts').put({ id: record.id, blob: textBlob });
    await done;
  } catch (e) {
    // The transaction aborted: nothing was written, the library is unchanged.
    const quota = e && (e.name === 'QuotaExceededError' || e.code === 22);
    throw new StorageError(quota ? 'browserQuota' : 'write', {
      message: (e && e.message) || '',
      needed: size,
      victim: evictionCandidate()
    });
  }
  await rebuildIndex();
  // a save is the moment the library matters: ask the browser to keep it
  if (!persistPromise) requestPersistentStorage();
  return { bytes: size, usage: usageFromIndex() };
}

// ---------- one-time migration from the old localStorage library ----------
// The v1 library kept whole lectures in localStorage; a save could silently drop items.
// Anything still there is copied into IndexedDB once and left in place as a backup.
export const LS_LEGACY = 'a17.library.v1';
const LS_MIGRATED = 'a17.library.migrated';

export async function migrateLegacyLibrary() {
  let raw = null;
  try { raw = localStorage.getItem(LS_LEGACY); } catch (e) { return { migrated: 0, failed: 0 }; }
  if (!raw) return { migrated: 0, failed: 0 };
  let legacy = [];
  try { legacy = JSON.parse(raw); } catch (e) { return { migrated: 0, failed: 0 }; }
  if (!Array.isArray(legacy) || !legacy.length) return { migrated: 0, failed: 0 };
  let done = 0;
  let failed = 0;
  for (const item of legacy) {
    if (!item || !item.id) continue;
    const existing = readIndex().some((x) => x.id === item.id);
    if (existing) continue;
    try {
      await saveLecture({
        id: item.id,
        title: item.title || 'محاضرة',
        createdAt: item.createdAt || Date.now(),
        chars: item.chars || (item.text || '').length,
        sections: item.sections || 1,
        source: item.source || '',
        mode: item.mode || 'local',
        keys: item.keys || Object.keys(item.outputs || {}),
        blocks: item.blocks || [],
        text: item.text || '',
        outputs: item.outputs || {},
        meta: item.meta || {}
      });
      done++;
    } catch (e) {
      failed++;
    }
  }
  try { localStorage.setItem(LS_MIGRATED, JSON.stringify({ at: Date.now(), migrated: done, failed })); } catch (e) { /* ignore */ }
  return { migrated: done, failed };
}

export async function deleteLecture(id) {
  const db = await openDb();
  const t = tx(db, ['lectures', 'texts'], 'readwrite');
  const done = txDone(t);
  t.objectStore('lectures').delete(id);
  t.objectStore('texts').delete(id);
  await done;
  const index = readIndex().filter((x) => x.id !== id);
  writeIndex(index, { allowRemove: true });
  return usageFromIndex();
}

export async function clearLibrary() {
  const db = await openDb();
  const t = tx(db, ['lectures', 'texts'], 'readwrite');
  const done = txDone(t);
  t.objectStore('lectures').clear();
  t.objectStore('texts').clear();
  await done;
  writeIndex([], { allowRemove: true });
  return usageFromIndex();
}

// ---------- draft (crash / refresh protection) ----------
export async function saveDraft(draft) {
  try {
    const db = await openDb();
    const t = tx(db, ['drafts'], 'readwrite');
    const done = txDone(t);
    t.objectStore('drafts').put(Object.assign({ id: 'current', savedAt: Date.now() }, draft));
    await done;
    try {
      localStorage.setItem(LS_DRAFT, JSON.stringify({ savedAt: draft.savedAt || Date.now(), title: draft.title || '', chars: (draft.lecture && draft.lecture.text || '').length }));
    } catch (e) { /* the pointer is a convenience only */ }
    return true;
  } catch (e) { return false; }
}

export async function loadDraft() {
  try {
    const db = await openDb();
    const t = tx(db, ['drafts'], 'readonly');
    const row = await reqToPromise(t.objectStore('drafts').get('current'));
    return row || null;
  } catch (e) { return null; }
}

export async function clearDraft() {
  try {
    const db = await openDb();
    const t = tx(db, ['drafts'], 'readwrite');
    const done = txDone(t);
    t.objectStore('drafts').delete('current');
    await done;
    localStorage.removeItem(LS_DRAFT);
  } catch (e) { /* ignore */ }
}

export function draftPointer() {
  try {
    const raw = localStorage.getItem(LS_DRAFT);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

// ---------- portable library bundle (.zip with a viewer that opens offline) ----------
export const BUNDLE_FORMAT = 'mudarasa-library';
export const BUNDLE_VERSION = 1;

function viewerHtml(manifest, lectures) {
  const data = JSON.stringify({ manifest, lectures }).replace(/<\//g, '<\\/');
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>مكتبتي — مُدارسة</title>
<style>
:root{--ink:#27211B;--muted:#70665C;--accent:#A53627;--bg:#F6F2EA;--line:#E2DACB}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.8 "IBM Plex Sans Arabic",system-ui,-apple-system,"Segoe UI",sans-serif}
header{padding:28px 20px 8px;max-width:900px;margin:0 auto}
h1{font-size:26px;margin:0 0 6px}
.meta{color:var(--muted);font-size:13px;margin:0}
main{max-width:900px;margin:0 auto;padding:0 20px 60px}
nav{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0 22px}
nav button{border:1px solid var(--line);background:#fff;color:var(--ink);padding:8px 14px;border-radius:999px;cursor:pointer;font:inherit;font-size:14px}
nav button[aria-current="true"]{background:var(--accent);border-color:var(--accent);color:#fff}
article{background:#fff;border:1px solid var(--line);border-radius:14px;padding:20px 22px;margin:0 0 18px}
h2{font-size:20px;margin:0 0 4px}
h3{font-size:16px;color:var(--accent);margin:22px 0 8px}
ul{margin:0;padding-inline-start:22px}
li{margin:0 0 6px}
.q{margin:0 0 14px}
.q .stem{font-weight:600;margin:0 0 6px}
.q .opt{margin:0;color:var(--ink)}
.q .ans{color:#32524C;font-size:14px;margin:4px 0 0}
.q .why{color:var(--muted);font-size:13px;margin:2px 0 0}
.tree ul{padding-inline-start:18px}
.empty{color:var(--muted)}
@media print{nav{display:none}article{break-inside:avoid;border-color:#ddd}}
</style></head>
<body>
<header>
  <h1>مكتبتي — مُداراسة</h1>
  <p class="meta" id="meta"></p>
</header>
<main>
  <nav id="nav" aria-label="المحاضرات"></nav>
  <div id="view"></div>
</main>
<script type="application/json" id="data">${data}</script>
<script>
(function(){
  var payload = JSON.parse(document.getElementById('data').textContent);
  var lectures = payload.lectures || [];
  var nav = document.getElementById('nav');
  var view = document.getElementById('view');
  var man = payload.manifest || {};
  document.getElementById('meta').textContent = 'نسخة محمولة · ' + (lectures.length || 0) + ' محاضرة · صُدّرت ' + (man.exportedAt || '').slice(0, 10);
  function el(tag, cls, text){ var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function dateLabel(ts){ try { return new Date(ts).toLocaleString('ar-EG', { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) { return ''; } }
  function summaryBlock(out, box){
    var s = out.summary; if (!s) return;
    box.appendChild(el('h3', null, 'الملخص'));
    if (s.ar) box.appendChild(el('p', null, s.ar));
    (s.bullets || []).forEach(function(b){
      if (b.heading) box.appendChild(el('h4', null, b.heading));
      var ul = el('ul');
      (b.points || []).forEach(function(p){ ul.appendChild(el('li', null, p)); });
      box.appendChild(ul);
    });
  }
  function mindBlock(out, box){
    var m = out.mindmap; if (!m) return;
    box.appendChild(el('h3', null, 'الخريطة الذهنية'));
    var root = el('div', 'tree');
    function walk(node, depth){
      var ul = el('ul');
      (node.children || []).forEach(function(c){
        var li = el('li', null, c.label || '');
        if ((c.children || []).length) { var inner = el('ul'); (c.children||[]).forEach(function(k){ inner.appendChild(el('li', null, k.label || '')); }); li.appendChild(inner); }
        ul.appendChild(li);
      });
      root.appendChild(ul);
    }
    walk(m, 0);
    box.appendChild(root);
  }
  function mcqBlock(out, box){
    var q = out.mcq; if (!q || !q.length) return;
    box.appendChild(el('h3', null, 'أسئلة اختيار من متعدد'));
    q.forEach(function(item, i){
      var d = el('div', 'q');
      d.appendChild(el('p', 'stem', (i+1) + '. ' + item.stem));
      (item.options || []).forEach(function(o, j){ d.appendChild(el('p', 'opt', '• ' + o)); });
      var ans = (item.options || [])[item.answerIndex];
      if (ans) d.appendChild(el('p', 'ans', 'الإجابة: ' + ans));
      if (item.explanation) d.appendChild(el('p', 'why', item.explanation));
      box.appendChild(d);
    });
  }
  function essayBlock(out, box){
    var q = out.essay; if (!q || !q.length) return;
    box.appendChild(el('h3', null, 'أسئلة مقالية'));
    q.forEach(function(item, i){
      var d = el('div', 'q');
      d.appendChild(el('p', 'stem', (i+1) + '. ' + item.question));
      if (item.modelAnswer) d.appendChild(el('p', 'opt', item.modelAnswer));
      box.appendChild(d);
    });
  }
  function render(lec){
    view.innerHTML = '';
    var art = el('article');
    art.appendChild(el('h2', null, lec.title || 'محاضرة'));
    art.appendChild(el('p', 'meta', dateLabel(lec.createdAt) + ' · ' + (lec.chars || 0) + ' حرفًا'));
    if (lec.text) {
      art.appendChild(el('h3', null, 'النص المستخرج'));
      art.appendChild(el('p', 'why', (lec.text || '').slice(0, 1200) + ((lec.text || '').length > 1200 ? '…' : '')));
    }
    var out = lec.outputs || {};
    summaryBlock(out, art); mindBlock(out, art); mcqBlock(out, art); essayBlock(out, art);
    view.appendChild(art);
  }
  if (!lectures.length) { view.appendChild(el('p', 'empty', 'لا محاضرات في هذه الحزمة.')); return; }
  lectures.forEach(function(lec, i){
    var b = el('button', null, lec.title || ('محاضرة ' + (i+1)));
    b.setAttribute('aria-current', i === 0 ? 'true' : 'false');
    b.addEventListener('click', function(){
      Array.prototype.forEach.call(nav.children, function(x){ x.setAttribute('aria-current', 'false'); });
      b.setAttribute('aria-current', 'true');
      render(lec);
    });
    nav.appendChild(b);
  });
  render(lectures[0]);
})();
</script>
</body></html>`;
}

const BUNDLE_README = `مكتبة مُداراسة — نسخة محمولة
================================

ماذا في هذه الحزمة؟
  manifest.json      فهرس المحاضرات (العنوان، التاريخ، الحجم، المخرجات)
  lectures/*.json    كل محاضرة كاملة (النص + المخرجات) لإعادة الاستيراد
  viewer.html        قارئ يعمل بدون إنترنت وبدون تثبيت: افتحه بأي متصفح على أي جهاز
  README.txt         هذا الملف

كيف أفتحها؟
  1) فك ضغط الملف.
  2) افتح «viewer.html» بالضغط عليه مرتين. لا يحتاج إنترنت ولا تسجيلًا.
  3) للاستيراد في التطبيق: افتح مُداراسة ← مكتبتي ← استيراد حزمة، واختر ملف الـ zip نفسه.
`;

export async function exportBundle(lectures) {
  const JSZip = window.JSZip;
  const zip = new JSZip();
  const exportedAt = new Date().toISOString();
  const manifest = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    app: 'مُداراسة',
    exportedAt,
    count: lectures.length,
    items: lectures.map((l) => ({
      id: l.id,
      title: l.title,
      createdAt: l.createdAt,
      chars: l.chars,
      sections: l.sections,
      keys: l.keys || Object.keys(l.outputs || {}),
      source: l.source || ''
    }))
  };
  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  // ASCII file names keep the archive readable in every unzip tool; titles live in the manifest.
  lectures.forEach((l, i) => {
    const name = `lectures/${String(i + 1).padStart(2, '0')}-${String(l.id || 'lecture').replace(/[^A-Za-z0-9_-]+/g, '')}.json`;
    zip.file(name, JSON.stringify(l));
  });
  zip.file('viewer.html', viewerHtml(manifest, lectures));
  zip.file('README.txt', BUNDLE_README);
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  noteBackup({ kind: 'bundle', count: lectures.length });
  return { blob, manifest };
}

export async function readBundle(file) {
  const JSZip = window.JSZip;
  let zip;
  try { zip = await JSZip.loadAsync(file); } catch (e) { throw new StorageError('bundle.bad'); }
  const manFile = zip.file('manifest.json');
  if (!manFile) throw new StorageError('bundle.bad');
  let manifest;
  try { manifest = JSON.parse(await manFile.async('string')); } catch (e) { throw new StorageError('bundle.bad'); }
  if (!manifest || manifest.format !== BUNDLE_FORMAT) throw new StorageError('bundle.format');
  if (Number(manifest.version) > BUNDLE_VERSION) throw new StorageError('bundle.version');
  const lectures = [];
  const names = Object.keys(zip.files).filter((n) => /^lectures\/.+\.json$/i.test(n));
  for (const name of names) {
    try {
      const rec = JSON.parse(await zip.file(name).async('string'));
      if (rec && rec.id && (rec.text || rec.outputs)) lectures.push(rec);
    } catch (e) { /* skip a single broken file, keep the rest */ }
  }
  return { manifest, lectures };
}

// Imports a bundle: never overwrites a newer local copy, never leaves a partial record.
export async function importBundle(file) {
  const { manifest, lectures } = await readBundle(file);
  const existing = new Map(readIndex().map((x) => [x.id, x]));
  const result = { imported: 0, skipped: 0, failed: [], total: lectures.length, manifest };
  for (const lec of lectures) {
    const have = existing.get(lec.id);
    if (have && (have.createdAt || 0) >= (lec.createdAt || 0)) { result.skipped++; continue; }
    try {
      await saveLecture({
        id: lec.id,
        title: lec.title || 'محاضرة',
        createdAt: lec.createdAt || Date.now(),
        chars: lec.chars || (lec.text || '').length,
        sections: lec.sections || 1,
        source: lec.source || '',
        mode: lec.mode || 'local',
        keys: lec.keys || Object.keys(lec.outputs || {}),
        blocks: lec.blocks || [],
        text: lec.text || '',
        outputs: lec.outputs || {},
        meta: lec.meta || {}
      });
      result.imported++;
    } catch (e) {
      result.failed.push({ id: lec.id, title: lec.title, code: (e && e.code) || 'write' });
    }
  }
  return result;
}

// ---------- durable storage protection ----------
// A student's library can disappear without a single failed write: iOS Safari
// deletes a site's data after seven days without a visit, and every browser
// evicts under disk pressure. persist() is the only way to ask the browser to
// keep this origin; it is a request, not a guarantee, so the app also says
// plainly that the library lives on this device only and shows when it was
// last backed up.
let persistPromise = null;
let persistKnown = null;

export async function requestPersistentStorage(opts) {
  // the student may press the button again after a refusal: ask the browser anew
  if (opts && opts.force) persistPromise = null;
  if (persistPromise) return persistPromise;
  persistPromise = (async () => {
    const out = { supported: false, persisted: false, askedAt: Date.now() };
    try {
      const sm = typeof navigator !== 'undefined' ? navigator.storage : null;
      if (sm && typeof sm.persist === 'function') {
        out.supported = true;
        let kept = false;
        try { if (typeof sm.persisted === 'function') kept = await sm.persisted(); } catch (e) { kept = false; }
        if (!kept) {
          try { kept = await sm.persist(); } catch (e) { kept = false; }
        }
        out.persisted = !!kept;
      }
    } catch (e) { /* the browser refused to answer */ }
    persistKnown = out;
    try { localStorage.setItem(LS_PERSIST, JSON.stringify(out)); } catch (e) { /* ignore */ }
    return out;
  })();
  return persistPromise;
}

// What we already know, without asking again.
export function persistStatus() {
  if (persistKnown) return persistKnown;
  try {
    const raw = localStorage.getItem(LS_PERSIST);
    if (raw) {
      const v = JSON.parse(raw);
      if (v && typeof v === 'object') { persistKnown = v; return v; }
    }
  } catch (e) { /* ignore */ }
  return { supported: null, persisted: false, askedAt: 0 };
}

export function noteBackup(info) {
  const row = {
    at: Date.now(),
    kind: (info && info.kind) || 'bundle',
    count: (info && Number(info.count)) || 0
  };
  try { localStorage.setItem(LS_BACKUP, JSON.stringify(row)); } catch (e) { /* ignore */ }
  return row;
}

export function lastBackup() {
  try {
    const raw = localStorage.getItem(LS_BACKUP);
    if (!raw) return null;
    const v = JSON.parse(raw);
    return v && v.at ? v : null;
  } catch (e) { return null; }
}

// What the library actually is: one device, no server copy.
export function libraryScope() {
  const p = persistStatus();
  const b = lastBackup();
  return {
    deviceOnly: true,
    persisted: !!p.persisted,
    supported: p.supported,
    backupAt: b ? b.at : 0,
    backupCount: b ? b.count : 0
  };
}

// ---------- install to the home screen ----------
// A standalone app is kept differently from a tab, and on iOS it is the only
// way a student keeps the library past the seven-day cleanup.
let installEvent = null;

export function watchInstallPrompt() {
  if (typeof window === 'undefined' || !window.addEventListener) return;
  window.addEventListener('beforeinstallprompt', (e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    installEvent = e;
    try { window.dispatchEvent(new Event('a17-install-available')); } catch (err) { /* ignore */ }
  });
  window.addEventListener('appinstalled', () => { installEvent = null; });
}

export function canPromptInstall() { return !!installEvent; }

export async function promptInstall() {
  if (!installEvent) return { outcome: 'unavailable' };
  const ev = installEvent;
  installEvent = null;
  try {
    ev.prompt();
    const choice = await ev.userChoice;
    return { outcome: (choice && choice.outcome) || 'dismissed' };
  } catch (e) {
    return { outcome: 'failed' };
  }
}

export function isStandalone() {
  try {
    if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
    if (typeof navigator !== 'undefined' && navigator.standalone === true) return true;
  } catch (e) { /* ignore */ }
  return false;
}

export function isIosSafari() {
  try {
    const ua = String((typeof navigator !== 'undefined' && navigator.userAgent) || '');
    if (!/iPad|iPhone|iPod/.test(ua)) return false;
    // every iOS browser is WebKit, but only Safari has "Add to Home Screen"
    return !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  } catch (e) { return false; }
}
