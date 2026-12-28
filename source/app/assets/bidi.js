// Bidi and Arabic-script helpers used by the PDF text reconstruction.
// Pure functions: no DOM, no I/O, so they can be unit tested on their own.

const AR_CHAR = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
// Arabic letters only: the Arabic-Indic digits (0660-0669, 06F0-06F9) are
// digits, and they must never be reversed with the letters around them.
const AR_LETTER = /[\u0621-\u063F\u0641-\u065F\u066E-\u06D3\u06D5\u06FA-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const PRESENT = /[\uFB50-\uFDFF\uFE70-\uFEFF]/;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const CONTROL_G = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g;
const ZERO_WIDTH = /[\u00AD\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const DIGIT = /[0-9\u0660-\u0669\u06F0-\u06F9]/;
const LATIN = /[A-Za-z]/;
const NEUTRAL = /[\s.,:;!?%\-\/\\+*'"\u2018\u2019\u201C\u201D()\[\]{}<>&#@|=_~^$\u060C\u061B\u061F\u00AB\u00BB\u2026\u2013\u2014]/;

const MIRROR = {
  '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{',
  '<': '>', '>': '<', '\u00AB': '\u00BB', '\u00BB': '\u00AB'
};

function nfkc(s) {
  try { return s.normalize('NFKC'); } catch (e) { return s; }
}

export function isArabicChar(ch) { return !!ch && AR_LETTER.test(ch); }

export function hasArabic(s) { return AR_CHAR.test(String(s == null ? '' : s)); }

export function hasPresentationForms(s) { return PRESENT.test(String(s == null ? '' : s)); }

export function mirrorChar(ch) { return MIRROR[ch] || ch; }

export function mirrorText(s) {
  let out = '';
  for (const ch of String(s == null ? '' : s)) out += mirrorChar(ch);
  return out;
}

// Presentation forms (FE70..FEFF, FB50..FDFF) become their base letters, so a
// lam-alef ligature (FEFB..FEF4) turns into "لا" before anything is reordered.
// A glyph that a producer mapped to a C0 control stands for the lam-alef
// ligature when it sits between two Arabic letters, and for a broken space when
// it touches whitespace; either way it must not survive into the text.
// A lam-alef drawn as two glyphs (lam, then alef with a kern gap) makes pdf.js
// report a space between them. An isolated "ا" is never a word on its own, so
// the pattern is safe to repair; "قبل الفجر" (lam + space + real word) is not.
const BROKEN_LAM_ALEF = /\u0644 ([\u0627\u0623\u0625\u0622])(?=\s|$)/g;

// A producer that draws lam-alef as two glyphs puts the alef before the lam, so
// the definite article comes out as "اإل" instead of "الإ" (باإلنجليزية). The
// article followed by a hamza alef is the one place where the swap is never
// valid Arabic, so it is safe to repair on the text alone.
const ARTICLE_LIGATURE = /\u0627([\u0623\u0625\u0622])\u0644/g;

export function decompose(s) {
  let out = nfkc(String(s == null ? '' : s)).replace(ZERO_WIDTH, '');
  out = out.replace(BROKEN_LAM_ALEF, '\u0644$1');
  out = out.replace(ARTICLE_LIGATURE, '\u0627\u0644$1');
  if (CONTROL.test(out)) {
    out = out.replace(CONTROL_G, (m, off, whole) => {
      const before = whole[off - 1] || '';
      const after = whole[off + m.length] || '';
      if (!before || !after) return '';
      if (/\s/.test(before) || /\s/.test(after)) return '';
      if (AR_CHAR.test(before) && AR_CHAR.test(after)) return '\u0644\u0627';
      return '';
    });
  }
  return out;
}

// 'L' = digits/Latin, 'R' = Arabic script, 'N' = everything else.
export function charClass(ch) {
  if (DIGIT.test(ch) || LATIN.test(ch)) return 'L';
  if (AR_LETTER.test(ch)) return 'R';
  if (NEUTRAL.test(ch)) return 'N';
  return 'R';
}

// Class list for a string, with neutrals absorbed by the run that surrounds
// them: "36.5" stays one Latin run, a trailing full stop does not.
export function classRuns(s) {
  const chars = Array.from(String(s == null ? '' : s));
  const cls = chars.map(charClass);
  for (let i = 0; i < cls.length; i++) {
    if (cls[i] !== 'N') continue;
    let j = i;
    while (j < cls.length && cls[j] === 'N') j++;
    const left = i > 0 ? cls[i - 1] : null;
    const right = j < cls.length ? cls[j] : null;
    if (left && left === right && left !== 'N') for (let k = i; k < j; k++) cls[k] = left;
    i = j - 1;
  }
  return { chars, cls };
}

// Split a visual-order string into runs of one class each.
export function splitRuns(s) {
  const { chars, cls } = classRuns(s);
  const runs = [];
  for (let i = 0; i < chars.length; i++) {
    if (!runs.length || runs[runs.length - 1].cls !== cls[i]) runs.push({ cls: cls[i], chars: [] });
    runs[runs.length - 1].chars.push(chars[i]);
  }
  return runs;
}

// Reorder one string that a producer wrote in visual order into logical order:
// the run order reverses, Arabic runs reverse character by character (with
// brackets mirrored), digit and Latin runs are kept intact and in reading order.
export function reverseVisual(s) {
  const runs = splitRuns(s);
  let out = '';
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i];
    if (run.cls === 'L') out += run.chars.join('');
    else out += run.chars.slice().reverse().map(mirrorChar).join('');
  }
  return out;
}

export { AR_CHAR, AR_LETTER, PRESENT };
