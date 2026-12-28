// Local (no-key) outputs: the gate and the repairs.
//
// "بدون مفتاح" is the product's base, not a fallback, so what this module
// produces is the main study material a student reads. It does three jobs:
//
//  * the values table never prints a number the lecture did not give, and
//    never invents a unit: a row needs a full sentence, and a unit comes from
//    a closed list or from the measurement named in the same clause;
//  * a summary never fuses a heading into its sentence, never repeats a point
//    and never keeps a doubled bullet;
//  * a cloze blank is answered by a real term that stands in the lecture, with
//    wrong options from the same class, and a glossary entry is a term, not a
//    structural label ("ملاحظة").
//
// One code path only: generate.js calls these, and nothing here is a second
// copy of a function that lives in another module.
import { normalizeAr, splitSentences, tokenSpans, AR_STOP, isJunkLine } from './text.js';

// ---------------------------------------------------------------------------
// units the app is allowed to print
// ---------------------------------------------------------------------------
// A unit is never guessed from the nearest word: either the lecture wrote it
// next to the number, or the same clause names the measurement and the unit is
// marked as inferred. Anything else is not a row.
const UNIT_ALIASES = new Map();
function alias(canon, list) {
  list.forEach((a) => UNIT_ALIASES.set(normalizeAr(String(a).replace(/\s+/g, ' ').trim()), canon));
}
alias('%', ['%', '٪', 'بالمئة', 'بالمائة', 'في المئة', 'في المائة', 'نسبة مئوية', 'percent']);
alias('نبضة في الدقيقة', ['نبضة في الدقيقة', 'نبضات في الدقيقة', 'نبضة/دقيقة', 'نبضه في الدقيقه', 'bpm', 'beat per minute', 'beats per minute']);
alias('نفس في الدقيقة', ['نفس في الدقيقة', 'نفساً في الدقيقة', 'نفسا في الدقيقة', 'أنفاس في الدقيقة', 'نفس/دقيقة', 'breath per minute', 'breaths per minute']);
alias('ملليمتر زئبق', ['ملليمتر زئبق', 'ملم زئبق', 'مم زئبق', 'مللي متر زئبق', 'mmHg', 'mm hg']);
alias('درجة مئوية', ['درجة مئوية', 'درجات مئوية', '°c', 'celsius', 'مئوية']);
alias('درجة فهرنهايت', ['درجة فهرنهايت', '°f', 'fahrenheit']);
alias('كجم', ['كيلوجرام', 'كيلو جرام', 'كجم', 'كغ', 'kg', 'kilogram']);
alias('جرام', ['جرام', 'جم', 'غرام', 'g', 'gram']);
alias('ملغ', ['ملغ', 'مليجرام', 'ملليجرام', 'mg', 'milligram']);
alias('ملغ/دل', ['ملغ/دل', 'ملغ لكل ديسيلتر', 'مليجرام/ديسيلتر', 'mg/dl']);
alias('جم/دل', ['جم/دل', 'جرام/ديسيلتر', 'g/dl']);
alias('مل', ['مل', 'ملل', 'ملليلتر', 'ملليتر', 'ml', 'millilitre', 'milliliter']);
alias('لتر', ['لتر', 'ل', 'l', 'litre', 'liter']);
alias('ساعة', ['ساعة', 'ساعات', 'ساعه', 'hour', 'hours', 'hr', 'h']);
alias('دقيقة', ['دقيقة', 'دقائق', 'دقيقه', 'minute', 'minutes', 'min']);
alias('يوم', ['يوم', 'أيام', 'ايام', 'day', 'days']);
alias('أسبوع', ['أسبوع', 'اسبوع', 'أسابيع', 'اسابيع', 'week', 'weeks']);
alias('شهر', ['شهر', 'أشهر', 'اشهر', 'شهور', 'month', 'months']);
alias('سنة', ['سنة', 'سنه', 'سنوات', 'سنين', 'عام', 'أعوام', 'year', 'years']);
alias('سم', ['سم', 'سنتيمتر', 'سنتيمترا', 'cm', 'centimetre', 'centimeter']);
alias('ملم', ['ملم', 'مليمتر', 'مم', 'mm', 'millimetre', 'millimeter']);
alias('متر', ['متر', 'أمتار', 'm', 'metre', 'meter']);
alias('سعرة', ['سعرة', 'سعرة حرارية', 'سعرات', 'كيلو كالوري', 'kcal', 'calorie', 'calories']);

export const KNOWN_UNITS = Array.from(new Set(UNIT_ALIASES.values()));

export function canonicalUnit(raw) {
  const key = normalizeAr(String(raw || '').replace(/\s+/g, ' ').trim());
  if (!key) return '';
  return UNIT_ALIASES.get(key) || '';
}

// The measurement a lecture names when it writes the number bare. The cue has
// to sit in the number's own clause, not anywhere in the sentence: a list item
// «5-تجنب المشاكل الاجتماعية» shares a sentence with «معدل التنفس» and must
// never inherit its unit.
const UNIT_CUES = [
  { re: /(?:ضغط\s+الدم|الانقباضي|الانبساطي|ضغط\s+انقباضي|ضغط\s+انبساطي)/, unit: 'ملليمتر زئبق' },
  { re: /(?:معدل\s+النبض|النبضات|نبضات|النبض)/, unit: 'نبضة في الدقيقة' },
  { re: /(?:معدل\s+التنفس|التنفس|النفس)/, unit: 'نفس في الدقيقة' },
  { re: /(?:درجة\s+الحرارة|الحرارة|حرارة\s+الجسم)/, unit: 'درجة مئوية' },
  { re: /(?:التشبع|تشبّع|تشبع|الأكسجين|الاوكسجين)/, unit: '%' }
];

function cueUnit(clause) {
  const s = String(clause || '');
  for (const c of UNIT_CUES) if (c.re.test(s)) return c.unit;
  return '';
}

// ---------------------------------------------------------------------------
// values table gate
// ---------------------------------------------------------------------------
// «5-تجنب…» is a numbered list item, not a measurement. A list marker is digits
// followed by a separator and then a letter; «5-10%» is a range and survives.
const LIST_MARKER = /^\s*[([«]?\s*(\d{1,3}|[\u0660-\u0669]{1,3})\s*[).:\-\u2013\u2014]\s*(?=[^\d\s])/;
const LABEL_LINE = /^(?:ملاحظة|ملاحظه|ملحوظة|تنبيه|تذكير|تذكر|مثال|أمثلة|امثلة|سؤال|إجابة|اجابة|هام|مهم|تعريف|ملخص|خلاصة|الهدف|أهداف|اهداف|مراجع|المراجع|الفصل|القسم|البند)\s*[:：]/;

function clauseOf(context, value) {
  // the context a row carries is already one clause; split again so a value
  // glued to a neighbouring clause cannot borrow its measurement
  const parts = String(context || '').split(/[\u060C\u061B;:.!?\u061F\u2026]+/);
  const bare = normalizeAr(String(value || ''));
  for (const p of parts) if (normalizeAr(p).indexOf(bare.split('/')[0].trim()) !== -1) return p.trim();
  return String(context || '').trim();
}

function tokenCount(s) {
  return tokenSpans(String(s || '')).length;
}

function contentCount(s) {
  return tokenSpans(String(s || '')).filter((t) => t.raw.length > 2 && !AR_STOP.has(t.norm.replace(/^و/, ''))).length;
}

// A row is only worth memorising when it sits in a sentence that says what is
// being measured. A fragment, a label, a bare list item are not sentences.
function fullSentence(clause) {
  const s = String(clause || '').trim();
  if (s.length < 12) return false;
  if (LABEL_LINE.test(s)) return false;
  if (/[:：]\s*$/.test(s)) return false;
  if (tokenCount(s) < 4) return false;
  if (contentCount(s) < 2) return false;
  return true;
}

// The unit has to be written right after the number, not merely present
// somewhere in the clause. Read from the source, not from what the extractor
// claimed: «ملغ/دل» is not «مل» with a stray letter after it.
function unitAt(tailText) {
  const tail = normalizeAr(String(tailText || '').replace(/^[\s\u00A0]+/, ''));
  if (!tail) return '';
  const keys = Array.from(UNIT_ALIASES.keys()).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    if (tail.indexOf(key) !== 0) continue;
    const next = tail.charAt(key.length);
    // a letter right after the match means the word continues: «مل» inside «ملغ»
    if (next && /[\u0621-\u064A]/.test(next)) continue;
    return UNIT_ALIASES.get(key);
  }
  return '';
}

function unitWrittenAfter(clause, value) {
  const s = String(clause || '');
  const v = String(value || '').trim();
  // «120 / 80» in the row, «120/80» in the sentence: match the number the way
  // the lecture may have spaced it, then read what follows it.
  const pattern = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s*\/\s*/g, '\\s*\\/\\s*')
    .replace(/\s*[-\u2013\u2014]\s*/g, '\\s*[-\u2013\u2014]\\s*')
    .replace(/\s+/g, '\\s*');
  let at = -1;
  let len = v.length;
  try {
    const m = new RegExp(pattern).exec(s);
    if (m) { at = m.index; len = m[0].length; }
  } catch (e) { at = -1; }
  if (at === -1) {
    at = s.indexOf(v);
    len = v.length;
  }
  if (at === -1) return '';
  return unitAt(s.slice(at + len));
}

export function gateValueRows(rows) {
  const out = [];
  const seen = new Set();
  for (const r of rows || []) {
    if (!r || r.value === undefined || r.value === null) continue;
    const value = String(r.value).replace(/\s+/g, ' ').trim();
    if (!value) continue;
    const context = String(r.context || '').replace(/\s+/g, ' ').trim();
    if (!context) continue;

    // 1. a numbered list item is not a value
    const marker = LIST_MARKER.exec(context);
    if (marker && normalizeAr(marker[1]) === normalizeAr(value.split(/[\s/-]/)[0])) continue;

    // 2. a row needs a full sentence around it
    const clause = clauseOf(context, value);
    if (!fullSentence(clause) || !fullSentence(context)) continue;

    // 3. the unit comes from the closed list, written or named in the clause
    const writtenUnit = unitWrittenAfter(clause, value);
    const cue = cueUnit(clause);
    let unit = '';
    let inferred = false;
    if (writtenUnit) {
      unit = writtenUnit;
    } else if (cue) {
      // the lecture named the measurement but did not write the unit: say so
      unit = cue;
      inferred = true;
    } else {
      // nothing in the clause stands behind a unit: the row is an invention
      continue;
    }

    const key = normalizeAr(value) + '|' + normalizeAr(unit) + '|' + normalizeAr(context);
    if (seen.has(key)) continue;
    seen.add(key);
    const row = { value, unit, context, heading: r.heading || '' };
    if (inferred) { row.inferred = true; row.deletable = true; }
    out.push(row);
  }
  return out;
}

// ---------------------------------------------------------------------------
// summary repair
// ---------------------------------------------------------------------------
const BULLET_LEAD = /^(?:[\u2022\u25AA\u25CF\u25E6*\-\u2013\u2014>]+\s*)+/;
const NUMBER_LEAD = /^(?:\(?\d{1,2}[).\-]\s*)+/;

function squash(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function noSpace(s) {
  return squash(s).replace(/\s+/g, '');
}

// Where a heading ends inside a fused sentence: «1. التعريفي» + «يصيب…» read as
// «1. التعريفييصيب…». Compare without spaces and map the index back.
function fusedSplit(point, heading) {
  const p = squash(point);
  const h = squash(heading);
  if (!h || h.length < 4 || h.length > 90) return null;
  const pNo = noSpace(p);
  const hNo = noSpace(h);
  if (hNo.length < 4 || pNo.length <= hNo.length + 8) return null;
  if (pNo.slice(0, hNo.length) !== hNo) return null;
  // map the position back to the original string
  let seen = 0;
  let cut = -1;
  for (let i = 0; i < p.length; i++) {
    if (/\s/.test(p[i])) continue;
    if (seen === hNo.length) { cut = i; break; }
    seen++;
  }
  if (cut === -1) return null;
  const rest = p.slice(cut).trim();
  if (rest.length < 12) return null;
  return { heading: h, rest };
}

// «1. التعريفييصيب…»: the numbering plus a word-final suffix running straight
// into a verb-initial letter, with no space at the junction, is a heading that
// lost its line break.
const NUMBERED_LEAD = /^\s*(\d{1,2})[.)]\s*/;
const VERB_INITIAL = 'يتنأ';

function gluedHeading(text) {
  const s = String(text || '');
  const m = NUMBERED_LEAD.exec(s);
  const start = m ? m[0].length : 0;
  const body = s.slice(start);
  const tok = (/^\S+/.exec(body) || [''])[0];
  // with a numbering the glue may sit anywhere in the first phrase; without one
  // only an over-long first word (no Arabic word is 11 letters glued) is a tell
  if (!m && tok.length < 11) return null;
  const limit = m ? Math.min(30, body.length - 10) : Math.min(tok.length - 4, body.length - 10);
  for (let i = 5; i <= limit; i++) {
    const prev = body.charAt(i - 1);
    const next = body.charAt(i);
    if (!prev || !next) break;
    if (/\s/.test(prev) || /\s/.test(next)) continue;
    if (VERB_INITIAL.indexOf(next) === -1) continue;
    if (!/[\u064A\u0647\u0646]/.test(prev) && !/ات$/.test(body.slice(0, i))) continue;
    const head = body.slice(0, i).trim();
    const rest = body.slice(i).trim();
    if (head.length < 4 || rest.length < 12) continue;
    return { heading: (s.slice(0, start).trim() + ' ' + head).trim(), rest };
  }
  return null;
}

// The same repair, for the places that show a raw sentence: a mind-map label,
// a question's source line. One function, one behaviour.
export function stripGluedHeading(text) {
  const src = String(text || '');
  const glue = gluedHeading(src);
  return glue ? glue.rest : src;
}

export function repairSummary(summary, blocks) {
  const src = summary || {};
  const headings = [];
  for (const b of blocks || []) {
    if (!b || b.type === 'p') continue;
    const t = squash(b.text);
    if (t && headings.indexOf(t) === -1) headings.push(t);
  }
  headings.sort((a, b) => b.length - a.length);

  const seen = new Set();
  const bullets = [];
  for (const group of src.bullets || []) {
    const groupHeading = squash(group && group.heading);
    let derived = groupHeading;
    const points = [];
    for (const raw of (group && group.points) || []) {
      // keep the numbering while the heading is looked for: «1.» is what tells a
      // fused heading from a normal sentence
      let text = squash(String(raw || '').replace(BULLET_LEAD, ''));
      if (!text || text.length < 12) continue;
      let heading = groupHeading;
      // a heading glued to its sentence becomes a heading and a sentence again
      const candidates = groupHeading ? [groupHeading].concat(headings) : headings;
      for (const h of candidates) {
        const split = fusedSplit(text, h);
        if (!split) continue;
        if (!heading) heading = split.heading;
        text = split.rest;
        break;
      }
      // No heading of its own to match: the numbering itself is the tell. A
      // paragraph that opens with «1.» and runs straight into a word carries a
      // heading that lost its line break («1. التعريفييصيب…»).
      if (!heading) {
        const glued = gluedHeading(text);
        if (glued) { heading = glued.heading; text = glued.rest; }
      }
      text = squash(text.replace(BULLET_LEAD, '').replace(NUMBER_LEAD, ''));
      // «ملاحظة: التشخيص يحتاج…» is an instruction, not a note about the heading
      text = squash(text.replace(/^(?:ملاحظة|ملحوظة|تنبيه|تذكير|هام|مهم)\s*[:\uFF1A]\s*/, ''));
      if (!text || text.length < 12) continue;
      if (!derived && heading) derived = heading;
      const key = normalizeAr(text).replace(/[^\p{L}\p{N}]/gu, '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      points.push(text);
    }
    if (points.length) bullets.push({ heading: derived, points });
  }
  const count = bullets.reduce((n, b) => n + b.points.length, 0);
  return {
    bullets,
    ar: String(src.ar || ''),
    en: String(src.en || ''),
    count
  };
}

// ---------------------------------------------------------------------------
// glossary repair
// ---------------------------------------------------------------------------
// A structural label is not a term: «ملاحظة: لا توقف الدواء» is an instruction,
// and «ملاحظة» must never become a glossary entry or a blank's answer.
const LABEL_WORDS = new Set([
  'ملاحظه', 'ملاحظة', 'ملحوظه', 'تنبيه', 'تذكير', 'تذكر', 'مثال', 'امثله', 'أمثلة',
  'سؤال', 'اجابه', 'إجابة', 'هام', 'مهم', 'تعريف', 'ملخص', 'خلاصه', 'خلاصة',
  'الهدف', 'اهداف', 'أهداف', 'مراجع', 'المراجع', 'الفصل', 'القسم', 'البند',
  'محتوي', 'المحتوي', 'محتوى', 'المحتوى', 'نقطه', 'نقطة', 'نقاط', 'ملاحظات',
  'ملحوظات', 'تعليق', 'تعليقات', 'مفتاح', 'طريقه', 'طريقة'
]);

export function isLabelWord(word) {
  const norm = normalizeAr(String(word || '')).replace(/^ال/, '');
  return LABEL_WORDS.has(norm);
}

// Not a term either: a quantifier or an adverb makes a blank meaningless, and
// as a wrong option it is noise rather than a plausible answer.
const FUNCTIONISH = new Set([
  'اكثر', 'أكثر', 'اقل', 'أقل', 'افضل', 'أفضل', 'اكبر', 'أكبر', 'اصغر', 'أصغر',
  'معظم', 'حوالي', 'تقريبا', 'غالبا', 'احيانا', 'جدا', 'ايضا', 'كذلك', 'جميع',
  'بعض', 'نفسه', 'نفسها', 'الامر', 'الشيء', 'الحالات', 'حالة', 'حالات'
]);

export function isFunctionWord(word) {
  return FUNCTIONISH.has(normalizeAr(String(word || '')).replace(/^و/, ''));
}

function firstHeadingOf(blocks) {
  // term -> the first heading whose section mentions it
  const map = new Map();
  let heading = '';
  for (const b of blocks || []) {
    if (!b) continue;
    if (b.type !== 'p') { heading = squash(b.text); continue; }
    for (const span of tokenSpans(b.text)) {
      if (span.raw.length < 4) continue;
      if (isLabelWord(span.raw)) continue;
      if (AR_STOP.has(span.norm)) continue;
      if (!map.has(span.norm) && heading) map.set(span.norm, heading);
    }
  }
  return map;
}

export function refineGlossary(rows, blocks) {
  const headingOf = firstHeadingOf(blocks);
  const byTerm = new Map();
  for (const r of rows || []) {
    if (!r || !r.term) continue;
    const term = squash(String(r.term).replace(/^[«"']+|[»"']+$/g, '')).replace(/[:：]$/, '');
    if (term.length < 3 || term.length > 46) continue;
    if (term.split(/\s+/).length > 4) continue;
    if (/[\d\u0660-\u0669]/.test(term)) continue;
    if (isLabelWord(term)) continue;
    const definition = squash(r.definition);
    if (!definition || definition.split(/\s+/).length < 3) continue;
    // a definition that only repeats its own term teaches nothing
    if (normalizeAr(definition).indexOf(normalizeAr(term)) === 0 && definition.split(/\s+/).length < 5) continue;
    const key = normalizeAr(term);
    const heading = headingOf.get(key) || headingOf.get(normalizeAr(term.replace(/^ال/, ''))) || squash(r.heading);
    const prev = byTerm.get(key);
    if (!prev || definition.length > prev.definition.length) {
      byTerm.set(key, { term, definition, heading });
    }
  }
  return Array.from(byTerm.values());
}

// ---------------------------------------------------------------------------
// cloze repair
// ---------------------------------------------------------------------------
function docTerms(blocks) {
  const freq = new Map();      // normalised word -> { n, raw }
  const inHeading = new Set();
  for (const b of blocks || []) {
    if (!b) continue;
    for (const span of tokenSpans(b.text)) {
      const norm = span.norm.replace(/^و/, '');
      if (norm.length < 3) continue;
      const rec = freq.get(norm);
      if (rec) rec.n++;
      else freq.set(norm, { n: 1, raw: span.raw });
      if (b.type !== 'p') inHeading.add(norm);
    }
  }
  return { freq, inHeading };
}

function shapeSuffix(word) {
  const w = String(word || '').trim();
  if (/(?:ية|ي)$/.test(w)) return 'nisba';
  if (/(?:ات|ون|ين|ان)$/.test(w)) return 'plural';
  return 'plain';
}

function femEnding(word) {
  return /(?:ة|ه|ات|ية|ى)$/.test(String(word || '').trim());
}

function bareStem(word) {
  let w = normalizeAr(String(word || '').trim());
  w = w.replace(/^(وال|بال|كال|فال|لل|ال|وب|ول|ب|ل|ك|ف)/, '');
  w = w.replace(/(ات|ون|ين|ان|ها|هم|هن|ه|ي|ة|ا)$/, '');
  return w;
}

function sharedRoot(a, b) {
  const sa = bareStem(a);
  const sb = bareStem(b);
  if (!sa || !sb) return false;
  if (sa === sb) return true;
  return sa.length >= 3 && sb.length >= 3 && (sa.startsWith(sb) || sb.startsWith(sa));
}

// A word that can stand as an answer: a term of the lecture, not a stop word,
// not a structural label, not a number.
export function isTermWord(raw, doc) {
  const w = String(raw || '').trim();
  if (!w) return false;
  if (/^[\d\u0660-\u0669.,%/\-\u2013]+$/.test(w)) return false;
  if (w.replace(/[^\p{L}]/gu, '').length < 4) return false;
  const norm = normalizeAr(w).replace(/^و/, '');
  if (AR_STOP.has(norm)) return false;
  if (isLabelWord(w)) return false;
  if (isFunctionWord(w)) return false;
  if (!doc.freq.has(norm)) return false;
  return true;
}

function termScore(raw, doc) {
  const norm = normalizeAr(raw).replace(/^و/, '');
  const rec = doc.freq.get(norm);
  let s = (rec ? rec.n : 0) * 2;
  if (doc.inHeading.has(norm)) s += 3;
  if (/^ال/.test(String(raw))) s += 1;
  if (shapeSuffix(raw) !== 'plain') s += 0.5;
  return s;
}

function lcg(seed) {
  let s = seed >>> 0 || 7;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function seedOf(str) {
  let h = 2166136261;
  for (let i = 0; i < String(str).length; i++) {
    h ^= String(str).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function shuffle(list, rnd) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

function pickClassDistractors(answer, doc, sentence, rnd, need) {
  const ansNorm = normalizeAr(answer);
  const ansTail = shapeSuffix(answer);
  const ansFem = femEnding(answer);
  const inSentence = new Set(tokenSpans(sentence).map((s) => s.norm));
  const pool = [];
  for (const [norm, rec] of doc.freq) {
    if (inSentence.has(norm)) continue;
    if (norm === ansNorm) continue;
    if (AR_STOP.has(norm)) continue;
    if (isLabelWord(norm)) continue;
    if (isFunctionWord(norm)) continue;
    if (norm.length < 4) continue;
    if (sharedRoot(norm, answer)) continue;
    pool.push({ norm, raw: rec.raw, n: rec.n });
  }
  const rank = (c) => {
    let s = 0;
    if (shapeSuffix(c.raw) === ansTail) s += 4;
    if (femEnding(c.raw) === ansFem) s += 2;
    if (Math.abs(c.raw.length - String(answer).length) <= 2) s += 2;
    s += Math.min(2, c.n);
    return s;
  };
  const ordered = shuffle(pool, rnd).sort((a, b) => rank(b) - rank(a));
  const out = [];
  for (const c of ordered) {
    if (out.length >= need) break;
    if (out.some((o) => sharedRoot(o, c.raw))) continue;
    out.push(c.raw);
  }
  return out;
}

// Rebuild a question around a better target in the same sentence.
function rebuildQuestion(sentence, span, doc) {
  const answer = span.raw;
  if (!isTermWord(answer, doc)) return null;
  const rnd = lcg(seedOf(sentence) + span.start);
  const wrong = pickClassDistractors(answer, doc, sentence, rnd, 3);
  if (wrong.length < 3) return null;
  const options = shuffle([answer].concat(wrong), rnd);
  return {
    stem: sentence.slice(0, span.start) + '______' + sentence.slice(span.end),
    options,
    answerIndex: options.indexOf(answer),
    explanation: sentence,
    heading: ''
  };
}

// Options have to be words of the same class as the answer. A function word
// («الأقل», «أكثر») is not a wrong answer, it is noise.
function cleanOptions(q, doc, sentence) {
  const answer = q.options[q.answerIndex];
  if (answer === undefined) return null;
  const keep = [];
  q.options.forEach((o) => {
    const raw = String(o || '').trim();
    if (!raw) return;
    if (normalizeAr(raw) === normalizeAr(answer)) return;
    if (!isTermWord(raw, doc)) return;
    if (sharedRoot(raw, answer)) return;
    if (keep.some((k) => normalizeAr(k) === normalizeAr(raw))) return;
    keep.push(raw);
  });
  if (keep.length >= 3) {
    const options = [answer].concat(keep.slice(0, 3));
    return { options, answerIndex: 0 };
  }
  const rnd = lcg(seedOf(sentence) + 11);
  const extra = pickClassDistractors(answer, doc, sentence, rnd, 3);
  const merged = keep.slice();
  for (const e of extra) {
    if (merged.length >= 3) break;
    if (merged.some((m) => normalizeAr(m) === e)) continue;
    merged.push(e);
  }
  if (merged.length < 3) return null;
  const options = [answer].concat(merged.slice(0, 3));
  return { options, answerIndex: 0 };
}

export function refineMcq(questions, blocks) {
  const doc = docTerms(blocks);
  const out = [];
  const usedSentences = new Set();
  for (const q of questions || []) {
    if (!q || !Array.isArray(q.options) || q.options.length < 2) continue;
    const rawSentence = squash(q.explanation || '');
    const answer = q.options[q.answerIndex];
    if (!rawSentence || answer === undefined) continue;
    if (usedSentences.has(rawSentence)) continue;
    // a numbered list item or a label line is not a sentence to ask about
    if (LIST_MARKER.test(rawSentence) || LABEL_LINE.test(rawSentence)) continue;
    // a heading that lost its line break comes off before the blank is placed
    const glue = gluedHeading(rawSentence);
    const sentence = glue ? glue.rest : rawSentence;
    if (sentence.length < 24) continue;

    let made = null;
    if (!glue && isTermWord(answer, doc)) {
      const cleaned = cleanOptions(q, doc, sentence);
      if (cleaned) {
        made = {
          stem: q.stem,
          options: cleaned.options,
          answerIndex: cleaned.answerIndex,
          explanation: q.explanation,
          heading: q.heading || ''
        };
      }
    }
    if (!made) {
      // the blank sits on a label or a function word: move it to the strongest
      // real term of the same sentence
      const spans = tokenSpans(sentence)
        .filter((s) => isTermWord(s.raw, doc))
        .sort((a, b) => termScore(b.raw, doc) - termScore(a.raw, doc));
      for (const span of spans) {
        made = rebuildQuestion(sentence, span, doc);
        if (made) break;
      }
    }
    if (!made) continue;
    usedSentences.add(rawSentence);
    out.push(made);
  }
  return out;
}
