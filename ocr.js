// OCR for مُدارسة: a decision per page, not per file.
//
// The old behaviour threw a whole 40-page PDF away because one page was a
// photo. Here every page is judged on its own: a page with no text layer is
// rendered at scale 2, cleaned up (grayscale → Otsu → deskew), read by
// tesseract.js with 'ara+eng' and blocks:true, and — when a key is available —
// also sent to a vision model; arScore() from extract.js decides which reading
// is the real Arabic.
//
// Nothing here writes to the DOM outside the panel it is given, and nothing is
// generated from OCR text until a human presses «أكدت النص».

const { callVision, visionAvailable } = window.__a17mods['providers'];

export const OCR_CONF = 60;              // words below this are highlighted
export const MIN_PAGE_CHARS = 8;         // no text layer at all
export const SPARSE_PAGE_CHARS = 40;     // a header or a page number only
export const RENDER_SCALE = 2;
export const LANGS = 'ara+eng';            // the full set; DEFAULT_LANGS is what loads first
const MAX_PIXELS = 4.2e6;                // keeps a scale-2 A4 page inside mobile memory

// ---------- per-page decision ----------
export function pageDecision(pageText, opts) {
  const o = opts || {};
  const min = o.min == null ? MIN_PAGE_CHARS : o.min;
  const sparse = o.sparse == null ? SPARSE_PAGE_CHARS : o.sparse;
  const chars = String(pageText || '').replace(/\s/g, '').length;
  if (chars < min) return { ocr: true, chars, reason: 'noTextLayer' };
  if (chars < sparse) return { ocr: true, chars, reason: 'sparse' };
  return { ocr: false, chars, reason: 'ok' };
}

export function ocrErrorText(code, lang, vars) {
  const ar = {
    'ocr.noEngine': 'محرّك OCR مش متحمّل. الملف اللي فشل: {url}. لو ده 404 فمسار المحرك في البناء غلط (شوف checkOcrAssets)، ولو الرابط صح فالمتصفح مش بيدعم WebAssembly.',
    'ocr.failed': 'تعذّر قراءة الصفحة كصورة. جرّب صورة أوضح، أو الصق نص الصفحة يدويًا.',
    'ocr.cancelled': 'اتلغى OCR.',
    'ocr.noCanvas': 'مفيش صورة للصفحة تتقرأ.'
  };
  const en = {
    'ocr.noEngine': 'The OCR engine did not load. Failing file: {url}. A 404 means the build has the wrong engine path (see checkOcrAssets); a correct URL means the browser lacks WebAssembly.',
    'ocr.failed': 'This page could not be read as an image. Try a clearer photo, or paste the page text.',
    'ocr.cancelled': 'OCR cancelled.',
    'ocr.noCanvas': 'There is no page image to read.'
  };
  const table = lang === 'en' ? en : ar;
  let out = table[code] || (lang === 'en' ? en['ocr.failed'] : ar['ocr.failed']);
  if (vars) {
    for (const k of Object.keys(vars)) out = out.split('{' + k + '}').join(String(vars[k] == null ? '' : vars[k]));
  }
  return out.replace(/[ ]*[(][ ]*[)][ ]*/g, ' ').trim();
}

export class OcrError extends Error {
  constructor(code, vars) { super(code); this.code = code; this.vars = vars || {}; }
}

export function ocrAvailable() {
  return typeof WebAssembly === 'object' && typeof document !== 'undefined';
}

// ---------- engine ----------
// The engine and the language models are served from this repo, never from a CDN.
// A student who read one page in a lecture hall with no signal has to be able to
// read the next one, so nothing on this path may need the network after the first
// use. What ships, and where it came from (all Apache-2.0, see
// vendor-ocr-LICENSES.txt for the byte hashes):
//
//   vendor-ocr-tesseract.min.js        tesseract.js 6.0.1
//   vendor-ocr-worker.min.js           tesseract.js 6.0.1
//   vendor-ocr-core-simd-lstm.wasm.js  tesseract.js-core 6.0.0 (SIMD)
//   vendor-ocr-core-lstm.wasm.js       tesseract.js-core 6.0.0 (no SIMD: older iPhones)
//   vendor-ocr-ara.traineddata.gz      @tesseract.js-data/ara 4.0.0_best_int
//   vendor-ocr-eng.traineddata.gz      @tesseract.js-data/eng 4.0.0_best_int
//
// Pinned by content: the build copies these bytes, so there is no moving branch
// to drift under the app. The language models are NOT fetched through tesseract's
// langPath; ocr.js fetches the .gz itself (the service worker caches it like any
// other asset) and seeds tesseract's own IndexedDB cache, which it reads before
// it ever touches the network. That seed is what makes the offline session work.
export const OCR_LOCAL = {
  script: 'vendor-ocr-tesseract.min.js',
  worker: 'vendor-ocr-worker.min.js',
  coreSimd: 'vendor-ocr-core-simd-lstm.wasm.js',
  corePlain: 'vendor-ocr-core-lstm.wasm.js',
  lang: {
    ara: 'vendor-ocr-ara.traineddata.gz',
    eng: 'vendor-ocr-eng.traineddata.gz'
  }
};

// Kept for a build that cannot ship the engine files, and as the last-resort
// language path for a browser with IndexedDB disabled. The language URL is pinned
// to a commit, not to the gh-pages branch it used to follow.
export const OCR_CDN = {
  script: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js',
  worker: 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/worker.min.js',
  core: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@6.0.0',
  lang: 'https://cdn.jsdelivr.net/gh/naptha/tessdata@806cd9adc8c6e8abc11c782db1818c990576bebc/4.0.0_fast'
};

// The app reads Arabic by default. English is a 2.9 MB model that most pages never
// need, so it is loaded only when a page turns out to carry English (see ocrCanvas).
export const DEFAULT_LANGS = 'ara';

let assetsBase = null;
let assetsOverride = null;

// Accepts either a directory (the original names inside it) or an explicit map.
// A directory works for script/worker/core; the language files are addressed
// individually now, because a flat build has no directories to put them in.
export function setOcrAssetsBase(value) {
  if (!value) { assetsBase = null; assetsOverride = null; return; }
  if (typeof value === 'string') {
    assetsBase = String(value).replace(/[/]?$/, '/');
    assetsOverride = null;
    return;
  }
  assetsOverride = {
    script: value.script || '',
    worker: value.worker || '',
    core: value.core ? String(value.core).replace(/[/]?$/, '') : '',
    coreSimd: value.coreSimd || '',
    corePlain: value.corePlain || '',
    lang: value.lang ? String(value.lang).replace(/[/]?$/, '') : '',
    langs: value.langs || null
  };
  assetsBase = null;
}

// Deliberately no module-relative URL resolution here: the build inlines
// modules into a classic script, where that syntax is a parse error. Everything
// is either the self-hosted constant above or an explicit base the caller passes.
function documentRelative(path) {
  try { return new URL(path, document.baseURI).href; } catch (e) { return path; }
}

function trimSlash(value) { return String(value || '').replace(/[/]?$/, ''); }

// Where the engine is read from, resolved in one place. Every entry is an absolute
// URL: script and worker are files, core is one file per build (chosen by SIMD
// support), and each language is its own file.
export function ocrAssetUrls() {
  const o = assetsOverride;
  if (o) {
    const langs = {};
    const map = o.langs || {};
    for (const code of Object.keys(map)) langs[code] = documentRelative(map[code]);
    return {
      script: documentRelative(o.script || OCR_LOCAL.script),
      worker: documentRelative(o.worker || OCR_LOCAL.worker),
      coreSimd: o.coreSimd ? documentRelative(o.coreSimd) : '',
      corePlain: o.corePlain ? documentRelative(o.corePlain) : '',
      coreDir: o.core ? documentRelative(trimSlash(o.core)) : '',
      langs,
      langDir: o.lang ? documentRelative(trimSlash(o.lang)) : '',
      base: 'override'
    };
  }
  if (assetsBase) {
    const base = assetsBase;
    return {
      script: documentRelative(base + 'tesseract.min.js'),
      worker: documentRelative(base + 'worker.min.js'),
      coreSimd: '',
      corePlain: '',
      coreDir: documentRelative(trimSlash(base + 'core')),
      langs: {},
      langDir: documentRelative(trimSlash(base + 'lang')),
      base
    };
  }
  const langs = {};
  for (const code of Object.keys(OCR_LOCAL.lang)) langs[code] = documentRelative(OCR_LOCAL.lang[code]);
  return {
    script: documentRelative(OCR_LOCAL.script),
    worker: documentRelative(OCR_LOCAL.worker),
    coreSimd: documentRelative(OCR_LOCAL.coreSimd),
    corePlain: documentRelative(OCR_LOCAL.corePlain),
    coreDir: '',
    langs,
    langDir: '',
    base: 'local'
  };
}

export function ocrAssetsBase() {
  return ocrAssetUrls().base;
}

export function normalizeLangs(value) {
  const raw = typeof value === 'string' ? value.split('+') : (value || []);
  const out = [];
  for (const item of raw) {
    const code = String(item == null ? '' : item).trim();
    if (code && out.indexOf(code) < 0) out.push(code);
  }
  return out.length ? out : [DEFAULT_LANGS];
}

// The same test tesseract.js-core runs before it picks a build: a tiny module that
// only validates if the browser understands SIMD.
let simdFlag = null;
export function simdSupported() {
  if (simdFlag !== null) return simdFlag;
  try {
    simdFlag = typeof WebAssembly === 'object' && WebAssembly.validate(new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11
    ]));
  } catch (e) {
    simdFlag = false;
  }
  return simdFlag;
}

// tesseract accepts a directory for corePath and picks the file itself; when we
// hand it one exact file it uses that file. The local build hands it one file so a
// flat deploy needs no directories.
export function coreAssetUrl(urls) {
  const u = urls || ocrAssetUrls();
  if (simdSupported() && u.coreSimd) return u.coreSimd;
  if (!simdSupported() && u.corePlain) return u.corePlain;
  return u.coreDir;
}

// A build-time guard: names the engine file that is missing instead of failing
// later with a bare "no engine".
export async function checkOcrAssets(opts) {
  const o = opts || {};
  const urls = ocrAssetUrls();
  const langs = normalizeLangs(o.langs || DEFAULT_LANGS);
  const probes = [
    { name: 'script', url: urls.script },
    { name: 'worker', url: urls.worker },
    { name: 'core', url: coreAssetUrl(urls) }
  ];
  for (const code of langs) {
    const direct = urls.langs[code];
    probes.push({ name: 'lang-' + code, url: direct || (urls.langDir ? urls.langDir + '/' + code + '.traineddata.gz' : '') });
  }
  const missing = [];
  for (const probe of probes) {
    if (!probe.url) { missing.push({ name: probe.name, url: '', status: 0 }); continue; }
    try {
      const res = await fetch(probe.url, { method: 'GET', cache: 'no-store' });
      if (!res.ok) missing.push({ name: probe.name, url: probe.url, status: res.status });
    } catch (e) {
      missing.push({ name: probe.name, url: probe.url, status: 0 });
    }
  }
  return { ok: missing.length === 0, urls, missing };
}

let scriptPromise = null;
export function loadTesseract() {
  if (typeof window !== 'undefined' && window.Tesseract) return Promise.resolve(window.Tesseract);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    if (typeof document === 'undefined') { reject(new OcrError('ocr.noEngine')); return; }
    const s = document.createElement('script');
    const scriptUrl = ocrAssetUrls().script;
    s.src = scriptUrl;
    s.async = true;
    s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new OcrError('ocr.noEngine', { url: scriptUrl })));
    s.onerror = () => reject(new OcrError('ocr.noEngine', { url: scriptUrl }));
    document.head.appendChild(s);
  });
  scriptPromise.catch(() => { scriptPromise = null; });
  return scriptPromise;
}

// ---------- language models: fetch once, then hand them to tesseract's cache ----------
// tesseract keeps traineddata in IndexedDB (database 'keyval-store', store 'keyval',
// key './<lang>.traineddata') and reads that cache before it builds any URL. Writing
// the model into that same store is what lets the engine start with no network: the
// bytes come from our own file, cached by the service worker on the page side.
const IDB_NAME = 'keyval-store';
const IDB_STORE = 'keyval';
const langBytes = new Map();

function idbOpen() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('no indexedDB')); return; }
    let req;
    try { req = indexedDB.open(IDB_NAME); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => { try { req.result.createObjectStore(IDB_STORE); } catch (e) { /* exists */ } };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('indexedDB open failed'));
  });
}

function idbGet(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('indexedDB write aborted'));
  });
}

async function langBytesFor(code) {
  if (langBytes.has(code)) return langBytes.get(code);
  const url = ocrAssetUrls().langs[code];
  if (!url) throw new OcrError('ocr.noEngine', { url: code });
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new OcrError('ocr.noEngine', { url });
  }
  if (!res || !res.ok) throw new OcrError('ocr.noEngine', { url });
  const bytes = new Uint8Array(await res.arrayBuffer());
  langBytes.set(code, bytes);
  return bytes;
}

// Returns true when every requested model is in the cache tesseract reads.
async function seedLangCache(codes) {
  const need = codes.slice();
  const bytes = [];
  for (const code of need) bytes.push(await langBytesFor(code));
  let db;
  try { db = await idbOpen(); } catch (e) { return false; }
  try {
    for (let i = 0; i < need.length; i++) {
      const key = './' + need[i] + '.traineddata';
      const have = await idbGet(db, key);
      if (have && have.byteLength) continue;
      await idbPut(db, key, bytes[i]);
    }
    return true;
  } catch (e) {
    return false;
  } finally {
    try { db.close(); } catch (e) { /* already closed */ }
  }
}

let currentLogger = null;
let workerState = { key: '', promise: null };

// One worker per language set. Asking for a different set (ara → ara+eng) retires
// the old worker instead of silently reusing one that never loaded the model.
export async function getWorker(opts) {
  const o = opts || {};
  const codes = normalizeLangs(o.langs || DEFAULT_LANGS);
  const key = codes.join('+');
  if (workerState.key === key && workerState.promise) return workerState.promise;
  const previous = workerState;
  workerState = { key: '', promise: null };
  if (previous.promise) {
    try { const old = await previous.promise; await old.terminate(); } catch (e) { /* it never started */ }
  }
  const promise = (async () => {
    const T = await loadTesseract();
    const urls = ocrAssetUrls();
    let seeded = false;
    try { seeded = await seedLangCache(codes); } catch (e) { seeded = false; }
    const worker = await T.createWorker(key, 1, {
      workerPath: urls.worker,
      corePath: coreAssetUrl(urls),
      // A seeded cache is read before any URL is built, so langPath is only the
      // fallback for a browser that refused IndexedDB.
      langPath: seeded ? (urls.langDir || undefined) : OCR_CDN.lang,
      cacheMethod: seeded ? 'readOnly' : 'write',
      // Same-origin worker instead of a blob wrapper: a blob worker is not covered
      // by the service worker, and then its core script would miss the offline cache.
      workerBlobURL: false,
      logger: (m) => { if (currentLogger) currentLogger(m); }
    });
    await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '3' });
    return worker;
  })();
  workerState = { key, promise };
  promise.catch(() => { if (workerState.promise === promise) workerState = { key: '', promise: null }; });
  return promise;
}

export async function terminateWorker() {
  const state = workerState;
  workerState = { key: '', promise: null };
  if (!state.promise) return;
  try { const w = await state.promise; await w.terminate(); } catch (e) { /* ignore */ }
}

function collectWords(blocks) {
  const words = [];
  const lines = [];
  for (const b of blocks || []) {
    for (const p of b.paragraphs || []) {
      for (const l of p.lines || []) {
        const lineWords = [];
        for (const w of l.words || []) {
          const rec = { text: String(w.text || ''), conf: Number(w.confidence), bbox: w.bbox || null, line: lines.length };
          if (rec.text.trim()) { words.push(rec); lineWords.push(rec); }
        }
        if (lineWords.length) lines.push({ text: String(l.text || '').trim(), words: lineWords, bbox: l.bbox || null });
      }
    }
  }
  return { words, lines };
}

// tesseract.js v6 returns text only unless blocks are asked for explicitly.
async function recognizeOnce(canvas, o, codes) {
  const worker = await getWorker({ langs: codes.join('+') });
  currentLogger = typeof o.onProgress === 'function' ? o.onProgress : null;
  let data;
  try {
    const out = await worker.recognize(canvas, { rotateAuto: !!o.rotateAuto }, { text: true, blocks: true });
    data = out && out.data;
  } catch (e) {
    if (e && e.code) throw e;
    throw new OcrError('ocr.failed');
  } finally {
    currentLogger = null;
  }
  if (!data) throw new OcrError('ocr.failed');
  const { words, lines } = collectWords(data.blocks);
  return {
    text: String(data.text || '').replace(/\u00A0/g, ' ').trim(),
    confidence: Number(data.confidence) || 0,
    words,
    lines,
    engine: 'tesseract',
    langs: codes.join('+')
  };
}

const ARABIC_CHARS = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_CHARS = /[A-Za-z]/g;
const ENG_MIN_LATIN = 24;      // a few stray letters are noise, not a paragraph
const ENG_MIN_SHARE = 0.2;     // English has to be a real part of the page
const ENG_UNREADABLE = 25;     // below this tesseract is guessing, not reading
let engUpgradeSticky = false;  // once a document needs English, keep it for its pages

export function scriptMix(text) {
  const s = String(text || '');
  const arabic = (s.match(ARABIC_CHARS) || []).length;
  const latin = (s.match(LATIN_CHARS) || []).length;
  return { arabic, latin, total: arabic + latin };
}

// Two ways a page says it needs English. Either the Arabic reading already shows
// Latin words, or it shows a word it could not read at all: an English term
// ("resting membrane potential") comes back from the Arabic model as confident-
// looking Arabic nonsense, and only the English model reads it.
export function needsEnglish(mix, words) {
  if (mix.latin >= ENG_MIN_LATIN && mix.latin / Math.max(1, mix.total) >= ENG_MIN_SHARE) return true;
  for (const w of words || []) {
    if (Number.isFinite(w.conf) && w.conf < ENG_UNREADABLE) return true;
  }
  return false;
}

// The page is read with the Arabic model first; if it turns out to carry real
// English, it is read once more with ara+eng and the better reading is kept.
// A caller that passes `langs` gets exactly what it asked for.
export async function ocrCanvas(canvas, opts) {
  const o = opts || {};
  if (!canvas) throw new OcrError('ocr.noCanvas');
  const requested = normalizeLangs(o.langs || DEFAULT_LANGS);
  if (!o.langs && engUpgradeSticky && requested.indexOf('eng') < 0) {
    return recognizeOnce(canvas, o, requested.concat('eng'));
  }
  const first = await recognizeOnce(canvas, o, requested);
  if (o.langs || requested.indexOf('eng') >= 0) return first;
  const mix = scriptMix(first.text);
  if (!needsEnglish(mix, first.words)) return first;
  const both = await recognizeOnce(canvas, o, requested.concat('eng'));
  const mix2 = scriptMix(both.text);
  const better = mix2.latin > mix.latin || both.confidence > first.confidence + 3;
  if (!better) return first;
  engUpgradeSticky = true;
  return Object.assign(both, { upgradedFrom: requested.join('+') });
}

// ---------- image cleanup ----------
export function toGray(imageData) {
  const { data, width, height } = imageData;
  const gray = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = (data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114) | 0;
  }
  return gray;
}

export function otsuThreshold(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let bestVar = -1;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > bestVar) { bestVar = between; best = t; }
  }
  return best || 128;
}

// Skew by projection profile: rotate the sampling grid by each candidate
// angle and keep the one where ink concentrates in the fewest rows (text lines
// line up). A horizontal shear would leave every row sum unchanged, so this
// samples the rotated coordinates instead of shifting within a row.
export function estimateSkew(gray, width, height, opts) {
  const o = opts || {};
  const maxAngle = o.maxAngle == null ? 7 : o.maxAngle;
  const step = o.step == null ? 0.5 : o.step;
  const scale = Math.min(1, 400 / width);
  const w = Math.max(40, Math.floor(width * scale));
  const h = Math.max(40, Math.floor(height * scale));
  const bin = new Uint8Array(w * h);
  let ink = 0;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(height - 1, Math.floor(y / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(width - 1, Math.floor(x / scale));
      if (gray[sy * width + sx] < 128) { bin[y * w + x] = 1; ink++; }
    }
  }
  if (!ink || ink < w * 2) return 0;
  const cx = w / 2;
  const cy = h / 2;
  const score = (deg) => {
    const a = (deg * Math.PI) / 180;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    let total = 0;
    for (let y = 0; y < h; y++) {
      const dy = y - cy;
      let count = 0;
      for (let x = 0; x < w; x++) {
        const dx = x - cx;
        const xin = Math.round(dx * ca + dy * sa + cx);
        if (xin < 0 || xin >= w) continue;
        const yin = Math.round(-dx * sa + dy * ca + cy);
        if (yin < 0 || yin >= h) continue;
        if (bin[yin * w + xin]) count++;
      }
      total += count * count;
    }
    return total;
  };
  let bestDeg = 0;
  let bestScore = -1;
  const zero = score(0);
  for (let deg = -maxAngle; deg <= maxAngle + 1e-9; deg += step) {
    const sc = score(deg);
    if (sc > bestScore) { bestScore = sc; bestDeg = deg; }
  }
  if (!zero || bestScore < zero * 1.02) return 0;
  return Math.abs(bestDeg) < 0.4 ? 0 : Number(bestDeg.toFixed(2));
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function rotateCanvas(src, deg) {
  if (!deg) return src;
  const rad = (deg * Math.PI) / 180;
  const w = src.width;
  const h = src.height;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const out = makeCanvas(w * cos + h * sin, w * sin + h * cos);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(rad);
  ctx.drawImage(src, -w / 2, -h / 2);
  return out;
}

// Grayscale, then a soft contrast stretch around the Otsu threshold, then
// deskew. A hard binarisation loses the thin Arabic strokes on a clean render,
// so the default is a stretch; `binarize: true` is there for hard scans.
export function preprocess(canvas, opts) {
  const o = opts || {};
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h);
  const gray = toGray(img);
  const threshold = otsuThreshold(gray);
  const soft = o.soft == null ? 40 : o.soft;
  const lo = Math.max(0, threshold - soft);
  const hi = Math.min(255, threshold + soft);
  const span = Math.max(1, hi - lo);
  const out = ctx.createImageData(w, h);
  for (let i = 0, p = 0; p < gray.length; p++, i += 4) {
    let v;
    if (o.binarize) v = gray[p] > threshold ? 255 : 0;
    else v = Math.max(0, Math.min(255, Math.round(((gray[p] - lo) / span) * 255)));
    out.data[i] = v; out.data[i + 1] = v; out.data[i + 2] = v; out.data[i + 3] = 255;
  }
  const clean = makeCanvas(w, h);
  clean.getContext('2d').putImageData(out, 0, 0);
  let skew = 0;
  if (o.deskew !== false) {
    skew = estimateSkew(gray, w, h, o);
    if (skew) return { canvas: rotateCanvas(clean, skew), threshold, skew, width: w, height: h };
  }
  return { canvas: clean, threshold, skew, width: w, height: h };
}

// ---------- PDF pages and image files ----------
export async function renderPdfPage(page, opts) {
  const o = opts || {};
  let scale = o.scale || RENDER_SCALE;
  let viewport = page.getViewport({ scale });
  const pixels = viewport.width * viewport.height;
  if (pixels > MAX_PIXELS) {
    scale = scale * Math.sqrt(MAX_PIXELS / pixels);
    viewport = page.getViewport({ scale });
  }
  const canvas = makeCanvas(viewport.width, viewport.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  return canvas;
}

export async function ocrPdfPage(page, opts) {
  const o = opts || {};
  const canvas = await renderPdfPage(page, o);
  const pre = preprocess(canvas, o);
  const result = await ocrCanvas(pre.canvas, o);
  return Object.assign(result, { canvas: pre.canvas, source: canvas, skew: pre.skew, threshold: pre.threshold });
}

export async function canvasFromFile(file, opts) {
  const o = opts || {};
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch (e) { throw new OcrError('ocr.failed'); }
  const maxSide = o.maxSide || 2400;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = makeCanvas(bitmap.width * scale, bitmap.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  if (bitmap.close) bitmap.close();
  return canvas;
}

export async function ocrFile(file, opts) {
  const canvas = await canvasFromFile(file, opts);
  const pre = preprocess(canvas, opts);
  const result = await ocrCanvas(pre.canvas, opts);
  return Object.assign(result, { canvas: pre.canvas, source: canvas, skew: pre.skew, threshold: pre.threshold });
}

// ---------- vision pass, then arScore decides ----------
const VISION_PROMPT = 'انسخ كل النص الظاهر في هذه الصفحة كما هو، بالعربية والإنجليزية، سطرًا بسطر. '
  + 'لا تترجم، لا تلخص، لا تعلّق، ولا تضف أي كلمة من عندك. لو فيه جدول اكتب خلاياه مفصولة بشرطة — .';

export function canvasToBase64(canvas, mime, quality) {
  const url = canvas.toDataURL(mime || 'image/jpeg', quality == null ? 0.85 : quality);
  const comma = url.indexOf(',');
  return { base64: url.slice(comma + 1), mimeType: (mime || 'image/jpeg') };
}

// Asking "does this provider have a vision model" costs one discovery call, so
// the answer is cached per provider/model until the settings change.
let visionCache = { key: '', ok: false };

export async function visionReady(settings, signal) {
  const key = [settings && settings.provider, settings && settings.model, settings && settings.visionModel, settings && settings.apiKey ? 'key' : 'nokey'].join('|');
  if (visionCache.key === key) return visionCache.ok;
  const ok = await visionAvailable({ settings, signal });
  visionCache = { key, ok };
  return ok;
}

export function resetVisionCache() { visionCache = { key: '', ok: false }; }

export async function visionTranscribe(canvas, opts) {
  const o = opts || {};
  if (!o.settings || !o.settings.apiKey) throw new OcrError('err.noKey');
  const img = canvasToBase64(canvas, o.mime, o.quality);
  const text = await callVision({
    settings: o.settings,
    base64: img.base64,
    mimeType: img.mimeType,
    prompt: VISION_PROMPT,
    maxTokens: o.maxTokens || 3000,
    signal: o.signal
  });
  return String(text || '').replace(/\u00A0/g, ' ').trim();
}

let arScoreRef = null;
async function getArScore() {
  if (arScoreRef) return arScoreRef;
  try {
    const mod = await Promise.resolve(window.__a17mods['extract']);
    arScoreRef = mod.arScore;
  } catch (e) {
    arScoreRef = null;
  }
  return arScoreRef;
}

// Both readings of the same page; the more plausible Arabic wins. Tesseract
// wins ties because it is local, free and deterministic.
export async function decideBetween(candidate) {
  const tesseract = String(candidate.tesseract || '');
  const vision = String(candidate.vision || '');
  const arScore = await getArScore();
  if (!vision) return { text: tesseract, winner: 'tesseract', scores: { tesseract: arScore ? arScore(tesseract) : null, vision: null } };
  if (!tesseract) return { text: vision, winner: 'vision', scores: { tesseract: null, vision: arScore ? arScore(vision) : null } };
  if (!arScore) {
    return { text: tesseract, winner: 'tesseract', scores: { tesseract: null, vision: null } };
  }
  const st = arScore(tesseract);
  const sv = arScore(vision);
  // A vision model that lost half the page is not a better reading.
  const shortVision = vision.replace(/\s/g, '').length < tesseract.replace(/\s/g, '').length * 0.5;
  const winner = sv > st && !shortVision ? 'vision' : 'tesseract';
  return { text: winner === 'vision' ? vision : tesseract, winner, scores: { tesseract: st, vision: sv } };
}

// Full pipeline for one page: local OCR, optional vision, arScore, review model.
export async function ocrPageFull(source, opts) {
  const o = opts || {};
  const isPdfPage = !!(source && typeof source.getViewport === 'function');
  const base = isPdfPage
    ? await ocrPdfPage(source, o)
    : await ocrFile(source, o);
  let visionText = '';
  let visionError = '';
  let visionTried = false;
  if (o.settings && o.settings.apiKey && o.vision !== false) {
    // No vision model on this provider is not an error: the page is simply read
    // by the on-device engine, which is the normal path anyway.
    const ready = await visionReady(o.settings, o.signal);
    if (ready) {
      visionTried = true;
      try {
        visionText = await visionTranscribe(base.source || base.canvas, o);
      } catch (e) {
        visionError = e && e.code ? e.code : 'err.other';
      }
    }
  }
  const decided = await decideBetween({ tesseract: base.text, vision: visionText });
  const review = buildReview(base, { threshold: o.confidence || OCR_CONF, text: decided.text });
  return Object.assign(base, {
    text: decided.text,
    winner: decided.winner,
    scores: decided.scores,
    visionText,
    visionError,
    visionTried,
    review
  });
}

// pdf.js needs a worker script. The app sets it when it extracts a PDF; if this
// runs first, look for the file next to the page and fail loudly when it is not
// there instead of dying inside pdf.js.
async function ensurePdfWorker(lib, opts) {
  if (lib.GlobalWorkerOptions.workerSrc) return;
  const candidates = [];
  if (opts && opts.pdfWorkerSrc) candidates.push(String(opts.pdfWorkerSrc));
  candidates.push(documentRelative('vendor-pdf.worker.min.js'));
  candidates.push(documentRelative('assets/pdf.worker.min.js'));
  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: 'HEAD' });
      if (res.ok) { lib.GlobalWorkerOptions.workerSrc = url; return; }
    } catch (e) { /* try the next candidate */ }
  }
  throw new OcrError('ocr.failed', { detail: 'pdf.js worker not found — set pdfjsLib.GlobalWorkerOptions.workerSrc or pass opts.pdfWorkerSrc' });
}

// ---------- a whole PDF ----------
// For a PDF whose text layer is unusable (broken font maps, garbage glyphs):
// render each page and read it as an image. Accepts a File/Blob or an
// ArrayBuffer; pages can be limited with `pages: [1,2,5]`.
export async function ocrPdfFile(fileOrBuffer, opts) {
  const o = opts || {};
  const lib = typeof window !== 'undefined' ? window.pdfjsLib : null;
  if (!lib) throw new OcrError('ocr.failed', { detail: 'pdf.js is not loaded on the page' });
  await ensurePdfWorker(lib, o);
  let data;
  if (fileOrBuffer instanceof ArrayBuffer) data = new Uint8Array(fileOrBuffer);
  else if (fileOrBuffer && typeof fileOrBuffer.arrayBuffer === 'function') data = new Uint8Array(await fileOrBuffer.arrayBuffer());
  else throw new OcrError('ocr.failed', { detail: 'expected a File, Blob or ArrayBuffer' });

  let pdf;
  try {
    pdf = await lib.getDocument({ data, isEvalSupported: false }).promise;
  } catch (e) {
    const msg = String((e && e.message) || '');
    if (/password/i.test(msg)) throw new OcrError('err.pdfPassword');
    throw new OcrError('ocr.failed', { detail: 'the PDF could not be opened' });
  }

  const wanted = Array.isArray(o.pages) && o.pages.length ? new Set(o.pages) : null;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    if (wanted && !wanted.has(i)) continue;
    if (o.signal && o.signal.aborted) throw new OcrError('ocr.cancelled');
    if (typeof o.onStatus === 'function') o.onStatus(i, pdf.numPages);
    const page = await pdf.getPage(i);
    const res = await ocrPageFull(page, o);
    const chars = String(res.text || '').replace(/\s/g, '').length;
    const lowConfidence = Number.isFinite(res.confidence) && res.confidence < (o.unreadBelow == null ? 50 : o.unreadBelow);
    pages.push({
      page: i,
      text: res.text,
      chars,
      confidence: res.confidence,
      words: res.words.length,
      skew: res.skew,
      winner: res.winner,
      visionTried: !!res.visionTried,
      // A page a person should look at: nothing read, low mean confidence, or
      // words flagged under the review threshold.
      needsReview: chars === 0 || lowConfidence || !!(res.review && res.review.lowCount),
      review: res.review
    });
    if (page.cleanup) page.cleanup();
  }
  return {
    text: pages.map((x) => x.text).filter(Boolean).join('\n\n'),
    pages,
    numPages: pdf.numPages,
    langs: o.langs || DEFAULT_LANGS,
    empty: pages.every((x) => !String(x.text || '').replace(/\s/g, '').length)
  };
}

// ---------- review model: words below the threshold are marked ----------
export function buildReview(result, opts) {
  const o = opts || {};
  const threshold = o.threshold == null ? OCR_CONF : o.threshold;
  const text = o.text != null ? o.text : (result && result.text) || '';
  const words = (result && result.words) || [];
  const useWords = words.length > 0 && o.text == null;
  const segments = [];
  let lowCount = 0;
  if (useWords) {
    let lastLine = -1;
    for (const w of words) {
      const low = Number.isFinite(w.conf) && w.conf < threshold;
      if (low) lowCount++;
      const newLine = w.line !== lastLine;
      lastLine = w.line;
      const prev = segments[segments.length - 1];
      if (prev && prev.low === low) prev.text += (newLine ? '\n' : ' ') + w.text;
      else segments.push({ text: w.text, low });
    }
  } else {
    segments.push({ text, low: false });
  }
  return {
    text,
    segments,
    lowCount,
    wordCount: words.length,
    threshold,
    confidence: result ? result.confidence : 0,
    engine: result ? result.engine : '',
    hasWordBoxes: useWords
  };
}

// ---------- the human gate ----------
function hash(text) {
  let h = 0x811c9dc5;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(16);
}

// Generation is blocked until someone presses «أكدت النص» on this exact text.
// Same rule as the A10 clinic: machine-read text is not trusted until a human
// has seen it.
export const confirmGate = {
  required: false,
  confirmed: false,
  signature: '',
  require(text) {
    this.required = true;
    this.confirmed = false;
    this.signature = hash(text);
  },
  confirm(text) {
    if (!this.required) return true;
    if (hash(text) !== this.signature) {
      this.require(text);
      return false;
    }
    this.confirmed = true;
    return true;
  },
  reset() {
    this.required = false;
    this.confirmed = false;
    this.signature = '';
  },
  canGenerate(text) {
    if (!this.required) return true;
    return this.confirmed && hash(text) === this.signature;
  }
};

// Review panel: highlighted text, an editable copy, and the confirm button.
export function mountReviewPanel(opts) {
  const o = opts || {};
  const host = typeof o.mount === 'string' ? document.getElementById(o.mount) : o.mount;
  if (!host) return null;
  const review = o.review || buildReview({ text: o.text || '' });
  const threshold = review.threshold;
  host.innerHTML = '';
  host.classList.add('ocr-review');

  const head = document.createElement('p');
  head.className = 'hint';
  head.textContent = review.lowCount
    ? `مراجعة النص: ${review.lowCount} كلمة ثقتها أقل من ${threshold}٪ مظللة. صحّحها أو استبدل النص، ثم اضغط «أكدت النص» — مفيش توليد قبلها.`
    : `مراجعة النص: الثقة ${Math.round(review.confidence || 0)}٪، ومفيش كلمات تحت ${threshold}٪. راجعه ثم اضغط «أكدت النص».`;
  host.appendChild(head);

  const view = document.createElement('div');
  view.className = 'ocr-review-text';
  view.dir = 'rtl';
  view.style.whiteSpace = 'pre-wrap';
  view.style.maxHeight = '260px';
  view.style.overflow = 'auto';
  view.style.padding = '0.6rem 0.8rem';
  view.style.border = '1px solid rgba(165,54,39,.25)';
  view.style.borderRadius = '12px';
  view.style.lineHeight = '1.9';
  (review.segments || []).forEach((seg) => {
    if (seg.low) {
      const mark = document.createElement('mark');
      mark.textContent = seg.text + ' ';
      mark.style.background = 'rgba(220,180,60,.45)';
      mark.style.borderRadius = '3px';
      view.appendChild(mark);
    } else {
      view.appendChild(document.createTextNode(seg.text + ' '));
    }
  });
  host.appendChild(view);

  const area = document.createElement('textarea');
  area.className = 'field textarea';
  area.rows = 8;
  area.dir = 'rtl';
  area.value = review.text;
  area.style.marginTop = '0.5rem';
  host.appendChild(area);

  const row = document.createElement('div');
  row.style.display = 'flex';
  row.style.gap = '0.5rem';
  row.style.alignItems = 'center';
  row.style.marginTop = '0.5rem';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'primary';
  ok.textContent = 'أكدت النص';
  const status = document.createElement('span');
  status.className = 'status-line';
  row.appendChild(ok);
  row.appendChild(status);
  host.appendChild(row);

  confirmGate.require(review.text);
  status.textContent = 'التوليد مقفول لحد التأكيد.';

  const current = () => area.value;
  const sync = () => {
    if (confirmGate.confirmed && hashText(current()) !== confirmGate.signature) {
      confirmGate.require(current());
      status.textContent = 'النص اتغيّر بعد التأكيد — أكّده تاني.';
    }
  };
  area.addEventListener('input', sync);

  ok.addEventListener('click', () => {
    const text = current();
    const done = confirmGate.confirm(text);
    if (!done) { status.textContent = 'أكّد النص الحالي مرة تانية.'; return; }
    status.textContent = 'تم التأكيد — التوليد مفتوح.';
    if (o.onConfirm) o.onConfirm(text, review);
  });

  return { element: host, textarea: area, confirm: ok, status, review, gate: confirmGate };
}

function hashText(text) { return hash(text); }
