// Orchestration: local (no key) or provider generation, per output, with progress.
import {
  sectionize, blocksToText, shorten, mapLabel, groupByHeadings, scoreSentences,
  splitSentences, splitParagraphs, keyTerms, scoreTfidf, mmrPick, isNearDuplicate,
  trimClause, tokenSpans, normalizeAr, AR_STOP, extractGlossary, extractValues, isJunkLine
} from './text.js';
import { gateValueRows, refineGlossary, repairSummary, refineMcq, stripGluedHeading } from './local.js';

// How many candidate lines the junk filter refused, per run (reported, not shown).
export const genStats = { junkSentences: 0, junkHeadings: 0 };

function documentIsArabic(blocks) {
  const text = blocks.map((b) => b.text).join(' ');
  return (text.match(/[\u0600-\u06FF]/g) || []).length > (text.match(/[A-Za-z]/g) || []).length;
}
import { callModel, PROMPTS, MERGE_SUMMARY_PROMPT, ProviderError, presetOf } from './providers.js';

export const OUTPUT_KEYS = ['bilingual', 'mindmap', 'mcq', 'summary', 'essay'];
// Keyless-only outputs. They are built automatically in local mode and shown as
// their own tabs; they are not part of the provider picker list.
export const EXTRA_KEYS = ['glossary', 'values'];
export const ALL_KEYS = OUTPUT_KEYS.concat(EXTRA_KEYS);
export const MAX_SECTIONS = 10;

export function localSupports(key) {
  return key === 'summary' || key === 'mindmap' || key === 'mcq' || EXTRA_KEYS.indexOf(key) !== -1;
}

function mergeMindmaps(results, title, lang) {
  if (results.length === 1) {
    const r = results[0];
    const t = r.title || title;
    return { label: t, title: t, children: (r.children || []).slice(0, 9) };
  }
  const children = [];
  results.forEach((r, i) => {
    const label = r.title && r.title !== title ? shorten(r.title, 60) : `${lang === 'ar' ? 'القسم' : 'Section'} ${i + 1}`;
    children.push({ label, children: (r.children || []).slice(0, 5) });
  });
  return { label: title, title, children: children.slice(0, 8) };
}

// Keyless mind map: headings become branches, the strongest sentences under each
// heading become leaves. Labels are clauses (see mapLabel), never cut sentences.
export function localMindmap(blocks, title, lang = 'ar') {
  const root = { label: String(title || (lang === 'ar' ? 'المحاضرة' : 'Lecture')).trim(), children: [] };
  const groups = groupByHeadings(blocks);
  const hasHeadings = groups.some((g) => g.heading && g.heading.trim());
  const scored = scoreSentences(blocks);
  const scoreOf = new Map(scored.map((s) => [s.text, s.score]));

  const leaf = (s) => ({ label: mapLabel(stripGluedHeading(s)), children: [] });
  const expectArabic = documentIsArabic(blocks);
  const addPoints = (node, group, max) => {
    const sents = [];
    for (const b of group.blocks) {
      for (const s of splitSentences(b.text)) {
        if (isJunkLine(s, { expectArabic })) { genStats.junkSentences++; continue; }
        if (s.length >= 25) sents.push(s);
      }
    }
    const top = sents.map((s) => ({ s, score: scoreOf.get(s) || 0 }))
      .sort((a, b) => b.score - a.score).slice(0, max)
      .map((x) => x.s);
    node.children = node.children.concat(top.map(leaf));
  };

  if (hasHeadings) {
    const current = { 1: null, 2: null, 3: null };
    for (const g of groups) {
      if (!g.heading) {
        const target = current[3] || current[2] || current[1] || root;
        addPoints(target, g, 3);
        continue;
      }
      const depth = Math.min(3, Math.max(1, g.depth || 1));
      const node = { label: mapLabel(g.heading), children: [] };
      const parent = depth > 1 && current[depth - 1] ? current[depth - 1] : root;
      parent.children.push(node);
      current[depth] = node;
      for (let d = depth + 1; d <= 3; d++) current[d] = null;
      addPoints(node, g, depth >= 3 ? 2 : 3);
    }
  } else {
    // No headings: branches from paragraph groups, each named by its strongest term.
    const paras = [];
    for (const b of blocks) {
      for (const p of splitParagraphs(b.text)) if (p.length > 40) paras.push(p);
    }
    const chunk = Math.max(1, Math.ceil(paras.length / 6));
    const terms = keyTerms(blocks.map((b) => b.text).join(' '), 80);
    const usedTerms = new Set();
    for (let i = 0; i < paras.length; i += chunk) {
      const part = paras.slice(i, i + chunk).join(' ');
      const local = keyTerms(part, 12).find((t) => !usedTerms.has(t.norm));
      if (local) usedTerms.add(local.norm);
      const label = local ? local.term : mapLabel(splitSentences(part)[0] || part);
      const node = { label: mapLabel(label), children: [] };
      const sents = splitSentences(part).filter((s) => s.length >= 30)
        .sort((a, b) => (scoreOf.get(b) || 0) - (scoreOf.get(a) || 0)).slice(0, 3);
      node.children = sents.map(leaf);
      root.children.push(node);
    }
    root.children = root.children.slice(0, 8);
    if (!root.children.length) {
      root.children = terms.slice(0, 5).map((t) => ({ label: mapLabel(t.term), children: [] }));
    }
  }

  // A branch that just repeats the title adds nothing: lift its children.
  const rootLabel = String(root.label || '').trim();
  if (rootLabel) {
    const dupes = root.children.filter((c) => String(c.label || '').trim() === rootLabel);
    if (dupes.length) {
      root.children = root.children.filter((c) => String(c.label || '').trim() !== rootLabel);
      const lifted = [];
      dupes.forEach((d) => { (d.children || []).forEach((k) => lifted.push(k)); });
      root.children = lifted.concat(root.children);
    }
  }

  root.children = root.children.slice(0, 9);
  let count = 0;
  const trim = (node, depth) => {
    count++;
    if (depth >= 3) { node.children = []; return; }
    node.children = node.children.slice(0, 6);
    node.children.forEach((c) => trim(c, depth + 1));
  };
  trim(root, 0);
  return { label: root.label, title: root.label, children: root.children, count };
}

// ---------- keyless generators (own module scope: generate.js) ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashOf(str) {
  let h = 2166136261;
  for (let i = 0; i < String(str).length; i++) {
    h ^= String(str).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function shuffled(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function sectionsOf(blocks) {
  return groupByHeadings(blocks)
    .map((g) => ({
      heading: g.heading || '',
      depth: g.depth || 1,
      sents: g.blocks.reduce((acc, b) => acc.concat(splitSentences(b.text)), []).map((t) => ({ text: t }))
    }))
    .filter((s) => s.sents.length);
}

// Summary: TF-IDF over sections, cue signals, MMR for variety, clause-bound
// trimming, and no sentence in two places at once.
export function localSummary(blocks, lang = 'ar') {
  const sections = sectionsOf(blocks);
  if (!sections.length) return { bullets: [], ar: '', en: '', count: 0 };
  const expectArabic = documentIsArabic(blocks);
  const scoredAll = scoreTfidf(sections);
  const scored = scoredAll.filter((x) => {
    if (isJunkLine(x.text, { expectArabic })) { genStats.junkSentences++; return false; }
    return true;
  });
  if (!scored.length) return { bullets: [], ar: '', en: '', count: 0 };

  const byHeading = new Map();
  for (const s of scored) {
    if (!byHeading.has(s.heading)) byHeading.set(s.heading, []);
    byHeading.get(s.heading).push(s);
  }

  const chosen = [];
  const takeable = (s) => s.text.length >= 30 && !chosen.some((c) => isNearDuplicate(c, s));
  const bullets = [];
  for (const sec of sections) {
    const list = (byHeading.get(sec.heading) || []).filter(takeable);
    if (!list.length) continue;
    const want = Math.max(2, Math.min(8, Math.round(list.length * 0.5)));
    const picked = mmrPick(list.filter((s) => !chosen.some((c) => isNearDuplicate(c, s))), want);
    const points = [];
    for (const p of picked) {
      if (chosen.some((c) => isNearDuplicate(c, p))) continue;
      chosen.push(p);
      points.push(trimClause(p.text, 300));
    }
    if (points.length) bullets.push({ heading: sec.heading || '', points });
  }

  // A long lecture earns a longer summary: aim for about a third of its
  // sentences, and never leave a big text with a handful of points.
  const target = Math.max(6, Math.min(28, Math.round(scored.length * 0.35)));
  const countPoints = () => bullets.reduce((n, b) => n + b.points.length, 0);
  while (countPoints() > target) {
    // drop the weakest point from the biggest section, never below one point
    let victim = null;
    for (const b of bullets) {
      if (b.points.length <= 1) continue;
      if (!victim || b.points.length > victim.points.length) victim = b;
    }
    if (!victim) break;
    victim.points.pop();
  }

  // A short abstract from sentences the bullets did not use, so nothing repeats.
  const spare = scored
    .filter((s) => s.text.length >= 45 && !chosen.some((c) => isNearDuplicate(c, s)))
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .sort((a, b) => a.order - b.order);
  const ar = spare.map((s) => trimClause(s.text, 220)).join(' ');

  // A heading that got glued to its sentence («1. التعريفيصيب…»), a doubled
  // bullet and a repeated point are fixed here, in one place, before the
  // summary reaches the page or an export.
  return repairSummary({
    bullets,
    ar,
    en: '',
    count: bullets.reduce((n, b) => n + b.points.length, 0)
  }, blocks);
}

// ---------- cloze ----------
const PREP_PREFIX = ['ب', 'ل', 'ك', 'ف', 'و'];

function shapeClass(word) {
  const w = String(word).trim();
  if (!w) return 'empty';
  const bare = w.replace(/^[«"(]+/, '');
  if (PREP_PREFIX.includes(bare[0]) && bare.slice(1).startsWith('ال')) return 'prep-def';
  if (bare.startsWith('ال')) return 'def';
  if (PREP_PREFIX.includes(bare[0]) && bare.length > 3) return 'prep';
  return 'bare';
}

// An adjective ending in -iyya is not a noun: «الرئوية» cannot fill a noun slot
// the way «الصدر» does. Prefer a wrong option with the same ending shape.
function suffixClass(word) {
  const w = String(word).trim();
  if (/(?:ية|ي)$/.test(w)) return 'nisba';
  if (/(?:ات|ون|ين|ان)$/.test(w)) return 'plural';
  return 'plain';
}

// A cloze blank takes a noun phrase. A verb form («تُلاحظ», «يُقاس») is not a
// fair option next to nouns, so only nouns are masked and only nouns are offered.
function nounish(word) {
  const w = normalizeAr(String(word).trim());
  if (!w) return false;
  if (/^ال/.test(w)) return true;
  if (/(?:ة|ات|ين|ون|ان|اء|ية)$/.test(w)) return true;
  if (/^(?:ي|ت|ن|أ)/.test(w)) return false;
  return w.length >= 4;
}

// «العضلة الحجابية» and «الصدر الحجابية» do not both fit: the wrong option has
// to carry the same gender ending as the answer.
function femShape(word) {
  return /(?:ة|ات|ية|ى)$/.test(String(word).trim());
}

function lightStem(word) {
  let w = normalizeAr(String(word).trim());
  w = w.replace(/^(وال|بال|كال|فال|لل|ال|وب|ول|ب|ل|ك|ف)/, '');
  w = w.replace(/(ات|ون|ين|ان|ها|هم|هن|ه|ي|ة|ا)$/, '');
  return w;
}

function sameRoot(a, b) {
  const sa = lightStem(a);
  const sb = lightStem(b);
  if (!sa || !sb) return false;
  if (sa === sb) return true;
  return sa.length >= 3 && sb.length >= 3 && (sa.startsWith(sb) || sb.startsWith(sa));
}

function inventoryOf(blocks) {
  const tokens = [];
  const phrases = [];
  const seenT = new Set();
  const seenP = new Map();
  let heading = '';
  for (const b of blocks) {
    if (b.type !== 'p') {
      // a heading is a term: count its phrases so a recurring term is recognised
      heading = b.text;
      const hs = tokenSpans(b.text);
      for (let i = 0; i < hs.length - 1; i++) {
        const a = hs[i];
        const c = hs[i + 1];
        if (b.text.slice(a.end, c.start) !== ' ') continue;
        if (!nounish(a.raw) || !nounish(c.raw)) continue;
        if (shapeClass(a.raw) !== 'def' || shapeClass(c.raw) !== 'def') continue;
        const key = a.norm + ' ' + c.norm;
        if (seenP.has(key)) { seenP.get(key).n++; continue; }
        const rec = { raw: b.text.slice(a.start, c.end), norm: key, cls: 'def', heading, phrase: true, n: 1 };
        seenP.set(key, rec);
        phrases.push(rec);
      }
      continue;
    }
    const spans = tokenSpans(b.text);
    for (let i = 0; i < spans.length; i++) {
      const cur = spans[i];
      const bare = cur.norm.replace(/^و/, '');
      if (cur.raw.length >= 4 && nounish(cur.raw) && !AR_STOP.has(cur.norm) && !AR_STOP.has(bare) && !/^[\d\u0660-\u0669.,]+$/.test(cur.raw)) {
        const key = cur.norm + '|' + shapeClass(cur.raw);
        if (!seenT.has(key)) {
          seenT.add(key);
          tokens.push({ raw: cur.raw, norm: cur.norm, cls: shapeClass(cur.raw), heading });
        }
      }
      const nxt = spans[i + 1];
      if (!nxt) continue;
      if (b.text.slice(cur.end, nxt.start) !== ' ') continue;
      if (cur.raw.length < 4 || nxt.raw.length < 4) continue;
      if (AR_STOP.has(cur.norm) || AR_STOP.has(nxt.norm)) continue;
      if (shapeClass(cur.raw) !== 'def' || shapeClass(nxt.raw) !== 'def') continue;
      if (cur.raw.length < 4 || nxt.raw.length < 4) continue;
      const norm = cur.norm + ' ' + nxt.norm;
      if (seenP.has(norm)) {
        seenP.get(norm).n++;
        continue;
      }
      const rec = { raw: b.text.slice(cur.start, nxt.end), norm, cls: 'def', heading, phrase: true, n: 1 };
      seenP.set(norm, rec);
      phrases.push(rec);
    }
  }
  return { tokens, phrases };
}

function pickDistractors(pool, answer, sentenceTokens, rnd, sectionHint, need = 3) {
  const ansCls = shapeClass(answer);
  const ansLen = answer.length;
  const out = [];
  const candidates = shuffled(pool, rnd);
  const passes = [
    (c) => c.heading === sectionHint && suffixClass(c.raw) === suffixClass(answer) && femShape(c.raw) === femShape(answer),
    (c) => suffixClass(c.raw) === suffixClass(answer) && femShape(c.raw) === femShape(answer),
    (c) => suffixClass(c.raw) === suffixClass(answer),
    (c) => c.heading === sectionHint && femShape(c.raw) === femShape(answer),
    () => true
  ];
  for (const pass of passes) {
    for (const c of candidates) {
      if (out.length >= need) break;
      if (c.raw === answer) continue;
      if (sentenceTokens.has(c.norm)) continue;
      if (c.cls !== ansCls) continue;
      if (Math.abs(c.raw.length - ansLen) > 2) continue;
      if (sameRoot(c.raw, answer)) continue;
      if (out.some((o) => normalizeAr(o) === c.norm)) continue;
      if (!pass(c)) continue;
      out.push(c.raw);
    }
    if (out.length >= need) break;
  }
  return out;
}

// Cloze on token boundaries: the blank always covers whole words, the answer is
// always a word that stands in the lecture, and the wrong options match it in
// shape (definite/indefinite, prefix, length, different root).
export function localMcq(blocks, lang = 'ar', limit) {
  const text = blocks.map((b) => b.text).join('\n');
  const sections = sectionsOf(blocks);
  const scored = scoreTfidf(sections).sort((a, b) => b.score - a.score);
  const inv = inventoryOf(blocks);
  const pool = inv.tokens;
  const wanted = limit || Math.min(12, Math.max(4, Math.round(scored.length / 7)));
  const items = [];
  const usedSentences = new Set();
  const usedAnswers = new Set();
  const expectArabic = documentIsArabic(blocks);
  let rejected = 0;

  const headingOf = new Map();
  for (const s of scored) headingOf.set(s.text, s.heading);

  for (const cand of scored) {
    if (items.length >= wanted) break;
    const sentence = cand.text;
    if (isJunkLine(sentence, { expectArabic })) { genStats.junkSentences++; rejected++; continue; }
    // shorter sentences are still real study material when the blank lands on a
    // term; refineMcq drops the ones that do not
    if (sentence.length < 38 || sentence.length > 340) continue;
    if (usedSentences.has(sentence)) continue;
    const spans = tokenSpans(sentence);
    if (spans.length < 6) continue;
    const sentenceTokens = new Set(spans.map((s) => s.norm));
    const rnd = mulberry32(hashOf(sentence) || 7);

    // Candidate targets, phrase first: two adjacent definite nouns make a better
    // question than a single word, and the blank still covers whole words.
    const targets = [];
    for (let i = 0; i < spans.length - 1; i++) {
      const a = spans[i];
      const b = spans[i + 1];
      const gap = sentence.slice(a.end, b.start);
      if (gap !== ' ') continue;
      if (a.raw.length < 4 || b.raw.length < 4) continue;
      if (shapeClass(a.raw) !== 'def' || shapeClass(b.raw) !== 'def') continue;
      if (AR_STOP.has(a.norm) || AR_STOP.has(b.norm)) continue;
      const key = a.norm + ' ' + b.norm;
      const rec = inv.phrases.find((x) => x.norm === key);
      if (!rec) continue;
      targets.push({ start: a.start, end: b.end, answer: sentence.slice(a.start, b.end), phrase: true });
    }
    for (const s of spans) {
      if (s.raw.length < 4) continue;
      if (!nounish(s.raw)) continue;
      if (AR_STOP.has(s.norm) || AR_STOP.has(s.norm.replace(/^و/, ''))) continue;
      if (/^[\d\u0660-\u0669.,]+$/.test(s.raw)) continue;
      targets.push({ start: s.start, end: s.end, answer: s.raw, phrase: false });
    }

    let made = null;
    for (const t of targets) {
      if (usedAnswers.has(normalizeAr(t.answer))) continue;
      const stem = sentence.slice(0, t.start) + '______' + sentence.slice(t.end);
      // the answer must be a word (or a two-word noun phrase) that stands in the
      // sentence exactly as written
      if (!t.phrase && /\s/.test(t.answer)) continue;
      const sectionHint = headingOf.get(sentence) || '';
      const wrong = t.phrase
        ? pickPhraseDistractors(inv.phrases, t.answer, sentence, rnd, sectionHint, 3)
        : pickDistractors(pool, t.answer, sentenceTokens, rnd, sectionHint, 3);
      if (wrong.length < 3) continue;
      const options = shuffled([t.answer].concat(wrong), rnd);
      made = {
        stem,
        options,
        answerIndex: options.indexOf(t.answer),
        explanation: sentence,
        heading: cand.heading || ''
      };
      usedAnswers.add(normalizeAr(t.answer));
      break;
    }
    if (!made) continue;
    items.push(made);
    usedSentences.add(sentence);
  }

  // A blank whose answer is a structural label («ملاحظة») or a function word is
  // repaired - the blank moves to a real term of the same sentence - or dropped,
  // and the wrong options come from the answer's own class.
  const refined = refineMcq(items, blocks);
  const questions = refined.slice(0, wanted);
  return { questions, count: questions.length, rejected };
}

function pickPhraseDistractors(phrases, answer, sentence, rnd, sectionHint, need = 3) {
  const ansNorm = normalizeAr(answer);
  const ansLen = answer.length;
  const out = [];
  const ordered = shuffled(phrases, rnd).sort((a, b) => {
    const sa = a.heading === sectionHint ? 0 : 1;
    const sb = b.heading === sectionHint ? 0 : 1;
    return sa - sb;
  });
  const ansTail = suffixClass(answer.split(/\s+/).slice(-1)[0]);
  const orderedStrict = ordered.slice().sort((a, b) => {
    const sa = suffixClass(a.raw.split(/\s+/).slice(-1)[0]) === ansTail ? 0 : 1;
    const sb = suffixClass(b.raw.split(/\s+/).slice(-1)[0]) === ansTail ? 0 : 1;
    return sa - sb;
  });
  for (const p of orderedStrict) {
    if (out.length >= need) break;
    if (p.norm === ansNorm) continue;
    if (!p.n || p.n < 2) continue;
    if (sentence.indexOf(p.raw) !== -1) continue;
    if (Math.abs(p.raw.length - ansLen) > 4) continue;
    if (out.indexOf(p.raw) !== -1) continue;
    out.push(p.raw);
  }
  return out;
}

export function localGlossary(blocks, lang = 'ar') {
  return refineGlossary(extractGlossary(blocks, 24), blocks);
}

// The extractor in text.js proposes rows; this gate is what the student sees.
// A row without a full sentence around it, or with a unit the lecture never
// gave, never reaches the table - whatever the extractor proposes.
export function localValues(blocks, lang = 'ar') {
  return gateValueRows(extractValues(blocks, 40));
}

function countMindmap(node) {
  if (!node) return 0;
  let n = 1;
  for (const c of node.children || []) n += countMindmap(c);
  return n;
}

export async function runGeneration({ mode, keys, lecture, settings, lang, onProgress, signal }) {
  const outputs = {};
  const meta = { mode, sections: lecture.sections.length, truncated: false, provider: settings.provider };

  if (mode === 'local') {
    // The glossary and the numbers table are cheap and keyless: build them every
    // time so they are there whether or not the picker offers them.
    for (const extra of EXTRA_KEYS) {
      onProgress(extra, { state: 'running' });
      try {
        outputs[extra] = extra === 'glossary' ? localGlossary(lecture.blocks, lang) : localValues(lecture.blocks, lang);
        onProgress(extra, { state: 'done' });
      } catch (e) {
        outputs[extra] = { error: (e && e.code) || 'err.other' };
        onProgress(extra, { state: 'error', code: outputs[extra].error });
      }
    }
    for (const key of keys) {
      if (!localSupports(key)) continue;
      if (EXTRA_KEYS.indexOf(key) !== -1) continue;
      onProgress(key, { state: 'running' });
      await new Promise((r) => setTimeout(r, 60));
      try {
        if (key === 'summary') {
          outputs.summary = localSummary(lecture.blocks, lang);
        } else if (key === 'glossary') {
          outputs.glossary = localGlossary(lecture.blocks, lang);
        } else if (key === 'values') {
          outputs.values = localValues(lecture.blocks, lang);
        } else if (key === 'mindmap') {
          const m = localMindmap(lecture.blocks, lecture.title, lang);
          outputs.mindmap = m;
        } else if (key === 'mcq') {
          outputs.mcq = localMcq(lecture.blocks, lang).questions;
        }
        onProgress(key, { state: 'done' });
      } catch (e) {
        outputs[key] = { error: e && e.code ? e.code : 'err.other' };
        onProgress(key, { state: 'error', code: outputs[key].error });
      }
    }
    return { outputs, meta };
  }

  // provider mode
  const preset = presetOf(settings.provider);
  const providerName = preset.label;
  let sections = lecture.sections;
  if (sections.length > MAX_SECTIONS) {
    sections = sections.slice(0, MAX_SECTIONS);
    meta.truncated = true;
  }
  const total = sections.length;

  for (const key of keys) {
    if (signal && signal.aborted) break;
    onProgress(key, { state: 'running', i: 1, n: total });
    const perSection = [];
    try {
      for (let i = 0; i < total; i++) {
        if (signal && signal.aborted) throw new ProviderError('err.aborted');
        onProgress(key, { state: 'running', i: i + 1, n: total });
        const text = blocksToText(sections[i]).slice(0, 14000);
        const ctx = `${lang === 'ar' ? 'المحاضرة' : 'Lecture'}: «${lecture.title}». ${lang === 'ar' ? 'المقطع' : 'Section'} ${i + 1} / ${total}.`;
        const user = PROMPTS[key](ctx, text);
        const data = await callModel({ settings, user, signal });
        perSection.push(data);
      }

      if (key === 'bilingual') {
        const pairs = [];
        for (const d of perSection) {
          for (const p of (d.pairs || [])) {
            if (p && (p.ar || p.en)) pairs.push({ ar: String(p.ar || '').trim(), en: String(p.en || '').trim() });
          }
        }
        outputs.bilingual = pairs;
      } else if (key === 'mindmap') {
        const merged = mergeMindmaps(perSection.map((d) => ({ title: d.title, children: d.children || [] })), lecture.title, lang);
        outputs.mindmap = { title: merged.title, children: merged.children, count: countMindmap(merged) };
      } else if (key === 'mcq') {
        const questions = [];
        for (const d of perSection) {
          for (const q of (d.questions || [])) {
            if (!q || !Array.isArray(q.options) || q.options.length < 2) continue;
            const options = q.options.slice(0, 4).map((o) => String(o));
            let answerIndex = Number(q.answerIndex);
            if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= options.length) answerIndex = 0;
            questions.push({
              stem: String(q.stem || ''),
              options,
              answerIndex,
              explanation: String(q.explanation || ''),
              heading: ''
            });
          }
        }
        outputs.mcq = questions.slice(0, 25);
      } else if (key === 'summary') {
        if (perSection.length === 1) {
          const d = perSection[0];
          outputs.summary = {
            bullets: [{ heading: '', points: (d.bullets || []).map((b) => String(b)) }],
            ar: String(d.summary_ar || ''),
            en: String(d.summary_en || ''),
            count: (d.bullets || []).length
          };
        } else {
          onProgress(key, { state: 'running', phase: 'merge' });
          const parts = perSection.map((d) => `${d.summary_ar || ''}\n${(d.bullets || []).join(' ')}`.trim());
          const ctx = `${lang === 'ar' ? 'المحاضرة' : 'Lecture'}: «${lecture.title}».`;
          const merged = await callModel({ settings, user: MERGE_SUMMARY_PROMPT(ctx, parts), signal });
          outputs.summary = {
            bullets: [{ heading: '', points: (merged.bullets || []).map((b) => String(b)) }],
            ar: String(merged.summary_ar || ''),
            en: String(merged.summary_en || ''),
            count: (merged.bullets || []).length
          };
        }
      } else if (key === 'essay') {
        const questions = [];
        for (const d of perSection) {
          for (const q of (d.questions || [])) {
            if (!q || !q.question) continue;
            questions.push({
              question: String(q.question),
              modelAnswer: String(q.modelAnswer || ''),
              keyPoints: Array.isArray(q.keyPoints) ? q.keyPoints.map((k) => String(k)) : []
            });
          }
        }
        outputs.essay = questions.slice(0, 12);
      }
      onProgress(key, { state: 'done' });
    } catch (e) {
      const code = e && e.code ? e.code : 'err.other';
      outputs[key] = { error: code, vars: (e && e.vars) || {} };
      onProgress(key, { state: 'error', code, vars: (e && e.vars) || {} });
      if (code === 'err.aborted') break;
    }
  }
  return { outputs, meta };
}

