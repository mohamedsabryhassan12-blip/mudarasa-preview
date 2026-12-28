// Acceptance checks on an end-to-end run: is the FIRST SCREEN a student opens usable?
// Reads the JSON that e2e.js wrote and prints a verdict per check, with the evidence line.
// usage: node accept.js f3 f5 f1 f4
const fs = require('fs');
const OUT = '/workspace/a17/gate/e2e';

const FURNITURE = /(page\s*\d+|institute|university|faculty|department|www\.|@|twitter|instagram|telegram|whatsapp|doctor hypo|^lecture\s*\d*\s*$)/i;
const UI_LABELS = new Set(['open', 'blood', 'close', 'next', 'back', 'copy', 'menu', 'search', 'list', 'map', 'print', 'share', 'download']);
const BULLET_START = /^[\s\u2022\u25cf\u25aa●–—\-*·❖]|^[A-Za-z]\)\s|^[\u0660-\u0669\d]{1,2}\s*[-.)]\s/;

function norm(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

function checkTitle(t) {
  const s = norm(t);
  if (!s) return { ok: false, why: 'no title' };
  if (FURNITURE.test(s)) return { ok: false, why: 'title looks like page furniture: «' + s.slice(0, 60) + '»' };
  if (s.length < 6) return { ok: false, why: 'title too short: «' + s + '»' };
  // a title made of OCR noise is not a title: reuse the noise proxy on it alone
  const toks = s.split(/\s+/).filter(Boolean);
  const odd = toks.filter((t) => {
    const ar = (t.match(/[\u0621-\u064A]/g) || []).length;
    return ar > 0 && (ar < 3 || /[\u064B-\u0652]/.test(t));
  }).length;
  if (toks.length <= 4 && odd === toks.length) return { ok: false, why: 'title looks like OCR noise: «' + s + '»' };
  return { ok: true, why: '«' + s.slice(0, 70) + '»' };
}

function checkSummary(text) {
  const body = norm(text).replace(/^الملخص\s*نسخ\s*مولّد من نص المحاضرة — وضع بدون مفتاح/, '');
  const head = body.slice(0, 120);
  if (!head) return { ok: false, why: 'empty summary' };
  if (BULLET_START.test(head)) return { ok: false, why: 'opens with a bullet or fragment: «' + head.slice(0, 70) + '»' };
  const firstStop = body.search(/[.!؟?]\s/);
  if (firstStop === -1 || firstStop > 320) return { ok: false, why: 'no sentence ends in the first 320 chars: «' + head.slice(0, 70) + '»' };
  return { ok: true, why: '«' + body.slice(0, 70) + '…»' };
}

function checkBlanks(questions) {
  if (!Array.isArray(questions) || !questions.length) return { ok: false, why: 'no blank cards generated' };
  const bad = []; const warnings = [];
  for (const q of questions) {
    const stem = norm(q.stem);
    const ans = norm((q.options.find((o) => o.correct) || {}).text || '');
    const clean = ans.replace(/[^\u0600-\u06FFA-Za-z]/g, '');
    if (!stem.includes('______')) bad.push('stem has no blank: «' + stem.slice(0, 40) + '»');
    if (!clean) bad.push('no correct option text');
    else if (UI_LABELS.has(clean.toLowerCase())) bad.push('answer is a UI label: «' + clean + '»');
    else if (/^[\u0660-\u0669\d]{1,2}$/.test(clean)) bad.push('answer is a list number: «' + clean + '»');
    else if (clean.length < 3) bad.push('answer too short: «' + clean + '»');
    if (!q.explanation) bad.push('no explanation for «' + ans + '»');
    // a question whose distractors are in another script can be answered without knowing anything
    const script = (t) => (/[\u0600-\u06FF]/.test(t) ? 'ar' : /[A-Za-z]/.test(t) ? 'lat' : 'other');
    const ansScript = script(ans);
    const mixed = (q.options || []).filter((o) => o.text && script(o.text) !== ansScript && script(o.text) !== 'other');
    if (mixed.length) warnings.push('options in another script: ' + mixed.map((o) => '«' + o.text + '»').join(', '));
    const uiOpt = (q.options || []).filter((o) => UI_LABELS.has(norm(o.text).toLowerCase()));
    if (uiOpt.length) bad.push('option is an app label: ' + uiOpt.map((o) => '«' + o.text + '»').join(', '));
  }
  if (bad.length) return { ok: false, why: bad.length + ' problems in ' + questions.length + ' cards (' + bad.slice(0, 3).join('; ') + ')' };
  return { ok: true, why: questions.length + ' cards, every answer is a content word with an explanation' + (warnings.length ? ' — warnings: ' + warnings.slice(0, 2).join('; ') : '') };
}

function checkReadable(text) {
  // a crude but honest proxy: share of tokens that look like real words rather than OCR noise
  const toks = norm(text).split(/\s+/).filter((t) => t.length > 1);
  if (!toks.length) return { ok: false, why: 'no text' };
  let odd = 0;
  for (const t of toks) {
    const arabic = (t.match(/[\u0621-\u064A]/g) || []).length;
    const latin = (t.match(/[A-Za-z]/g) || []).length;
    const digits = (t.match(/[0-9\u0660-\u0669]/g) || []).length;
    const other = t.length - arabic - latin - digits;
    const mixed = arabic > 0 && latin > 0;
    if ((arabic > 0 && arabic < 3) || other / t.length > 0.34 || (mixed && Math.min(arabic, latin) < 3)) odd++;
  }
  const share = odd / toks.length;
  return { ok: share < 0.2, why: Math.round(share * 100) + '% of ' + toks.length + ' tokens look like noise' };
}

const labels = process.argv.slice(2);
const rows = [];
for (const l of labels) {
  const f = `${OUT}/${l}.json`;
  if (!fs.existsSync(f)) { rows.push({ label: l, error: 'no run' }); continue; }
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  const panels = (d.outputs && d.outputs.panels) || {};
  const row = {
    label: l,
    opened: d.extractState,
    title: checkTitle(d.title),
    summary: checkSummary(panels.summary || ''),
    blanks: checkBlanks(panels.__questions || []),
    readable: checkReadable((panels.summary || '') + ' ' + (panels.mindmap || ''))
  };
  row.pass = row.opened === 'extracted' && row.title.ok && row.summary.ok && row.blanks.ok && row.readable.ok;
  rows.push(row);
}
for (const r of rows) {
  if (r.error) { console.log(`${r.label}: ${r.error}`); continue; }
  console.log(`\n${r.label}  ${r.pass ? 'PASS' : 'FAIL'}  (opened: ${r.opened})`);
  for (const k of ['title', 'summary', 'blanks', 'readable']) console.log(`  ${r[k].ok ? 'ok  ' : 'FAIL'} ${k}: ${r[k].why}`);
}
fs.writeFileSync(`${OUT}/acceptance.json`, JSON.stringify(rows, null, 1));
