// Arabic-aware text utilities: numbers, plurals, sentence splitting, key terms.

const AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

export function toArabicDigits(str) {
  return String(str).replace(/[0-9]/g, (d) => AR_DIGITS[+d]);
}

export function fmtNum(n, lang = 'ar') {
  const v = Number(n) || 0;
  if (lang === 'ar') {
    const s = v.toLocaleString('en-US');
    return toArabicDigits(s).replace(/,/g, '\u066C');
  }
  return v.toLocaleString('en-US');
}

function pluralIndex(n) {
  const v = Math.abs(Math.round(n));
  if (v === 0) return 0;
  if (v === 1) return 1;
  if (v === 2) return 2;
  const m = v % 100;
  if (m >= 3 && m <= 10) return 3;
  return 4;
}

export function countOf(n, unitKey, lang, dict) {
  const forms = dict[unitKey] || dict['unit.item'];
  const idx = lang === 'ar' ? pluralIndex(n) : (Math.abs(n) === 1 ? 1 : 3);
  return String(forms[idx]).replace('{n}', fmtNum(n, lang));
}

// Tashkeel and tatweel removal, letter normalisation for matching only.
const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08E1]/g;

export function stripTashkeel(s) { return String(s).replace(TASHKEEL, ''); }

export function normalizeAr(s) {
  return stripTashkeel(String(s))
    .replace(/[\u0623\u0625\u0622\u0671\u0672\u0673]/g, '\u0627')
    .replace(/\u0649/g, '\u064A')
    .replace(/\u0624/g, '\u0648')
    .replace(/\u0626/g, '\u064A')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u0640/g, '')
    .toLowerCase();
}

// \p{M} keeps Arabic diacritics inside their letter, so «تُلاحظ» is one token
// and a cloze blank can never land in the middle of a word.
let WORD_RE;
try { WORD_RE = new RegExp('[\\p{L}\\p{M}\\p{N}]+', 'gu'); }
catch (e) { WORD_RE = new RegExp('[a-z0-9\u0621-\u064A]+', 'gi'); }

export function tokenize(s) {
  const out = String(s).match(WORD_RE);
  return out ? out.map((w) => normalizeAr(w)) : [];
}

export const AR_STOP = new Set(('من في على إلى عن مع هذا هذه ذلك تلك التي الذي الذين اللاتي هو هي هم هن أنا نحن أن إن كان كانت يكون تكون '
  + 'قد لقد ما لا لم لن هل ثم أو و بل لكن حتى إذا كل بعض غير بين كما عند لدى منذ خلال بعد قبل فوق تحت أمام خلف حول دون سوف '
  + 'أي أيها به بها له لها فيه فيها عليه عليها منه منها إليه إليها أنه أنها وهو وهي وكان وكذلك أيضا أيضاً جدا جدًا فقط حيث كيف متى أين '
  + 'لماذا ماذا هناك هنا الآن اليوم أمس غدا غدًا كذلك عليهِ لها بهِ ذات ذو نفس مثل نحو إلا الا سوى بينما عندما لأن لأنه لأنها كي لكي '
  + 'the a an of in on at to for with and or but is are was were be been being this that these those it its as by from not no '
  + 'we you they he she i can could should would will may might must do does did have has had if then than so such into over '
  + 'under about after before between both each other more most some any all not only also very much many').split(/\s+/));

export function contentTokens(s) {
  return tokenize(s).filter((w) => w.length > 2 && !AR_STOP.has(w));
}

// Sentence splitting without lookbehind (works on older mobile browsers).
const TERMINATORS = '.!?\u061F\u2026\u06D4';
const CLOSERS = '"\u00BB\u201D\u2019)]}';

// PDF and slide text often glues the full stop to the next word, or floats it
// free of the word it belongs to. Both break sentence splitting, so repair the
// text first: a stray space before a terminator is dropped, and a terminator
// glued to a letter gets the space it lost. Decimals (36.5) are left alone.
export function repairTerminators(text, opts = {}) {
  // arabicOnly: a PDF reconstruction loses the space between a full stop and
  // the Arabic word that follows it, but a Latin abbreviation keeps its dots
  // ("e.g.", "S.C.U", "Dr."). On extraction output only the Arabic side is
  // repaired, so no abbreviation is ever rewritten.
  const next = opts.arabicOnly ? '(?=[\u0600-\u06FF])' : '(?=[^\d\s])';
  return String(text)
    .replace(/[ \t\u00A0]+([.!?\u061F\u2026\u06D4])/g, '$1')
    .replace(new RegExp('([^\d\s])([.!?\u061F\u2026\u06D4])' + next, 'g'), '$1$2 ')
    .replace(new RegExp('([\d])([.!?\u061F\u2026\u06D4])' + next, 'g'), '$1$2 ');
}

// A producer that leaves neither a space glyph nor a gap fuses two words into
// one token ("الفحص الطبيللدم", "تناولالفول"). No rule splits every fused token
// safely, so the document is its own dictionary, exactly as it is for lam-alef:
// a token is split only when both halves are used as words of their own at
// least twice in the same text, and the fused token itself is not.
export function repairGluedWords(text) {
  const src = String(text);
  const words = src.match(/[ء-ي]{6,}/g) || [];
  if (!words.length) return src;
  const seen = new Map();
  for (const w of src.match(/[ء-ي]+/g) || []) seen.set(w, (seen.get(w) || 0) + 1);
  const cache = new Map();
  return repairScriptBoundaries(src).replace(/[ء-ي]+/g, (word) => {
    if (cache.has(word)) return cache.get(word);
    let out = word;
    if (word.length >= 8 && (seen.get(word) || 0) <= 1) {
      for (let i = 3; i <= word.length - 3; i++) {
        const a = word.slice(0, i);
        const b = word.slice(i);
        if ((seen.get(a) || 0) < 2 || (seen.get(b) || 0) < 2) continue;
        out = a + ' ' + b;
        break;
      }
    }
    cache.set(word, out);
    return out;
  });
}

export function splitSentences(text) {
  const out = [];
  let cur = '';
  const src = repairTerminators(text);
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\n') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
    if (TERMINATORS.indexOf(c) !== -1) {
      let j = i + 1;
      while (j < src.length && (TERMINATORS.indexOf(src[j]) !== -1 || CLOSERS.indexOf(src[j]) !== -1)) {
        cur += src[j];
        j++;
      }
      const next = src[j];
      if (next === undefined || /\s/.test(next)) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i = j - 1;
      }
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function splitParagraphs(text) {
  const raw = String(text).replace(/\r\n?/g, '\n');
  let parts = raw.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) {
    const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length > 1) parts = lines;
  }
  const out = [];
  for (const p of parts) {
    if (p.length <= 1400) { out.push(p); continue; }
    const sents = splitSentences(p);
    let buf = '';
    for (const s of sents) {
      if (buf && (buf.length + s.length) > 1200) { out.push(buf.trim()); buf = ''; }
      buf += (buf ? ' ' : '') + s;
    }
    if (buf.trim()) out.push(buf.trim());
  }
  return out.length ? out : (raw.trim() ? [raw.trim()] : []);
}

export function stripMarkdown(md) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    const h = /^(#{1,4})\s+(.*)$/.exec(t);
    if (h) { blocks.push({ type: 'h' + Math.min(3, h[1].length), text: h[2].trim() }); continue; }
    if (/^[-*+]\s+/.test(t) || /^\d+[.)]\s+/.test(t)) { blocks.push({ type: 'p', text: t.replace(/^([-*+]|\d+[.)])\s+/, '') }); continue; }
    if (/^```/.test(t) || /^\|/.test(t) || /^---+$/.test(t)) continue;
    blocks.push({ type: 'p', text: t.replace(/\*\*(.+?)\*\*/g, '$1').replace(/[*_`]/g, '') });
  }
  return blocks;
}

export function sectionize(blocks, target = 4800) {
  const sections = [];
  let cur = [];
  let len = 0;
  for (const b of blocks) {
    const l = b.text.length;
    if (cur.length && len + l > target) { sections.push(cur); cur = []; len = 0; }
    cur.push(b);
    len += l;
  }
  if (cur.length) sections.push(cur);
  return sections.length ? sections : [[]];
}

// A Latin letter and an Arabic letter are never letters of the same word: a
// producer that draws a line break without a space (a DOCX list item with a
// nested list, a PDF line whose gap was too small) fuses them. No dictionary is
// needed for this boundary, so it is repaired everywhere, not only in PDF text.
export function repairScriptBoundaries(text) {
  return String(text)
    .replace(/([A-Za-z])([\u0621-\u064A])/g, '$1 $2')
    .replace(/([\u0621-\u064A])([A-Za-z])/g, '$1 $2');
}

export function blocksToText(blocks) {
  return repairScriptBoundaries(blocks.map((b) => b.text).join('\n\n'));
}

export function shorten(s, max) {
  const t = String(s).trim().replace(/\s+/g, ' ');
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[،,;؛:\s]+$/, '') + '…';
}

// A map label is a phrase a reader can scan, not a cut sentence: keep the whole
// label when it fits, otherwise end on a clause boundary. Never cut mid-word and
// never trail an ellipsis.
export function mapLabel(s, max = 110) {
  const t = String(s).replace(/\s+/g, ' ').trim().replace(/^[-*\u2022\u2013\u2014]\s*/, '').replace(/^#+\s*/, '');
  const tidy = (x) => x.trim().replace(/[\u060C,;\u061B:\s]+$/, '').replace(/[.]$/, '');
  if (t.length <= max) return tidy(t);
  const breaks = /[\u060C\u061B,;:()]/g;
  let last = -1;
  let m;
  while ((m = breaks.exec(t)) !== null) {
    if (m.index > max) break;
    last = m.index;
  }
  if (last >= max * 0.35) return tidy(t.slice(0, last));
  // No usable clause boundary inside the budget: keep the sentence whole rather
  // than cut a word or invent an ellipsis. The node wraps; it stays readable.
  return tidy(t);
}

export function firstLine(text, max = 70) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';
  return shorten(lines[0].replace(/^#+\s*/, ''), max);
}

export function keyTerms(text, limit = 60) {
  const counts = new Map();
  const display = new Map();
  const raw = String(text).match(WORD_RE) || [];
  for (const w of raw) {
    const n = normalizeAr(w);
    if (n.length < 4 || AR_STOP.has(n)) continue;
    if (/^[\d\u0660-\u0669]+$/.test(n)) continue;
    counts.set(n, (counts.get(n) || 0) + 1);
    if (!display.has(n)) display.set(n, stripTashkeel(w));
  }
  const arr = [...counts.entries()]
    .map(([k, v]) => ({ norm: k, term: display.get(k), n: v }))
    .sort((a, b) => b.n - a.n || b.term.length - a.term.length)
    .slice(0, limit);
  return arr;
}

// Scores sentences: term weight, position, length, heading proximity.
export function scoreSentences(blocks) {
  const text = blocksToText(blocks);
  const terms = new Map(keyTerms(text, 80).map((t) => [t.norm, t.n]));
  const scored = [];
  let idx = 0;
  let heading = '';
  for (const b of blocks) {
    if (b.type !== 'p') { heading = b.text; continue; }
    const sents = splitSentences(b.text);
    sents.forEach((s, si) => {
      const toks = contentTokens(s);
      if (!toks.length) return;
      let score = 0;
      for (const w of toks) score += terms.get(w) || 0;
      score = score / Math.sqrt(toks.length + 4);
      const len = s.length;
      if (len < 40) score *= 0.5;
      else if (len > 320) score *= 0.75;
      if (si === 0) score *= 1.15;
      scored.push({ text: s, heading, order: idx++, score });
    });
  }
  return scored;
}

// Groups blocks under their headings.
export function groupByHeadings(blocks) {
  const groups = [];
  let cur = { heading: '', blocks: [] };
  for (const b of blocks) {
    if (b.type !== 'p') {
      if (cur.blocks.length || cur.heading) groups.push(cur);
      cur = { heading: b.text, depth: Number(b.type[1]) || 1, blocks: [] };
    } else {
      cur.blocks.push(b);
    }
  }
  if (cur.blocks.length || cur.heading) groups.push(cur);
  return groups.filter((g) => g.heading || g.blocks.length);
}

export function isoDate(lang) {
  const d = new Date();
  const y = d.getFullYear(), m = d.getMonth() + 1, day = d.getDate();
  const hh = String(d.getHours()).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0');
  if (lang === 'ar') return `${toArabicDigits(y)}/${toArabicDigits(m)}/${toArabicDigits(day)} — ${toArabicDigits(hh)}:${toArabicDigits(mm)}`;
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')} ${hh}:${mm}`;
}

export function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---------- numbers and small helpers ----------
export function medianOf(nums) {
  const a = (nums || []).filter((n) => typeof n === 'number' && isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// "1." -> 1, "1.2" -> 2, "1.2.3" -> 3. A bare number ("38 درجة") is not numbering.
export function numberingDepth(text) {
  const t = String(text).trim();
  const multi = /^(\d+(?:\.\d+)+)[.)]?\s+/.exec(t);
  if (multi) return multi[1].split('.').length;
  const single = /^(\d+)[.)]\s+/.exec(t);
  if (single) return 1;
  return 0;
}

const LIST_MARK = /^[-*\u2022\u00B7\u2013\u2014]\s+/;
const HINT = /^(الفصل|الباب|الوحدة|المقدمة|مقدمة|الخاتمة|خاتمة|ملخص|الخلاصة|خلاصة|المراجع|المحاضرة|الدرس|أهداف|الأهداف|خطوات|المضاعفات|مضاعفات|الأسباب|أسباب|العلامات|علامات|العلاج|التشخيص|الوقاية|التعريف|تعريف|chapter|section|introduction|conclusion|summary|lecture|unit|part|outline|steps|causes|signs|symptoms|treatment|diagnosis|definition|overview|key points)(?=\s|$|[:\u060C.)\u061B])/i;

function cleanHeading(s) {
  return String(s)
    .replace(/^#+\s*/, '')
    .replace(LIST_MARK, '')
    .replace(/^[.:\u061B\u060C\-\u2013\u2014)\]]+\s*/, '')
    .trim();
}

// A label carries letters. Page numbers, "]", "2" and stray punctuation do not.
function hasLetters(s) {
  return /[\p{L}]{2,}/u.test(String(s));
}

// ---------- junk lines ----------
// A page footer, a copyright line or a run of latin/digit noise is not lecture
// content: it must never become a heading or a question.
const JUNK_MARK = /(\u00A9|\u00AE|\u2122|جميع\s+الحقوق|حقوق\s+النشر|all\s+rights\s+reserved|copyright|https?:\/\/|www\.|\.com\b|\.net\b|اتصل\s+بنا|سياسة\s+الخصوصية|شروط\s+الاستخدام)/i;

export function isJunkLine(s, opts = {}) {
  const t = String(s || '').trim();
  if (!t) return true;
  if (JUNK_MARK.test(t)) return true;
  const ar = (t.match(/[\u0600-\u06FF]/g) || []).length;
  const lat = (t.match(/[A-Za-z]/g) || []).length;
  const dig = (t.match(/[0-9\u0660-\u0669]/g) || []).length;
  const letters = ar + lat;
  if (letters < 4 && dig >= 4) return true;
  // only in an Arabic document: a line that is mostly latin letters and digits
  if (opts.expectArabic && letters >= 8 && ar / letters < 0.35) return true;
  return false;
}

// Arabic-Indic digits for display, but a latin word keeps its own digits
// (SpO2 stays SpO2, not SpO٢).
export function toArabicDigitsWords(s) {
  return String(s).split(/([A-Za-z][A-Za-z0-9]*)/).map((part, i) => (i % 2 ? part : toArabicDigits(part))).join('');
}

// ---------- headings from plain text ----------
// A heading is a line that opens a block (first line, or right after a blank
// line), carries no sentence-ending punctuation, and is short next to the body
// lines of this document, and what follows it is longer. Numbering and heading
// words decide on their own. A bullet list stays text.
function classifyLine(line, ctx = {}) {
  const s = cleanHeading(line);
  if (!s || !hasLetters(s)) return 'p';
  if (isJunkLine(s, { expectArabic: ctx.expectArabic })) return 'p';
  const len = s.length;
  const term = /[.!?\u061F\u2026]$/.test(s);
  const num = numberingDepth(s);
  // A label is not a clause: a copula, or a bracket left open by a broken bidi
  // run, means this line is text that happened to be short.
  const clausal = /(^|\s)(هي|هو|هما|هم|هن|كان|كانت|يكون|تكون)(\s|$)/.test(s);
  const brokenBidi = /[A-Za-z]/.test(s) && /[\u0600-\u06FF]/.test(s)
    && ((s.match(/\(/g) || []).length !== (s.match(/\)/g) || []).length);
  const label = !clausal && !brokenBidi;
  if (num && len <= 90 && !term && label) return 'h' + Math.min(3, num);
  if (LIST_MARK.test(line)) return 'p';
  if (len <= 60 && !term && HINT.test(s)) return 'h1';
  if (len <= 80 && /[:\uFF1A]$/.test(s)) return 'h1';
  const next = ctx.next || '';
  const nextLen = next.length;
  const nextIsList = next ? LIST_MARK.test(next) : false;
  const median = ctx.medianLen || 80;
  // A heading is a short label, not a sentence: a hard ceiling well under a
  // body line, a word ceiling, and no clause punctuation.
  const limit = Math.min(46, Math.max(26, Math.round(median * 0.4)));
  const words = s.split(/\s+/).length;
  const clause = /[\u060C\u061B,;:]/.test(s);
  const short = len <= limit && words <= 6 && !clause;
  // It has to stand alone (first line, or right after a blank line) and be
  // followed by something longer, or by a list.
  const opens = ctx.isFirst || ctx.afterBlank;
  const nextIsShort = !nextIsList && nextLen > 0 && nextLen <= limit && !/[.!?\u061F\u2026]$/.test(next);
  if (opens && !term && short && label && !nextIsShort && (nextIsList || nextLen > len * 1.5)) return 'h1';
  return 'p';
}

export function looksLikeHeading(line) {
  return classifyLine(String(line), { isFirst: true, medianLen: 80 }) !== 'p';
}

function medianLenOf(lines) {
  const lens = lines.map((l) => l.length);
  const body = lens.filter((n) => n >= 40);
  return medianOf(body.length >= 3 ? body : lens);
}

// Turn plain text into blocks: {type:'h1'|'h2'|'h3'|'p', text}
// No word-count rule and no heading budget.
export function blocksFromPlainText(text, opts = {}) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n')
    .map((l) => l.replace(/[ \t\u00A0]+/g, ' ').trim());
  const nextOf = new Array(lines.length).fill(-1);
  let nxt = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    nextOf[i] = nxt;
    if (lines[i]) nxt = i;
  }
  const medianLen = medianLenOf(lines.filter(Boolean));
  const joined = lines.filter(Boolean).join(' ');
  const arCount = (joined.match(/[\u0600-\u06FF]/g) || []).length;
  const expectArabic = arCount > (joined.match(/[A-Za-z]/g) || []).length;
  const blocks = [];
  let buf = [];
  const flush = () => {
    const t = buf.join(' ').replace(/\s+/g, ' ').trim();
    if (t) blocks.push({ type: 'p', text: t });
    buf = [];
  };
  let first = true;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) { flush(); continue; }
    const nextLine = nextOf[i] >= 0 ? lines[nextOf[i]] : '';
    const afterBlank = i === 0 || !lines[i - 1];
    const kind = classifyLine(line, { next: nextLine, isFirst: first, afterBlank, medianLen, expectArabic });
    if (kind !== 'p') {
      flush();
      blocks.push({ type: kind, text: cleanHeading(line) });
    } else if (LIST_MARK.test(line)) {
      // a bullet is its own item, not a line of a wrapped paragraph
      flush();
      blocks.push({ type: 'p', text: line.replace(LIST_MARK, '').trim() });
    } else {
      buf.push(line);
    }
    first = false;
  }
  flush();
  return blocks.filter((b) => b.text && b.text.trim().length > 0);
}

// ---------- headings from the printed page ----------
// A line set at least 1.2x the page's median line height is a heading, and its
// level comes from its numbering (1, 1.2, 1.2.3) or from how much taller it is
// than the tallest heading on the page.
// lines: [{ text, h, page? }]
export function blocksFromLines(lines, opts = {}) {
  const list = (lines || []).filter((l) => l && String(l.text || '').trim());
  if (!list.length) return [];
  const factor = opts.factor || 1.2;
  const byPage = new Map();
  for (const l of list) {
    const p = l.page == null ? 0 : l.page;
    if (!byPage.has(p)) byPage.set(p, []);
    byPage.get(p).push(l);
  }
  const med = new Map();
  const floor = new Map();
  byPage.forEach((arr, p) => {
    med.set(p, medianOf(arr.map((l) => l.h || 0)));
    // the body size on this page is its smallest line height: a heading has to
    // be clearly bigger than the body, not merely bigger than the median
    floor.set(p, Math.min.apply(null, arr.map((l) => l.h || 0)));
  });
  const globalMed = medianOf(list.map((l) => l.h || 0)) || 1;
  const globalFloor = Math.min.apply(null, list.map((l) => l.h || 0));
  const tallest = Math.max.apply(null, list.map((l) => l.h || 0));

  const blocks = [];
  let buf = [];
  const flush = () => {
    const text = buf.join(' ').replace(/\s+/g, ' ').trim();
    if (text) blocks.push({ type: 'p', text });
    buf = [];
  };
  for (const l of list) {
    const text = String(l.text).replace(/\s+/g, ' ').trim();
    const h = l.h || 0;
    const base = med.get(l.page == null ? 0 : l.page) || globalMed;
    const body = floor.get(l.page == null ? 0 : l.page) || globalFloor;
    const num = numberingDepth(text);
    // label-like: not a sentence, and a sensible heading length
    const labelish = text.length <= 90 && !/[.!?\u061F]$/.test(text);
    const tall = base > 0 && h >= base * factor && h >= body * 1.15 && labelish;
    const numbered = num > 0 && labelish;
    if (tall || numbered) {
      flush();
      let depth = num || 1;
      if (!num && tallest > 0) depth = h >= tallest * 0.95 ? 1 : 2;
      blocks.push({ type: 'h' + Math.min(3, Math.max(1, depth)), text: cleanHeading(text) });
    } else {
      buf.push(text);
    }
  }
  flush();
  return blocks;
}

// ---------- TF-IDF scoring, cues, MMR ----------
const CUE_AR = /(هو|هي|يُعرَّف|يعرَّف|يُعرف|يعرف|يُسمّى|يسمى|تسمى|يُسمَّى|تعريف|علامات|أعراض|أسباب|يجب|ينبغي|يُقاس|يقاس|يُسجّل|يسجل|تعتمد|يعتمد|تنقسم|ينقسم|تشمل|يشمل|أهم|الخطوات|خطوات|المضاعفات|مضاعفات|المعدل الطبيعي|القيم الطبيعية|يُستخدم|يستخدم|يُمنع|يمنع|الفرق|الهدف)/;
const CUE_EN = /\b(is|are|means|defined as|should|must|includes|consists of|causes|signs|symptoms|steps|normal range|key|important)\b/i;

export function idfAcross(sections) {
  const df = new Map();
  let n = 0;
  for (const sec of sections) {
    const seen = new Set();
    for (const s of sec.sents) for (const t of contentTokens(s.text)) seen.add(t);
    n++;
    for (const t of seen) df.set(t, (df.get(t) || 0) + 1);
  }
  const idf = new Map();
  for (const [t, d] of df) idf.set(t, Math.log((n + 1) / (d + 0.5)));
  return idf;
}

// Score every sentence of every section: TF-IDF mass, cue words, position, length.
export function scoreTfidf(sections) {
  const idf = idfAcross(sections);
  const out = [];
  let order = 0;
  for (const sec of sections) {
    sec.sents.forEach((s, si) => {
      const toks = contentTokens(s.text);
      if (!toks.length) return;
      const tf = new Map();
      for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
      let mass = 0;
      for (const [t, c] of tf) mass += (c / toks.length) * (idf.get(t) || 0);
      const cue = (CUE_AR.test(s.text) || CUE_EN.test(s.text)) ? 0.18 : 0;
      const len = s.text.length;
      let shape = 1;
      if (len < 40) shape = 0.6;
      else if (len > 320) shape = 0.8;
      const pos = si === 0 ? 0.08 : 0;
      out.push({
        text: s.text,
        heading: sec.heading,
        order: order++,
        toks: new Set(toks),
        score: (mass + cue) * shape + pos
      });
    });
  }
  return out;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

// Maximal marginal relevance: take the best scoring sentence, then penalise
// anything that repeats what is already chosen.
export function mmrPick(items, k, lambda = 0.72) {
  const pool = items.slice().sort((a, b) => b.score - a.score);
  const picked = [];
  while (pool.length && picked.length < k) {
    let best = -1;
    let bestVal = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      let sim = 0;
      for (const p of picked) sim = Math.max(sim, jaccard(pool[i].toks, p.toks));
      const val = lambda * pool[i].score - (1 - lambda) * sim;
      if (val > bestVal) { bestVal = val; best = i; }
    }
    if (best < 0) break;
    picked.push(pool.splice(best, 1)[0]);
  }
  return picked;
}

export function isNearDuplicate(a, b) {
  const sa = a.toks || new Set(contentTokens(a.text || a));
  const sb = b.toks || new Set(contentTokens(b.text || b));
  return jaccard(sa, sb) > 0.62;
}

// Cut at a clause boundary, never inside a word, never with a trailing ellipsis.
export function trimClause(s, max = 300) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max + 1);
  let cut = -1;
  for (const ch of ['\u060C', '\u061B', ';', ',', ':']) {
    const i = head.lastIndexOf(ch);
    if (i > cut) cut = i;
  }
  if (cut >= max * 0.5) return head.slice(0, cut).trim().replace(/[\u060C,;\u061B:\s]+$/, '');
  const sp = head.lastIndexOf(' ');
  if (sp >= max * 0.5) return head.slice(0, sp).trim().replace(/[\u060C,;\u061B:\s]+$/, '');
  return t;
}

// ---------- token spans: a cloze blank must never cut a word ----------
let SPAN_RE;
try { SPAN_RE = new RegExp('[\\p{L}\\p{M}\\p{N}]+', 'gu'); }
catch (e) { SPAN_RE = new RegExp('[a-z0-9\u0621-\u064A]+', 'gi'); }

export function tokenSpans(s) {
  const out = [];
  const src = String(s);
  SPAN_RE.lastIndex = 0;
  let m;
  while ((m = SPAN_RE.exec(src)) !== null) {
    out.push({ start: m.index, end: m.index + m[0].length, raw: m[0], norm: normalizeAr(m[0]) });
  }
  return out;
}

// ---------- glossary: "X is Y" ----------
const DEF_PATTERNS = [
  /^(?<term>[^،؛:.!?]{3,60}?)\s+(?:هو|هي)\s+(?<def>.{8,})$/,
  /^(?<term>[^،؛:.!?]{3,60}?)\s*:\s*(?<def>.{8,})$/,
  /^(?:يُعرَّف|يعرَّف|يُعرف|تعرف|يُسمّى|يسمى|تسمى)\s+(?<term>[^،؛:.!?]{3,60}?)\s+(?:بأنه|بأنها|بأن)\s+(?<def>.{8,})$/,
  /^(?<term>[^،؛:.!?]{3,60}?)\s+(?:عبارة عن|يعني|تعني)\s+(?<def>.{8,})$/,
  /^(?<term>[A-Z][^،؛:.!?]{2,60}?)\s+(?:is|are|means|refers to)\s+(?<def>.{8,})$/i
];

// The definite article is not part of a term's identity: «الثلاسيميا» and
// «ثلاسيميا» are one entry, and «الأنيميا» is not a second entry beside
// «الأنيميا المنجلية».
function termKey(t) {
  return normalizeAr(t).replace(/^ال/, '').replace(/\s+/g, ' ').trim();
}

export function extractGlossary(blocks, limit = 24) {
  const rows = [];
  const seen = new Set();
  let heading = '';
  for (const b of blocks) {
    if (b.type !== 'p') { heading = b.text; continue; }
    for (const raw of splitSentences(b.text)) {
      const s = raw.trim();
      for (const re of DEF_PATTERNS) {
        const m = re.exec(s);
        if (!m || !m.groups) continue;
        const term = m.groups.term.trim().replace(/^(?:و|ف|ثم|إن|أن)\s+/, '').replace(/[\s،]+$/, '');
        const def = trimClause(m.groups.def.trim(), 220);
        const termToks = term.split(/\s+/);
        if (term.length < 3 || term.length > 46) continue;
        if (termToks.length > 4) continue;
        if (/[\d\u0660-\u0669]/.test(term)) continue;
        // A term is a noun phrase: definite, or a short compound such as
        // «ضغط الدم». A sentence that opens with a verb is not a term.
        if (!/^ال/.test(term) && termToks.length > 2) continue;
        if (!/^ال/.test(term) && s.indexOf(':') !== -1) continue;
        if (!def || def.split(/\s+/).length < 3) continue;
        const key = termKey(term);
        if (seen.has(key)) continue;
        // one entry per concept: a term that is the head of an entry already
        // taken (or that already contains one) is the same entry, not a second
        // one with a different title.
        let duplicate = false;
        for (const r of rows) {
          const other = termKey(r.term);
          if (other.indexOf(key) === 0 || key.indexOf(other) === 0) { duplicate = true; break; }
        }
        if (duplicate) continue;
        seen.add(key);
        rows.push({ term, definition: def, heading });
        break;
      }
    }
  }
  return rows.slice(0, limit);
}

// ---------- numeric values table ----------
const BP_RE = /(\d{2,3})\s*(?:\/|على|over)\s*(\d{2,3})/g;
const UNITS = 'نبضة(?:\\s+في\\s+الدقيقة)?|نفس(?:ًا|اً)?(?:\\s+في\\s+الدقيقة)?|ملليمتر\\s+زئبق|ملم\\s+زئبق|مم\\s+زئبق|درجة\\s+مئوية|درجة\\s+فهرنهايت|بالمئة|%|ساعة|ساعات|دقيقة|دقائق|يوم|أيام|أسبوع|أسابيع|شهر|أشهر|سنة|سنوات|كيلوجرام|كجم|جرام|مل|ملليلتر|لتر|سنتيمتر|سم|مليمتر|ملم|متر|bpm|mmHg|mg|ml|kg|cm|mm|°C|°F';
const UNIT_RE = new RegExp('(?<value>\\d+(?:[.,]\\d+)?(?:\\s*(?:-|\u2013|إلى|to|و)\\s*\\d+(?:[.,]\\d+)?)?)\\s*(?<unit>' + UNITS + ')', 'u');
const UNIT_ONLY = new RegExp('^\\s*(' + UNITS + ')', 'u');

// The clause a number sits in, so the table says what the number measures.
function clauseAround(sentence, start, end) {
  const marks = ['\u060C', '\u061B', ';', ':', '.', '\u061F', '!'];
  const isDecimal = (i) => {
    const prev = sentence[i - 1] || '';
    const next = sentence[i + 1] || '';
    return /[\d]/.test(prev) && /[\d]/.test(next);
  };
  let a = 0;
  let b = sentence.length;
  for (const ch of marks) {
    let i = sentence.lastIndexOf(ch, start - 1);
    while (i > a && ch === '.' && isDecimal(i)) i = sentence.lastIndexOf(ch, i - 1);
    if (i > a) a = i + 1;
    let j = sentence.indexOf(ch, end);
    while (j !== -1 && ch === '.' && isDecimal(j)) j = sentence.indexOf(ch, j + 1);
    if (j !== -1 && j < b) b = j;
  }
  // a range inside the quoted context is written low to high too, so the row
  // never shows 36.5-37.2 next to 37.2-36.5
  const ctx = sentence.slice(a, b).trim().replace(
    /(\d+(?:[.,]\d+)?)(\s*(?:-|\u2013|\u2014|إلى|to)\s*)(\d+(?:[.,]\d+)?)/g,
    (m0, x, sep, y) => orderRange(x + sep + y)
  );
  return trimClause(ctx, 150);
}

// A lecture often writes the number without its unit («الحرارة 36.5»، «النبض
// 60-100»). When the sentence names the measurement, the unit is inferred from
// it and flagged, so the table never puts words in the lecture's mouth.
//
// A row is a measurement, not a number that happens to be in the text. A list
// item («5-تجنب المشاكل الاجتماعية») is a step number, a bare single number is
// not a measurement, and the unit has to come from the closed list above — the
// nearest word in the sentence is not a unit.
const LIST_START = /^[\s(\[]*(?:[-*•·–—]\s*)?(?:\d{1,3}|[٠-٩]{1,3})[)\].,:\-–—]\s*\S/;
const LIST_AFTER_NUMBER = /^[\s]*[)\].,:\-–—]/;

function isListSentence(s) {
  const t = String(s).trim();
  if (!t) return true;
  if (/^[-*•·–—]\s+/.test(t)) return true;
  return LIST_START.test(t);
}

// A measurement is written inside a sentence that says what is measured. A
// fragment, a heading or a label is not a sentence.
function isFullSentence(s) {
  const t = String(s).trim();
  if (t.length < 35) return false;
  return t.split(/\s+/).filter(Boolean).length >= 6;
}
const UNIT_HINTS = [
  { re: /(درجة\s+الحرارة|الحرارة|حرارة)/, unit: 'درجة مئوية' },
  { re: /(معدل\s+النبض|النبضات|نبضات|النبض)/, unit: 'نبضة في الدقيقة' },
  { re: /(معدل\s+التنفس|التنفس|النفس)/, unit: 'نفس في الدقيقة' },
  { re: /(ضغط\s+الدم|الانقباضي|الانبساطي)/, unit: 'ملليمتر زئبق' },
  { re: /(الأكسجين|التشبع|تشبّع|تشبع)/, unit: 'بالمئة' }
];
const BARE_NUM = /\d+(?:[.,]\d+)?(?:\s*(?:-|\u2013|إلى|to)\s*\d+(?:[.,]\d+)?)?/g;

function inferUnit(sentence) {
  for (const h of UNIT_HINTS) if (h.re.test(sentence)) return h.unit;
  return '';
}

// A range is written low to high. Blood pressure ("120 على 80") is not a range
// and keeps its order.
function orderRange(v) {
  const m = /^([\d.,]+)(\s*(?:-|\u2013|\u2014|إلى|to|و)\s*)([\d.,]+)$/.exec(String(v).trim());
  if (!m) return String(v).trim();
  const a = parseFloat(m[1].replace(',', '.'));
  const b = parseFloat(m[3].replace(',', '.'));
  const sep = m[2].trim() === '-' || m[2].trim() === '\u2013' || m[2].trim() === '\u2014' ? m[2].trim() : m[2];
  if (!isFinite(a) || !isFinite(b) || a <= b) return m[1] + sep + m[3];
  return m[3] + sep + m[1];
}

export function extractValues(blocks, limit = 40) {
  const rows = [];
  const seen = new Set();
  let heading = '';
  for (const b of blocks) {
    if (b.type !== 'p') { heading = b.text; continue; }
    for (const raw of splitSentences(b.text)) {
      const s = raw.trim();
      if (!isFullSentence(s) || isListSentence(s)) continue;
      const found = [];
      let m;
      const bp = new RegExp(BP_RE.source, 'g');
      while ((m = bp.exec(s)) !== null) {
        found.push({ start: m.index, end: m.index + m[0].length, value: m[1] + ' / ' + m[2], unit: '' });
      }
      const re = new RegExp(UNIT_RE.source, 'gu');
      while ((m = re.exec(s)) !== null) {
        const start = m.index;
        const end = m.index + m[0].length;
        if (found.some((f) => start < f.end && end > f.start)) continue;
        found.push({ start, end, value: m.groups.value.replace(/\s+/g, ' '), unit: m.groups.unit });
      }
      // numbers written bare, in a sentence that names the measurement
      const hintUnit = inferUnit(s);
      if (hintUnit) {
        const bare = new RegExp(BARE_NUM.source, 'g');
        while ((m = bare.exec(s)) !== null) {
          const start = m.index;
          const end = m.index + m[0].length;
          if (found.some((f) => start < f.end && end > f.start)) continue;
          const after = s.slice(end, end + 3);
          // a list marker in front of the number, or right behind it, means the
          // number numbers a step and measures nothing
          if (start === 0 && LIST_AFTER_NUMBER.test(after)) continue;
          if (/[)\].:\-–—]\s*$/.test(s.slice(Math.max(0, start - 3), start))) continue;
          // a single bare number is never a row: it is a row only inside a
          // range, or when a unit follows it directly
          const range = /[-–—]|إلى|to/.test(m[0]);
          const unitAfter = UNIT_ONLY.test(s.slice(end, end + 26));
          if (!range && !unitAfter) continue;
          // the unit comes from the clause the number sits in, so «النبل 60-100،
          // والتنفس 12-20» does not give both numbers the pulse unit
          const unit = inferUnit(clauseAround(s, start, end)) || hintUnit;
          found.push({ start, end, value: m[0].replace(/\s+/g, ' '), unit, inferred: true });
        }
      }
      found.sort((x, y) => x.start - y.start);
      for (const f of found) f.value = orderRange(f.value);
      for (const f of found) {
        const context = clauseAround(s, f.start, f.end);
        let unit = f.unit;
        if (!unit) {
          const tail = s.slice(f.end, f.end + 26);
          const um = UNIT_ONLY.exec(tail);
          unit = um ? um[0].replace(/\s+/g, ' ') : '';
        }
        const key = f.value + '|' + normalizeAr(unit) + '|' + normalizeAr(context);
        if (seen.has(key)) continue;
        seen.add(key);
        const row = { value: f.value, unit, context, heading };
        if (f.inferred) row.inferred = true;
        rows.push(row);
      }
    }
  }
  return rows.slice(0, limit);
}
