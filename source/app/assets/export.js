// Exports: Markdown, real .docx (OOXML), real .pdf with selectable Arabic text, print.
import { esc, fmtNum, isoDate, shorten } from './text.js';
import { t } from './i18n.js';
import { LETTERS, outputCount, outputTitle } from './render.js';

const ORDER = ['summary', 'bilingual', 'mindmap', 'mcq', 'essay', 'glossary', 'values'];

// The combined Markdown file inside the bundle is an export of its own, so it carries a
// label the message can name - the same label its entry inside the archive has.
const BUNDLE_MD_LABEL = { ar: 'كل المخرجات (Markdown)', en: 'All outputs (Markdown)' };

export function safeName(s) {
  return (String(s || '').trim() || 'lecture').replace(/[\\/:*?"<>|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').slice(0, 80).trim();
}

// A download the phone can open, and that still tells two lectures apart.
// Chrome here turns a non-ASCII suggested filename into "download", so the name is ASCII:
// a stable slug from the title (Latin/digits when the title has them, otherwise a short
// hash of the title), the output kind, a run stamp for uniqueness, and the extension.
// The Arabic title itself stays inside the document (PDF /Title, docx core props, md heading).
export function titleSlug(title) {
  const raw = String(title || '');
  const latin = (raw.match(/[A-Za-z0-9]+/g) || []).join('-').toLowerCase().slice(0, 40).replace(/^-+|-+$/g, '');
  if (latin.length >= 3) return latin;
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return 'lec-' + (h >>> 0).toString(36);
}

export function fileName(title, kind, ext, stamp) {
  const base = titleSlug(title);
  const tail = kind ? '-' + String(kind).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') : '';
  const when = stamp || new Date().toISOString().replace(/[-:T]/g, '').slice(8, 14);
  const extension = String(ext || '').replace(/^\./, '');
  return `${base}${tail}-${when}.${extension}`;
}

export function downloadBlob(name, blob) {
  if (!blob || !blob.size) throw new Error('empty');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.setAttribute('download', name);
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  // Keep the object URL alive well past the click: revoking while the browser is still
  // starting the write is what turns a real document into a 0-byte download.
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 60000);
}


function mdEscape(s) { return String(s || '').replace(/^\s*#/gm, '\\#'); }

export function toMarkdown(state, keys) {
  const lang = state.lang;
  const L = [];
  L.push(`# ${state.lecture.title}`);
  L.push('');
  L.push(`${isoDate(lang)} · ${t(lang, state.meta.mode === 'provider' ? 'mode.providerName' : 'mode.localName')}`);
  L.push('');
  for (const key of ORDER.filter((k) => keys.includes(k))) {
    const v = state.outputs[key];
    if (!v || v.error) continue;
    L.push(`## ${outputTitle(lang, key)}`);
    L.push('');
    if (key === 'summary') {
      if (v.ar) { L.push(mdEscape(v.ar)); L.push(''); }
      for (const b of v.bullets || []) {
        if (b.heading) { L.push(`### ${mdEscape(b.heading)}`); L.push(''); }
        for (const p of b.points || []) L.push(`- ${mdEscape(p)}`);
        L.push('');
      }
      if (v.en) { L.push('### English'); L.push(''); L.push(mdEscape(v.en)); L.push(''); }
    } else if (key === 'bilingual') {
      v.forEach((p, i) => {
        L.push(`**${i + 1}.** ${mdEscape(p.ar)}`);
        L.push('');
        if (p.en) { L.push(`> ${mdEscape(p.en)}`); L.push(''); }
      });
    } else if (key === 'mindmap') {
      const walk = (n, d) => {
        L.push(`${'  '.repeat(d)}- ${mdEscape(n.label)}`);
        for (const c of n.children || []) walk(c, d + 1);
      };
      walk(v, 0);
      L.push('');
    } else if (key === 'mcq') {
      v.forEach((q, i) => {
        L.push(`**${i + 1}.** ${mdEscape(q.stem)}`);
        L.push('');
        q.options.forEach((o, j) => L.push(`${LETTERS[lang][j] || j + 1}. ${mdEscape(o)}`));
        L.push('');
        L.push(`> ${t(lang, 'panel.answer')}: ${LETTERS[lang][q.answerIndex] || q.answerIndex + 1} — ${mdEscape(q.options[q.answerIndex])}`);
        if (q.explanation) L.push(`> ${t(lang, 'panel.why')}: ${mdEscape(q.explanation)}`);
        L.push('');
      });
    } else if (key === 'glossary') {
      normalizeGlossary(v).forEach((g, i) => {
        L.push(`**${i + 1}. ${mdEscape(g.term)}**${g.en ? ` (${mdEscape(g.en)})` : ''}`);
        if (g.definition) L.push(mdEscape(g.definition));
        L.push('');
      });
    } else if (key === 'values') {
      const rows = normalizeValues(v);
      if (rows.length) {
        L.push(`| ${rows[0].map((c) => mdEscape(c)).join(' | ')} |`);
        L.push(`| ${rows[0].map(() => '---').join(' | ')} |`);
        rows.slice(1).forEach((r) => L.push(`| ${r.map((c) => mdEscape(c)).join(' | ')} |`));
        L.push('');
      }
    } else if (key === 'essay') {
      v.forEach((q, i) => {
        L.push(`**${i + 1}.** ${mdEscape(q.question)}`);
        L.push('');
        L.push(`*${t(lang, 'panel.modelAnswer')}:* ${mdEscape(q.modelAnswer)}`);
        L.push('');
        for (const k of q.keyPoints || []) L.push(`- ${mdEscape(k)}`);
        L.push('');
      });
    }
  }
  return L.join('\n');
}


// ---------- glossary / values (shape-tolerant) ----------
function pick(obj, names) {
  for (const n of names) {
    if (obj && obj[n] !== undefined && obj[n] !== null && String(obj[n]).trim() !== '') return obj[n];
  }
  return '';
}

export function normalizeGlossary(v) {
  const items = Array.isArray(v) ? v : (v && (v.items || v.terms || v.entries)) || [];
  const out = [];
  for (const it of items) {
    if (!it) continue;
    if (typeof it === 'string') { out.push({ term: it, definition: '' }); continue; }
    const term = pick(it, ['term', 'word', 'name', 'title', 'ar', 'مصطلح', 'المصطلح']);
    const definition = pick(it, ['definition', 'meaning', 'def', 'explanation', 'desc', 'description', 'شرح', 'التعريف', 'تعريف']);
    const en = pick(it, ['en', 'english', 'translation']);
    if (term || definition) out.push({ term: String(term), definition: String(definition), en: String(en) });
  }
  return out;
}

export function normalizeValues(v) {
  const rows = [];
  const src = Array.isArray(v) ? v : (v && (v.rows || v.items || v.values)) || [];
  if (v && Array.isArray(v.columns) && Array.isArray(v.rows)) {
    rows.push(v.columns.map((c) => String(c)));
    v.rows.forEach((r) => rows.push((Array.isArray(r) ? r : Object.values(r || {})).map((c) => String(c == null ? '' : c))));
    return rows;
  }
  for (const r of src) {
    if (Array.isArray(r)) { rows.push(r.map((c) => String(c == null ? '' : c))); continue; }
    if (r && typeof r === 'object') {
      const vals = Object.values(r).map((c) => String(c == null ? '' : c));
      if (vals.length) rows.push(vals);
    } else if (r != null) {
      rows.push([String(r)]);
    }
  }
  return rows;
}

// ---------- DOCX ----------
function xmlEsc(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function docxRun(text, opts = {}) {
  const rpr = [];
  rpr.push('<w:rtl/>');
  if (opts.bold) rpr.push('<w:b/>');
  if (opts.italic) rpr.push('<w:i/>');
  if (opts.color) rpr.push(`<w:color w:val="${opts.color}"/>`);
  if (opts.size) rpr.push(`<w:sz w:val="${opts.size}"/><w:szCs w:val="${opts.size}"/>`);
  const font = opts.font || 'IBM Plex Sans Arabic';
  rpr.push(`<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>`);
  return `<w:r><w:rPr>${rpr.join('')}</w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>`;
}

function docxPara(text, opts = {}) {
  const ppr = ['<w:bidi/>'];
  if (opts.align) ppr.push(`<w:jc w:val="${opts.align}"/>`);
  if (opts.spaceAfter !== undefined) ppr.push(`<w:spacing w:after="${opts.spaceAfter}"/>`);
  if (opts.indent) ppr.push(`<w:ind w:start="${opts.indent}"/>`);
  if (opts.bullet) ppr.push('<w:pStyle w:val="ListParagraph"/>');
  return `<w:p><w:pPr>${ppr.join('')}</w:pPr>${docxRun(text, opts)}</w:p>`;
}

function docxTable(rows) {
  const cells = (row) => row.map((cell) => `<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>${docxPara(cell, { spaceAfter: 0 })}</w:tc>`).join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:bidiVisual/><w:tblBorders>`
    + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="D8D2C6"/>`).join('')
    + `</w:tblBorders></w:tblPr>${rows.map((r) => `<w:tr>${cells(r)}</w:tr>`).join('')}</w:tbl>`;
}

function docxBody(state, keys) {
  const lang = state.lang;
  const out = [];
  out.push(docxPara(state.lecture.title, { bold: true, size: 36, spaceAfter: 80 }));
  out.push(docxPara(`${isoDate(lang)} · ${t(lang, state.meta.mode === 'provider' ? 'mode.providerName' : 'mode.localName')}`, { color: '70665C', size: 18, spaceAfter: 240 }));

  for (const key of ORDER.filter((k) => keys.includes(k))) {
    const v = state.outputs[key];
    if (!v || v.error) continue;
    out.push(docxPara(outputTitle(lang, key), { bold: true, size: 30, color: 'A53627', spaceAfter: 120 }));
    if (key === 'summary') {
      if (v.ar) out.push(docxPara(v.ar, { spaceAfter: 160 }));
      for (const b of v.bullets || []) {
        if (b.heading) out.push(docxPara(b.heading, { bold: true, size: 24, spaceAfter: 60 }));
        for (const p of b.points || []) out.push(docxPara('• ' + p, { indent: 220, spaceAfter: 60 }));
      }
      if (v.en) {
        out.push(docxPara('English', { bold: true, size: 24, spaceAfter: 60 }));
        out.push(`<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${docxRun(v.en, {})}</w:p>`);
      }
    } else if (key === 'bilingual') {
      const rows = v.map((p, i) => [`${i + 1}. ${p.ar}`, p.en || '—']);
      if (rows.length) out.push(docxTable(rows));
    } else if (key === 'mindmap') {
      const walk = (n, d) => {
        out.push(docxPara(n.label, { bold: d <= 1, indent: d * 220, spaceAfter: 40 }));
        for (const c of n.children || []) walk(c, d + 1);
      };
      walk(v, 0);
    } else if (key === 'mcq') {
      v.forEach((q, i) => {
        out.push(docxPara(`${i + 1}. ${q.stem}`, { bold: true, spaceAfter: 60 }));
        q.options.forEach((o, j) => out.push(docxPara(`${LETTERS[lang][j] || j + 1}) ${o}`, { indent: 220, spaceAfter: 20 })));
        out.push(docxPara(`${t(lang, 'panel.answer')}: ${LETTERS[lang][q.answerIndex] || q.answerIndex + 1}) ${q.options[q.answerIndex]}`, { color: '32524C', spaceAfter: 40 }));
        if (q.explanation) out.push(docxPara(`${t(lang, 'panel.why')}: ${q.explanation}`, { color: '70665C', size: 18, spaceAfter: 160 }));
        else out.push(docxPara('', { spaceAfter: 80 }));
      });
    } else if (key === 'glossary') {
      normalizeGlossary(v).forEach((g, i) => {
        out.push(docxPara(`${i + 1}. ${g.term}${g.en ? ' (' + g.en + ')' : ''}`, { bold: true, spaceAfter: 40 }));
        if (g.definition) out.push(docxPara(g.definition, { indent: 220, spaceAfter: 100 }));
      });
    } else if (key === 'values') {
      const rows = normalizeValues(v);
      if (rows.length) out.push(docxTable(rows));
    } else if (key === 'essay') {
      v.forEach((q, i) => {
        out.push(docxPara(`${i + 1}. ${q.question}`, { bold: true, spaceAfter: 60 }));
        out.push(docxPara(`${t(lang, 'panel.modelAnswer')}: ${q.modelAnswer}`, { spaceAfter: 60 }));
        for (const k of q.keyPoints || []) out.push(docxPara('• ' + k, { indent: 220, spaceAfter: 20 }));
        out.push(docxPara('', { spaceAfter: 120 }));
      });
    }
  }
  return out.join('');
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`;

const DOC_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="IBM Plex Sans Arabic" w:hAnsi="IBM Plex Sans Arabic" w:cs="IBM Plex Sans Arabic"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:bidi/><w:spacing w:after="120" w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:styleId="ListParagraph" w:default="0"><w:name w:val="List Paragraph"/><w:pPr><w:bidi/><w:ind w:start="220"/></w:pPr></w:style>
</w:styles>`;

function coreProps(title, lang) {
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${xmlEsc(title)}</dc:title><dc:creator>A17</dc:creator><cp:lastModifiedBy>A17</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;
}

export async function makeDocx(state, keys, titleOverride) {
  const JSZip = window.JSZip;
  const zip = new JSZip();
  const title = titleOverride || state.lecture.title;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${docxBody(state, keys)}
<w:sectPr><w:bidi/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>
</w:body></w:document>`;
  zip.file('[Content_Types].xml', CONTENT_TYPES);
  zip.file('_rels/.rels', ROOT_RELS);
  zip.file('word/document.xml', doc);
  zip.file('word/_rels/document.xml.rels', DOC_RELS);
  zip.file('word/styles.xml', STYLES);
  zip.file('docProps/core.xml', coreProps(title, state.lang));
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

// ---------- PDF: block model shared by both writers ----------

// Word and PowerPoint sometimes carry list bullets as private-use glyphs from the Symbol
// and Wingdings fonts (U+F0B7 etc.). No embedded text font can draw those code points, and
// refusing a whole export over a bullet is worse than the bullet: map the common ones to a
// real bullet and drop any other private-use character.
const PUA_BULLETS = /[\uF0A4\uF0A7\uF0A8\uF0B7\uF0D2\uF0D8\uF0E0\uF0FC\uF076\uF0B1\uF0A1]/g;
export function normalizeGlyphText(s) {
  return String(s == null ? '' : s).replace(PUA_BULLETS, '\u2022').replace(/[\uE000-\uF8FF]/g, '');
}

function pdfBlocks(state, keys) {
  const lang = state.lang;
  const blocks = [];
  blocks.push({ type: 'title', text: state.lecture.title });
  blocks.push({ type: 'meta', text: `${isoDate(lang)} · ${t(lang, state.meta.mode === 'provider' ? 'mode.providerName' : 'mode.localName')}` });
  for (const key of ORDER.filter((k) => keys.includes(k))) {
    const v = state.outputs[key];
    if (!v || v.error) continue;
    blocks.push({ type: 'h1', text: outputTitle(lang, key) });
    if (key === 'summary') {
      if (v.ar) blocks.push({ type: 'p', text: v.ar });
      for (const b of v.bullets || []) {
        if (b.heading) blocks.push({ type: 'h2', text: b.heading });
        for (const p of b.points || []) blocks.push({ type: 'li', text: p });
      }
      if (v.en) { blocks.push({ type: 'h2', text: 'English' }); blocks.push({ type: 'p', text: v.en, dir: 'ltr' }); }
    } else if (key === 'bilingual') {
      v.forEach((p, i) => {
        blocks.push({ type: 'p', text: `${i + 1}. ${p.ar}` });
        if (p.en) blocks.push({ type: 'p', text: p.en, dir: 'ltr', muted: true });
      });
    } else if (key === 'mindmap') {
      const walk = (n, d) => {
        // Indentation carries the hierarchy, so a deep branch must stay visibly deeper.
        // Six levels of 12pt still leave the line 410pt wide on a 595pt page.
        blocks.push({ type: d === 0 ? 'h2' : 'li', text: String(n.label || n.title || ''), indent: Math.min(6, d) });
        for (const c of n.children || []) walk(c, d + 1);
      };
      walk(v, 0);
    } else if (key === 'mcq') {
      v.forEach((q, i) => {
        blocks.push({ type: 'h2', text: `${i + 1}. ${q.stem}` });
        q.options.forEach((o, j) => blocks.push({ type: 'li', text: `${LETTERS[lang][j] || j + 1}) ${o}`, indent: 1 }));
        blocks.push({ type: 'li', text: `${t(lang, 'panel.answer')}: ${LETTERS[lang][q.answerIndex] || q.answerIndex + 1}) ${q.options[q.answerIndex]}`, indent: 1, accent: true });
        if (q.explanation) blocks.push({ type: 'small', text: `${t(lang, 'panel.why')}: ${q.explanation}`, indent: 1 });
      });
    } else if (key === 'glossary') {
      normalizeGlossary(v).forEach((g, i) => {
        blocks.push({ type: 'h2', text: `${i + 1}. ${g.term}${g.en ? ' (' + g.en + ')' : ''}` });
        if (g.definition) blocks.push({ type: 'li', text: g.definition, indent: 1 });
      });
    } else if (key === 'values') {
      const rows = normalizeValues(v);
      rows.forEach((r, i) => blocks.push({ type: i === 0 ? 'h2' : 'li', text: r.join(' · '), indent: i === 0 ? 0 : 1 }));
    } else if (key === 'essay') {
      v.forEach((q, i) => {
        blocks.push({ type: 'h2', text: `${i + 1}. ${q.question}` });
        blocks.push({ type: 'p', text: `${t(lang, 'panel.modelAnswer')}: ${q.modelAnswer}` });
        for (const k of q.keyPoints || []) blocks.push({ type: 'li', text: k, indent: 1 });
      });
    }
  }
  for (const b of blocks) if (typeof b.text === 'string') b.text = normalizeGlyphText(b.text);
  return blocks;
}

// ---------- Arabic shaping tables (generated from the Unicode character database) ----------
// AR_FORMS: base codepoint -> [isolated, final, initial, medial] presentation codepoints, base 36.
// AR_LIGS: "lam+<alef>" -> [isolated, final] lam-alef ligature codepoints, base 36.
// AR_JOIN: joining type per codepoint, packed as "<codepoint base 36><R|D|C|L|T|U>".
export const AR_FORMS = "17l.1e9s.0.0.0|17m.1e9t.1e9u.0.0|17n.1e9v.1e9w.0.0|17o.1e9x.1e9y.0.0|17p.1e9z.1ea0.0.0|17q.1ea1.1ea2.1ea3.1ea4|17r.1ea5.1ea6.0.0|17s.1ea7.1ea8.1ea9.1eaa|17t.1eab.1eac.0.0|17u.1ead.1eae.1eaf.1eag|17v.1eah.1eai.1eaj.1eak|17w.1eal.1eam.1ean.1eao|17x.1eap.1eaq.1ear.1eas|17y.1eat.1eau.1eav.1eaw|17z.1eax.1eay.0.0|180.1eaz.1eb0.0.0|181.1eb1.1eb2.0.0|182.1eb3.1eb4.0.0|183.1eb5.1eb6.1eb7.1eb8|184.1eb9.1eba.1ebb.1ebc|185.1ebd.1ebe.1ebf.1ebg|186.1ebh.1ebi.1ebj.1ebk|187.1ebl.1ebm.1ebn.1ebo|188.1ebp.1ebq.1ebr.1ebs|189.1ebt.1ebu.1ebv.1ebw|18a.1ebx.1eby.1ebz.1ec0|18h.1ec1.1ec2.1ec3.1ec4|18i.1ec5.1ec6.1ec7.1ec8|18j.1ec9.1eca.1ecb.1ecc|18k.1ecd.1ece.1ecf.1ecg|18l.1ech.1eci.1ecj.1eck|18m.1ecl.1ecm.1ecn.1eco|18n.1ecp.1ecq.1ecr.1ecs|18o.1ect.1ecu.0.0|18p.1ecv.1ecw.1drc.1drd|18q.1ecx.1ecy.1ecz.1ed0|19t.1dn4.1dn5.0.0|19z.1dr1.0.0.0|1a1.1dnq.1dnr.1dns.1dnt|1a2.1dni.1dnj.1dnk.1dnl|1a3.1dn6.1dn7.1dn8.1dn9|1a6.1dna.1dnb.1dnc.1dnd|1a7.1dnm.1dnn.1dno.1dnp|1a8.1dne.1dnf.1dng.1dnh|1ab.1do6.1do7.1do8.1do9|1ac.1do2.1do3.1do4.1do5|1ae.1doa.1dob.1doc.1dod|1af.1doe.1dof.1dog.1doh|1ag.1doo.1dop.0.0|1ak.1dok.1dol.0.0|1al.1doi.1doj.0.0|1am.1dom.1don.0.0|1ap.1dos.1dot.0.0|1aw.1doq.1dor.0.0|1b8.1dnu.1dnv.1dnw.1dnx|1ba.1dny.1dnz.1do0.1do1|1bd.1dou.1dov.1dow.1dox|1bh.1dqr.1dqs.1dqt.1dqu|1bj.1doy.1doz.1dp0.1dp1|1bl.1dp6.1dp7.1dp8.1dp9|1bn.1dp2.1dp3.1dp4.1dp5|1bu.1dpa.1dpb.0.0|1bv.1dpc.1dpd.1dpe.1dpf|1by.1dpm.1dpn.1dpo.1dpp|1c0.1dpg.1dph.0.0|1c1.1dpi.1dpj.1dpk.1dpl|1c5.1dr4.1dr5.0.0|1c6.1dqx.1dqy.0.0|1c7.1dqv.1dqw.0.0|1c8.1dqz.1dr0.0.0|1c9.1dr6.1dr7.0.0|1cb.1dr2.1dr3.0.0|1cc.1drw.1drx.1dry.1drz|1cg.1dr8.1dr9.1dra.1drb|1ci.1dpq.1dpr.0.0|1cj.1dps.1dpt.0.0";
export const AR_LIGS = "lam+622.1ed1.1ed2|lam+623.1ed3.1ed4|lam+625.1ed5.1ed6|lam+627.1ed7.1ed8";
export const AR_JOIN = "16oU.16pU.16qU.16rU.16sU.16tU.16wU.16zU.17kD.17lU.17mR.17nR.17oR.17pR.17qD.17rR.17sD.17tR.17uD.17vD.17wD.17xD.17yD.17zR.180R.181R.182R.183D.184D.185D.186D.187D.188D.189D.18aD.18bD.18cD.18dD.18eD.18fD.18gC.18hD.18iD.18jD.18kD.18lD.18mD.18nD.18oR.18pD.18qD.19qD.19rD.19tR.19uR.19vR.19wU.19xR.19yR.19zR.1a0D.1a1D.1a2D.1a3D.1a4D.1a5D.1a6D.1a7D.1a8D.1a9D.1aaD.1abD.1acD.1adD.1aeD.1afD.1agR.1ahR.1aiR.1ajR.1akR.1alR.1amR.1anR.1aoR.1apR.1aqR.1arR.1asR.1atR.1auR.1avR.1awR.1axR.1ayD.1azD.1b0D.1b1D.1b2D.1b3D.1b4D.1b5D.1b6D.1b7D.1b8D.1b9D.1baD.1bbD.1bcD.1bdD.1beD.1bfD.1bgD.1bhD.1biD.1bjD.1bkD.1blD.1bmD.1bnD.1boD.1bpD.1bqD.1brD.1bsD.1btD.1buD.1bvD.1bwD.1bxD.1byD.1bzD.1c0R.1c1D.1c2D.1c3R.1c4R.1c5R.1c6R.1c7R.1c8R.1c9R.1caR.1cbR.1ccD.1cdR.1ceD.1cfR.1cgD.1chD.1ciR.1cjR.1clR.1ctU.1daR.1dbR.1dmD.1dnD.1doD.1drD.1e7T.1e8R.1eaD.1ebD.1ecD.1edR.1eeR.1efR.1egR.1ehR.1eiD.1ejD.1ekD.1elD.1emR.1enD.1eoD.1epD.1eqD.1erD.1esD.1etD.1euD.1evD.1ewR.1exD.1eyR.1ezD.1f0R.1f1D.1f2D.1f3R.1fxR.1fyD.1fzD.1g0D.1g1D.1g2D.1g3D.1g4D.1g5D.1g6D.1g7D.1g8D.1g9R.1gaR.1gbR.1gcD.1gdD.1geD.1gfD.1ggD.1ghD.1giD.1gjD.1gkD.1glD.1gmD.1gnD.1goD.1gpD.1gqD.1grR.1gsR.1gtD.1guD.1gvD.1gwD.1gxR.1gyD.1gzR.1h0R.1h1D.1h2D.1h3D.1h4R.1h5R.1h6D.1h7D.1h8D.1h9D.1haD.1hbD.1jeD.1jfD.1jgD.1jhD.1jiD.1jjD.1jkD.1jlD.1jmD.1jnD.1joD.1jpD.1jqD.1jrD.1jsD.1jtD.1juD.1jvD.1jwD.1jxD.1jyD.1jzD.1k0D.1k1D.1k2D.1k3D.1k4D.1k5D.1k6D.1k7D.1k8D.1k9D.1kaD.1kqC.1moR.1mpD.1mqD.1mrD.1msD.1mtD.1muR.1mvR.1mwD.1mxR.1myD.1mzD.1n0D.1n1D.1n2D.1n3D.1n4D.1n5D.1n6D.1n7D.1n8R.1n9D.1naR.1nbR.1ncR.1nkD.1nlU.1nmD.1nnD.1noD.1npD.1nqU.1nrR.1nsD.1ntR.1nuR.1o0R.1o1R.1o2R.1o3R.1o4R.1o5R.1o6R.1o7R.1o8R.1o9R.1oaR.1obR.1ocR.1odR.1oeR.1ofR.1ogR.1ohR.1oiR.1ojC.1okC.1olC.1omD.1onU.1ooU.1opD.1oqD.1orD.1osD.1otD.1ouR.1ovD.1owU.1oxU.1pcD.1pdD.1peD.1pfD.1pgD.1phD.1piD.1pjD.1pkD.1plD.1pmR.1pnR.1poR.1ppU.1pqR.1prD.1psD.1ptR.1puR.1pvD.1pwD.1pxD.1pyD.1pzD.1q0D.1q1R.1q2D.1q3D.1q4D.1q5D.1q6D.1q7D.1q8D.1q9D.1qaD.1qbD.1qcD.1qdD.1qeD.1qfD.1qgD.1r6U";

const FORMS = new Map();
for (const row of AR_FORMS.split('|')) {
  const p = row.split('.').map((x) => parseInt(x, 36));
  FORMS.set(p[0], [p[1], p[2], p[3], p[4]]);
}
const LIGS = new Map();
for (const row of AR_LIGS.split('|')) {
  if (!row) continue;
  const p = row.split('.');
  LIGS.set(p[0], [parseInt(p[1], 36), parseInt(p[2], 36)]);
}
const JOIN = new Map();
for (const tok of AR_JOIN.split('.')) {
  if (!tok) continue;
  JOIN.set(parseInt(tok.slice(0, -1), 36), tok.slice(-1));
}

// ---------- PDF assets: loaded only when a PDF is actually exported ----------
const assetUrl = (name) => new URL('vendor/' + name, document.baseURI).href;

let enginePromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('asset'));
    document.head.appendChild(s);
  });
}

export function pdfTextEngineReady() { return !!enginePromise; }

// A character the writer was asked to set and no embedded font can draw. It is thrown,
// never swallowed: the old writer skipped the glyph (`if (!gid) continue;`) and the file
// came out with a drug name missing, which is the worst kind of quiet failure.
export class PdfGlyphError extends Error {
  constructor(missing, kind) {
    const list = [...missing.values()];
    const hex = (cp) => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
    const shown = list.slice(0, 12).map((m) => `«${m.ch}» ${hex(m.ch.codePointAt(0))}${m.text ? ' — ' + m.text.slice(0, 40) : ''}`);
    const more = list.length > 12 ? ` و${list.length - 12} غيرها / and ${list.length - 12} more` : '';
    super(`PDF export refused: ${list.length} character(s) no embedded font can draw: ${shown.join('، ')}${more}. `
      + `تعذّر تصدير PDF: ${list.length} حرفًا لا يوجد في الخطوط المدمجة، ومنها ${list.slice(0, 6).map((m) => '«' + m.ch + '»').join('، ')}. لم يُكتب ملف ناقص.`);
    this.name = 'PdfGlyphError';
    this.code = kind || 'glyph';
    this.missing = list.map((m) => ({ ch: m.ch, codepoint: m.ch.codePointAt(0) }));
  }
}

// The PDF writer embeds two fonts and chooses per glyph. Noto Sans Arabic is an
// Arabic-script-only family: it has no Latin letters at all, so the second font is not a
// nicety, it is the other half of the alphabet. DejaVu Sans covers Latin, Greek,
// punctuation, math and the symbols study notes use, and its licence is free and
// redistributable (Bitstream Vera + the public-domain DejaVu changes, version 2.37,
// glyf outlines). Both ship as deferred assets, so the text PDF still works offline.
export const PDF_FONTS = [
  { file: 'NotoSansArabic-Regular.ttf', base: 'NotoSansArabic-Regular', role: 'arabic' },
  { file: 'DejaVuSans.ttf', base: 'DejaVuSans', role: 'latin' }
];

// A deploy that loses the Latin font, or ships one without Latin, must fail here rather
// than write blank glyphs: this is the exact defect that shipped once already.
const LATIN_PROBE = 'AaZz09%()[]{}<>=+-*/.,:;!?\'"&@#_|~^°±×÷½–—…•';

function canDraw(font, cp) {
  try { return !!font.hasGlyphForCodePoint(cp); } catch (e) { return false; }
}

// Loads fontkit + bidi-js + both embedded fonts. Rejects when the assets are
// not available (first visit offline), so the caller can fall back to the print PDF.
export function loadPdfEngine() {
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    if (!window.fontkit) await loadScript(assetUrl('fontkit.umd.min.js'));
    if (!window.bidi_js) await loadScript(assetUrl('bidi.min.js'));
    if (!window.fontkit || !window.bidi_js) throw new Error('asset');
    const fonts = [];
    const fontBytes = [];
    for (const spec of PDF_FONTS) {
      const res = await fetch(assetUrl(spec.file));
      if (!res.ok) throw new Error('font');
      const bytes = new Uint8Array(await res.arrayBuffer());
      fonts.push(Object.assign({ font: window.fontkit.create(bytes) }, spec));
      fontBytes.push(bytes);
    }
    const gaps = new Map();
    for (const ch of LATIN_PROBE) {
      const cp = ch.codePointAt(0);
      if (!fonts.some((f) => canDraw(f.font, cp))) gaps.set(cp, { ch, text: 'font probe' });
    }
    if (gaps.size) throw new PdfGlyphError(gaps, 'font');
    return { fonts, fontBytes, bidi: window.bidi_js() };
  })().catch((e) => { enginePromise = null; throw e; });
  return enginePromise;
}

// The characters in these blocks that no embedded font can draw. Empty means the text PDF
// cannot silently lose a character. A build or CI gate can call this before shipping.
export function pdfCoverageGaps(blocks, engine) {
  return [...missingGlyphs(blocks, engine.fonts).values()]
    .map((m) => ({ char: m.ch, codepoint: m.ch.codePointAt(0), text: m.text }));
}

// `fonts` is the embedded face list in priority order: Arabic first, then the Latin
// companion. Two fonts number their glyphs independently, so every glyph record carries
// the face it came from (`fi`) and advances are read from that face's own unitsPerEm.
function makeShaper(fonts) {
  const UPEM = fonts.map((f) => f.unitsPerEm || 1000);
  const gidCache = new Map();
  const advCache = new Map();
  const glyphIn = (fi, cp) => {
    try { return fonts[fi].hasGlyphForCodePoint(cp) ? fonts[fi].glyphForCodePoint(cp).id : 0; } catch (e) { return 0; }
  };
  const glyphFor = (cp) => {
    if (gidCache.has(cp)) return gidCache.get(cp);
    let hit = null;
    for (let fi = 0; fi < fonts.length && !hit; fi++) {
      const gid = glyphIn(fi, cp);
      if (gid) hit = { fi, gid };
    }
    gidCache.set(cp, hit);
    return hit;
  };
  const advOf = (fi, gid) => {
    const key = fi + ':' + gid;
    if (advCache.has(key)) return advCache.get(key);
    let a = 0;
    try { a = fonts[fi].getGlyph(gid).advanceWidth / UPEM[fi]; } catch (e) { a = 0; }
    advCache.set(key, a);
    return a;
  };
  const jtOf = (cp) => JOIN.get(cp) || 'U';
  const connectsForward = (cp) => { const j = jtOf(cp); return j === 'D' || j === 'C' || j === 'L'; };
  const connectsBackward = (cp) => { const j = jtOf(cp); return j === 'D' || j === 'C' || j === 'R'; };

  // Logical-order glyphs for one paragraph: one glyph per character, plus lam-alef ligatures.
  function shapeLogical(text) {
    const cps = Array.from(text, (ch) => ch.codePointAt(0));
    const glyphs = new Array(cps.length).fill(null);
    const skip = new Set();
    const prevNT = (i) => { for (let k = i - 1; k >= 0; k--) if (jtOf(cps[k]) !== 'T') return k; return -1; };
    const nextNT = (i) => { for (let k = i + 1; k < cps.length; k++) if (jtOf(cps[k]) !== 'T') return k; return -1; };
    for (let i = 0; i < cps.length; i++) {
      const cp = cps[i];
      if (jtOf(cp) === 'T') {
        const g = glyphFor(cp);
        if (g) glyphs[i] = { fi: g.fi, gid: g.gid, chars: [cp], adv: advOf(g.fi, g.gid) };
        continue;
      }
      const pi = prevNT(i);
      const ni = nextNT(i);
      const joinPrev = pi >= 0 && connectsBackward(cp) && connectsForward(cps[pi]);
      const joinNext = ni >= 0 && connectsForward(cp) && connectsBackward(cps[ni]);
      if (cp === 0x644 && ni >= 0 && LIGS.has('lam+' + cps[ni].toString(16))) {
        const lig = LIGS.get('lam+' + cps[ni].toString(16));
        const g = glyphFor(joinPrev ? (lig[1] || lig[0]) : lig[0]);
        if (g) {
          // A ligature glyph stands for two characters. The text stream is written in
          // visual order, so the pair is recorded in the order an extractor reverses.
          glyphs[i] = { fi: g.fi, gid: g.gid, chars: [cps[ni], cp], adv: advOf(g.fi, g.gid) };
          skip.add(ni);
          continue;
        }
        // No ligature glyph in any face: fall through and set the lam on its own. The old
        // code `continue`d here and dropped both letters without a word.
      }
      const table = FORMS.get(cp);
      let g = null;
      if (table) {
        const idx = joinPrev && joinNext ? 3 : joinPrev ? 1 : joinNext ? 2 : 0;
        const pcp = table[idx] || table[0];
        if (pcp) g = glyphFor(pcp);
      }
      if (!g) g = glyphFor(cp);
      if (!g) continue; // unreachable for block text: the coverage check throws first
      glyphs[i] = { fi: g.fi, gid: g.gid, chars: [cp], adv: advOf(g.fi, g.gid) };
    }
    return { glyphs, skip };
  }

  // One laid-out line: glyphs in visual order, x offsets in points, and the line width.
  function layoutLine(text, size, bidi) {
    const { glyphs, skip } = shapeLogical(text);
    const levels = bidi.getEmbeddingLevels(text, 'auto');
    const lv = levels.levels || [];
    // W5: a European terminator next to a European number belongs to the number. The
    // vendored bidi build leaves a lone "%" at the paragraph level, so "5%" was drawn
    // with the sign on the wrong side of the digits. Set it to the number's level instead.
    for (let i = 0; i < text.length && lv.length; i++) {
      if (bidi.getBidiCharTypeName(text[i]) !== 'ET') continue;
      const prev = i - 1;
      const next = i + 1;
      if (prev >= 0 && bidi.getBidiCharTypeName(text[prev]) === 'EN') lv[i] = lv[prev];
      else if (next < text.length && bidi.getBidiCharTypeName(text[next]) === 'EN') lv[i] = lv[next];
    }
    const idx = [];
    for (let i = 0; i < glyphs.length; i++) idx.push(i);
    const flips = bidi.getReorderSegments(text, levels, 0, text.length - 1);
    for (const range of flips) {
      let i = range[0];
      let j = range[1];
      while (i < j) { const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp; i++; j--; }
    }
    const out = [];
    let x = 0;
    for (const i of idx) {
      if (skip.has(i)) continue;
      let g = glyphs[i];
      if (!g) continue;
      // Bidi mirroring (UAX #9 rule L4): a bracket inside a right-to-left run has to be
      // drawn as its mirror image, or "(Paracetamol)" in an Arabic sentence comes out as
      // ")Paracetamol(". Only brackets have a mirror; the width is the same glyph pair.
      if ((lv[i] & 1) === 1) {
        const mch = bidi.getMirroredCharacter(text[i]);
        if (mch) {
          const mg = glyphFor(mch.codePointAt(0));
          if (mg) g = { fi: mg.fi, gid: mg.gid, chars: [mch.codePointAt(0)], adv: advOf(mg.fi, mg.gid) };
        }
      }
      out.push({ fi: g.fi, gid: g.gid, chars: g.chars, x: x * size });
      x += g.adv;
    }
    const baseRtl = levels.paragraphs.length ? (levels.paragraphs[0].level % 2 === 1) : true;
    return { glyphs: out, width: x * size, baseRtl };
  }

  function measure(text, size) {
    const { glyphs, skip } = shapeLogical(text);
    let w = 0;
    for (let i = 0; i < glyphs.length; i++) if (!skip.has(i) && glyphs[i]) w += glyphs[i].adv;
    return w * size;
  }

  return { shapeLogical, layoutLine, measure, advOf };
}

const PDF_STYLES = {
  title: { size: 19, lh: 28, gap: 8, color: '0.13 0.10 0.08' },
  meta: { size: 8.5, lh: 13, gap: 14, color: '0.44 0.40 0.36' },
  h1: { size: 14, lh: 22, gap: 8, color: '0.65 0.21 0.15' },
  h2: { size: 11.5, lh: 19, gap: 6, color: '0.13 0.10 0.08' },
  p: { size: 10.5, lh: 17, gap: 6, color: '0.13 0.10 0.08' },
  li: { size: 10.5, lh: 17, gap: 4, color: '0.13 0.10 0.08' },
  small: { size: 9, lh: 14, gap: 4, color: '0.44 0.40 0.36' }
};

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const PAGE_MARGIN = 56;

function hex4(n) { return n.toString(16).toUpperCase().padStart(4, '0'); }

function utf16beHex(str) {
  let hex = 'FEFF';
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    if (c > 0xFFFF) {
      const v = c - 0x10000;
      hex += (0xD800 + (v >> 10)).toString(16).toUpperCase().padStart(4, '0');
      hex += (0xDC00 + (v & 0x3FF)).toString(16).toUpperCase().padStart(4, '0');
    } else {
      hex += c.toString(16).toUpperCase().padStart(4, '0');
    }
  }
  return hex;
}

function latin1Bytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xFF;
  return out;
}

async function deflate(bytes) {
  if (typeof CompressionStream !== 'function') return null;
  try {
    const cs = new CompressionStream('deflate');
    const stream = new Blob([bytes]).stream().pipeThrough(cs);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  } catch (e) { return null; }
}

function cleanForPdf(text) {
  return String(text || '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\u061C\uFEFF]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Every character the writer is about to set must be drawable by one of the embedded
// fonts. Anything else is a defect, not a detail: the export refuses to write a file with
// a character silently missing, and names what it could not draw.
function missingGlyphs(blocks, fonts) {
  const missing = new Map();
  for (const b of blocks) {
    const text = cleanForPdf(b.text);
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp === 0x20 || missing.has(cp)) continue;
      if (fonts.some((f) => canDraw(f.font, cp))) continue;
      missing.set(cp, { ch, text });
    }
  }
  return missing;
}

// Font metrics in the 1000-unit space a PDF font descriptor uses, read from the face
// itself (Noto Sans Arabic is 1000 upem, DejaVu Sans is 2048).
function metricsOf(font) {
  const upem = font.unitsPerEm || 1000;
  const s = (v) => Math.round((v || 0) * 1000 / upem);
  const bbox = font.bbox || { minX: -500, minY: -500, maxX: 1000, maxY: 1000 };
  return {
    bbox: [s(bbox.minX), s(bbox.minY), s(bbox.maxX), s(bbox.maxY)].join(' '),
    ascent: s(font.ascent),
    descent: s(font.descent),
    capHeight: s(font.capHeight || font.ascent * 0.7)
  };
}

// Builds a PDF whose text is real, selectable, shaped Arabic with an embedded font.
async function buildTextPdf(blocks, title, engine) {
  const { fonts, fontBytes, bidi } = engine;
  const missing = missingGlyphs(blocks, fonts);
  if (missing.size) throw new PdfGlyphError(missing, 'glyph');
  const shaper = makeShaper(fonts.map((f) => f.font));
  const widths = fonts.map(() => new Map());
  const unicode = fonts.map(() => new Map());
  const pages = [];
  let ops = [];
  let y = PAGE_H - PAGE_MARGIN;

  const newPage = () => { if (ops.length) pages.push(ops); ops = []; y = PAGE_H - PAGE_MARGIN; };

  const wrap = (text, size, maxW) => {
    const words = text.split(/(\s+)/).filter((s) => s.length);
    const lines = [];
    let cur = '';
    const spaceW = shaper.measure(' ', size);
    // One token can be wider than the column: a long drug name (N-acetyl-p-benzoquinoneimin)
    // or a URL. Now that Latin is actually drawn, such a token would run past the page edge,
    // so it is broken by character. Nothing else about the wrapping changes.
    const fit = (line) => {
      if (shaper.measure(line, size) <= maxW) return [line];
      const parts = [];
      let piece = '';
      for (const ch of line) {
        if (piece && shaper.measure(piece + ch, size) > maxW) { parts.push(piece); piece = ch; } else piece += ch;
      }
      if (piece) parts.push(piece);
      return parts.length ? parts : [line];
    };
    const push = (line) => { for (const p of fit(line)) lines.push(p); };
    for (const w of words) {
      if (/^\s+$/.test(w)) { cur += ' '; continue; }
      const test = cur ? cur + w : w;
      if (cur.trim() && shaper.measure(test, size) > maxW) {
        push(cur.trim());
        cur = w;
      } else {
        cur = test;
      }
    }
    if (cur.trim()) push(cur.trim());
    void spaceW;
    return lines.length ? lines : [''];
  };

  for (const b of blocks) {
    const st = PDF_STYLES[b.type] || PDF_STYLES.p;
    const indent = (b.indent || 0) * 12;
    const maxW = PAGE_W - PAGE_MARGIN * 2 - indent;
    const text = cleanForPdf(b.text);
    if (!text) continue;
    const lines = wrap(text, st.size, maxW * 0.99);
    const color = b.accent ? '0.20 0.32 0.30' : (b.muted ? PDF_STYLES.meta.color : st.color);
    if (y - st.lh < PAGE_MARGIN) newPage();
    for (const ln of lines) {
      if (y - st.lh < PAGE_MARGIN) newPage();
      const lay = shaper.layoutLine(ln, st.size, bidi);
      const x0 = lay.baseRtl ? (PAGE_W - PAGE_MARGIN - indent - lay.width) : (PAGE_MARGIN + indent);
      ops.push(`BT ${color} rg`);
      let face = -1;
      for (const g of lay.glyphs) {
        // One Tf per run of glyphs from the same face; each glyph carries its own absolute
        // position, so switching faces mid-line costs one operator and nothing else.
        if (g.fi !== face) { ops.push(`/F${g.fi + 1} ${st.size} Tf`); face = g.fi; }
        if (!widths[g.fi].has(g.gid)) widths[g.fi].set(g.gid, Math.round(shaper.advOf(g.fi, g.gid) * 1000));
        if (!unicode[g.fi].has(g.gid)) unicode[g.fi].set(g.gid, String.fromCodePoint(...g.chars));
        ops.push(`1 0 0 1 ${(x0 + g.x).toFixed(2)} ${(y - st.size * 0.82).toFixed(2)} Tm <${hex4(g.gid)}> Tj`);
      }
      ops.push('ET');
      y -= st.lh;
    }
    y -= st.gap;
  }
  if (ops.length) pages.push(ops);
  if (!pages.length) pages.push(['BT /F1 10 Tf ET']);

  const objs = [];
  const streams = new Map();
  const add = (body) => { objs.push(body); return objs.length; };
  const addStream = (dict, data) => { const id = add(null); streams.set(id, { dict, data }); return id; };

  const cmapOf = (map) => {
    const entries = [...map.entries()].sort((a, b) => a[0] - b[0])
      .map(([gid, s]) => `<${hex4(gid)}> <${utf16beHex(s).slice(4)}>`).join('\n');
    return '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
      + '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'
      + '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n'
      + '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n'
      + `${map.size} beginbfchar\n${entries}\nendbfchar\n`
      + 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
  };

  add(null); add(null);
  const faces = fonts.map((f, i) => {
    const cmap = cmapOf(unicode[i]);
    return {
      fontId: add(null),
      cidId: add(null),
      descId: add(null),
      fileId: add(null),
      cmapId: addStream(`/Length ${latin1Bytes(cmap).length}`, latin1Bytes(cmap))
    };
  });
  const pageIds = pages.map(() => add(null));
  const contentIds = pages.map(() => add(null));
  const infoId = add(null);

  for (let i = 0; i < fonts.length; i++) {
    const spec = fonts[i];
    const face = faces[i];
    const bytes = fontBytes[i];
    const zFont = await deflate(bytes);
    if (zFont) streams.set(face.fileId, { dict: `/Length ${zFont.length} /Length1 ${bytes.length} /Filter /FlateDecode`, data: zFont });
    else streams.set(face.fileId, { dict: `/Length ${bytes.length} /Length1 ${bytes.length}`, data: bytes });

    const gids = [...widths[i].keys()].sort((a, b) => a - b);
    const wArr = gids.map((g) => `${g} [${widths[i].get(g)}]`).join(' ');
    const m = metricsOf(spec.font);
    objs[face.fontId - 1] = `<< /Type /Font /Subtype /Type0 /BaseFont /${spec.base} /Encoding /Identity-H /DescendantFonts [${face.cidId} 0 R] /ToUnicode ${face.cmapId} 0 R >>`;
    objs[face.cidId - 1] = `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${spec.base} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${face.descId} 0 R /W [${wArr}] /CIDToGIDMap /Identity /DW 1000 >>`;
    objs[face.descId - 1] = `<< /Type /FontDescriptor /FontName /${spec.base} /Flags 4 `
      + `/FontBBox [${m.bbox}] /ItalicAngle 0 /Ascent ${m.ascent} /Descent ${m.descent} /CapHeight ${m.capHeight} /StemV 80 `
      + `/FontFile2 ${face.fileId} 0 R >>`;
  }

  const fontResources = fonts.map((f, i) => `/F${i + 1} ${faces[i].fontId} 0 R`).join(' ');

  pages.forEach((opsArr, i) => {
    const body = opsArr.join('\n');
    contentIds[i] = addStream(`/Length ${latin1Bytes(body).length}`, latin1Bytes(body));
    objs[pageIds[i] - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] `
      + `/Resources << /Font << ${fontResources} >> /ProcSet [/PDF /Text] >> /Contents ${contentIds[i]} 0 R >>`;
  });
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => id + ' 0 R').join(' ')}] /Count ${pages.length} >>`;
  objs[infoId - 1] = `<< /Title <${utf16beHex(title)}> /Producer (Mudarasa) /Lang (ar) >>`;

  const parts = [];
  let len = 0;
  const push = (bytes) => { parts.push(bytes); len += bytes.length; };
  push(latin1Bytes('%PDF-1.7\n%\u00E2\u00E3\u00CF\u00D3\n'));
  const offsets = [];
  for (let i = 0; i < objs.length; i++) {
    offsets[i] = len;
    const st = streams.get(i + 1);
    const head = st ? `<< ${st.dict} >>` : (objs[i] || '<< >>');
    push(latin1Bytes(`${i + 1} 0 obj\n${head}\n`));
    if (st) {
      push(latin1Bytes('stream\n'));
      push(st.data);
      push(latin1Bytes('\nendstream\n'));
    }
    push(latin1Bytes('endobj\n'));
  }
  const xref = len;
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 0; i < objs.length; i++) tail += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  push(latin1Bytes(tail));
  return new Blob(parts, { type: 'application/pdf' });
}

export async function makeTextPdf(state, keys) {
  const engine = await loadPdfEngine();
  return buildTextPdf(pdfBlocks(state, keys), state.lecture.title, engine);
}

// ---------- PDF: print-style pages (one image per page, no selectable text) ----------
const CANVAS_W = 1240;
const CANVAS_H = 1754;
const CANVAS_MARGIN = 96;

function wrapCanvasText(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

async function renderPdfPages(state, keys) {
  if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) { /* ignore */ } }
  const blocks = pdfBlocks(state, keys);
  const canvases = [];
  let canvas = document.createElement('canvas');
  canvas.width = CANVAS_W; canvas.height = CANVAS_H;
  let ctx = canvas.getContext('2d');
  let y = CANVAS_MARGIN;

  const fill = (color) => { ctx.fillStyle = color; };
  const setFont = (weight, size, family) => { ctx.font = `${weight} ${size}px ${family}`; };
  const newPage = () => {
    canvases.push(canvas);
    canvas = document.createElement('canvas');
    canvas.width = CANVAS_W; canvas.height = CANVAS_H;
    ctx = canvas.getContext('2d');
    fill('#FFFFFF');
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    y = CANVAS_MARGIN;
  };

  fill('#FFFFFF');
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  const family = '"IBM Plex Sans Arabic", "Noto Sans Arabic", sans-serif';
  const display = 'Amiri, "Noto Naskh Arabic", serif';

  for (const b of blocks) {
    let size = 26;
    let weight = '400';
    let lineH = 44;
    let color = '#27211B';
    let indent = 0;
    let familyUse = family;
    if (b.type === 'title') { size = 54; weight = '700'; lineH = 76; familyUse = display; }
    else if (b.type === 'meta') { size = 20; lineH = 32; color = '#70665C'; }
    else if (b.type === 'h1') { size = 36; weight = '700'; lineH = 56; color = '#A53627'; familyUse = display; }
    else if (b.type === 'h2') { size = 28; weight = '600'; lineH = 46; }
    else if (b.type === 'li') { size = 25; lineH = 42; indent = 26 * (b.indent || 0); }
    else if (b.type === 'small') { size = 21; lineH = 36; color = '#70665C'; indent = 26 * (b.indent || 0); }
    if (b.accent) color = '#32524C';
    if (b.muted) color = '#70665C';

    const text = String(b.text || '');
    if (!text.trim()) continue;
    const rtl = b.dir ? b.dir === 'rtl' : ((text.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length >= (text.match(/[A-Za-z]/g) || []).length);
    ctx.direction = rtl ? 'rtl' : 'ltr';
    ctx.textAlign = rtl ? 'right' : 'left';
    const x = rtl ? CANVAS_W - CANVAS_MARGIN - indent : CANVAS_MARGIN + indent;
    const maxW = CANVAS_W - CANVAS_MARGIN * 2 - indent;
    setFont(weight, size, familyUse);
    fill(color);
    const lines = wrapCanvasText(ctx, text, maxW);
    for (const line of lines) {
      if (y + lineH > CANVAS_H - CANVAS_MARGIN) newPage(), setFont(weight, size, familyUse), fill(color);
      ctx.fillText(line, x, y + size);
      y += lineH;
    }
    y += b.type === 'title' ? 14 : (b.type === 'h1' ? 18 : 8);
  }
  canvases.push(canvas);
  return canvases;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function buildImagePdf(images, title) {
  const enc = new TextEncoder();
  const parts = [];
  let length = 0;
  const push = (bytes) => { parts.push(bytes); length += bytes.length; };
  const pushStr = (s) => push(enc.encode(s));

  const pageCount = images.length;
  const firstPageObj = 3;
  const pageObjIds = images.map((_, i) => firstPageObj + i * 3);

  pushStr('%PDF-1.4\n%\u00E2\u00E3\u00CF\u00D3\n');

  const offsets = [];
  const obj = (id, bodyParts) => {
    offsets[id] = length;
    pushStr(`${id} 0 obj\n`);
    for (const p of bodyParts) {
      if (typeof p === 'string') pushStr(p); else push(p);
    }
    pushStr('\nendobj\n');
  };

  obj(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  obj(2, [`<< /Type /Pages /Kids [${pageObjIds.map((id) => id + ' 0 R').join(' ')}] /Count ${pageCount} >>`]);

  images.forEach((img, i) => {
    const pageId = pageObjIds[i];
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    const content = 'q 595.28 0 0 841.89 0 0 cm /Im0 Do Q';
    obj(pageId, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im0 ${imageId} 0 R >> /ProcSet [/PDF /ImageC] >> /Contents ${contentId} 0 R >>`]);
    obj(contentId, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    obj(imageId, [`<< /Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`, img.bytes, '\nendstream']);
  });

  const infoId = firstPageObj + pageCount * 3;
  obj(infoId, [`<< /Title <${utf16beHex(title)}> /Producer (A17) /CreationDate (D:${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}+00'00') >>`]);

  const xrefStart = length;
  const total = infoId + 1;
  let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) {
    const off = offsets[i] || 0;
    xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pushStr(xref);
  pushStr(`trailer\n<< /Size ${total} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  return new Blob(parts, { type: 'application/pdf' });
}

export async function makePrintPdf(state, keys) {
  const canvases = await renderPdfPages(state, keys);
  const images = canvases.map((c) => {
    const dataUrl = c.toDataURL('image/jpeg', 0.88);
    return { bytes: b64ToBytes(dataUrl.split(',')[1]), w: c.width, h: c.height };
  });
  return buildImagePdf(images, state.lecture.title);
}

// ---------- entry points ----------
// Keys that will actually put something in the file. Counts and names come from here,
// never from the requested list, so a message can never claim more than was written.
//
// "Actually put something" is the whole job: a payload that exists but carries no text
// (an empty string, a whitespace-only string, a table with only its header row, a mindmap
// node with no label) writes a heading with nothing under it, and counting it makes the
// message claim an output the reader cannot find.
const hasText = (v) => typeof v === 'string' && v.trim().length > 0;

function labelledNodes(node) {
  if (!node || typeof node !== 'object') return 0;
  let n = hasText(node.label) || hasText(node.title) ? 1 : 0;
  for (const c of node.children || []) n += labelledNodes(c);
  return n;
}

function itemText(it) {
  if (it == null) return false;
  if (typeof it === 'string') return hasText(it);
  if (Array.isArray(it)) return it.some(hasText);
  if (typeof it === 'object') {
    return Object.keys(it).some((k) => {
      const x = it[k];
      if (typeof x === 'string') return hasText(x);
      if (Array.isArray(x)) return x.some(itemText);
      return false;
    });
  }
  return false;
}

// The values writer prints the first row as the section heading, so a table that has no row
// beyond it writes a heading with no data under it. That is true of the table shape the
// extractor produces (an array of rows, header first); a payload of objects has no header
// row at all, so every row counts.
function valueRows(v) {
  const rows = normalizeValues(v);
  const matrix = Array.isArray(v) && v.every((r) => Array.isArray(r));
  const body = matrix ? rows.slice(1) : rows;
  return body.filter((r) => (r || []).some(hasText)).length;
}

export function writtenKeys(state, keys) {
  const out = [];
  for (const key of ORDER) {
    if (!keys.includes(key)) continue;
    const v = state.outputs[key];
    if (!v || v.error) continue;
    let n = 0;
    if (key === 'summary') {
      const points = (v.bullets || []).reduce((sum, b) => sum + (b.points || []).filter(hasText).length, 0);
      n = points + (hasText(v.ar) ? 1 : 0) + (hasText(v.en) ? 1 : 0);
    } else if (key === 'mindmap') {
      n = labelledNodes(v);
    } else if (key === 'glossary') {
      n = normalizeGlossary(v).filter((g) => hasText(g.term) || hasText(g.definition)).length;
    } else if (key === 'values') {
      n = valueRows(v);
    } else if (Array.isArray(v)) {
      n = v.filter(itemText).length;
    } else if (v && typeof v === 'object') {
      n = itemText(v) ? 1 : 0;
    }
    if (n > 0) out.push(key);
  }
  return out;
}

export async function exportOne(state, keys, format) {
  const base = safeName(state.lecture.title);
  const used = writtenKeys(state, keys);
  if (!used.length) throw new Error('empty');
  const names = used.map((k) => outputTitle(state.lang, k, state));
  const single = used.length === 1 ? used[0] : 'all';
  const suffix = single === 'all' ? '' : ' — ' + outputTitle(state.lang, single, state);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(8, 14);
  const kindSlug = single === 'all' ? 'all' : single;
  if (format === 'md') {
    const body = toMarkdown(state, used);
    if (!body || !body.trim()) throw new Error('empty');
    const blob = new Blob([body], { type: 'text/markdown;charset=utf-8' });
    const name = fileName(base, kindSlug, 'md', stamp);
    downloadBlob(name, blob);
    return { name, kind: 'md', text: true, count: used.length, names };
  }
  if (format === 'docx') {
    const blob = await makeDocx(state, used);
    const name = fileName(base, kindSlug, 'docx', stamp);
    downloadBlob(name, blob);
    return { name, kind: 'docx', text: true, count: used.length, names };
  }
  if (format === 'pdf') {
    try {
      const blob = await makeTextPdf(state, used);
      const name = fileName(base, kindSlug, 'pdf', stamp);
      downloadBlob(name, blob);
      return { name, kind: 'pdf-text', text: true, count: used.length, names };
    } catch (e) {
      // A character no embedded font can draw is a real defect: log it by name so it can
      // never pass as a clean export, then still hand the student a complete document
      // (the print pages draw it with the device fonts) and say it came out as images.
      if (e && e.name === 'PdfGlyphError') console.error('[a17] PDF text export refused:', e.message);
      // Offline on a first visit, or the font/shaping assets could not load: fall back
      // to the print-style pages rather than failing the export.
      const blob = await makePrintPdf(state, used);
      const name = fileName(base, kindSlug, 'pdf', stamp);
      downloadBlob(name, blob);
      return { name, kind: 'pdf-image', text: false, reason: (e && e.message) || 'asset', count: used.length, names };
    }
  }
  throw new Error('unknown format');
}

export function exportableKeys(state, keys) {
  return ORDER.filter((k) => {
    const v = state.outputs[k];
    if (!keys.includes(k) || !v || v.error) return false;
    if (outputCount(k, state.outputs) > 0) return true;
    return (Array.isArray(v) && v.length > 0) || (v.items && v.items.length > 0) || (v.rows && v.rows.length > 0);
  });
}

export async function exportAllZip(state, keys) {
  const JSZip = window.JSZip;
  const zip = new JSZip();
  const base = safeName(state.lecture.title);
  const used = writtenKeys(state, keys);
  if (!used.length) throw new Error('empty');
  const names = used.map((k) => outputTitle(state.lang, k, state));
  const mdLabel = BUNDLE_MD_LABEL[state.lang] || BUNDLE_MD_LABEL.ar;
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(8, 14);
  let files = 0;
  // Entry names inside the archive keep the app's own labels (that is what the user reads
  // when they open it); only the downloaded archive name is ASCII-safe.
  const taken = new Set();
  for (const key of used) {
    const label = outputTitle(state.lang, key, state);
    const blob = await makeDocx(state, [key], `${state.lecture.title} — ${label}`);
    let entry = `${base} — ${label}.docx`;
    let n = 2;
    while (taken.has(entry)) entry = `${base} — ${label} (${n++}).docx`;
    taken.add(entry);
    zip.file(entry, blob);
    files++;
  }
  zip.file(`${base} — ${mdLabel}.md`, toMarkdown(state, used));
  files++;
  const out = await zip.generateAsync({ type: 'blob' });
  const name = fileName(base, 'bundle', 'zip', stamp);
  downloadBlob(name, out);
  // The message reports what was written: the five documents plus the combined Markdown
  // file, so the count and the list have the same length. The archive's own name is
  // returned separately in `name`.
  return { name, count: files, names: [...names, mdLabel], keys: used.length };
}
