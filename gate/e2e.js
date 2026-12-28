// End-to-end check of the DEPLOYED preview: open a lecture the way a student would,
// generate the outputs in local mode, read what comes out, export the PDF.
// usage: node e2e.js <url> <fixture> <label>
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const URL_ = process.argv[2] || 'https://mohamedsabryhassan12-blip.github.io/mudarasa-preview/';
const FIXTURE = process.argv[3];
const LABEL = process.argv[4] || path.basename(FIXTURE || 'run').replace(/\.[^.]+$/, '');
const OUT = '/workspace/a17/gate/e2e';
const DL = path.join(OUT, 'downloads', LABEL);
fs.mkdirSync(DL, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function visible(page, sel) {
  return page.evaluate((s) => {
    const e = document.querySelector(s);
    if (!e) return false;
    const st = getComputedStyle(e);
    return st.display !== 'none' && st.visibility !== 'hidden' && e.getBoundingClientRect().height > 0;
  }, sel);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const cdp = await page.target().createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DL });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e.message).slice(0, 160)));

  const t0 = Date.now();
  await page.goto(URL_, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => {
    const v = document.querySelector('#bootVeil');
    return !v || getComputedStyle(v).display === 'none' || getComputedStyle(v).opacity === '0';
  }, { timeout: 60000 }).catch(() => {});
  const bootMs = Date.now() - t0;

  // consent, if the app asks once
  if (await visible(page, '#consentModal')) {
    await page.click('#consentOk').catch(() => {});
    await sleep(300);
  }

  const report = { label: LABEL, url: URL_, fixture: FIXTURE, bootMs, steps: [] };

  if (FIXTURE) {
    const input = await page.$('#fileInput');
    await input.uploadFile(FIXTURE);
    // wait for the extracted pane (or an error)
    const t1 = Date.now();
    let state = 'timeout';
    for (let i = 0; i < 240; i++) {
      if (await visible(page, '#paneExtracted')) { state = 'extracted'; break; }
      if (await visible(page, '#errUpload')) {
        const txt = await page.$eval('#errUpload', (e) => e.innerText.trim());
        if (txt) { state = 'error: ' + txt.slice(0, 200); break; }
      }
      await sleep(1000);
    }
    report.extractMs = Date.now() - t1;
    report.extractState = state;
    if (state === 'extracted') {
      report.title = await page.$eval('#titleInput', (e) => e.value).catch(() => null);
      report.previewChars = await page.evaluate(() => {
        const a = document.querySelector('#previewArea');
        return a ? (a.innerText || '').length : 0;
      });
      report.ocrButtonVisible = await visible(page, '#ocrBtn');

      // generate in local mode (no key), the way a student with no API key would
      const t2 = Date.now();
      await page.click('#processBtn').catch(() => {});
      let done = false;
      for (let i = 0; i < 240; i++) {
        if (await visible(page, '#results')) { done = true; break; }
        await sleep(1000);
      }
      report.genMs = Date.now() - t2;
      report.generated = done;
      if (done) {
        await sleep(1500);
        report.outputs = await page.evaluate(() => {
          const tabs = Array.from(document.querySelectorAll('#resultsTabs [role=tab], #resultsTabs button')).map((b) => b.innerText.trim()).filter(Boolean);
          const panels = {};
          document.querySelectorAll('#panels [data-key], #panels section').forEach((p) => {
            const k = p.getAttribute('data-key') || p.id || 'panel';
            const txt = (p.innerText || '').trim();
            if (txt) panels[k] = txt.slice(0, 1800);
            if (/mcq/i.test(k)) {
              panels.__questions = Array.from(p.querySelectorAll('.q-card')).map((c) => {
                const stem = (c.querySelector('.q-stem') || {}).innerText || '';
                const opts = Array.from(c.querySelectorAll('.q-opts li')).map((li) => ({
                  text: (li.innerText || '').replace(/^[أ-ي]\s*/, '').trim(),
                  correct: li.getAttribute('data-correct') === '1'
                }));
                const why = (c.querySelector('.q-why') || {}).innerText || '';
                return { stem: stem.trim(), options: opts, explanation: why.trim() };
              });
            }
          });
          const res = document.querySelector('#results');
          return { tabs, panels, resultsText: res ? (res.innerText || '').slice(0, 4000) : '' };
        });
        await page.screenshot({ path: path.join(OUT, LABEL + '-results.png'), fullPage: false });
        // export the text PDF, if the control exists
        if (await visible(page, '#expPdf')) {
          await page.click('#expPdf').catch(() => {});
          await sleep(6000);
        }
      }
    }
    await page.screenshot({ path: path.join(OUT, LABEL + '-extract.png'), fullPage: false });
  } else {
    await page.screenshot({ path: path.join(OUT, LABEL + '-home.png'), fullPage: false });
    report.homeText = await page.evaluate(() => (document.body.innerText || '').slice(0, 800));
  }

  report.errors = errors.slice(0, 8);
  report.files = fs.readdirSync(DL);
  fs.writeFileSync(path.join(OUT, LABEL + '.json'), JSON.stringify(report, null, 1));
  console.log(JSON.stringify({ label: LABEL, bootMs, extractState: report.extractState, extractMs: report.extractMs, generated: report.generated, genMs: report.genMs, title: report.title, previewChars: report.previewChars, downloads: report.files, errors: report.errors }));
  await browser.close();
})();
