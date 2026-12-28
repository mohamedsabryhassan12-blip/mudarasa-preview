// A17 regression gate. Runs the app's real extraction/export modules in headless Chrome
// on the six fixtures and prints one row of numbers per fixture.
// usage: node gate.js [--app <app dir>] [--label <name>]
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const ROOT = '/workspace/a17/gate';
const APP = process.argv.includes('--app') ? process.argv[process.argv.indexOf('--app') + 1] : '/workspace/a17/a17-src/app';
const LABEL = process.argv.includes('--label') ? process.argv[process.argv.indexOf('--label') + 1] : 'build';
const FX = path.join(ROOT, 'fixtures');
const OUT = path.join(ROOT, 'out', LABEL);
fs.mkdirSync(OUT, { recursive: true });

const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.txt': 'text/plain', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.png': 'image/png' };

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = decodeURIComponent(req.url.split('?')[0]);
      let file = null;
      if (u === '/' || u === '/harness.html') file = path.join(ROOT, 'harness.html');
      else if (u.startsWith('/app/')) file = path.join(APP, u.slice(5));
      else if (u.startsWith('/assets/')) file = path.join(APP, u.slice(1));
      else if (u.startsWith('/vendor/')) file = path.join(APP, u.slice(1));
      else if (u.startsWith('/fx/')) file = path.join(FX, u.slice(4));
      if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nope'); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

// ---------- text metrics ----------
const TASH = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
function norm(s) {
  return String(s || '').normalize('NFKC').replace(TASH, '').replace(/\s+/g, ' ').trim();
}
function tokens(s) {
  return norm(s).split(/[^\p{L}\p{N}%\-]+/u).filter(Boolean);
}
function gtTokens(gt) { return tokens(gt); }
function latinTokens(gt) {
  const set = new Set();
  for (const t of gtTokens(gt)) if (/^[A-Za-z][A-Za-z0-9\-]{1,}$/.test(t)) set.add(t);
  return [...set];
}
function measure(gt, appText) {
  const g = gtTokens(gt);
  const gset = new Set(g);
  const a = tokens(appText);
  const aset = new Set(a);
  const joined = new Set();
  for (let i = 0; i + 1 < g.length; i++) {
    const j = g[i] + g[i + 1];
    if (j.length >= 4) joined.add(j);
  }
  const gluedList = [];
  for (const t of aset) if (joined.has(t) && !gset.has(t)) gluedList.push(t);
  const lat = latinTokens(gt);
  let exact = 0; const gluedInside = []; const lost = [];
  for (const term of lat) {
    if (aset.has(term)) { exact++; continue; }
    const hit = a.some((t) => t !== term && t.includes(term) && /[\u0600-\u06FF]/.test(t));
    if (hit) gluedInside.push(term); else lost.push(term);
  }
  // duplicated adjacent phrases (3-6 words repeated immediately)
  let dups = 0;
  for (let n = 3; n <= 6; n++) {
    for (let i = 0; i + 2 * n <= g.length; i++) {
      if (g.slice(i, i + n).join(' ') === g.slice(i + n, i + 2 * n).join(' ')) dups++;
    }
  }
  return {
    gtWords: g.length,
    coverage: g.length ? Math.round((a.length / g.length) * 1000) / 1000 : null,
    appWords: a.length,
    gluedWords: gluedList.length,
    gluedExamples: gluedList.slice(0, 6),
    latinDistinct: lat.length,
    latinExact: exact,
    latinGluedInside: gluedInside.length,
    latinGluedExamples: gluedInside.slice(0, 6),
    latinLost: lost.length,
    latinLostExamples: lost.slice(0, 6),
    dupPhrases: dups
  };
}

const UNITS = /(%|mg|ml|mcg|mmol|meq|kg|cm|mm|°|مجم|ملجم|مل|لتر|ملم|سم|كجم|كيلو|جرام|جرامات|متر|درجة|درجات|نبضة|نبضات|نفس|دقيقة|دقائق|ثانية|ثواني|ساعة|ساعات|يوم|أيام|اسبوع|أسبوع|شهر|سنة|سنوات|مرة|مرات|وحدة|وحدات|كالوري|سعر|جم)/i;
function valuesRows(rows) {
  if (!Array.isArray(rows)) return { rows: 0, bad: 0, examples: [] };
  let bad = 0; const examples = [];
  for (const r of rows) {
    const parts = [];
    if (r && typeof r === 'object') for (const k of Object.keys(r)) if (typeof r[k] === 'string' || typeof r[k] === 'number') parts.push(String(r[k]));
    else parts.push(String(r));
    const sentence = (r && typeof r === 'object' && (r.context || r.sentence || r.source))
      ? String(r.context || r.sentence || r.source)
      : (parts.slice().sort((x, y) => y.length - x.length)[0] || '');
    const val = (r && typeof r === 'object' && r.value !== undefined) ? String(r.value).trim() : '';
    const listMarker = /^[1-9]$/.test(val) && /^\s*[1-9]\s*[-.)]/.test(sentence);
    const hasNum = /\d/.test(sentence);
    const hasUnit = UNITS.test(sentence);
    if (listMarker || !(hasNum && hasUnit)) { bad++; if (examples.length < 5) examples.push((listMarker ? '[list] ' : '') + sentence.slice(0, 70)); }
  }
  return { rows: rows.length, bad, examples };
}

function pdfLatin(pdfPath) {
  try {
    const out = execFileSync('python3', ['-c', `
import sys, pymupdf, re
d = pymupdf.open(sys.argv[1])
t = "".join(p.get_text() for p in d)
print(len(re.findall(r"[A-Za-z]", t)), len(re.findall(r"%", t)), len(re.findall(r"[()]", t)), len(re.findall(r"[\\u0600-\\u06FF]", t)), d.page_count)
`, pdfPath], { encoding: 'utf8' });
    const [latin, pct, paren, arabic, pages] = out.trim().split(/\s+/).map(Number);
    return { latin, pct, paren, arabic, pages };
  } catch (e) { return { error: String(e.message).slice(0, 200) }; }
}

(async () => {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none']
  });
  const page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.error('  [page]', m.text().slice(0, 200)); });
  const fixtures = fs.readdirSync(FX).filter((f) => !f.startsWith('.')).sort();
  const results = [];
  for (const f of fixtures) {
    await page.goto(base + '/', { waitUntil: 'load' });
    await page.waitForFunction('window.__ready === true', { timeout: 30000 });
    let r;
    try {
      r = await page.evaluate((n) => window.runGate(n), f);
    } catch (e) {
      r = { name: f, err: 'evaluate: ' + String(e.message).slice(0, 300) };
    }
    const row = { fixture: f, label: LABEL };
    const gtPath = path.join(ROOT, 'gt', f.replace(/\.[^.]+$/, '') + '.txt');
    const gt = fs.existsSync(gtPath) ? fs.readFileSync(gtPath, 'utf8') : '';
    if (r.err) {
      row.error = r.err;
    } else {
      row.pages = r.pages;
      row.chars = (r.text || '').length;
      row.blocks = (r.blocks || []).length;
      row.headings = (r.blocks || []).filter((b) => /^h[1-3]$/.test(b.type)).length;
      row.sections = r.sections;
      const m = measure(gt, r.text || '');
      Object.assign(row, m);
      const v = valuesRows(r.values);
      row.valueRows = v.rows;
      row.valueRowsBad = v.bad;
      row.valueBadExamples = v.examples;
      row.glossary = Array.isArray(r.glossary) ? r.glossary.length : (r.glossary && r.glossary.terms ? r.glossary.terms.length : null);
      if (r.pdfB64) {
        const p = path.join(OUT, f.replace(/\.[^.]+$/, '') + '.export.pdf');
        fs.writeFileSync(p, Buffer.from(r.pdfB64, 'base64'));
        row.pdf = pdfLatin(p);
        delete r.pdfB64;
      } else row.pdf = { error: r.pdfErr || 'no pdf' };
    }
    fs.writeFileSync(path.join(OUT, f.replace(/\.[^.]+$/, '') + '.raw.json'), JSON.stringify(r, null, 1));
    results.push(row);
  }
  await browser.close();
  srv.close();
  fs.writeFileSync(path.join(OUT, 'gate.json'), JSON.stringify(results, null, 1));
  const cols = ['fixture', 'pages', 'chars', 'coverage', 'headings', 'sections', 'dupPhrases', 'gluedWords', 'latinDistinct', 'latinExact', 'latinGluedInside', 'latinLost', 'valueRows', 'valueRowsBad', 'pdfLatin', 'error'];
  console.log(cols.join('\t'));
  for (const r of results) {
    console.log([r.fixture, r.pages ?? '', r.chars ?? '', r.coverage ?? '', r.headings ?? '', r.sections ?? '', r.dupPhrases ?? '', r.gluedWords ?? '', r.latinDistinct ?? '', r.latinExact ?? '', r.latinGluedInside ?? '', r.latinLost ?? '', r.valueRows ?? '', r.valueRowsBad ?? '', r.pdf && r.pdf.latin !== undefined ? r.pdf.latin : '', r.error || ''].join('\t'));
  }
})();
