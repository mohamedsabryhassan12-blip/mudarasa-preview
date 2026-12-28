// Extraction: everything runs in the browser. No network.
import { blocksFromPlainText, stripMarkdown, sectionize, blocksToText, firstLine, repairTerminators, repairGluedWords, repairScriptBoundaries, numberingDepth, isJunkLine } from './text.js';
import { decompose, reverseVisual, mirrorText, hasPresentationForms, AR_CHAR, AR_LETTER } from './bidi.js';

export const MAX_BYTES = 20 * 1024 * 1024;

export class ExtractError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

function cleanText(s) {
  return String(s)
    .replace(/\u00AD/g, '')
    .replace(/[ \t\u00A0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------- what the bytes actually are ----------
// A .txt that is really a JPEG must not become an extraction, and a .pdf that
// is really a zip must not be parsed as a PDF.
function sniff(b) {
  const n = b.length;
  const at = (i) => (i < n ? b[i] : -1);
  for (let i = 0; i + 4 < n; i++) {
    if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46) return 'pdf';
  }
  if (n >= 4 && at(0) === 0x50 && at(1) === 0x4B && (at(2) === 0x03 || at(2) === 0x05 || at(2) === 0x07)) return 'zip';
  if (n >= 4 && at(0) === 0xD0 && at(1) === 0xCF && at(2) === 0x11 && at(3) === 0xE0) return 'ole';
  if (n >= 3 && at(0) === 0xFF && at(1) === 0xD8 && at(2) === 0xFF) return 'image';
  if (n >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4E && at(3) === 0x47) return 'image';
  if (n >= 4 && at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image';
  if (n >= 2 && at(0) === 0x42 && at(1) === 0x4D) return 'image';
  if (n >= 3 && ((at(0) === 0x49 && at(1) === 0x49 && at(2) === 0x2A) || (at(0) === 0x4D && at(1) === 0x4D && at(2) === 0x00))) return 'image';
  if (n >= 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return 'image';
  if (n >= 12 && at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70) return 'image';
  if (n >= 4 && at(0) === 0x7F && at(1) === 0x45 && at(2) === 0x4C && at(3) === 0x46) return 'binary';
  if (n >= 2 && at(0) === 0x1F && at(1) === 0x8B) return 'binary';
  if (n >= 3 && at(0) === 0x42 && at(1) === 0x5A && at(2) === 0x68) return 'binary';
  for (let i = 0; i < n; i++) if (b[i] === 0) return 'binary';
  return 'text';
}

// A text file has to decode as UTF-8; a head that stops mid-character is fine.
function decodesAsText(head) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head);
    return true;
  } catch (e) {
    for (let cut = 1; cut <= 4 && cut < head.length; cut++) {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(head.slice(0, head.length - cut));
        return true;
      } catch (e2) { /* try a shorter cut */ }
    }
    return false;
  }
}

// ---------- PDF text reconstruction ----------
const LTR_CHAR = /[0-9A-Za-z\u0660-\u0669\u06F0-\u06F9]/;
// A combining mark drawn as an item of its own: it sits at its base letter's
// position, so in an order built from positions it lands anywhere, opens gaps
// and splits the word ("يُدرَّس" -> "ُيد رس"). Marks carry no letters, so they
// are dropped before ordering instead of being allowed to break it.
const MARKS_ONLY = /^[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08E1\u08E3-\u0902]+$/;

const COMMON_AR = new Set(('من في على إلى عن مع هذا هذه ذلك تلك التي الذي الذين هو هي هم كان كانت يكون تكون أن إن ما لا لم لن '
  + 'ثم أو و بل لكن حتى إذا كل بعض غير بين كما عند لدى منذ خلال بعد قبل فوق تحت حول دون سوف أي وهو وهي وكان قد لقد هل '
  + 'عليه عليها فيه فيها منه منها له لها به بها أنه أنها كذلك أيضا حيث كيف متى أين لماذا ماذا هناك هنا الآن').split(/\s+/));

// Plausibility of one reading of a line. It reads the order of the letters, not
// just the bag of words: a reversed Arabic word loses its function-word hit and
// its "ال" prefix, and picks up endings Arabic words do not have ("ة" first,
// "ال" last). A reversed number is not rescued by what the rest of the page did.
function arScore(text) {
  const toks = String(text).split(/\s+/).filter(Boolean);
  if (!toks.length) return -999;
  let sc = 0;
  let arabic = 0;
  for (const raw of toks) {
    const t = raw.replace(/[.,،؛:!?؟()«»"'[\]{}<>|]/g, '');
    if (!t) continue;
    if (!AR_CHAR.test(t)) {
      sc += 0.5;
      if (/^0\d/.test(t)) sc -= 1.5;
      continue;
    }
    arabic++;
    const chars = Array.from(t);
    if (COMMON_AR.has(t)) sc += 5;
    if (t.startsWith('ال') && chars.length > 3) sc += 2.5;
    if (t.startsWith('ة')) sc -= 6;
    if (t.startsWith('لا') && !COMMON_AR.has(t)) sc -= 3;
    if (t.endsWith('ال') && chars.length > 3) sc -= 3;
    if (/[اأإآوويى]\1/.test(t)) sc -= 3;
    if (hasPresentationForms(t)) sc -= 2;
    const L = chars.length;
    if (L === 1) sc -= 4;
    else if (L >= 3 && L <= 9) sc += 1;
    else if (L > 13) sc -= 2;
    if (/(ة|ات|ون|ين|ها|هم|هما|ية|ان)$/.test(t)) sc += 0.5;
  }
  if (!arabic) return 0;
  return sc / arabic;
}

// Some producers draw a whole run as one item and then place a small glyph
// (a slash, a mark) inside it: "120 80" plus a "/" at the space. Put the inner
// text into that space instead of letting the two items fight over the order.
function foldOverlaps(items) {
  const used = new Set();
  const out = [];
  for (let i = 0; i < items.length; i++) {
    if (used.has(i)) continue;
    const a = items[i];
    if (a.str.indexOf(' ') === -1) { out.push(a); continue; }
    // An item that is nothing but spaces is a space glyph, not a container.
    // Word and LibreOffice draw one wide space item across a whole line (324
    // points in a measured lecture); treating it as a container injects every
    // word inside its range into its gaps, and because those words are already
    // on the line the phrase is emitted twice (four whole phrases repeated
    // verbatim). A container must have words of its own around its gaps.
    if (!a.str.trim()) { out.push(a); continue; }
    const inner = [];
    for (let j = 0; j < items.length; j++) {
      if (j === i || used.has(j)) continue;
      const b = items[j];
      if (b.x > a.x + 0.5 && b.x + b.w <= a.x + a.w + 0.5 && b.str.trim()) inner.push({ j, b });
    }
    if (!inner.length) { out.push(a); continue; }
    inner.sort((p, q) => p.b.x - q.b.x);
    const parts = a.str.split(/(\s+)/);
    const slots = [];
    for (let k = 0; k < parts.length; k++) {
      if (!parts[k].trim()) {
        let before = 0;
        for (let q = 0; q < k; q++) before += parts[q].length;
        slots.push({ k, at: before / Math.max(1, a.str.length) });
      }
    }
    for (const { j, b } of inner) {
      if (!slots.length) break;
      const at = a.w > 0 ? (b.x - a.x) / a.w : 0;
      let best = 0;
      for (let k = 1; k < slots.length; k++) {
        if (Math.abs(slots[k].at - at) < Math.abs(slots[best].at - at)) best = k;
      }
      parts[slots[best].k] = b.str;
      slots.splice(best, 1);
      used.add(j);
    }
    out.push({ str: parts.join(''), x: a.x, y: a.y, h: a.h, w: a.w, dir: a.dir });
  }
  return out;
}

// The left edge of a group, ignoring zero-width marks: a hamza or a shadda is
// drawn where its base letter is, and letting it move the gap reference puts a
// space in the middle of a word ("الأ معاء").
function groupLeft(group) {
  let left = null;
  for (const g of group) {
    if (g.w < 0.5) continue;
    if (left === null || g.x < left) left = g.x;
  }
  return left;
}

// 'R' Arabic, 'L' digits/Latin, 'N' punctuation and spaces.
function itemClass(it) {
  if (LTR_CHAR.test(it.str)) return 'L';
  if (AR_LETTER.test(it.str)) return 'R';
  return 'N';
}

function lineDir(items) {
  let ar = 0;
  let la = 0;
  let rtl = 0;
  let ltr = 0;
  for (const it of items) {
    for (const ch of it.str) {
      if (AR_LETTER.test(ch)) ar++;
      else if (/[0-9A-Za-z\u0660-\u0669\u06F0-\u06F9]/.test(ch)) la++;
    }
    if (it.dir === 'rtl') rtl++;
    else if (it.dir === 'ltr') ltr++;
  }
  if (ar !== la) return ar > la ? 'rtl' : 'ltr';
  return rtl >= ltr ? 'rtl' : 'ltr';
}

function joinPieces(pieces) {
  let out = '';
  for (const p of pieces) {
    if (!p.text) continue;
    if (p.gap && out && !/\s$/.test(out) && !/^\s/.test(p.text)) out += ' ';
    out += p.text;
  }
  return out.replace(/[ \t\u00A0]+/g, ' ').trim();
}

// Read one line the way a right-to-left reader does: from the rightmost item
// leftwards, with each digit/Latin run kept in its own reading order.
function orderRtl(items, reverseChars) {
  const seq = items.slice().sort((a, b) => (b.x - a.x) || (b.w - a.w));
  // A producer that draws its own space glyphs says where the words end; the
  // gaps between glyphs are then only kerning (a shadda over a letter can open
  // one), so they must not become spaces of their own.
  const explicit = seq.some((it) => it.str.trim() === '');
  const cls = seq.map(itemClass);
  for (let i = 0; i < cls.length; i++) {
    if (cls[i] !== 'N') continue;
    let j = i;
    while (j < cls.length && cls[j] === 'N') j++;
    const left = i > 0 ? cls[i - 1] : null;
    const right = j < cls.length ? cls[j] : null;
    if (left && left === right) for (let k = i; k < j; k++) cls[k] = left;
    i = j - 1;
  }
  const pieces = [];
  let prevLeft = null;
  let prevH = 10;
  let prevCls = null;
  let i = 0;
  while (i < seq.length) {
    let j = i;
    while (j < seq.length && cls[j] === cls[i]) j++;
    const group = seq.slice(i, j);
    const isSpace = group.every((g) => !g.str.trim());
    if (isSpace) {
      pieces.push({ text: ' ' });
      i = j;
      continue;
    }
    let text;
    let left;
    let right;
    const groupH = group.reduce((m, g) => Math.max(m, g.h || 0), 10);
    if (cls[i] === 'L') {
      const run = group.slice().reverse();
      text = '';
      let end = null;
      for (const r of run) {
        const t = decompose(r.str);
        if (!explicit && end !== null && r.x - end > Math.max(1.2, 0.18 * Math.min(groupH, r.h || 10)) && !/\s$/.test(text)) text += ' ';
        text += t;
        end = r.x + r.w;
      }
      left = groupLeft(group);
      right = Math.max.apply(null, group.map((g) => g.x + g.w));
    } else {
      const t = decompose(group.map((g) => g.str).join(''));
      text = cls[i] === 'R' ? mirrorText(reverseChars ? reverseVisual(t) : t) : mirrorText(t);
      left = groupLeft(group);
      right = Math.max.apply(null, group.map((g) => g.x + g.w));
    }
    // An Arabic word and a Latin word are never one word: when the producer
    // draws them touching ("G6PDینتج", "Salbutamol4-2يستخدم") the boundary is
    // still a word boundary.
    const bridge = prevCls !== null && prevCls !== 'N' && cls[i] !== 'N' && ((prevCls === 'L') !== (cls[i] === 'L'));
    pieces.push({ text, gap: bridge || (!explicit && prevLeft !== null && prevLeft - right > Math.max(1.2, 0.18 * Math.min(prevH, groupH))) });
    if (left !== null) prevLeft = left;
    prevH = groupH;
    prevCls = cls[i];
    i = j;
  }
  return joinPieces(pieces);
}

// A left-to-right line can still carry a right-to-left run inside it (an
// Arabic phrase in an English sentence). Those items are read from the right,
// the rest from the left, and the spaces inside the Arabic run belong to it.
function orderLtr(items) {
  const seq = items.slice().sort((a, b) => a.x - b.x);
  const cls = seq.map((it) => (AR_LETTER.test(it.str) ? 'A' : (it.str.trim() ? 'O' : 'S')));
  for (let i = 0; i < cls.length; i++) {
    if (cls[i] !== 'S') continue;
    let j = i;
    while (j < cls.length && cls[j] === 'S') j++;
    if (i > 0 && j < cls.length && cls[i - 1] === 'A' && cls[j] === 'A') {
      for (let k = i; k < j; k++) cls[k] = 'A';
    }
    i = j - 1;
  }
  const pieces = [];
  let end = null;
  let prevH = 10;
  let prevCls = null;
  let i = 0;
  while (i < seq.length) {
    let j = i;
    while (j < seq.length && cls[j] === cls[i]) j++;
    const group = seq.slice(i, j);
    const groupH = group.reduce((m, g) => Math.max(m, g.h || 10), 10);
    if (cls[i] === 'A') {
      let text = '';
      let left = null;
      for (const r of group.slice().reverse()) {
        const t = decompose(r.str);
        if (left !== null && left - (r.x + r.w) > Math.max(1.2, 0.18 * Math.min(groupH, r.h || 10)) && !/\s$/.test(text)) text += ' ';
        text += mirrorText(t);
        left = r.x;
      }
      const right = Math.max.apply(null, group.map((g) => g.x + g.w));
      const edge = groupLeft(group);
      // the run is read from its right end, but the space before it sits at its left edge
      const bridge = prevCls === 'O';
      pieces.push({ text, gap: bridge || (end !== null && edge !== null && edge - end > Math.max(1.2, 0.18 * Math.min(prevH, groupH))) });
      end = right;
      prevH = groupH;
      prevCls = 'A';
      i = j;
      continue;
    }
    for (const it of group) {
      const text = decompose(it.str);
      if (!text) continue;
      if (it.w >= 0.5) {
        const bridge = prevCls === 'A';
        pieces.push({ text, gap: bridge || (end !== null && it.x - end > Math.max(1.2, 0.18 * Math.min(prevH, it.h || 10))) });
        end = it.x + it.w;
        prevCls = 'O';
      } else {
        pieces.push({ text });
      }
      prevH = it.h || 10;
    }
    i = j;
  }
  return joinPieces(pieces);
}

// Group items into lines. pdf.js marks the end of a producer line with
// hasEOL, which is exactly the line structure the producer wrote; when a file
// carries no such marks, cluster the items by baseline instead.
function splitLines(items) {
  const norm = (it) => ({
    str: it.str,
    x: it.transform ? it.transform[4] : 0,
    y: it.transform ? it.transform[5] : 0,
    h: Math.abs(it.height || (it.transform ? it.transform[3] : 10)) || 10,
    w: Math.abs(it.width || 0),
    dir: it.dir || null
  });
  const list = [];
  for (const it of items) {
    if (!it || typeof it.str !== 'string') continue;
    if (MARKS_ONLY.test(it.str)) continue;
    list.push({ raw: it, n: norm(it) });
  }
  const lines = [];
  if (list.some((x) => x.raw.hasEOL)) {
    let cur = [];
    for (const { raw, n } of list) {
      if (n.str !== '') cur.push(n);
      if (raw.hasEOL && cur.length) { lines.push(cur); cur = []; }
    }
    if (cur.length) lines.push(cur);
  } else {
    const rows = [];
    for (const { n } of list) {
      if (n.str === '') continue;
      let row = rows.find((r) => Math.abs(r.y - n.y) <= Math.max(2, 0.45 * n.h));
      if (!row) { row = { y: n.y, items: [] }; rows.push(row); }
      row.items.push(n);
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) lines.push(r.items);
  }
  return lines.map((lineItems) => {
    let y = -Infinity;
    let h = 10;
    for (const it of lineItems) {
      if (it.y > y) y = it.y;
      if (it.h > h) h = it.h;
    }
    return { items: foldOverlaps(lineItems), y: y === -Infinity ? 0 : y, h };
  });
}

// Three readings of one line; the one that reads as Arabic wins. Which reading
// that is depends on the producer, not on the page: glyph-level producers hand
// us one character per item, word-level producers a whole word, and some write
// the whole line in visual order.
function lineCandidates(items, dir) {
  if (dir === 'ltr') {
    const t = orderLtr(items);
    return { a: t, b: '', c: '' };
  }
  const a = orderRtl(items, false);
  const b = reverseVisual(a);
  const c = orderRtl(items, true);
  return { a, b, c };
}

function pageItemsToText(items, pageNo) {
  const lines = splitLines(items);
  const out = [];
  for (const line of lines) {
    const dir = lineDir(line.items);
    const cand = lineCandidates(line.items, dir);
    const list = [];
    for (const key of ['a', 'b', 'c']) {
      const t = cand[key];
      if (t) list.push({ k: key, t, s: arScore(t) });
    }
    if (!list.length) continue;
    list.sort((x, y) => y.s - x.s);
    out.push({ text: list[0].t, y: line.y, h: line.h, page: pageNo || 0 });
  }

  // A producer that draws the full stop at the visual left edge of a line puts
  // it at the start of the reconstructed line (".الإصابة مدى الحياة"). The
  // terminator belongs to the end of the line above it.
  const TERM_ONLY = /^([.!?\u061F\u2026\u06D4]+)\s*/;
  for (let i = 1; i < out.length; i++) {
    const m = TERM_ONLY.exec(out[i].text);
    if (!m) continue;
    const prev = out[i - 1];
    if (!prev.text) continue;
    // the line above already carries a full stop: this one is the same mark
    // drawn twice, not a second sentence
    if (!/[.!?\u061F\u2026\u06D4]$/.test(prev.text)) prev.text = prev.text.replace(/\s+$/, '') + m[1];
    out[i].text = out[i].text.slice(m[0].length);
  }
  for (let i = out.length - 1; i >= 0; i--) if (!out[i].text) out.splice(i, 1);

  let text = '';
  for (let i = 0; i < out.length; i++) {
    if (i > 0) {
      const prev = out[i - 1];
      const gap = prev.y - out[i].y;
      text += gap > Math.max(1.6 * Math.max(prev.h, out[i].h), 18) ? '\n\n' : '\n';
    }
    text += out[i].text;
  }
  return { text, lines: out };
}

// A page with almost no text is a picture of a page, not a page of text. One
// such page must not throw away the other 39, so the decision is per page: the
// pages that need it go to the OCR module (app/assets/ocr.js), and a page whose
// reading fails is reported instead of silently dropped.
const PAGE_TEXT_MIN = 8;
let ocrModule;

async function ocrForPages() {
  if (ocrModule === undefined) {
    try {
      ocrModule = await import('./ocr.js');
    } catch (e) {
      ocrModule = null;
    }
  }
  return ocrModule;
}

async function runOcr(file, pages, onStatus, signal) {
  const mod = await ocrForPages();
  if (!mod || typeof mod.ocrPdfFile !== 'function') return { error: 'ocr.unavailable' };
  try {
    const out = await mod.ocrPdfFile(file, { langs: 'ara', scale: 2, confidence: 60, pages, onStatus, signal });
    return out || { error: 'ocr.empty' };
  } catch (e) {
    return { error: (e && e.code) || 'ocr.failed', vars: (e && e.vars) || null };
  }
}

// The OCR pass over a whole file can run for minutes on a phone. It reports the
// page it is on through the caller's onStatus, and it can be stopped: these two
// events are how the shell knows to show a cancel control while it runs, so a
// long read is never a page the student cannot get out of.
let ocrJob = null;

function emitExtract(name, detail) {
  try {
    if (typeof document !== 'undefined' && document.dispatchEvent && typeof CustomEvent === 'function') {
      document.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
    }
  } catch (e) { /* a listener that throws must not stop the extraction */ }
}

function beginOcrJob(pages) {
  ocrJob = typeof AbortController === 'function' ? new AbortController() : null;
  emitExtract('a17:ocr-start', { pages });
  return ocrJob ? ocrJob.signal : undefined;
}

function endOcrJob(detail) {
  ocrJob = null;
  emitExtract('a17:ocr-end', detail || {});
}

function cancelExtraction() {
  if (!ocrJob) return false;
  try { ocrJob.abort(); } catch (e) { /* already finished */ }
  return true;
}

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('a17:cancel-extraction', () => { cancelExtraction(); });
}

// A text layer can be present and still be nonsense: a font whose glyphs map to
// the wrong characters gives letters that never appear in Arabic (the \u063B and
// \u063C shapes) and almost none of the words every Arabic text uses. Both
// signals were measured on the real lectures and the clean control:
//   L1 (broken font): 35.0% rare letters, 0.8% function words
//   L2 (good text):    5.3% rare letters, 16.9% function words
//   clean control:     5.4% rare letters, 18.1% function words
const STANDARD_AR = '\u0627\u0628\u062A\u062B\u062C\u062D\u062E\u062F\u0630\u0631\u0632\u0633\u0634\u0635\u0636\u0637\u0638\u0639\u063A\u0641\u0642\u0643\u0644\u0645\u0646\u0647\u0648\u064A\u0621\u0623\u0625\u0622\u0624\u0626\u0629\u0649';
const AR_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const RARE_LETTER_LIMIT = 0.15;
const FUNCTION_WORD_FLOOR = 0.05;

export function textLooksBroken(text) {
  const str = String(text || '');
  let arabic = 0;
  let rare = 0;
  for (const ch of str) {
    if (!AR_SCRIPT.test(ch)) continue;
    if (/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/.test(ch)) continue;
    arabic++;
    if (STANDARD_AR.indexOf(ch) === -1) rare++;
  }
  if (arabic < 200) return false;
  const toks = str.split(/\s+/).filter(Boolean);
  if (toks.length < 50) return false;
  // The rare-letter share is the measurement that does not depend on the kind of
  // document: a font whose glyphs map to the wrong characters produces letters
  // Arabic does not use, in any file.
  if (rare / Math.max(1, arabic) > RARE_LETTER_LIMIT) return true;
  // The function-word share only means something for a document that is mostly
  // Arabic prose. A terminology sheet, a glossary or a bilingual handout carries
  // its Latin terms beside the Arabic by design — half its words are English, so
  // the Arabic function words are naturally few and the ratio says nothing.
  const latin = (str.match(/[A-Za-z]/g) || []).length;
  if (latin > (arabic + latin) * 0.25) return false;
  const arabicToks = [];
  for (const raw of toks) {
    const t = raw.replace(/[^\u0600-\u06FF]/g, '');
    if (t) arabicToks.push(t);
  }
  // Too few Arabic words to judge the words themselves.
  if (arabicToks.length < 50) return false;
  let common = 0;
  for (const t of arabicToks) if (COMMON_AR.has(t)) common++;
  return common / arabicToks.length < FUNCTION_WORD_FLOOR;
}

async function extractPdf(file, onStatus, signal) {
  const lib = window.pdfjsLib;
  if (!lib) throw new ExtractError('err.read');
  // The worker URL cannot come from the module's own URL: the shipped build
  // inlines these modules into a plain script. An already-set workerSrc wins,
  // then an explicit override, then the app's own vendor folder.
  if (!lib.GlobalWorkerOptions.workerSrc) {
    const explicit = typeof window !== 'undefined' && window.A17_PDF_WORKER_URL;
    const base = typeof document !== 'undefined' && document.baseURI;
    const guess = base ? new URL('vendor/pdf.worker.min.js', base).href : '';
    if (explicit) lib.GlobalWorkerOptions.workerSrc = explicit;
    else if (guess) lib.GlobalWorkerOptions.workerSrc = guess;
    else throw new ExtractError('err.read');
  }
  const buf = new Uint8Array(await file.arrayBuffer());
  let pdf;
  try {
    pdf = await lib.getDocument({ data: buf, isEvalSupported: false, useSystemFonts: true }).promise;
  } catch (err) {
    const name = (err && err.name) || '';
    const msg = String((err && err.message) || '');
    if (name === 'PasswordException' || /password/i.test(msg)) throw new ExtractError('err.pdfPassword');
    throw new ExtractError('err.read');
  }
  const pages = pdf.numPages;
  const chunks = [];
  const allLines = [];
  const sparsePages = [];
  for (let p = 1; p <= pages; p++) {
    if (onStatus) onStatus(p, pages);
    const page = await pdf.getPage(p);
    let tc;
    try {
      tc = await page.getTextContent({ disableCombineTextItems: true, includeMarkedContent: false });
    } catch (e) {
      tc = await page.getTextContent();
    }
    const built = pageItemsToText(tc.items || [], p);
    const pageText = built.text;
    if (pageText.replace(/\s/g, '').length < PAGE_TEXT_MIN) sparsePages.push(p);
    if (pageText) {
      chunks.push(pageText);
      // keep the line heights: the heading detector works from them
      for (const line of built.lines) allLines.push(line);
    }
    page.cleanup();
  }

  // A file that is nothing but pictures of pages has no text layer to show, so
  // here OCR is not a repair for bad text: it is the only way to a lecture at
  // all. It runs once, over every page, with the caller's page progress and a
  // cancel. If it cannot run — the engine is not cached on this device yet, the
  // phone is offline, the reader stopped it — the file is still handed back
  // instead of thrown away: the pane opens on it and «اقرأه صور» is there to
  // try again. A dead end is the one outcome this shape must never get, because
  // a photographed handout is the file students upload most.
  // "Nothing but pictures" has to include the file that carries one line of
  // furniture: a stamped header, a channel name, a page number. 103 characters
  // over 37 pages is not a document either, it is a scan with a watermark, and
  // the all-image rule alone would let it through as a lecture of 103 letters.
  const rawChars = chunks.join('').replace(/\s/g, '').length;
  const mostlyImages = pages > 0 && sparsePages.length >= Math.ceil(pages * 0.8);
  const tooLittleText = pages > 0 && rawChars < 60 * pages;
  if (pages > 0 && (sparsePages.length === pages || (mostlyImages && tooLittleText))) {
    const jobSignal = signal || beginOcrJob(pages);
    const ocr = await runOcr(file, null, onStatus, jobSignal);
    const ocrText = cleanText((ocr && ocr.text) || '');
    const ocrChars = ocrText.replace(/\s/g, '').length;
    if (ocr && !ocr.error && ocrChars >= 60 && !textLooksBroken(ocrText)) {
      endOcrJob({ ok: true, pages });
      const unread = (ocr.pages || []).filter((pg) => pg.confidence != null && pg.confidence < 50).map((pg) => pg.page);
      const ocrLines = [];
      for (const pg of ocr.pages || []) {
        for (const line of String(pg.text || '').split('\n')) {
          const t = line.trim();
          if (t) ocrLines.push({ text: t, h: 0, page: pg.page });
        }
      }
      return {
        text: ocrText,
        pages,
        lines: [{ text: ocrText, h: 0, page: 1 }],
        ocr: {
          used: true,
          empty: !!ocr.empty,
          langs: ocr.langs,
          unreadPages: unread,
          review: true,
          pagesRead: (ocr.pages || []).length,
          chars: ocrText.length,
          wholeFile: true
        },
        titleMode: 'ocr',
        titleHints: { repeated: repeatedKeys(ocrLines, pages), page1Largest: '' }
      };
    }
    const reason = (ocr && ocr.error) || (ocrChars < 60 ? 'ocr.empty' : 'ocr.unreadable');
    endOcrJob({ ok: false, reason, cancelled: reason === 'ocr.cancelled' });
    emitExtract('a17:ocr-pending', { pages, reason });
    return {
      text: '',
      pages,
      lines: [],
      ocrPending: true,
      titleMode: 'ocr',
      ocr: { used: false, pending: true, reason, pages, langs: (ocr && ocr.langs) || null }
    };
  }

  if (sparsePages.length && sparsePages.length < pages) {
    const ocr = await runOcr(file, sparsePages, onStatus);
    if (ocr && !ocr.error && ocr.text) {
      const t = cleanText(ocr.text);
      if (t) chunks.push(t);
    } else if (ocr && ocr.error && chunks.join('').replace(/\s/g, '').length < 60 * pages) {
      // The image pages were most of the file and the read did not run: hand
      // back a pane the student can press, not a hundred characters of header.
      emitExtract('a17:ocr-pending', { pages, reason: ocr.error });
      return {
        text: '',
        pages,
        lines: [],
        ocrPending: true,
        titleMode: 'ocr',
        ocr: { used: false, pending: true, reason: ocr.error, pages, langs: (ocr && ocr.langs) || null }
      };
    }
  }

  const keptLines = stripChromeLines(allLines, pages);
  const rawText = cleanText(keptLines.length ? linesToText(keptLines) : chunks.join('\n\n'));
  // The reconstruction can leave a full stop glued to the word after it; the
  // same repair the sentence splitter uses belongs here, on the text the rest
  // of the app reads.
  const text = repairTerminators(repairGluedWords(repairLamAlefByDocument(rawText)), { arabicOnly: true });
  if (text.replace(/\s/g, '').length < 60) {
    throw new ExtractError('err.pdfScanned');
  }
  if (textLooksBroken(text)) {
    // The text layer is there but it is not Arabic. Read the pages as images
    // when the OCR module is present; never hand nonsense to the generator.
    const jobSignal = signal || beginOcrJob(pages);
    const ocr = await runOcr(file, null, onStatus, jobSignal);
    const ocrText = cleanText((ocr && ocr.text) || '');
    if (ocr && ocr.error) {
      endOcrJob({ ok: false, reason: ocr.error, cancelled: ocr.error === 'ocr.cancelled' });
      // no engine cached yet, no module, or the read failed: refuse honestly
      throw new ExtractError(ocr.error === 'ocr.cancelled' ? 'ocr.cancelled' : 'err.pdfScanned');
    }
    if (!ocrText || textLooksBroken(ocrText) || ocrText.replace(/\s/g, '').length < 60) {
      endOcrJob({ ok: false, reason: 'ocr.empty' });
      throw new ExtractError('err.pdfScanned');
    }
    endOcrJob({ ok: true, pages });
    const unread = (ocr.pages || []).filter((pg) => pg.confidence != null && pg.confidence < 50).map((pg) => pg.page);
    return {
      text: ocrText,
      pages,
      lines: [{ text: ocrText, h: 0, page: 1 }],
      ocr: { used: true, empty: !!ocr.empty, langs: ocr.langs, unreadPages: unread, review: true },
      titleMode: 'ocr'
    };
  }
  // What the page layout proves about the file's structure, for the heading
  // detector and for the title: the lines that repeat on page after page (never
  // structure), and the largest line of page one.
  const repeated = repeatedKeys(keptLines, pages);
  const body = bodyHeightOf(keptLines);
  return {
    text,
    pages,
    lines: keptLines.map((l) => ({ text: l.text, h: l.h, page: l.page })),
    titleHints: { repeated, page1Largest: largestLabelOnPage(keptLines, 1, body) }
  };
}

// Running headers, footers, page numbers and the repeated furniture of a
// printed web page are not part of the lecture: a line that comes back on page
// after page says nothing about the content, so it is dropped before the blocks
// are built. One-off lines are never touched.
// Two separate signals, so a heading that legitimately repeats is only removed
// by the pattern rule and never by the repetition rule alone.
const CHROME_PATTERNS = [
  /^\s*\u0627\u0644\u0631\u0626\u064a\u0633\u064a\u0629\s*\//,          // الرئيسية /
  /\u062a\u0645\u062a \u0627\u0644\u0643\u062a\u0627\u0628\u0629 \u0628\u0648\u0627\u0633\u0637\u0629/,  // تمت الكتابة بواسطة
  /\u0623\u0636\u0641 .{0,20}\u0643\u0645\u0635\u062f\u0631 \u0645\u0641\u0636\u0644/,               // أضف ... كمصدر مفضل
  /^\s*(\u0627\u0644\u062a\u0635\u0646\u064a\u0641\u0627\u062a|\u0627\u0644\u0623\u0643\u062b\u0631 \u0631\u0648\u0627\u062c\u0627|\u0623\u062c\u062f\u062f \u0627\u0644\u0645\u0642\u0627\u0644\u0627\u062a|\u0630\u0627\u062a \u0635\u0644\u0629|\u0645\u0642\u0627\u0644\u0627\u062a \u0630\u0627\u062a \u0635\u0644\u0629|\u0645\u062d\u062a\u0648\u064a\u0627\u062a|\u0627\u0644\u0645\u0631\u0627\u062c\u0639|\u0627\u0644\u0645\u0635\u0627\u062f\u0631|\u0634\u0627\u0631\u0643)\s*$/,
  /^\s*(\u0627\u0642\u0631\u0623 \u0623\u064a\u0636\u0627|\u0645\u0648\u0627\u0636\u064a\u0639 \u0630\u0627\u062a \u0635\u0644\u0629|\u062a\u0627\u0628\u0639\u0646\u0627 \u0639\u0644\u0649)\b/,
  /^\s*\u0622\u062e\u0631 \u062a\u062d\u062f\u064a\u062b\s*:/                    // آخر تحديث:
];

const PAGE_TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u08D3-\u08E1]/g;

function isChromeLine(text) {
  const key = String(text).trim().replace(PAGE_TASHKEEL, '');
  if (!key) return true;
  if (/^[\d\u0660-\u0669\s\-\/.:()\u2013\u2014]+$/.test(key)) return true;
  for (const re of CHROME_PATTERNS) if (re.test(key)) return true;
  return false;
}

function stripChromeLines(lines, pageCount) {
  const counts = new Map();
  for (const l of lines) {
    const key = l.text.trim();
    if (!key || key.length > 60) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const repeated = Math.max(3, Math.ceil(pageCount * 0.6));
  return lines.filter((l) => {
    const key = l.text.trim();
    if (!key) return false;
    if (isChromeLine(key)) return false;
    if (key.length <= 60 && (counts.get(key) || 0) >= repeated) return false;
    return true;
  });
}

// Rebuild the text from the surviving lines, keeping the paragraph gaps the
// page layout showed.
const ENDS_SENTENCE = /[.!?\u061F:\u061B]$/;
const BULLET_START = /^\s*([-*\u2022\u00B7]|\d+[.)]|[\u0623-\u064A]\))/;

function linesToText(lines) {
  let out = '';
  let prev = null;
  for (const l of lines) {
    if (prev) {
      const gap = prev.y - l.y;
      const sameSize = Math.abs((l.h || 0) - (prev.h || 0)) <= Math.max(0.6, 0.12 * (prev.h || 10));
      // A printed line is a line of a paragraph, not a paragraph: join it when
      // the previous line did not end a sentence and the type size is the same.
      const joins = l.page === prev.page && sameSize && !ENDS_SENTENCE.test(prev.text)
        && prev.text.length > 30 && !BULLET_START.test(l.text)
        && gap <= Math.max(1.9 * Math.max(prev.h, l.h), 22);
      out += joins ? ' ' : (l.page !== prev.page || gap > Math.max(1.6 * Math.max(prev.h, l.h), 18) ? '\n\n' : '\n');
    }
    out += l.text;
    prev = l;
  }
  return out;
}

// The lam-alef ligature in some fonts maps to its two letters in the wrong
// order, so "العلامات" comes out "العالمات". A general rule cannot tell that
// from "المعالجة", so the document is its own dictionary: swap only when the
// swapped word is used correctly somewhere else in the same file.
function repairLamAlefByDocument(text) {
  const words = String(text).match(/[\u0621-\u064A]+/g) || [];
  if (!words.length) return text;
  const seen = new Map();
  for (const w of words) seen.set(w, (seen.get(w) || 0) + 1);
  const cache = new Map();
  return String(text).replace(/[\u0621-\u064A]+/g, (word) => {
    if (cache.has(word)) return cache.get(word);
    let out = word;
    for (let i = 2; i < out.length - 1; i++) {
      if (out[i] !== '\u0627' || out[i + 1] !== '\u0644') continue;
      const fixed = out.slice(0, i) + '\u0644\u0627' + out.slice(i + 2);
      if ((seen.get(fixed) || 0) > 0) {
        out = fixed;
        i++;
      }
    }
    cache.set(word, out);
    return out;
  });
}

// Source junk that survives the page filter: site footers glued to the last real
// line of a page, copyright signatures, and OCR noise that mixes digits,
// brackets and letters. Nothing here is content, and the generator would build
// questions out of it.
const RIGHTS = /(\u00A9|\u062C\u0645\u064A\u0639 \u0627\u0644\u062D\u0642\u0648\u0642|\u062D\u0642\u0648\u0642 \u0645\u062D\u0641\u0648\u0638\u0629|all rights reserved|\u0645\u0648\u0642\u0639 \u0645\u0648\u0636\u0648\u0639)/i;
const OCR_TOKEN_MAP = { '\u0660\u0662': 'O2', '\u0662\u0660\u0662': 'CO2', '\u0660\u0662\u0662': 'O2' };
const AR_LETTER_TEST = /[\u0621-\u064A]/;

// The same junk sits in the plain text, where the summary and the bilingual
// view read it. Cut it line by line, keeping the real part of the line.
function cleanupText(text) {
  const lines = String(text).split('\n');
  const out = [];
  for (const line of lines) {
    if (!RIGHTS.test(line)) { out.push(line); continue; }
    const cut = line.search(RIGHTS);
    const head = line.slice(0, cut).replace(/[\s\-\u2013\u2014|,]+$/, '').trim();
    if (head.length >= 25 && AR_LETTER_TEST.test(head)) out.push(head);
  }
  return out.join('\n');
}

function cleanupBlocks(blocks, opts) {
  const stats = { dropped: 0, stripped: 0, noise: 0, remapped: 0 };
  const out = [];
  for (const b of blocks) {
    let text = String(b.text || '').trim();
    if (!text) continue;
    if (RIGHTS.test(text)) {
      // keep the real part of a line that a footer was appended to
      const cut = text.search(RIGHTS);
      const head = text.slice(0, cut).replace(/[\s\-\u2013\u2014|,]+$/, '').trim();
      if (head.length >= 25 && AR_LETTER_TEST.test(head)) {
        text = head;
        stats.stripped++;
      } else {
        stats.dropped++;
        continue;
      }
    }
    const tokens = text.split(/\s+/);
    const kept = [];
    for (const tok of tokens) {
      if (OCR_TOKEN_MAP[tok]) {
        kept.push(OCR_TOKEN_MAP[tok]);
        stats.remapped++;
        continue;
      }
      const digits = (tok.match(/[\d\u0660-\u0669]/g) || []).length;
      const letters = (tok.match(/[\u0621-\u064A]/g) || []).length;
      const brackets = /[)(\]\[{}\/\\]/.test(tok);
      const noisy = tok.length > 8 && digits >= 2 && letters >= 2 && brackets;
      if (noisy) {
        stats.noise++;
        if (opts && opts.ocr) continue;
        continue;
      }
      kept.push(tok);
    }
    const clean = kept.join(' ').trim();
    if (!clean || clean.length < 2) { stats.dropped++; continue; }
    out.push({ type: b.type, text: clean });
  }
  return { blocks: out, stats };
}

// ---------- structure: what is a heading, and what titles the file ----------
// One rule serves a printed page, a Word file and a slide deck. A source that
// states its structure (an <h1>, a slide's title placeholder) is believed
// directly; everything else is decided from the line itself, the type size
// where the format records one, and where the line sits on the page. A PDF text
// layer carries no bold flag and a DOCX carries no font size, so each rule uses
// only what its source can prove.
const SENT_END = /[.!?\u061F\u2026]$/;
const CLAUSE_PUNCT = /[\u060C\u061B,;]/;
// A section word at the start of a short line opens a section.
const HEAD_HINT = /^(?:ال)?(?:فصل|باب|وحدة|محاضرة|درس|مقدمة|خاتمة|ملخص|خلاصة|مراجع|أهداف|خطوات|مضاعفات|أسباب|علامات|أعراض|علاج|تشخيص|وقاية|تعريف|مخطط|جدول|ملاحظات|تمارين|أسئلة|chapter|unit|book|module|lecture|lesson|section|part|introduction|conclusion|summary|outline|objectives|key points|steps|causes|signs|symptoms|treatment|diagnosis|definition|overview|review|references)(?=\s|$|[:\u060C\u061B.)])/i;
// The name of a department, a faculty or a hospital on a printed page is the
// page's furniture, not the lecture: it titles nothing. This is the line the
// real lecture was named after.
const FURNITURE = /^(?:قسم|كلية|جامعة|معهد|وزارة|إدارة|هيئة|مستشفى|شعبة|إعداد|أستاذ|دكتور|faculty|university|department|college|ministry|hospital|prepared by|lecturer)(?=\s|$|[:\u060C\u061B])/i;
// The same words anywhere in a line: a header band that the page reader glued
// to the title under it is still a header.
const FURNITURE_IN = /(?:^|\s)(?:قسم|كلية|جامعة|معهد|وزارة|إدارة|هيئة|مستشفى|faculty|university|department|college|ministry|hospital)(?=\s|$|[:\u060C\u061B])/i;
// Letters glued into one run («تمريضالباطني») come from a broken producer, not
// from a writer: a line carrying one is never a label and never a title.
const GLUED_RUN = /[\u0621-\u064A\u0640]{16,}/;

function lineKey(s) {
  return String(s == null ? '' : s).replace(/[\s\u00A0\u0640]+/g, ' ').trim();
}

// "1." -> 1, "1.1" -> 2, and the same outline when a producer draws the number
// after the words it belongs to ("خطوات الفحص 1.1"), which Arabic right-to-left
// exports do. The writer's outline is the strongest structure a file carries,
// because it does not depend on a font size the file may not report.
function outlineDepth(text) {
  const t = String(text == null ? '' : text).trim();
  const lead = numberingDepth(t);
  if (lead) return lead;
  const multi = /(?:^|\s)(\d+(?:\.\d+)+)\.?$/.exec(t);
  if (multi) return multi[1].split('.').length;
  if (/(?:^|\s)\d+\.$/.test(t)) return 1;
  return 0;
}

// A line that comes back on page after page is furniture, not structure: it must
// never become a heading and never become the title. This is the repetition
// signal stripChromeLines already uses, kept separate and at a lower threshold,
// because a two-page handout never reaches the count that removes text and its
// department header would otherwise title the lecture.
function repeatedKeys(lines, pageCount) {
  const seen = new Map();
  for (const l of lines || []) {
    const k = lineKey(l && l.text);
    if (!k || k.length > 70) continue;
    if (!seen.has(k)) seen.set(k, new Set());
    seen.get(k).add(l.page == null ? 0 : l.page);
  }
  const need = Math.max(2, Math.ceil((pageCount || 1) * 0.5));
  const out = new Set();
  for (const [k, pages] of seen) if (pages.size >= need) out.add(k);
  return out;
}

// The body size of a document: the line height used by the most lines.
function bodyHeightOf(lines) {
  const counts = new Map();
  for (const l of lines || []) {
    const h = Math.round(((l && l.h) || 0) * 2) / 2;
    if (h > 0) counts.set(h, (counts.get(h) || 0) + 1);
  }
  let body = 0;
  let best = -1;
  for (const [h, n] of counts) {
    if (n > best || (n === best && h < body)) { best = n; body = h; }
  }
  return body;
}

// The largest label on a page: the line a reader sees as that page's title.
function largestLabelOnPage(lines, page, body) {
  let best = null;
  for (const l of lines || []) {
    if ((l.page == null ? 0 : l.page) !== page) continue;
    const t = lineKey(l.text);
    if (!t || t.length > 120 || SENT_END.test(t) || GLUED_RUN.test(t) || FURNITURE.test(t)) continue;
    if (!/[\u0621-\u064A]|[A-Za-z]/.test(t)) continue;
    if (!best || (l.h || 0) > (best.h || 0)) best = { text: t, h: l.h || 0 };
  }
  if (!best) return '';
  // A title is set larger than the body; a header line is not.
  if (body > 0 && best.h < body * 1.15) return '';
  return best.text;
}

function isLabelText(text) {
  const t = lineKey(text);
  if (t.length < 3 || t.length > 90) return false;
  // A trailing outline number ("خطوات الفحص 1.1") ends in a dot that is not the
  // end of a sentence: judge the words before it.
  const core = t.replace(/\s*\d+(?:\.\d+)*\.?$/, '');
  if (SENT_END.test(core)) return false;
  if (!/[\u0621-\u064A]|[A-Za-z]/.test(t)) return false;
  return true;
}

// The decision. `ev` carries only what the source can prove:
//   sizeRatio   this line's height over the document's body height (PDF)
//   bold        the paragraph is set in bold (DOCX <strong>, PPTX b="1")
//   firstOnPage the first real line of its page or slide
//   pageLines   how many lines that page carries (a slide has few)
//   repeated    the line comes back on most pages
//   introduces  something longer follows it
function headingType(text, ev) {
  const t = lineKey(text);
  const e = ev || {};
  const say = (type, why) => { if (e.report) e.report.why = why; return type; };
  if (!isLabelText(t)) return '';
  // A line that opens with punctuation is a fragment the producer split, not a
  // label a writer set.
  if (/^[.,;:\u060C\u061B\u061F!?)\]\-\u2013\u2014]/.test(t)) return '';
  if (GLUED_RUN.test(t)) return '';
  if (FURNITURE.test(t)) return '';
  if (e.repeated && e.repeated.has(t)) return '';
  if (isJunkLine(t, { expectArabic: e.expectArabic !== false })) return '';
  const words = t.split(' ').length;
  // "محاضرة 3 — الفرقة الثانية" sits under the title; it is the lecture's
  // reference line, not one of its sections.
  if (/^(?:ال)?(?:محاضرة|درس|lecture|lesson)\s+\S+\s*[—–-]\s*\S/.test(t)) return '';
  const num = outlineDepth(t);
  // The writer's own outline, at any type size and in either reading order.
  if (num && t.length <= 90 && words <= 12 && !CLAUSE_PUNCT.test(t)) {
    return say('h' + Math.min(3, Math.max(1, num)), 'number');
  }
  // A section word opens a section even when the type size says nothing.
  if (t.length <= 70 && words <= 8 && HEAD_HINT.test(t)) return say('h1', 'word');
  // A short label ending in a colon introduces the lines under it.
  if (t.length <= 60 && words <= 8 && /[:\uFF1A]$/.test(t)) return say('h1', 'colon');
  const ratio = Number(e.sizeRatio) || 0;
  // A glossary or a table prints every line at one size and one shape; a line
  // is a heading only when the page sets it apart, which means it is taller
  // than the line under it as well as taller than the body.
  const big = ratio >= 1.22 && (e.tallerThanNext !== false || e.introduces);
  const bold = !!e.bold;
  if (big || bold) {
    if (t.length > 90 || words > 14) return '';
    if (big && ratio >= 1.45) return say('h1', 'size');
    if (big) return say('h2', 'size');
    // Bold and nothing else to go on. A heading in bold is followed by text
    // that is not bold; a file with every paragraph in bold is not a file of
    // headings, so there the line is left as text.
    return e.nextBold ? '' : say('h1', 'bold');
  }
  // The first lines of a page or a slide title it. A page of prose opens
  // wherever the previous page stopped, so this only applies to a page with a
  // slide's few lines; a running header is excluded by being furniture, by
  // repeating, or by being set smaller than the body.
  const sparse = e.pageLines != null && e.pageLines > 0 && e.pageLines <= 10;
  const starts = e.firstOnPage ? (e.introduces || sparse) : (sparse && e.introduces);
  if (starts && !CLAUSE_PUNCT.test(t)
      && !(ratio > 0 && ratio < 0.95) && t.length <= 55 && words <= 7) {
    return say('h2', 'position');
  }
  return '';
}

// Apply the rule to a block list that already carries what its source knew. A
// heading has to introduce something: the block after it is longer and is not
// itself bold. Headings are also capped, so a file of short lines cannot turn
// into a file of headings.
function promoteBlocks(blocks, opts) {
  const o = opts || {};
  const list = (blocks || []).filter((b) => b && lineKey(b.text));
  const out = [];
  const cap = Math.max(1, Math.round(list.length * 0.45));
  let promoted = 0;
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const text = lineKey(b.text);
    if (b.type && b.type !== 'p') { out.push({ type: b.type, text }); promoted++; continue; }
    const next = list[i + 1];
    const nextText = next ? lineKey(next.text) : '';
    const introduces = !nextText
      || (!next.bold && (nextText.length > text.length * 1.4 || nextText.length > text.length + 30));
    const type = promoted < cap ? headingType(text, {
      bold: !!b.bold,
      sizeRatio: b.sizeRatio || 0,
      firstOnPage: !!b.firstOnPage,
      repeated: o.repeated || null,
      expectArabic: o.expectArabic,
      nextBold: !!(next && next.bold),
      introduces
    }) : '';
    if (type) { out.push({ type, text }); promoted++; }
    else out.push({ type: 'p', text });
  }
  return out;
}

// PDF blocks from the lines, using the height each line was drawn at: the body
// height is the most common line height in the file, and anything clearly
// taller is a heading. A PDF carries no <h1>, only a font size, so that is the
// strongest signal a printed document gives about its structure; headingType
// covers the files that print every line at one size, or report none at all.
function pdfBlocksFromLines(lines, hints) {
  const list = (lines || []).filter((l) => l && l.text && String(l.text).trim());
  if (!list.length) return [];
  const body = bodyHeightOf(list);
  if (!body) return [];
  const repeated = (hints && hints.repeated) || null;
  // The lines that can title their page: on a page with a slide's few lines,
  // the first two that are neither furniture nor repeated (a printed page puts
  // its header above its title); otherwise only the topmost.
  const byPage = new Map();
  for (const l of list) {
    const p = l.page == null ? 0 : l.page;
    if (!byPage.has(p)) byPage.set(p, []);
    byPage.get(p).push(l);
  }
  const pageLines = new Map();
  const pageFirst = new Set();
  byPage.forEach((arr, p) => {
    pageLines.set(p, arr.length);
    const usable = arr.filter((l) => (l.h || 0) >= body * 0.85 && lineKey(l.text));
    if (!usable.length) return;
    usable.sort((a, b) => (b.y || 0) - (a.y || 0));
    const take = arr.length <= 10 ? 2 : 1;
    let taken = 0;
    for (const l of usable) {
      const t = lineKey(l.text);
      if (FURNITURE.test(t) || (repeated && repeated.has(t))) continue;
      pageFirst.add(p + '|' + Math.round((l.y || 0) * 10));
      taken++;
      if (taken >= take) break;
    }
  });
  const BULLET = /^\s*([-*•·]|\d+[.)]|[\u0623-\u064A]\))/;
  // What each line proves on its own. A heading is only as good as the evidence
  // behind it: an outline number, a section word, a colon, or a real difference
  // in size or weight are the document saying so. Position — a short line near
  // the top of a page — is a guess, and on a terminology sheet every entry looks
  // like that.
  const rows = [];
  for (let i = 0; i < list.length; i++) {
    const l = list[i];
    const text = String(l.text).trim();
    if (!text) continue;
    const ratio = (l.h || body) / body;
    const next = list[i + 1];
    const nextText = next ? lineKey(next.text) : '';
    const tallerThanNext = !next || (l.h || 0) >= (next.h || 0) * 1.08;
    const introduces = !!nextText && nextText.length > lineKey(text).length;
    const report = {};
    let type = headingType(text, {
      sizeRatio: ratio,
      tallerThanNext,
      firstOnPage: pageFirst.has((l.page == null ? 0 : l.page) + '|' + Math.round((l.y || 0) * 10)),
      pageLines: pageLines.get(l.page == null ? 0 : l.page) || 0,
      repeated,
      introduces,
      report
    });
    if (!type && ratio >= 1.12 && (tallerThanNext || introduces)) {
      type = ratio >= 1.45 ? 'h1' : 'h2';
      report.why = 'size';
    }
    rows.push({ text, type, why: type ? (report.why || 'position') : '' });
  }
  // Assemble blocks, keeping only the headings in `keep`.
  const assemble = (keep) => {
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const type = keep.has(i) ? r.type : '';
      if (type) { out.push({ type, text: r.text }); continue; }
      const prev = out[out.length - 1];
      // A printed line is a line of a paragraph, not a paragraph: when the
      // previous body line does not end a sentence, this one continues it.
      if (prev && prev.type === 'p' && !/[.!?\u061F:\u061B]$/.test(prev.text)
          && prev.text.length > 30 && !BULLET.test(r.text)) {
        prev.text += ' ' + r.text;
        continue;
      }
      out.push({ type: 'p', text: r.text });
    }
    return out;
  };
  let keep = new Set();
  rows.forEach((r, i) => { if (r.type) keep.add(i); });
  let blocks = assemble(keep);
  // Past about a quarter of the blocks, a document is not marking its structure
  // any more, it is printing a list. Drop the position-only headings until the
  // count is back under the line, keeping a proportional share of them across
  // the whole file rather than truncating from the front.
  // A slide is a page that carries a handful of lines, and on a slide the first
  // line is the title by convention: there, position is the structure, not a
  // guess, so a deck keeps every slide title it has.
  let pageTotal = 0;
  pageLines.forEach((n) => { pageTotal += n; });
  const slideLike = pageLines.size > 0 && pageTotal / pageLines.size <= 10;
  let limit = Math.round(blocks.length * 0.25);
  // The quarter rule is a rule about long files: a two-page handout with eleven
  // headings over twenty-two blocks is normal structure, not a printed list.
  const longEnough = blocks.length >= 60;
  for (let pass = 0; pass < 3 && !slideLike && longEnough && keep.size > limit; pass++) {
    const weak = [];
    rows.forEach((r, i) => { if (r.why === 'position') weak.push(i); });
    const strong = keep.size - weak.length;
    const budget = Math.max(0, limit - strong);
    const drop = weak.length > budget ? weak.length - budget : 0;
    if (drop > 0) {
      const step = weak.length / drop;
      for (let k = 0; k < drop; k++) keep.delete(weak[Math.floor((k + 1) * step) - 1]);
      blocks = assemble(keep);
      limit = Math.round(blocks.length * 0.25);
    } else {
      break;
    }
  }
  return blocks;
}

// ---------- DOCX ----------
function blocksFromHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const blocks = [];
  // A paragraph set in bold is how a Word file that never used a Heading style
  // says "this is a heading": mammoth writes it as <p><strong>…</strong></p>,
  // and a tag-only reading saw an ordinary paragraph. The share, not the
  // presence, is what counts, so a bold word inside a sentence stays a sentence.
  const boldShare = (el) => {
    const total = (el.textContent || '').replace(/\s+/g, ' ').trim().length;
    if (!total) return 0;
    let bold = 0;
    for (const s of Array.from(el.querySelectorAll('strong, b'))) {
      bold += (s.textContent || '').replace(/\s+/g, ' ').trim().length;
    }
    return Math.min(1, bold / total);
  };
  const push = (type, text, el) => {
    if (!text) return;
    // Block text reaches generation, not only the screen: repair a Latin↔Arabic word
    // boundary here so outputs are not built from glued words.
    if (type === 'p') text = repairScriptBoundaries(text);
    const block = { type, text };
    if (type === 'p' && el && boldShare(el) >= 0.8) block.bold = true;
    blocks.push(block);
  };
  const walk = (node) => {
    for (const el of Array.from(node.children)) {
      const tag = el.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const text = el.textContent.trim();
        if (text) blocks.push({ type: 'h' + Math.min(3, Number(tag[1])), text });
        continue;
      }
      if (tag === 'p' || tag === 'blockquote') {
        push('p', el.textContent.replace(/\s+/g, ' ').trim(), el);
        continue;
      }
      if (tag === 'ul' || tag === 'ol') {
        for (const li of Array.from(el.children)) {
          push('p', li.textContent.replace(/\s+/g, ' ').trim(), li);
        }
        continue;
      }
      if (tag === 'table') {
        for (const tr of Array.from(el.querySelectorAll('tr'))) {
          const cells = Array.from(tr.children).map((c) => c.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
          if (cells.length) blocks.push({ type: 'p', text: cells.join(' — ') });
        }
        continue;
      }
      if (el.children.length) walk(el);
      else push('p', el.textContent.replace(/\s+/g, ' ').trim(), el);
    }
  };
  walk(doc.body);
  // A Heading 1 already arrived as a heading; the rest is decided from the text.
  return promoteBlocks(blocks, {});
}

async function extractDocx(file) {
  const mammoth = window.mammoth;
  if (!mammoth) throw new ExtractError('err.read');
  const arrayBuffer = await file.arrayBuffer();
  let result;
  try {
    result = await mammoth.convertToHtml({ arrayBuffer });
  } catch (e) {
    throw new ExtractError('err.read');
  }
  let blocks = blocksFromHtml(result.value || '');
  if (!blocks.length) {
    try {
      const raw = await mammoth.extractRawText({ arrayBuffer });
      blocks = blocksFromPlainText(raw.value || '');
    } catch (e) { /* keep empty */ }
  }
  const text = cleanText(blocksToText(blocks));
  if (!text) throw new ExtractError('err.empty');
  return { text, blocks };
}

// ---------- PPTX ----------
const DRAW = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PRES = 'http://schemas.openxmlformats.org/presentationml/2006/main';

async function extractPptx(file) {
  const JSZip = window.JSZip;
  if (!JSZip) throw new ExtractError('err.read');
  let zip;
  try { zip = await JSZip.loadAsync(await file.arrayBuffer()); }
  catch (e) { throw new ExtractError('err.pptx'); }
  const names = Object.keys(zip.files)
    .map((n) => ({ n, m: /^ppt\/slides\/slide(\d+)\.xml$/.exec(n) }))
    .filter((x) => x.m)
    .sort((a, b) => Number(a.m[1]) - Number(b.m[1]));
  if (!names.length) throw new ExtractError('err.pptx');
  // A slide states its own structure in the title placeholder; a text box with
  // no placeholder is body. A line that comes back on slide after slide is the
  // deck's furniture and is left out, the same way a running header is left out
  // of a printed page.
  const slides = [];
  const slideLines = [];
  for (let i = 0; i < names.length; i++) {
    const xml = await zip.files[names[i].n].async('string');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const titles = [];
    const body = [];
    const addLine = (list, p) => {
      const runs = Array.from(p.getElementsByTagNameNS(DRAW, 't'));
      const line = runs.map((t) => t.textContent || '').join('').replace(/\s+/g, ' ').trim();
      if (!line) return;
      let boldRuns = 0;
      for (const r of runs) {
        const holder = r.parentNode;
        const pr = holder && holder.getElementsByTagNameNS ? holder.getElementsByTagNameNS(DRAW, 'rPr')[0] : null;
        const b = pr && pr.getAttribute('b');
        if (b === '1' || b === 'true') boldRuns++;
      }
      list.push({ text: line, bold: runs.length > 0 && boldRuns === runs.length });
      slideLines.push({ text: line, page: i + 1 });
    };
    for (const sp of Array.from(doc.getElementsByTagNameNS(PRES, 'sp'))) {
      const ph = sp.getElementsByTagNameNS(PRES, 'ph')[0];
      const kind = ph ? String(ph.getAttribute('type') || '') : '';
      const isTitle = kind === 'title' || kind === 'ctrTitle';
      for (const p of Array.from(sp.getElementsByTagNameNS(DRAW, 'p'))) {
        addLine(isTitle ? titles : body, p);
      }
    }
    if (!titles.length && !body.length) {
      // A shape tree this reader does not understand: read every paragraph.
      for (const p of Array.from(doc.getElementsByTagNameNS(DRAW, 'p'))) addLine(body, p);
    }
    slides.push({ titles, body });
  }
  const repeated = repeatedKeys(slideLines, names.length);
  const blocks = [];
  for (let i = 0; i < slides.length; i++) {
    const s = slides[i];
    const usable = s.titles.concat(s.body).filter((l) => !repeated.has(lineKey(l.text)));
    if (!usable.length) continue;
    // The first surviving line titles the slide. With a title placeholder that
    // is the slide's title; without one it is the first line of the slide.
    blocks.push({ type: i === 0 ? 'h1' : 'h2', text: usable[0].text });
    for (const line of usable.slice(1)) blocks.push({ type: 'p', text: line.text, bold: line.bold });
  }
  const finalBlocks = promoteBlocks(blocks, { repeated });
  const text = cleanText(blocksToText(finalBlocks));
  if (!text) throw new ExtractError('err.empty');
  return { text, blocks: finalBlocks };
}

// ---------- plain text ----------
async function extractPlain(file) {
  const text = cleanText(await file.text());
  if (!text) throw new ExtractError('err.empty');
  const isMd = /\.(md|markdown)$/i.test(file.name);
  const blocks = isMd ? stripMarkdown(text) : blocksFromPlainText(text);
  return { text, blocks: blocks.length ? blocks : blocksFromPlainText(text) };
}

export async function extractFile(file, { onStatus, lang, signal } = {}) {
  if (!file) throw new ExtractError('err.read');
  if (file.size > MAX_BYTES) throw new ExtractError('err.tooLarge');
  const ext = extOf(file.name);
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  const kind = sniff(head);

  // The extension is a claim; the first bytes are the fact.
  if (kind === 'ole') throw new ExtractError('err.docOld');
  if (!['pdf', 'docx', 'pptx', 'txt', 'md', 'markdown'].includes(ext)) {
    throw new ExtractError('err.type');
  }
  if (kind === 'image' || kind === 'binary') throw new ExtractError('err.type');
  if (ext === 'pdf' && kind !== 'pdf') throw new ExtractError('err.type');
  if ((ext === 'docx' || ext === 'pptx') && kind !== 'zip') throw new ExtractError('err.type');
  if (ext === 'txt' || ext === 'md' || ext === 'markdown') {
    if (kind !== 'text' || !decodesAsText(head)) throw new ExtractError('err.type');
  }

  let out;
  if (ext === 'pdf') {
    if (onStatus) onStatus(0, 0);
    out = await extractPdf(file, (p, n) => onStatus && onStatus(p, n), signal);
    if (out.ocrPending) {
      // No text yet. The file is still the lecture the student picked, so the
      // preview opens on it with its title and the «اقرأه صور» control in
      // reach, instead of the upload ending in a message with nothing to press.
      return {
        title: guessTitle('', [], file.name, { mode: 'ocr' }),
        blocks: [],
        text: '',
        pages: out.pages || 0,
        kind: 'pdf',
        sections: sectionize([]),
        source: file.name,
        ocr: out.ocr || null,
        needsReview: true,
        ocrPending: true,
        cleanup: { dropped: 0, stripped: 0, noise: 0, remapped: 0 }
      };
    }
    out.blocks = pdfBlocksFromLines(out.lines, out.titleHints);
    if (!out.blocks.length) out.blocks = blocksFromPlainText(out.text);
  } else if (ext === 'docx') {
    out = await extractDocx(file);
  } else if (ext === 'pptx') {
    out = await extractPptx(file);
  } else {
    out = await extractPlain(file);
  }

  let blocks = out.blocks && out.blocks.length ? out.blocks : blocksFromPlainText(out.text);
  const cleanup = cleanupBlocks(blocks, { ocr: !!(out.ocr && out.ocr.used) });
  blocks = cleanup.blocks;
  const text = cleanupText(cleanText(out.text || blocksToText(blocks)));
  if (text.replace(/\s/g, '').length < 60) throw new ExtractError('err.empty');

  // The title comes from the document's own structure, not from whichever line
  // the page furniture put first: its first real heading, then the largest line
  // of page one, then the file name. Only a pasted text, which has neither
  // pages nor headings, still takes its first line.
  const titleMode = out.titleMode || (ext === 'pdf' ? 'pdf' : ext === 'pptx' ? 'pptx' : ext === 'docx' ? 'docx' : 'text');
  const title = guessTitle(text, blocks, file.name, {
    mode: titleMode,
    repeated: out.titleHints ? out.titleHints.repeated : null,
    page1Largest: out.titleHints ? out.titleHints.page1Largest : ''
  });

  const sections = sectionize(blocks);
  return {
    title,
    blocks,
    text,
    pages: out.pages || 0,
    kind: ext,
    sections,
    source: file.name,
    // a file read by OCR must be reviewed by the user before anything is built
    ocr: out.ocr || null,
    needsReview: !!(out.ocr && out.ocr.used) || !!out.ocrPending,
    cleanup: cleanup.stats
  };
}

// Read a whole file again as images. This is the manual route for a text layer
// that is readable but wrong (a lam-alef swapped inside words), which no score
// can detect: the user presses the control in the preview and gets the OCR text
// back through the same shape extractFile returns, behind the review gate.
export async function extractWithOcr(file, { onStatus, signal } = {}) {
  if (!file) throw new ExtractError('err.read');
  if (file.size > MAX_BYTES) throw new ExtractError('err.tooLarge');
  const ocr = await runOcr(file, null, onStatus, signal);
  if (ocr && ocr.error) throw new ExtractError(ocr.error);
  const text = cleanText((ocr && ocr.text) || '');
  if (!text || text.replace(/\s/g, '').length < 60) throw new ExtractError('err.pdfScanned');
  const blocks = blocksFromPlainText(text);
  const sections = sectionize(blocks);
  const unread = (ocr.pages || []).filter((pg) => pg.confidence != null && pg.confidence < 50).map((pg) => pg.page);
  // the first line of an OCR'd page is the title, punctuation and all
  const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean) || '';
  const title = firstLine && firstLine.length <= 90 ? firstLine.slice(0, 120) : guessTitle(text, blocks, file.name);
  return {
    title,
    blocks,
    text,
    pages: ocr.numPages || (ocr.pages || []).length || 0,
    kind: 'pdf',
    sections,
    source: file.name,
    ocr: {
      used: true,
      empty: !!ocr.empty,
      langs: ocr.langs,
      unreadPages: unread,
      pagesRead: (ocr.pages || []).length,
      chars: text.length,
      review: true
    },
    needsReview: true
  };
}

export function textFromPaste(raw) {
  const text = cleanText(raw);
  if (!text) throw new ExtractError('err.pasteEmpty');
  if (text.replace(/\s/g, '').length < 60) throw new ExtractError('err.short');
  const blocks = blocksFromPlainText(text);
  const title = guessTitle(text, blocks, 'pasted');
  return { title, blocks, text, pages: 0, kind: 'pasted', sections: sectionize(blocks), source: 'pasted' };
}

export function guessTitle(text, blocks, source, hints) {
  const h = hints || {};
  const mode = h.mode || 'text';
  const repeated = h.repeated || null;
  const firstLineText = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  const base = String(source || '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  const usable = (s) => {
    const t = lineKey(s);
    if (!t || t.length < 3 || t.length > 120) return '';
    if (GLUED_RUN.test(t)) return '';
    if (repeated && repeated.has(t)) return '';
    return t;
  };
  const heads = (blocks || [])
    .filter((b) => b && b.type !== 'p')
    .map((b) => usable(b.text))
    .filter(Boolean);
  // The document's own opening: its first real heading, or the first line when
  // that line reads like a title. A department name in the page header reads
  // like one too, which is how a real lecture was once named after its header,
  // so furniture is skipped here and never becomes the title.
  const opening = (blocks || []).slice(0, 6).map((b) => {
    const t = usable(b.text);
    if (!t || FURNITURE.test(t)) return '';
    if (b.type !== 'p') return t;
    return t.length <= 90 && !SENT_END.test(t) ? t : '';
  }).filter(Boolean);

  // Text read from page images has no type size and no reliable page furniture,
  // so its first line is the top of page one: the title, unless that line is
  // the header the pages share.
  if (mode === 'ocr') {
    const first = usable(firstLineText);
    if (first && first.length <= 60 && !SENT_END.test(first)
        && !FURNITURE.test(first) && !FURNITURE_IN.test(first)) {
      return first.slice(0, 120);
    }
    if (heads.length) return heads[0].slice(0, 120);
    if (opening.length) return opening[0].slice(0, 120);
    return base.slice(0, 120);
  }

  // A printed file: the document's first real heading, then the largest line of
  // page one, then the file name.
  if (mode === 'pdf') {
    if (opening.length) return opening[0].slice(0, 120);
    if (heads.length) return heads[0].slice(0, 120);
    if (usable(h.page1Largest)) return usable(h.page1Largest).slice(0, 120);
    return base.slice(0, 120);
  }

  // A Word file and a deck carry no page furniture into their blocks, so their
  // opening line is as good as a marked heading when nothing is marked.
  if (opening.length) return opening[0].slice(0, 120);
  if (heads.length) return heads[0].slice(0, 120);
  if (mode === 'docx' || mode === 'pptx') return base.slice(0, 120);

  // Pasted text: the first line was always the title and still is.
  if (usable(firstLineText) && firstLineText.length <= 90 && !SENT_END.test(firstLineText)) {
    return usable(firstLineText).slice(0, 120);
  }
  return (firstLine(text, 70) || base).slice(0, 120);
}

export const SAMPLE_TEXT = `العلامات الحيوية: قياسها وتفسيرها

مقدمة
العلامات الحيوية هي مجموعة القياسات الفسيولوجية التي تعكس عمل أجهزة الجسم الأساسية، وهي: درجة الحرارة، والنبض، والتنفس، وضغط الدم، ونسبة الأكسجين في الدم. تُقاس هذه العلامات عند دخول المريض، وعند تغيّر حالته، وقبل إعطاء الأدوية المؤثرة على القلب أو التنفس وبعدها.

درجة الحرارة
درجة حرارة الجسم الطبيعية تتراوح بين 36.5 و37.5 درجة مئوية عند قياسها في الفم. تُسمّى الزيادة عن 38 درجة مئوية حُمّى، وتُسمّى الانخفاض عن 35 درجة مئوية انخفاض حرارة الجسم. تعتبر الحمى استجابة مناعية، وليست مرضًا في حد ذاتها، لذلك لا تُعطى خوافض الحرارة إلا عند وجود انزعاج واضح للمريض.

النبض
النبض هو الموجة الناتجة عن انقباض القلب واندفاع الدم في الشرايين. المعدل الطبيعي للبالغين من 60 إلى 100 نبضة في الدقيقة. يُقيَّم النبض بأربعة أوصاف: المعدل، والإيقاع، والقوة، والمساواة بين الجانبين. عدم انتظام الإيقاع مع سرعة النبض قد يشير إلى رجفان أذيني.

التنفس
معدل التنفس الطبيعي للبالغين من 12 إلى 20 نفسًا في الدقيقة. يُقاس التنفس دون أن يعرف المريض، لأن معرفته بالقياس تغيّر معدله. تُلاحظ علامات الضيق التنفسي: استخدام العضلات المساعدة، واتساع فتحتي الأنف، والزرقة في الشفتين.

ضغط الدم
ضغط الدم هو القوة التي يمارسها الدم على جدار الشرايين. يُسجّل على شكل رقمين: الانقباضي فوق الانبساطي، والمعدل الطبيعي أقل من 120 على 80 ملليمتر زئبق. يُشخّص ارتفاع ضغط الدم عند تكرار قراءات 140 على 90 أو أكثر في زيارات منفصلة، ولا يُشخّص من قراءة واحدة.

نسبة الأكسجين
تُقاس نسبة تشبّع الأكسجين بمقياس النبض، والمعدل الطبيعي من 95 إلى 100 بالمئة. القراءة أقل من 90 بالمئة تعني نقص أكسجين يحتاج تدخلًا فوريًا. تؤثر صبغة الأظافر الباهتة، والبرودة، والحركة على دقة القراءة.

خلاصة
تفسير العلامات الحيوية يعتمد على مقارنة القراءة بخط الأساس للمريض، وعلى ملاحظة الاتجاه مع الوقت، لا على قراءة واحدة منفصلة.`;

export { lineCandidates, arScore };
