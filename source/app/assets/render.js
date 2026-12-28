// Results rendering: tabs, counters, panels.
import { esc, countOf, fmtNum, shorten, toArabicDigits, toArabicDigitsWords } from './text.js';
import { t } from './i18n.js';
import { MindmapView, outlineHtml, outlineText } from './mindmap.js';

export const LETTERS = { ar: ['أ', 'ب', 'ج', 'د'], en: ['A', 'B', 'C', 'D'] };

// In keyless mode the "multiple choice" output is a cloze deck: the stem has a
// blank and the options are the words that fill it. Say so.
const LOCAL_TITLES = {
  ar: { mcq: 'بطاقات ملء الفراغ' },
  en: { mcq: 'Fill-in-the-blank cards' }
};

export function outputTitle(lang, key, state) {
  const local = state && state.meta && state.meta.mode === 'local';
  if (local && LOCAL_TITLES[lang] && LOCAL_TITLES[lang][key]) return LOCAL_TITLES[lang][key];
  return t(lang, 'panel.' + key);
}

// Styles go through the CSSOM, never into a style attribute: the page can then
// run without allowing inline style attributes.
function styled(el, props) {
  for (const k of Object.keys(props)) el.style[k] = props[k];
  return el;
}

function h(tag, attrs, html) {
  const el = document.createElement(tag);
  if (attrs) for (const k of Object.keys(attrs)) {
    if (k === 'class') el.className = attrs[k];
    else if (k === 'text') el.textContent = attrs[k];
    else if (k === 'style') {
      if (typeof attrs[k] === 'string') {
        for (const decl of attrs[k].split(';')) {
          const i = decl.indexOf(':');
          if (i < 0) continue;
          const prop = decl.slice(0, i).trim();
          const val = decl.slice(i + 1).trim();
          if (prop) el.style.setProperty(prop, val);
        }
      } else {
        styled(el, attrs[k]);
      }
    } else if (k.startsWith('on')) el.addEventListener(k.slice(2), attrs[k]);
    else el.setAttribute(k, attrs[k]);
  }
  if (html !== undefined) el.innerHTML = html;
  return el;
}

export function outputCount(key, outputs) {
  if (!outputs) return 0;
  const v = outputs[key];
  if (!v || v.error) return 0;
  if (key === 'bilingual') return v.length;
  if (key === 'mindmap') return v.count || countNodes(v);
  if (key === 'mcq') return v.length;
  if (key === 'summary') return (v.bullets || []).reduce((n, b) => n + (b.points || []).length, 0);
  if (key === 'essay') return v.length;
  if (key === 'glossary' || key === 'values') return v.length;
  return 0;
}

function countNodes(node) {
  if (!node) return 0;
  let n = 1;
  for (const c of node.children || []) n += countNodes(c);
  return n;
}

export function panelText(key, outputs, lang) {
  const v = outputs[key];
  if (!v || v.error) return '';
  const out = [];
  if (key === 'bilingual') {
    v.forEach((p, i) => {
      out.push(`${i + 1}. ${p.ar}`);
      if (p.en) out.push(`   ${p.en}`);
    });
  } else if (key === 'mindmap') {
    out.push(outlineText(v, lang));
  } else if (key === 'mcq') {
    v.forEach((q, i) => {
      out.push(`${i + 1}. ${q.stem}`);
      q.options.forEach((o, j) => out.push(`   ${LETTERS[lang][j] || j + 1}) ${o}`));
      out.push(`   ${t(lang, 'panel.answer')}: ${LETTERS[lang][q.answerIndex] || q.answerIndex + 1}) ${q.options[q.answerIndex]}`);
      if (q.explanation) out.push(`   ${t(lang, 'panel.why')}: ${q.explanation}`);
      out.push('');
    });
  } else if (key === 'summary') {
    if (v.ar) out.push(v.ar);
    for (const b of v.bullets || []) {
      if (b.heading) out.push(`\n${b.heading}:`);
      for (const p of b.points || []) out.push(`- ${p}`);
    }
    if (v.en) out.push(`\n${v.en}`);
  } else if (key === 'glossary') {
    v.forEach((g) => {
      out.push(`${g.term} — ${g.definition}`);
      if (g.heading) out.push(`   ${t(lang, 'panel.sectionRef')}: ${g.heading}`);
    });
  } else if (key === 'values') {
    v.forEach((r) => {
      const unit = r.unit ? ' ' + r.unit + (r.inferred ? ' (' + t(lang, 'panel.inferredShort') + ')' : '') : '';
      out.push(`${r.value}${unit} — ${r.context}`);
      if (r.heading) out.push(`   ${t(lang, 'panel.sectionRef')}: ${r.heading}`);
    });
  } else if (key === 'essay') {
    v.forEach((q, i) => {
      out.push(`${i + 1}. ${q.question}`);
      if (q.modelAnswer) out.push(`   ${t(lang, 'panel.modelAnswer')}: ${q.modelAnswer}`);
      if (q.keyPoints && q.keyPoints.length) out.push(`   ${t(lang, 'panel.keyPoints')}: ${q.keyPoints.join(' · ')}`);
      out.push('');
    });
  }
  return out.join('\n');
}

function panelHeader(lang, title, tools) {
  const head = h('div', { class: 'panel-head' });
  const left = h('div');
  left.appendChild(h('h3', { class: 'panel-title', text: title }));
  head.appendChild(left);
  if (tools) {
    const wrap = h('div', { class: 'panel-tools' });
    tools.forEach((x) => wrap.appendChild(x));
    head.appendChild(wrap);
  }
  return head;
}

function genNote(lang, state) {
  const p = h('p', { class: 'hint' });
  if (state.meta.mode === 'provider') {
    p.textContent = t(lang, 'panel.genAi', { provider: state.providerLabel || state.meta.provider });
  } else {
    p.textContent = t(lang, 'panel.genBy');
  }
  return p;
}

function emptyNote(lang) {
  return h('p', { class: 'empty-note', text: t(lang, 'panel.empty') });
}

function iconBtn(lang, iconId, label, onClick, cls) {
  const b = h('button', { class: 'ghost-btn' + (cls ? ' ' + cls : '') });
  b.innerHTML = `<svg class="ico" aria-hidden="true"><use href="#${iconId}"/></svg><span>${esc(label)}</span>`;
  b.addEventListener('click', onClick);
  return b;
}

function buildBilingual(lang, state) {
  const panel = h('div', { class: 'panel' });
  const pairs = state.outputs.bilingual || [];
  const copyBtn = iconBtn(lang, 'i-copy', t(lang, 'export.copy'), async () => {
    await navigator.clipboard.writeText(panelText('bilingual', state.outputs, lang));
    state.toast(t(lang, 'toast.copied'));
  });
  panel.appendChild(panelHeader(lang, t(lang, 'panel.bilingual'), [copyBtn]));
  panel.appendChild(genNote(lang, state));
  if (!pairs.length) { panel.appendChild(emptyNote(lang)); return panel; }
  pairs.forEach((p, i) => {
    const block = h('div', { class: 'bi-block' });
    block.appendChild(h('p', { class: 'bi-label', text: `${fmtNum(i + 1, lang)}` }));
    block.appendChild(h('p', { class: 'bi-ar', text: p.ar }));
    block.appendChild(h('p', { class: 'bi-en', text: p.en || '—' }));
    panel.appendChild(block);
  });
  return panel;
}

function buildMindmap(lang, state) {
  const panel = h('div', { class: 'panel' });
  const tree = state.outputs.mindmap;
  const seg = h('div', { class: 'seg' });
  const btnMap = h('button', { text: t(lang, 'panel.map'), 'aria-pressed': 'true' });
  const btnOut = h('button', { text: t(lang, 'panel.outline'), 'aria-pressed': 'false' });
  seg.appendChild(btnMap); seg.appendChild(btnOut);

  const viewTree = { label: tree.title || state.lecture.title || '', children: tree.children || [] };
  const copyBtn = iconBtn(lang, 'i-copy', t(lang, 'panel.copyMap'), async () => {
    await navigator.clipboard.writeText(outlineText(viewTree, lang));
    state.toast(t(lang, 'toast.copied'));
  });
  panel.appendChild(panelHeader(lang, t(lang, 'panel.mindmap'), [seg, copyBtn]));
  panel.appendChild(genNote(lang, state));
  if (!tree || !(tree.children || []).length) { panel.appendChild(emptyNote(lang)); return panel; }

  const tools = h('div', { class: 'map-tools' });
  const mk = (id, label, fn) => {
    const b = h('button', { class: 'map-zoom-btn', title: label });
    b.setAttribute('aria-label', label);
    b.innerHTML = `<svg class="ico" aria-hidden="true"><use href="#${id}"/></svg>`;
    b.addEventListener('click', fn);
    return b;
  };
  const zoomGroup = h('div', { class: 'zoom-group' });
  zoomGroup.appendChild(mk('i-plus', t(lang, 'panel.zoomIn'), () => view && view.zoomBy(1.15)));
  zoomGroup.appendChild(mk('i-minus', t(lang, 'panel.zoomOut'), () => view && view.zoomBy(0.87)));
  zoomGroup.appendChild(mk('i-reset', t(lang, 'panel.zoomReset'), () => view && view.fit()));
  const collapse = h('button', { class: 'quiet-btn map-all-btn', text: t(lang, 'panel.collapseAll') });
  const expand = h('button', { class: 'quiet-btn map-all-btn', text: t(lang, 'panel.expandAll') });
  tools.appendChild(zoomGroup);
  tools.appendChild(h('span', { class: 'spacer' }));
  tools.appendChild(collapse); tools.appendChild(expand);

  const mapWrap = h('div', { class: 'map-wrap' });
  const mapEl = styled(h('div'), { position: 'absolute', inset: '0' });
  mapWrap.appendChild(mapEl);
  const hint = styled(h('p', { class: 'map-hint', text: t(lang, 'panel.mapHint') }), { marginTop: '8px' });
  const outlineWrap = h('div', { class: 'map-outline' });
  outlineWrap.innerHTML = outlineHtml(viewTree);
  outlineWrap.hidden = true;

  let view = null;
  const mountMap = () => {
    mapEl.innerHTML = '';
    view = new MindmapView(mapEl, viewTree, { dir: state.lang === 'ar' ? 'rtl' : 'ltr' });
    requestAnimationFrame(() => view && view.fit());
    setTimeout(() => { if (view) view.fit(); }, 220);
    collapse.onclick = () => { view.collapseAll(); };
    expand.onclick = () => { view.expandAll(); };
  };

  btnMap.addEventListener('click', () => {
    btnMap.setAttribute('aria-pressed', 'true');
    btnOut.setAttribute('aria-pressed', 'false');
    mapWrap.hidden = false; hint.hidden = false; outlineWrap.hidden = true;
    if (!view) mountMap(); else requestAnimationFrame(() => view.fit());
  });
  btnOut.addEventListener('click', () => {
    btnMap.setAttribute('aria-pressed', 'false');
    btnOut.setAttribute('aria-pressed', 'true');
    mapWrap.hidden = true; hint.hidden = true; outlineWrap.hidden = false;
  });

  panel.appendChild(tools);
  panel.appendChild(mapWrap);
  panel.appendChild(hint);
  panel.appendChild(outlineWrap);
  state._mountMap = mountMap;
  return panel;
}

function buildMcq(lang, state) {
  const panel = h('div', { class: 'panel' });
  const items = state.outputs.mcq || [];
  const seg = h('div', { class: 'seg' });
  const btnList = h('button', { text: t(lang, 'panel.list'), 'aria-pressed': 'true' });
  const btnCards = h('button', { text: t(lang, 'panel.cards'), 'aria-pressed': 'false' });
  seg.appendChild(btnList); seg.appendChild(btnCards);

  const revealBtn = h('button', { class: 'ghost-btn', text: t(lang, 'panel.revealAll') });
  const copyBtn = iconBtn(lang, 'i-copy', t(lang, 'export.copy'), async () => {
    await navigator.clipboard.writeText(panelText('mcq', state.outputs, lang));
    state.toast(t(lang, 'toast.copied'));
  });
  panel.appendChild(panelHeader(lang, outputTitle(lang, 'mcq', state), [seg, revealBtn, copyBtn]));
  panel.appendChild(genNote(lang, state));
  if (!items.length) { panel.appendChild(emptyNote(lang)); return panel; }

  const list = h('div');
  const cards = h('div');
  cards.hidden = true;
  let revealed = false;

  items.forEach((q, i) => {
    const card = h('div', { class: 'q-card' });
    const stem = h('p', { class: 'q-stem' });
    stem.innerHTML = `<span class="num">${fmtNum(i + 1, lang)}.</span>${esc(q.stem)}`;
    card.appendChild(stem);
    const ol = h('ul', { class: 'q-opts' });
    q.options.forEach((opt, j) => {
      const li = h('li');
      li.innerHTML = `<span class="letter">${LETTERS[lang][j] || j + 1}</span><span>${esc(opt)}</span>`;
      li.dataset.correct = j === q.answerIndex ? '1' : '0';
      ol.appendChild(li);
    });
    card.appendChild(ol);
    const why = h('p', { class: 'q-why' });
    why.innerHTML = `<b>${esc(t(lang, 'panel.why'))}:</b> ${esc(q.explanation || '—')}`;
    why.hidden = true;
    const foot = h('div', { class: 'q-foot' });
    const rb = h('button', { class: 'quiet-btn', text: t(lang, 'panel.reveal') });
    rb.addEventListener('click', () => {
      const on = why.hidden;
      why.hidden = !on;
      card.querySelectorAll('.q-opts li').forEach((li) => li.classList.toggle('is-answer', on && li.dataset.correct === '1'));
      rb.textContent = on ? t(lang, 'panel.hide') : t(lang, 'panel.reveal');
    });
    foot.appendChild(rb);
    card.appendChild(foot);
    card.appendChild(why);
    list.appendChild(card);
  });

  // Flashcards are built the first time the reader asks for them, and carry
  // their own class: a review card is not a question, and it has no options.
  let cardIndex = 0;
  let flash = null;
  const renderCard = () => {
    if (!flash) return;
    const q = items[cardIndex];
    flash.innerHTML = '';
    flash.appendChild(h('p', { class: 'bi-label', text: t(lang, 'panel.cardN', { i: fmtNum(cardIndex + 1, lang), n: fmtNum(items.length, lang) }) }));
    flash.appendChild(h('p', { class: 'q-stem', text: q.stem }));
    const ans = h('div');
    ans.hidden = true;
    const ansLine = h('p', { class: 'flash-answer' });
    ansLine.innerHTML = `<b>${esc(t(lang, 'panel.answer'))}:</b> ${esc(q.options[q.answerIndex])}`;
    ans.appendChild(ansLine);
    if (q.explanation) {
      const why = h('p', { class: 'q-why' });
      why.innerHTML = `<b>${esc(t(lang, 'panel.why'))}:</b> ${esc(q.explanation)}`;
      ans.appendChild(why);
    }
    const flip = h('button', { class: 'ghost-btn', text: t(lang, 'panel.flip') });
    flip.addEventListener('click', () => { ans.hidden = !ans.hidden; flip.textContent = ans.hidden ? t(lang, 'panel.flip') : t(lang, 'panel.hide'); });
    flash.appendChild(flip);
    flash.appendChild(ans);
    const nav = h('div', { class: 'q-foot' });
    const prev = h('button', { class: 'ghost-btn', text: '›' });
    const next = h('button', { class: 'ghost-btn', text: '‹' });
    prev.addEventListener('click', () => { cardIndex = (cardIndex - 1 + items.length) % items.length; renderCard(); });
    next.addEventListener('click', () => { cardIndex = (cardIndex + 1) % items.length; renderCard(); });
    nav.appendChild(prev); nav.appendChild(next);
    flash.appendChild(nav);
  };
  const buildFlash = () => {
    flash = h('div', { class: 'q-card flash-card' });
    flash.dataset.flash = '1';
    cards.appendChild(flash);
    renderCard();
  };

  btnList.addEventListener('click', () => {
    btnList.setAttribute('aria-pressed', 'true'); btnCards.setAttribute('aria-pressed', 'false');
    list.hidden = false; cards.hidden = true;
  });
  btnCards.addEventListener('click', () => {
    btnList.setAttribute('aria-pressed', 'false'); btnCards.setAttribute('aria-pressed', 'true');
    list.hidden = true; cards.hidden = false;
    if (!flash) buildFlash();
  });
  revealBtn.addEventListener('click', () => {
    revealed = !revealed;
    revealBtn.textContent = revealed ? t(lang, 'panel.hideAll') : t(lang, 'panel.revealAll');
    list.querySelectorAll('.q-card').forEach((card) => {
      const why = card.querySelector('.q-why');
      const rb = card.querySelector('.q-foot .quiet-btn');
      why.hidden = !revealed;
      card.querySelectorAll('.q-opts li').forEach((li) => li.classList.toggle('is-answer', revealed && li.dataset.correct === '1'));
      if (rb) rb.textContent = revealed ? t(lang, 'panel.hide') : t(lang, 'panel.reveal');
    });
  });

  panel.appendChild(list);
  panel.appendChild(cards);
  return panel;
}

function buildGlossary(lang, state) {
  const panel = h('div', { class: 'panel' });
  const rows = state.outputs.glossary || [];
  const copyBtn = iconBtn(lang, 'i-copy', t(lang, 'export.copy'), async () => {
    await navigator.clipboard.writeText(panelText('glossary', state.outputs, lang));
    state.toast(t(lang, 'toast.copied'));
  });
  panel.appendChild(panelHeader(lang, t(lang, 'panel.glossary'), [copyBtn]));
  panel.appendChild(genNote(lang, state));
  if (!rows.length) { panel.appendChild(emptyNote(lang)); return panel; }
  rows.forEach((g) => {
    const card = h('div', { class: 'q-card' });
    if (g.heading && g.heading.trim() !== g.term.trim()) card.appendChild(h('p', { class: 'bi-label', text: g.heading }));
    const term = h('p', { class: 'q-stem' });
    term.innerHTML = `<b>${esc(g.term)}</b>`;
    card.appendChild(term);
    card.appendChild(h('p', { text: g.definition }));
    panel.appendChild(card);
  });
  return panel;
}

function buildValues(lang, state) {
  const panel = h('div', { class: 'panel' });
  const rows = state.outputs.values || [];
  const copyBtn = iconBtn(lang, 'i-copy', t(lang, 'export.copy'), async () => {
    await navigator.clipboard.writeText(panelText('values', state.outputs, lang));
    state.toast(t(lang, 'toast.copied'));
  });
  panel.appendChild(panelHeader(lang, t(lang, 'panel.values'), [copyBtn]));
  panel.appendChild(genNote(lang, state));
  if (!rows.length) { panel.appendChild(emptyNote(lang)); return panel; }
  const cell = { padding: '8px 6px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' };
  const head = { padding: '8px 6px', borderBottom: '1px solid var(--line-strong)', fontSize: '.74rem', color: 'var(--muted)', textAlign: 'start' };
  const table = styled(h('table'), { width: '100%', borderCollapse: 'collapse', fontSize: '.86rem' });
  const thead = h('thead');
  const hr = h('tr');
  [t(lang, 'panel.value'), t(lang, 'panel.unit'), t(lang, 'panel.context'), t(lang, 'panel.sectionRef')]
    .forEach((label) => hr.appendChild(styled(h('th', { text: label }), head)));
  thead.appendChild(hr);
  table.appendChild(thead);
  const tbody = h('tbody');
  rows.forEach((r) => {
    const tr = h('tr');
    // one numeral system per row: the value, the context and the section all
    // follow the app's display language
    const show = (x) => (lang === 'ar' ? toArabicDigitsWords(x) : String(x));
    tr.appendChild(styled(h('td', { text: show(r.value) }), cell));
    const unitText = r.unit ? (r.inferred ? r.unit + ' *' : r.unit) : '—';
    tr.appendChild(styled(h('td', { text: unitText }), cell));
    tr.appendChild(styled(h('td', { text: show(r.context) }), cell));
    tr.appendChild(styled(h('td', { text: r.heading ? show(r.heading) : '—' }), cell));
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  const card = h('div', { class: 'q-card' });
  card.appendChild(table);
  panel.appendChild(card);
  if (rows.some((r2) => r2.inferred)) {
    panel.appendChild(h('p', { class: 'hint', text: t(lang, 'panel.inferredNote') }));
  }
  return panel;
}

function buildSummary(lang, state) {
  const panel = h('div', { class: 'panel' });
  const s = state.outputs.summary || {};
  const copyBtn = iconBtn(lang, 'i-copy', t(lang, 'export.copy'), async () => {
    await navigator.clipboard.writeText(panelText('summary', state.outputs, lang));
    state.toast(t(lang, 'toast.copied'));
  });
  panel.appendChild(panelHeader(lang, t(lang, 'panel.summary'), [copyBtn]));
  panel.appendChild(genNote(lang, state));
  if (!s.ar && !(s.bullets || []).length) { panel.appendChild(emptyNote(lang)); return panel; }
  if (s.ar) {
    const body = h('div', { class: 'sum-body' });
    body.appendChild(h('p', { text: s.ar }));
    panel.appendChild(body);
  }
  for (const b of s.bullets || []) {
    if (!b.points || !b.points.length) continue;
    const sec = h('div', { class: 'sum-sec' });
    if (b.heading) sec.appendChild(h('h3', { text: b.heading }));
    const ul = h('ul');
    b.points.forEach((p) => ul.appendChild(h('li', { text: p })));
    sec.appendChild(ul);
    panel.appendChild(sec);
  }
  if (s.en) {
    const en = h('div', { class: 'sum-body sum-en' });
    en.appendChild(h('p', { text: s.en }));
    panel.appendChild(en);
  }
  return panel;
}

function buildEssay(lang, state) {
  const panel = h('div', { class: 'panel' });
  const items = state.outputs.essay || [];
  const copyBtn = iconBtn(lang, 'i-copy', t(lang, 'export.copy'), async () => {
    await navigator.clipboard.writeText(panelText('essay', state.outputs, lang));
    state.toast(t(lang, 'toast.copied'));
  });
  panel.appendChild(panelHeader(lang, t(lang, 'panel.essay'), [copyBtn]));
  panel.appendChild(genNote(lang, state));
  if (!items.length) { panel.appendChild(emptyNote(lang)); return panel; }
  items.forEach((q, i) => {
    const card = h('div', { class: 'e-card' });
    const stem = h('p', { class: 'e-q' });
    stem.innerHTML = `<span class="num">${fmtNum(i + 1, lang)}.</span>${esc(q.question)}`;
    card.appendChild(stem);
    const ans = h('div', { class: 'e-answer' });
    ans.hidden = true;
    ans.appendChild(h('p', { class: 'bi-label', text: t(lang, 'panel.modelAnswer') }));
    ans.appendChild(h('p', { text: q.modelAnswer || '—' }));
    if (q.keyPoints && q.keyPoints.length) {
      ans.appendChild(styled(h('p', { class: 'bi-label', text: t(lang, 'panel.keyPoints') }), { marginTop: '8px' }));
      const ul = h('ul');
      q.keyPoints.forEach((k) => ul.appendChild(h('li', { text: k })));
      ans.appendChild(ul);
    }
    const btn = h('button', { class: 'quiet-btn', text: t(lang, 'panel.reveal') });
    btn.addEventListener('click', () => {
      ans.hidden = !ans.hidden;
      btn.textContent = ans.hidden ? t(lang, 'panel.reveal') : t(lang, 'panel.hide');
    });
    card.appendChild(btn);
    card.appendChild(ans);
    panel.appendChild(card);
  });
  return panel;
}

const BUILDERS = {
  bilingual: buildBilingual, mindmap: buildMindmap, mcq: buildMcq, summary: buildSummary,
  essay: buildEssay, glossary: buildGlossary, values: buildValues
};

// Keyless extras are built automatically and shown as their own tabs even when
// the output picker does not list them yet.
const EXTRA_TABS = ['glossary', 'values'];

// The results block sits above «how» and «library», so the moment it appears it
// pushes both of them down. Reserve the height it will occupy at the moment the
// user asks for a saved lecture, before anything is built, so the sections below
// do not move when the content arrives.
let lastResultsHeight = 0;

export function reserveResults() {
  const results = document.getElementById('results');
  if (!results || !results.hidden) return;
  const h = lastResultsHeight || Math.max(560, Math.round(window.innerHeight * 1.15));
  results.style.minHeight = h + 'px';
  results.hidden = false;
}

function watchLibraryOpen() {
  if (typeof document === 'undefined') return;
  document.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('li.lib-row button') : null;
    if (!btn || btn.classList.contains('icon-only')) return;
    reserveResults();
  }, true);
}

watchLibraryOpen();

export function renderResults(state) {
  const lang = state.lang;
  const results = document.getElementById('results');
  const tabs = document.getElementById('resultsTabs');
  const panels = document.getElementById('panels');
  results.style.minHeight = '';
  results.hidden = false;

  document.getElementById('resultsTitle').textContent = state.lecture.title || t(lang, 'brand');
  const parts = [];
  parts.push(countOf(state.lecture.text.length, 'unit.char', lang, state.dict));
  parts.push(countOf(state.lecture.sections.length, 'unit.section', lang, state.dict));
  parts.push(state.meta.mode === 'provider' ? t(lang, 'mode.providerName') : t(lang, 'mode.localName'));
  document.getElementById('resultsMeta').textContent = parts.join(' · ');

  const note = document.getElementById('partialNote');
  if (state.meta.truncated) {
    note.hidden = false;
    note.textContent = lang === 'ar'
      ? `عولجت أول ${fmtNum(state.meta.sections, lang)} أقسام فقط.`
      : `Only the first ${fmtNum(state.meta.sections, lang)} sections were processed.`;
  } else { note.hidden = true; }

  for (const extra of EXTRA_TABS) {
    if (state.activeKeys.indexOf(extra) === -1 && outputCount(extra, state.outputs) > 0) state.activeKeys.push(extra);
  }
  const produced = state.activeKeys.filter((k) => outputCount(k, state.outputs) > 0);
  document.getElementById('stampNum').textContent = fmtNum(produced.length, lang);
  const arc = document.getElementById('stampArc');
  if (arc) arc.setAttribute('stroke-dashoffset', String(Math.round(182 * (1 - produced.length / Math.max(1, state.activeKeys.length)))));

  tabs.innerHTML = '';
  const panelEls = {};
  panels.innerHTML = '';
  state.activeKeys.forEach((key, i) => {
    const count = outputCount(key, state.outputs);
    const tab = h('button', { class: 'rtab', role: 'tab', 'aria-selected': 'false' });
    tab.innerHTML = `${esc(outputTitle(lang, key, state))} <span class="count">${fmtNum(count, lang)}</span>`;
    if (state.outputs[key] && state.outputs[key].error) {
      tab.disabled = true;
      tab.title = t(lang, state.outputs[key].error, state.outputs[key].vars || {});
    }
    tab.addEventListener('click', () => select(key));
    tabs.appendChild(tab);
    const panel = BUILDERS[key](lang, state);
    panel.dataset.key = key;
    panels.appendChild(panel);
    panelEls[key] = { panel, tab };
  });

  function select(key) {
    state.activeTab = key;
    Object.keys(panelEls).forEach((k) => {
      const { panel, tab } = panelEls[k];
      const on = k === key;
      panel.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (key === 'mindmap' && state._mountMap) {
      const active = panelEls.mindmap.panel;
      if (active && !active.querySelector('.map-node')) state._mountMap();
    }
  }

  const first = state.activeKeys.find((k) => !(state.outputs[k] && state.outputs[k].error)) || state.activeKeys[0];
  select(first || 'summary');
  state._select = select;
  lastResultsHeight = Math.round(results.getBoundingClientRect().height) || lastResultsHeight;
}
