/* مُدارسة service worker.
 *
 * - One document entry ('./'), so a visit stores the app once, not twice.
 * - Precache is per file and fails loudly: a missing file fails the install instead of
 *   leaving an empty cache behind.
 * - Navigations are network-first with a timeout, so a slow network falls back to the
 *   cached app instead of a blank screen.
 * - Everything else is cache-first with a background revalidate.
 * - VERSION is stamped from the build contents, so every deploy gets a fresh cache.
 *
 * Install stays shell-only: a first visit must not pay 3 MB before it can paint.
 * The engines the app promises (PDF, DOCX, ZIP, the camera scanner) are warmed
 * right after activation instead. They used to be cached only at the moment of
 * first use, so a student who opened the app once online and then went offline
 * hit a failed engine load the first time they uploaded a PDF.
 */
const VERSION = '9772bf35e593';
const CACHE = 'a17-' + VERSION;
const SHELL = ["./","manifest.webmanifest","boot.js","icon-192.png","icon-512.png","camera.js","ocr.js"];
// Warmed after activation (best effort): the PDF export fonts. Never part of install,
// so a first visit does not pay for them.
const DEFERRED = ["vendor-DejaVuSans.ttf","vendor-NotoSansArabic-Regular.ttf","vendor-bidi.min.js","vendor-fontkit.umd.min.js"];
// The file engines, warmed after activation in the same pass. Paths are listed for
// both layouts: the flat build renames 'vendor/x.js' to 'vendor-x.js', and sw.js is
// written as-is, so the layout is detected from the stamped DEFERRED list below.
const ENGINES_FLAT = [
  "vendor-pdf.min.js",
  "vendor-pdf.worker.min.js",
  "vendor-mammoth.browser.min.js",
  "vendor-jszip.min.js",
  "vendor-jscanify.js",
  "vendor-ocr-ara.traineddata.gz",
  "vendor-ocr-core-simd-lstm.wasm.js",
  "vendor-ocr-tesseract.min.js",
  "vendor-ocr-worker.min.js"
];
const ENGINES_DIR = [
  "./vendor/pdf.min.js",
  "./vendor/pdf.worker.min.js",
  "./vendor/mammoth.browser.min.js",
  "./vendor/jszip.min.js",
  "./vendor/jscanify.js",
  "./vendor/ocr-ara.traineddata.gz",
  "./vendor/ocr-core-simd-lstm.wasm.js",
  "./vendor/ocr-tesseract.min.js",
  "./vendor/ocr-worker.min.js"
];
const DOCUMENT_KEY = SHELL[0];
const NETWORK_TIMEOUT = 3500;
const WARM_DELAY = 1500;

const OFFLINE_HTML = `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>مُدارسة</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#F6F2EA;color:#27211B;font-family:system-ui,Tahoma,sans-serif;text-align:center;padding:24px">
<div><p style="font-size:1.1rem;margin:0 0 8px">لا يوجد اتصال الآن.</p>
<p style="color:#70665C;font-size:.9rem;margin:0">افتح التطبيق مرة واحدة وأنت متصل، وبعدها تشتغل قراءة PDF وWord وZIP دون اتصال. قراءة الصور بالكاميرا تحتاج أول استخدام وأنت متصل.</p></div>
</body></html>`;

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
  ]);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const failures = [];
    for (const url of SHELL) {
      try {
        await cache.add(new Request(url, { cache: 'reload' }));
      } catch (err) {
        failures.push(url + ' (' + ((err && err.message) || 'failed') + ')');
      }
    }
    if (failures.length) {
      // Loud on purpose: a half-cached shell is worse than no service worker at all.
      console.error('[a17/sw] precache failed:', failures.join(' | '));
      await caches.delete(CACHE);
      throw new Error('precache failed: ' + failures.join(' | '));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('a17-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
  event.waitUntil(warmDeferred());
});

function engines() {
  if (DEFERRED.length && !/^\.\/vendor\//.test(DEFERRED[0])) return ENGINES_FLAT;
  return ENGINES_DIR;
}

// A metered or 2G connection keeps its data: the engines are warmed on a later
// visit instead, and anything the student actually uses is still cached on use.
function metered() {
  const c = self.navigator && self.navigator.connection;
  if (!c) return false;
  if (c.saveData) return true;
  return c.effectiveType === 'slow-2g' || c.effectiveType === '2g';
}

async function warm(urls) {
  const cache = await caches.open(CACHE);
  for (const url of urls) {
    try {
      if (await cache.match(url)) continue;
      const res = await fetch(url, { cache: 'reload' });
      if (res && res.status === 200 && res.type === 'basic') await cache.put(url, res);
    } catch (err) { /* offline now, or killed mid-warm: the next online visit finishes it */ }
  }
}

async function warmDeferred() {
  if (metered()) return;
  await new Promise((resolve) => setTimeout(resolve, WARM_DELAY));
  if (DEFERRED.length) await warm(DEFERRED);
  await warm(engines());
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // provider calls never touch the cache

  if (req.mode === 'navigate') {
    event.respondWith(navigate(req));
    return;
  }
  event.respondWith(asset(event, req));
});

async function navigate(req) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await withTimeout(fetch(req), NETWORK_TIMEOUT);
    if (fresh && fresh.ok) {
      cache.put(DOCUMENT_KEY, fresh.clone());
      return fresh;
    }
    throw new Error('HTTP ' + (fresh ? fresh.status : 'no response'));
  } catch (err) {
    const hit = (await cache.match(DOCUMENT_KEY)) || (await cache.match('./index.html'));
    if (hit) return hit;
    return new Response(OFFLINE_HTML, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

async function asset(event, req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) {
    event.waitUntil(revalidate(cache, req));
    return hit;
  }
  try {
    const fresh = await withTimeout(fetch(req), NETWORK_TIMEOUT);
    if (fresh && fresh.status === 200 && fresh.type === 'basic') cache.put(req, fresh.clone());
    return fresh;
  } catch (err) {
    return Response.error();
  }
}

async function revalidate(cache, req) {
  try {
    const fresh = await fetch(req);
    if (fresh && fresh.status === 200 && fresh.type === 'basic') await cache.put(req, fresh);
  } catch (err) { /* offline: the cached copy stands */ }
}
