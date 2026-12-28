// First-load weight and time on a throttled connection, for two flat builds.
// usage: node measure.js <distA> <distB>
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.gz': 'application/gzip', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.txt': 'text/plain' };

function serve(dir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let u = decodeURIComponent(req.url.split('?')[0]);
      if (u === '/') u = '/index.html';
      const f = path.join(dir, u);
      if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function run(browser, dir, profile) {
  const srv = await serve(dir);
  const base = `http://127.0.0.1:${srv.address().port}/`;
  const page = await browser.newPage();
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Network.emulateNetworkConditions', profile);
  let bytes = 0, requests = 0;
  const byType = {};
  page.on('response', async (r) => {
    try {
      const h = r.headers();
      const len = Number(h['content-length'] || 0);
      bytes += len; requests++;
      const t = (h['content-type'] || '').split(';')[0];
      byType[t] = (byType[t] || 0) + len;
    } catch (e) {}
  });
  const t0 = Date.now();
  await page.goto(base, { waitUntil: 'load', timeout: 120000 });
  const loadMs = Date.now() - t0;
  // let the service worker install and warm whatever it warms
  await new Promise((r) => setTimeout(r, 30000));
  const t = await page.evaluate(async () => {
    const n = performance.getEntriesByType('navigation')[0] || {};
    const res = performance.getEntriesByType('resource') || [];
    const sum = (a) => a.reduce((x, e) => x + (e.transferSize || 0), 0);
    const sw = await navigator.serviceWorker.getRegistrations().then((r) => r.length).catch(() => -1);
    let cached = { entries: 0, bytes: 0, names: [] };
    try {
      const keys = await caches.keys();
      for (const k of keys) {
        const c = await caches.open(k);
        const reqs = await c.keys();
        for (const r of reqs) {
          const res = await c.match(r);
          const b = res ? Number(res.headers.get('content-length') || 0) : 0;
          cached.entries++; cached.bytes += b; if (cached.names.length < 40) cached.names.push(r.url.split('/').pop());
        }
      }
    } catch (e) {}
    return {
      dcl: Math.round(n.domContentLoadedEventEnd || 0), load: Math.round(n.loadEventEnd || 0),
      fcp: Math.round((performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime || 0),
      navBytes: n.transferSize || 0, resBytes: sum(res), resCount: res.length, swRegs: sw,
      cached,
      biggest: res.sort((a, b) => (b.transferSize || 0) - (a.transferSize || 0)).slice(0, 6).map((e) => [e.name.split('/').pop(), e.transferSize || 0])
    };
  });
  await page.close();
  srv.close();
  return { dir: path.basename(path.dirname(dir)) + '/' + path.basename(dir), profile: profile.label || 'custom', requests, loadMs, ...t };
}

(async () => {
  const dirs = process.argv.slice(2);
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const profiles = [{ label: process.env.PROFILE || 'Fast3G', offline: false, latency: 562, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 }];
  for (const p of profiles) {
    for (const d of dirs) {
      const r = await run(browser, d, p);
      console.log(JSON.stringify(r));
    }
  }
  await browser.close();
})();
