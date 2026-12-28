// App shell: state, wiring, i18n, settings, library, exports, storage guard.
import { STR, t } from './i18n.js';
import { countOf, fmtNum, isoDate, esc, firstLine, blocksFromPlainText, sectionize, looksLikeHeading } from './text.js';
import { extractFile, extractWithOcr, textFromPaste, ExtractError, SAMPLE_TEXT } from './extract.js';
import { runGeneration, OUTPUT_KEYS, localSupports } from './generate.js';
import { PRESETS, presetOf, hostOf } from './providers.js';
import { renderResults, outputCount } from './render.js';
import { exportOne, exportAllZip, safeName, exportableKeys, downloadBlob, fileName } from './export.js';
import {
  CAP_BYTES, LS_INDEX, WARN_RATIO, StorageError,
  readIndex, writeIndex, listFull, getLecture, saveLecture, deleteLecture,
  clearLibrary, saveDraft, loadDraft, clearDraft, draftPointer,
  exportBundle, importBundle, migrateLegacyLibrary,
  usageFromIndex, evictionCandidate, fmtBytes,
  requestPersistentStorage, persistStatus, lastBackup, libraryScope,
  watchInstallPrompt, canPromptInstall, promptInstall, isStandalone, isIosSafari
} from './storage.js';

const LS_SETTINGS = 'a17.settings.v1';

// Providers that answer without a user key (the shared free gateway) and the char cap
// that keeps its free quota alive. Extend the id/host lists when the gateway ships.
const KEYLESS_IDS = new Set(['gateway']);
const KEYLESS_HOSTS = new Set();
const FREE_TRIAL_CHARS = 3000;
const KNOWN_KEY_HOSTS = new Set([
  'generativelanguage.googleapis.com', 'api.groq.com', 'api.openai.com',
  'localhost', '127.0.0.1'
]);

// Strings that belong to this shell only (i18n.js is another team's file).
const XTRA = {
  ar: {
    'lib.date': '{d}',
    'export.all': 'تصدير الكل',
    'export.count': 'تم تصدير {n} — {list}',
    'export.none': 'لا توجد مخرجات قابلة للتصدير.',
    'export.pdf.text': 'PDF (نص قابل للتحديد)',
    'export.pdf.image': 'PDF (صورة) — المحرك غير متاح، استخدم الطباعة',
    'storage.title': 'مساحة المكتبة',
    'storage.used': 'المستخدم {used} من {cap} — {n} محاضرة',
    'storage.warn': 'المساحة تقترب من الحد. المحاضرة القادمة ستأخذ مكان «{title}» ({size}). صدّر حزمة أو احذف محاضرة.',
    'storage.full': 'لا مساحة كافية لحفظ «{title}» ({size}). المساحة المستخدمة {used} من {cap}.',
    'storage.victim': 'أقدم محاضرة: «{title}» ({size}). حذفها يفرّغ مساحة تكفي؟',
    'storage.deleteVictim': 'احذف الأقدم واحفظ',
    'storage.keepAll': 'لا تحذف شيئًا',
    'storage.notSaved': 'لم تُحفظ المحاضرة الجديدة. عملُك محفوظ كمسودة، ويمكنك تصديره الآن.',
    'storage.savedAfterEvict': 'حُذفت «{gone}» وحُفظت «{title}».',
    'storage.writeFail': 'فشل الحفظ: {msg}. المكتبة كما هي، ولم يُحذف شيء.',
    'storage.browserQuota': 'المتصفح رفض الحفظ (مساحة الجهاز ممتلئة). المكتبة كما هي.',
    'storage.unavailable': 'التخزين غير متاح في هذا المتصفح — العمل يعمل لكن لا يُحفظ.',
    'storage.deleted': 'حُذفت «{title}».',
    'bundle.export': 'تصدير المكتبة (.zip)',
    'bundle.import': 'استيراد حزمة',
    'bundle.exported': 'صُدّرت {n} محاضرة في حزمة واحدة مع قارئ يعمل أوفلاين.',
    'bundle.empty': 'المكتبة فارغة.',
    'bundle.imported': 'استُوردت {n}، وتُخطّي {s}، وفشل {f}.',
    'bundle.bad': 'الملف ليس حزمة مُداراسة صالحة.',
    'bundle.format': 'صيغة الحزمة غير معروفة.',
    'bundle.version': 'الحزمة من إصدار أحدث من التطبيق.',
    'draft.found': 'توجد مسودة من {when}: «{title}» ({chars} حرفًا).',
    'draft.restore': 'استعادة',
    'draft.discard': 'تجاهل',
    'draft.leave': 'لديك عمل غير محفوظ. إن غادرت الصفحة ستفقده.',
    'draft.autosaved': 'حُفظت مسودة تلقائيًا.',
    'gateway.noKey': 'وضع البوابة المجانية يعمل بلا مفتاح.',
    'gateway.cap': 'الوضع المجاني يقبل حتى {cap} حرفًا، ونصّك {chars}. اختصر النص أو استخدم الوضع المحلي أو أضف مفتاحًا.',
    'custom.warn': 'سيُرسل نص محاضراتك إلى النطاق «{host}». هل هذا نطاق تثق به؟',
    'custom.ok': 'احفظ وواصل',
    'custom.cancel': 'رجوع',
    'stale.outputs': 'عدّلت النص بعد التوليد — المخرجات الحالية من النص السابق. أعد المعالجة لتحديثها.',
    'confirm.ok': 'تأكيد',
    'confirm.cancel': 'إلغاء',
    'storage.migrated': 'نُقلت {n} محاضرة من مكتبة الإصدار السابق إلى التخزين الجديد.',
    'engine.missing.pdf': 'قارئ PDF مش محمّل على الجهاز ده. محتاج إنترنت مرة واحدة عشان يتحمّل، وبعدها بيشتغل أوفلاين — الملف نفسه سليم.',
    'engine.missing.docx': 'قارئ Word مش محمّل على الجهاز ده. محتاج إنترنت مرة واحدة عشان يتحمّل، وبعدها بيشتغل أوفلاين — الملف نفسه سليم.',
    'engine.missing.pptx': 'قارئ PowerPoint مش محمّل على الجهاز ده. محتاج إنترنت مرة واحدة عشان يتحمّل، وبعدها بيشتغل أوفلاين — الملف نفسه سليم.',
    'engine.missingShort': 'المشكلة في القارئ مش في الملف: محتاج إنترنت مرة واحدة.',
    'engine.retry': 'أعد المحاولة',
    'camera.button': 'امسح بالكاميرا',
    'camera.missing': 'ماسح الكاميرا غير متاح في هذا الإصدار.',
    'camera.empty': 'لم يُقرأ نص من الصفحات. جرّب إضاءة أفضل أو صوّر الصفحة كاملة.',
    'meta.char': '{n} حرفًا'
  },
  en: {
    'lib.date': '{d}',
    'export.all': 'Export all',
    'export.count': 'Exported {n} — {list}',
    'export.none': 'Nothing to export yet.',
    'export.pdf.text': 'PDF (selectable text)',
    'export.pdf.image': 'PDF (image) — text engine unavailable, use Print',
    'storage.title': 'Library space',
    'storage.used': '{used} of {cap} used — {n} lectures',
    'storage.warn': 'Running low. The next lecture replaces “{title}” ({size}). Export a bundle or delete one.',
    'storage.full': 'Not enough room for “{title}” ({size}). {used} of {cap} used.',
    'storage.victim': 'Oldest lecture: “{title}” ({size}). Delete it to make room?',
    'storage.deleteVictim': 'Delete oldest and save',
    'storage.keepAll': 'Keep everything',
    'storage.notSaved': 'The new lecture was not saved. Your work is kept as a draft and can be exported now.',
    'storage.savedAfterEvict': 'Deleted “{gone}” and saved “{title}”.',
    'storage.writeFail': 'Save failed: {msg}. The library is unchanged; nothing was removed.',
    'storage.browserQuota': 'The browser refused the write (device storage is full). The library is unchanged.',
    'storage.unavailable': 'Storage is unavailable in this browser — the app works but nothing is saved.',
    'storage.deleted': 'Deleted “{title}”.',
    'bundle.export': 'Export library (.zip)',
    'bundle.import': 'Import bundle',
    'bundle.exported': 'Exported {n} lectures in one bundle with an offline reader.',
    'bundle.empty': 'The library is empty.',
    'bundle.imported': 'Imported {n}, skipped {s}, failed {f}.',
    'bundle.bad': 'That file is not a valid Mudarasa bundle.',
    'bundle.format': 'Unknown bundle format.',
    'bundle.version': 'That bundle comes from a newer version.',
    'draft.found': 'Draft from {when}: “{title}” ({chars} chars).',
    'draft.restore': 'Restore',
    'draft.discard': 'Discard',
    'draft.leave': 'You have unsaved work. Leaving the page will lose it.',
    'draft.autosaved': 'Draft saved automatically.',
    'gateway.noKey': 'The free gateway needs no key.',
    'gateway.cap': 'Free mode accepts up to {cap} characters; yours is {chars}. Trim it, use local mode, or add a key.',
    'custom.warn': 'Your lecture text will be sent to “{host}”. Do you trust that domain?',
    'custom.ok': 'Save and continue',
    'custom.cancel': 'Go back',
    'stale.outputs': 'You edited the text after generating — these outputs come from the old text. Run again to refresh.',
    'confirm.ok': 'Confirm',
    'confirm.cancel': 'Cancel',
    'storage.migrated': 'Moved {n} lectures from the previous library into the new storage.',
    'engine.missing.pdf': 'The PDF reader is not loaded on this device. It needs internet once to download, then it works offline — your file is fine.',
    'engine.missing.docx': 'The Word reader is not loaded on this device. It needs internet once to download, then it works offline — your file is fine.',
    'engine.missing.pptx': 'The PowerPoint reader is not loaded on this device. It needs internet once to download, then it works offline — your file is fine.',
    'engine.missingShort': 'The reader is missing, not your file: it needs internet once.',
    'engine.retry': 'Try again',
    'camera.button': 'Scan with camera',
    'camera.missing': 'The camera scanner is not part of this build.',
    'camera.empty': 'No text was read from the pages. Try better light or capture the whole page.',
    'meta.char': '{n} chars'
  }
};

function x(key, vars) {
  const dict = XTRA[state.lang] || XTRA.ar;
  let s = dict[key];
  if (s === undefined) s = (XTRA.ar[key] !== undefined ? XTRA.ar[key] : key);
  return String(s).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] !== undefined ? String(vars[k]) : m));
}

const state = {
  lang: 'ar',
  dict: STR.ar,
  settings: { provider: 'gemini', baseUrl: '', model: '', apiKey: '' },
  lecture: null,
  outputs: {},
  meta: {},
  activeKeys: [],
  activeTab: null,
  mode: 'local',
  providerLabel: '',
  consentIds: new Set(),
  tab: 'upload',
  busy: false,
  dirty: false,
  staleOutputs: false,
  lastSavedAt: 0,
  _mountMap: null,
  _select: null,
  toast
};

const $ = (id) => document.getElementById(id);

function toast(msg, actionLabel, onAction) {
  const el = $('toast');
  $('toastText').textContent = msg;
  const btn = $('toastAction');
  if (actionLabel) {
    btn.hidden = false;
    btn.textContent = actionLabel;
    btn.onclick = () => { el.hidden = true; if (onAction) onAction(); };
  } else { btn.hidden = true; btn.onclick = null; }
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, actionLabel ? 8000 : 3600);
}

// ---------- confirm dialog (this shell owns it; index.html has no dialog for it) ----------
let confirmResolver = null;
function ensureConfirmDialog() {
  if ($('a17Confirm')) return;
  const wrap = document.createElement('div');
  wrap.className = 'a17-modal';
  wrap.id = 'a17Confirm';
  wrap.hidden = true;
  wrap.innerHTML = '<div class="a17-card" role="dialog" aria-modal="true" aria-labelledby="a17ConfirmTitle">'
    + '<h2 id="a17ConfirmTitle"></h2><p id="a17ConfirmBody"></p>'
    + '<div class="a17-actions"><button class="a17-primary" id="a17ConfirmOk"></button>'
    + '<button id="a17ConfirmCancel"></button></div></div>';
  document.body.appendChild(wrap);
  const finish = (val) => {
    wrap.hidden = true;
    const r = confirmResolver;
    confirmResolver = null;
    if (r) r(val);
  };
  $('a17ConfirmOk').addEventListener('click', () => finish(true));
  $('a17ConfirmCancel').addEventListener('click', () => finish(false));
  wrap.addEventListener('click', (e) => { if (e.target === wrap) finish(false); });
}

function askConfirm(title, body, okLabel, cancelLabel) {
  ensureConfirmDialog();
  $('a17ConfirmTitle').textContent = title;
  $('a17ConfirmBody').textContent = body;
  $('a17ConfirmOk').textContent = okLabel || x('confirm.ok');
  $('a17ConfirmCancel').textContent = cancelLabel || x('confirm.cancel');
  $('a17Confirm').hidden = false;
  return new Promise((resolve) => { confirmResolver = resolve; });
}

// ---------- settings ----------
function loadSettings() {
  try {
    const raw = localStorage.getItem(LS_SETTINGS);
    if (raw) {
      const s = JSON.parse(raw);
      state.settings = Object.assign(state.settings, s.settings || {});
      if (s.lang === 'en' || s.lang === 'ar') state.lang = s.lang;
    }
  } catch (e) { /* ignore */ }
  state.dict = STR[state.lang] || STR.ar;
}

function saveSettings() {
  try {
    localStorage.setItem(LS_SETTINGS, JSON.stringify({ settings: state.settings, lang: state.lang }));
  } catch (e) { /* ignore */ }
}

// True when the chosen provider answers without a user key (the shared free gateway).
function isKeylessProvider() {
  const preset = presetOf(state.settings.provider);
  if (preset && preset.keyless) return true;
  if (KEYLESS_IDS.has(state.settings.provider)) return true;
  const host = hostOf(state.settings.baseUrl || preset.base);
  return !!host && KEYLESS_HOSTS.has(host);
}

// ---------- i18n ----------
function applyLang() {
  const lang = state.lang;
  state.dict = STR[lang] || STR.ar;
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  $('langLabel').textContent = lang === 'ar' ? 'English' : 'العربية';
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    const val = t(lang, key);
    if (typeof val === 'string') el.textContent = val;
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(lang, el.getAttribute('data-i18n-placeholder')));
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(lang, el.getAttribute('data-i18n-aria-label')));
  });
  document.title = lang === 'ar' ? 'مُداراسة — من محاضرة إلى مواد مذاكرة' : 'Mudarasa — from a lecture to study material';
  renderOptions();
  updateMetaLine();
  updateModeNote();
  safeLabel(labelExports);
  safeLabel(ensureCameraButton);
  applyLayoutFixes();
  renderLibrary();
  safeLabel(renderStorageMeter);
  if (state.lecture && state.activeKeys.length) {
    renderResultsWired();
  }
  fillSettingsForm();
}

// A label that fails to refresh must not take the language pass with it: this runs on
// startup and on every language change, and anything after it would be skipped silently.
function safeLabel(fn) {
  try { fn(); } catch (e) { /* one stale label beats a dead page */ }
}

// ---------- work card ----------
function switchTab(name) {
  state.tab = name;
  const isUpload = name === 'upload';
  $('tabUpload').setAttribute('aria-selected', isUpload ? 'true' : 'false');
  $('tabPaste').setAttribute('aria-selected', isUpload ? 'false' : 'true');
  $('paneUpload').hidden = !isUpload;
  $('panePaste').hidden = isUpload;
  clearError('errUpload');
  clearError('errPaste');
}

function setError(id, message) {
  const el = $(id);
  if (!el) return;
  const span = el.querySelector('span');
  if (span) span.textContent = message;
  el.hidden = false;
}

function clearError(id) {
  const el = $(id);
  if (el) el.hidden = true;
}

function resetCard() {
  state.lecture = null;
  state.outputs = {};
  state.meta = {};
  state.activeKeys = [];
  state.staleOutputs = false;
  setDirty(false);
  $('paneExtracted').hidden = true;
  $('paneProgress').hidden = true;
  $('paneUpload').hidden = false;
  $('panePaste').hidden = true;
  $('previewWrap').hidden = true;
  $('previewToggle').setAttribute('aria-expanded', 'false');
  $('titleInput').value = '';
  $('previewArea').value = '';
  $('pasteArea').value = '';
  $('fileInput').value = '';
  $('resetBtn').hidden = true;
  $('results').hidden = true;
  $('uploadStatus').textContent = '';
  clearError('errUpload');
  clearError('errPaste');
  clearError('errPreview');
  switchTab('upload');
}

function showExtracted() {
  $('paneUpload').hidden = true;
  $('panePaste').hidden = true;
  $('paneExtracted').hidden = false;
  $('paneProgress').hidden = true;
  $('resetBtn').hidden = false;
  $('titleInput').value = state.lecture.title || '';
  $('previewArea').value = state.lecture.text;
  // Only a PDF can be read as page images; pasted text and DOCX have no pages to scan.
  const ocrBtn = $('ocrBtn');
  if (ocrBtn) {
    const isPdf = state.lecture.kind === 'pdf';
    ocrBtn.hidden = !isPdf;
    $('ocrBtnLabel').textContent = state.lang === 'ar'
      ? 'النص طالع بحروف مقلوبة؟ اقرأه صور'
      : 'Text looks garbled? Read it as images';
    const note = $('ocrNote');
    if (note && !isPdf) note.hidden = true;
  }
  updateMetaLine();
  updateModeNote();
  renderOptions();
  setDirty(true);
}

function updateMetaLine() {
  const el = $('metaLine');
  if (!el) return;
  if (!state.lecture) { el.textContent = ''; return; }
  const lang = state.lang;
  const chars = countOf(state.lecture.text.length, 'unit.char', lang, state.dict);
  const secs = countOf(state.lecture.sections.length, 'unit.section', lang, state.dict);
  el.innerHTML = `<span class="num">${esc(chars)}</span> · ${esc(secs)}`;
}

function modeIsProvider() { return state.mode === 'provider'; }

function renderOptions(forceAll) {
  const wrap = $('outputOptions');
  if (!wrap) return;
  const lang = state.lang;
  const provider = modeIsProvider();
  const prev = new Set(collectActiveKeys());
  wrap.innerHTML = '';
  const meta = {
    bilingual: { icon: 'i-lang' },
    mindmap: { icon: 'i-tree' },
    mcq: { icon: 'i-checklist' },
    summary: { icon: 'i-lines' },
    essay: { icon: 'i-pen' },
    glossary: { icon: 'i-book' },
    values: { icon: 'i-lines' }
  };
  OUTPUT_KEYS.forEach((key) => {
    const locked = !provider && !localSupports(key);
    const row = document.createElement('label');
    row.className = 'opt-row' + (locked ? ' is-locked' : '');
    const id = 'opt-' + key;
    const checked = !locked && (forceAll || prev.has(key) || (prev.size === 0 && !locked));
    const icon = (meta[key] && meta[key].icon) || 'i-lines';
    const subKey = 'out.' + key + (provider ? '.subProvider' : '.subLocal');
    const sub = t(lang, subKey);
    row.innerHTML = `
      <input type="checkbox" id="${id}" value="${key}" ${locked ? 'disabled' : ''} ${checked ? 'checked' : ''}>
      <svg class="ico opt-ico" aria-hidden="true"><use href="#${icon}"/></svg>
      <span class="opt-text">
        <span class="opt-title">${esc(t(lang, 'out.' + key))}</span>
        <span class="opt-sub">${typeof sub === 'string' && sub !== subKey ? esc(sub) : ''}${locked ? ` — <b class="opt-lock">${esc(t(lang, 'out.locked'))}</b>` : ''}</span>
      </span>`;
    const input = row.querySelector('input');
    input.addEventListener('change', () => {
      row.classList.toggle('is-checked', input.checked);
    });
    row.classList.toggle('is-checked', checked);
    wrap.appendChild(row);
  });
}

function collectActiveKeys() {
  const inputs = document.querySelectorAll('#outputOptions input[type="checkbox"]');
  const out = [];
  inputs.forEach((i) => { if (i.checked && !i.disabled) out.push(i.value); });
  return out;
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('.mode-opt').forEach((b) => {
    b.setAttribute('aria-checked', b.dataset.mode === mode ? 'true' : 'false');
  });
  renderOptions(true);
  updateModeNote();
}

function updateModeNote() {
  const el = $('modeNote');
  if (!el) return;
  const lang = state.lang;
  if (modeIsProvider()) {
    const preset = presetOf(state.settings.provider);
    if (isKeylessProvider()) {
      el.textContent = x('gateway.noKey');
    } else if (!state.settings.apiKey) {
      el.innerHTML = `${esc(t(lang, 'note.providerNoKey'))} <a href="#" id="noteSettings">${esc(t(lang, 'settings.title'))}</a>`;
    } else {
      el.textContent = t(lang, 'note.provider', { provider: preset.label });
    }
  } else {
    el.textContent = t(lang, 'note.local');
  }
  const link = $('noteSettings');
  if (link) link.addEventListener('click', (e) => { e.preventDefault(); openSettings(); });
  const sub = $('modeProviderSub');
  if (sub) sub.textContent = state.settings.apiKey || isKeylessProvider()
    ? t(lang, 'mode.providerSub')
    : t(lang, 'mode.noKey');
}

// ---------- extraction ----------
// A missing reader engine is not a broken file. Say which one is missing, that it needs
// internet once, and offer a retry, instead of blaming the user's lecture.
function missingEngine(file) {
  const name = String((file && file.name) || '').toLowerCase();
  const type = String((file && file.type) || '').toLowerCase();
  const isPdf = /\.pdf$/.test(name) || type === 'application/pdf';
  const isDocx = /\.docx$/.test(name) || type.indexOf('wordprocessingml') >= 0;
  const isPptx = /\.pptx$/.test(name) || type.indexOf('presentationml') >= 0;
  if (isPdf && !window.pdfjsLib) return 'pdf';
  if (isDocx && !window.mammoth) return 'docx';
  if (isPptx && !window.JSZip) return 'pptx';
  return '';
}

async function handleFile(file) {
  if (state.busy) return;
  clearError('errUpload');
  const engine = missingEngine(file);
  if (engine) {
    setError('errUpload', x('engine.missing.' + engine));
    toast(x('engine.missingShort'), x('engine.retry'), () => handleFile(file));
    return;
  }
  state.busy = true;
  state.sourceFile = file;
  $('uploadStatus').textContent = t(state.lang, 'reading');
  try {
    const res = await extractFile(file, {
      lang: state.lang,
      onStatus: (p, n) => {
        const label = t(state.lang, 'readingPdf');
        $('uploadStatus').textContent = n ? `${label} (${fmtNum(p, state.lang)}/${fmtNum(n, state.lang)})` : label;
      }
    });
    state.lecture = res;
    state.lecture.id = 'lec-' + Date.now().toString(36);
    state.lecture.createdAt = Date.now();
    state.outputs = {};
    state.staleOutputs = false;
    $('uploadStatus').textContent = t(state.lang, 'doneReading');
    showExtracted();
    scheduleAutosave();
  } catch (e) {
    const code = e instanceof ExtractError ? e.code : 'err.read';
    const lateEngine = missingEngine(file);
    if (lateEngine) setError('errUpload', x('engine.missing.' + lateEngine));
    else setError('errUpload', t(state.lang, code));
    $('uploadStatus').textContent = '';
  } finally {
    state.busy = false;
  }
}

function handlePaste() {
  clearError('errPaste');
  const raw = $('pasteArea').value;
  try {
    const res = textFromPaste(raw);
    state.lecture = res;
    state.lecture.id = 'lec-' + Date.now().toString(36);
    state.lecture.createdAt = Date.now();
    state.outputs = {};
    state.staleOutputs = false;
    showExtracted();
    scheduleAutosave();
  } catch (e) {
    const code = e instanceof ExtractError ? e.code : 'err.read';
    setError('errPaste', t(state.lang, code));
  }
}

function loadSample() {
  $('pasteArea').value = SAMPLE_TEXT;
  switchTab('paste');
  handlePaste();
}
// ---------- settings form ----------
function fillSettingsForm() {
  const sel = $('provSelect');
  if (!sel) return;
  const lang = state.lang;
  sel.innerHTML = '';
  PRESETS.forEach((p) => {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.label;
    sel.appendChild(o);
  });
  sel.value = state.settings.provider;
  const preset = presetOf(state.settings.provider);
  $('baseUrl').value = state.settings.baseUrl || preset.base;
  $('modelName').value = state.settings.model || preset.model;
  $('apiKey').value = state.settings.apiKey || '';
  const help = $('providerHelp');
  help.textContent = t(lang, preset.help);
  if (preset.keyUrl) {
    help.innerHTML = `${esc(t(lang, preset.help))} <a href="${preset.keyUrl}" target="_blank" rel="noopener">${esc(t(lang, 'settings.getKey'))}</a>`;
  }
}

function openSettings() {
  fillSettingsForm();
  $('settingsModal').hidden = false;
  $('settingsStatus').textContent = '';
  setTimeout(() => $('apiKey').focus(), 60);
}

function closeSettings() { $('settingsModal').hidden = true; }

async function saveSettingsFromForm() {
  const provider = $('provSelect').value;
  const base = $('baseUrl').value.trim();
  const preset = presetOf(provider);
  // A custom endpoint receives the lecture text, so the domain is shown before it is saved.
  if (provider === 'custom' || (base && base !== preset.base && hostOf(base) && !KNOWN_KEY_HOSTS.has(hostOf(base)))) {
    const host = hostOf(base);
    if (host) {
      const ok = await askConfirm(t(state.lang, 'settings.title'), x('custom.warn', { host }), x('custom.ok'), x('custom.cancel'));
      if (!ok) return;
    }
  }
  state.settings.provider = provider;
  state.settings.baseUrl = base;
  state.settings.model = $('modelName').value.trim();
  state.settings.apiKey = $('apiKey').value.trim();
  saveSettings();
  $('settingsStatus').textContent = t(state.lang, 'settings.saved');
  updateModeNote();
  renderOptions();
  setTimeout(() => { $('settingsStatus').textContent = ''; }, 2200);
}

// ---------- processing ----------
function buildProgressRows(keys) {
  const list = $('progressList');
  list.innerHTML = '';
  keys.forEach((key) => {
    const li = document.createElement('li');
    li.dataset.key = key;
    li.dataset.state = 'queued';
    li.innerHTML = `<span class="p-name">${esc(t(state.lang, 'out.' + key))}</span><span class="p-state">${esc(t(state.lang, 'progress.queued'))}</span>`;
    list.appendChild(li);
  });
}

function setRowState(key, patch) {
  const li = document.querySelector(`#progressList li[data-key="${key}"]`);
  if (!li) return;
  const lang = state.lang;
  const stateEl = li.querySelector('.p-state');
  if (patch.state) li.dataset.state = patch.state;
  let icon = '';
  if (patch.state === 'running') icon = '<span class="spinner"></span>';
  if (patch.state === 'done') icon = '<svg class="ico" aria-hidden="true"><use href="#i-check"/></svg>';
  if (patch.state === 'error') icon = '<svg class="ico" aria-hidden="true"><use href="#i-alert"/></svg>';
  if (patch.state === 'running') {
    stateEl.textContent = patch.phase === 'merge'
      ? t(lang, 'progress.merging')
      : (patch.n ? t(lang, 'progress.section', { i: fmtNum(patch.i || 1, lang), n: fmtNum(patch.n, lang) }) : t(lang, 'progress.running'));
  } else if (patch.state === 'done') {
    stateEl.textContent = t(lang, 'progress.done');
  } else if (patch.state === 'error') {
    stateEl.textContent = t(lang, patch.code || 'err.other', patch.vars || {});
  } else {
    stateEl.textContent = t(lang, 'progress.queued');
  }
  const nameEl = li.querySelector('.p-name');
  const existing = nameEl.querySelector('.ico, .spinner');
  if (existing) existing.remove();
  if (icon) nameEl.insertAdjacentHTML('afterbegin', icon + ' ');
}

async function askConsent(chars, providerName) {
  const modal = $('consentModal');
  if (!modal) {
    console.error('[a17] consent modal is missing from the page; nothing to ask in');
    return false;
  }
  const body = $('consentBody');
  if (body) {
    body.textContent = t(state.lang, 'consent.body', {
      chars: countOf(chars, 'unit.char', state.lang, state.dict),
      provider: providerName
    });
  }
  modal.hidden = false;
  modal.removeAttribute('aria-hidden');
  // A modal that is in the page but not displayed is worse than no modal: the run waits on
  // an answer nobody can give. If it is hidden by a rule, show it anyway.
  if (getComputedStyle(modal).display === 'none') modal.style.display = 'flex';
  return new Promise((resolve) => {
    const done = (val) => {
      modal.hidden = true;
      $('consentOk').onclick = null;
      $('consentCancel').onclick = null;
      resolve(val);
    };
    $('consentOk').onclick = () => done(true);
    $('consentCancel').onclick = () => done(false);
  });
}

// ---------- OCR confirmation gate ----------
// Machine-read (OCR) text is not trusted until the user confirms it. ocr.js owns the
// rule; this shell only calls it. Text that was not OCR'd is unaffected.
let ocr = null;
let ocrTried = false;

async function loadOcr() {
  if (ocrTried) return ocr;
  ocrTried = true;
  try {
    const mod = await import('./ocr.js');
    ocr = (mod && mod.confirmGate) ? mod : null;
  } catch (e) {
    ocr = null;
  }
  return ocr;
}

function gateAvailable() {
  return !!(ocr && ocr.confirmGate && typeof ocr.confirmGate.canGenerate === 'function');
}

function ensureReviewMount() {
  let mount = document.getElementById('a17ReviewMount');
  if (mount) return mount;
  mount = document.createElement('div');
  mount.id = 'a17ReviewMount';
  mount.className = 'a17-review';
  const host = document.getElementById('paneExtracted');
  const picker = host && host.querySelector('#outputOptions');
  if (picker && picker.parentNode) picker.parentNode.insertBefore(mount, picker);
  else if (host) host.appendChild(mount);
  return mount;
}

async function confirmTextBeforeGeneration() {
  await loadOcr();
  if (!gateAvailable()) return true;
  if (ocr.confirmGate.canGenerate(state.lecture.text)) return true;
  const mount = ensureReviewMount();
  mount.hidden = false;
  return new Promise((resolve) => {
    const onConfirm = (next) => {
      mount.hidden = true;
      if (typeof next === 'string' && next !== state.lecture.text) {
        $('previewArea').value = next;
        applyPreviewEdit(next);
      }
      if (typeof ocr.confirmGate.confirm === 'function') ocr.confirmGate.confirm(state.lecture.text);
      resolve(true);
    };
    if (typeof ocr.mountReviewPanel === 'function') {
      const review = (typeof ocr.buildReview === 'function')
        ? ocr.buildReview({ text: state.lecture.text })
        : { text: state.lecture.text };
      ocr.mountReviewPanel({ mount, review, onConfirm });
    } else {
      resolve(true);
    }
  });
}

// ---------- camera capture (team 5's scanner + ocr.js page reader) ----------
function ensureCameraMount() {
  let mount = document.getElementById('cameraMount');
  if (mount) return mount;
  mount = document.createElement('div');
  mount.id = 'cameraMount';
  mount.className = 'a17-camera';
  mount.hidden = true;
  const host = document.getElementById('paneUpload');
  if (host) host.appendChild(mount);
  return mount;
}

function cameraControl() {
  // #cameraBtn is the button the template ships. It has to be in this list by id: the first
  // pass rewrites its data-i18n to camera.button, so the selector below no longer matches it
  // and the next pass would create a second button beside it.
  return document.getElementById('cameraBtn')
    || document.getElementById('a17CameraBtn')
    || document.getElementById('cameraOpen')
    || document.querySelector('[data-i18n="camera.open"]');
}

function ensureCameraButton() {
  let btn = cameraControl();
  if (!btn) {
    const host = document.getElementById('paneUpload');
    const foot = host && host.querySelector('.pane-foot');
    if (!foot) return;
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiet-btn';
    btn.id = 'a17CameraBtn';
    foot.appendChild(btn);
  }
  // Own the label so it is never a raw key and never the wrong language. The button keeps
  // its data-i18n key as well, so the generic language walk re-translates it even if a
  // later change to applyLang drops the explicit call below.
  btn.setAttribute('data-i18n', 'camera.button');
  btn.textContent = x('camera.button');
  if (!btn.dataset.a17Camera) {
    btn.dataset.a17Camera = '1';
    btn.addEventListener('click', startCameraScan);
  }
}

async function startCameraScan() {
  let scanner = null;
  try { scanner = await import('./camera.js'); } catch (e) { scanner = null; }
  if (!scanner || typeof scanner.mountCameraScanner !== 'function') {
    toast(x('camera.missing'));
    return;
  }
  await loadOcr();
  const mount = ensureCameraMount();
  mount.hidden = false;
  scanner.mountCameraScanner({
    mount,
    onDone: async (pages) => {
      const texts = [];
      for (const page of pages || []) {
        try {
          if (!ocr || typeof ocr.ocrPageFull !== 'function') throw new Error('ocr');
          const out = await ocr.ocrPageFull(page.canvas, { settings: state.settings });
          const text = typeof out === 'string' ? out : (out && (out.text || out.value)) || '';
          if (text) texts.push(text);
        } catch (e) { /* one bad page must not lose the others */ }
      }
      const text = texts.join('\n\n').trim();
      mount.hidden = true;
      if (!text) { toast(x('camera.empty')); return; }
      try {
        const res = textFromPaste(text);
        state.lecture = res;
        state.lecture.id = 'lec-' + Date.now().toString(36);
        state.lecture.createdAt = Date.now();
        state.lecture.source = 'camera';
        state.outputs = {};
        state.staleOutputs = false;
        showExtracted();
        // OCR text: the gate now requires the user to confirm this exact text.
        if (gateAvailable()) {
          if (typeof ocr.confirmGate.require === 'function') ocr.confirmGate.require(state.lecture.text);
          else if (typeof ocr.confirmGate.markPending === 'function') ocr.confirmGate.markPending(state.lecture.text);
        }
        scheduleAutosave();
      } catch (e) {
        setError('errUpload', t(state.lang, 'err.read'));
      }
    }
  });
}

async function startProcessing() {
  if (!state.lecture) return;
  flushPreviewEdit();
  if (!(await confirmTextBeforeGeneration())) return;
  const keys = collectActiveKeys();
  if (!keys.length) { toast(t(state.lang, 'err.noOutputs')); return; }

  if (modeIsProvider()) {
    const keyless = isKeylessProvider();
    if (!keyless && !state.settings.apiKey) {
      toast(t(state.lang, 'err.noKey'));
      openSettings();
      return;
    }
    if (keyless && state.lecture.text.length > FREE_TRIAL_CHARS) {
      toast(x('gateway.cap', {
        cap: fmtNum(FREE_TRIAL_CHARS, state.lang),
        chars: fmtNum(state.lecture.text.length, state.lang)
      }));
      return;
    }
    const preset = presetOf(state.settings.provider);
    if (!state.consentIds.has(state.lecture.id)) {
      // This branch is the only place a run can stop without a visible reason: it waits on
      // an answer from a modal. If anything in it fails, say so instead of going quiet.
      let ok = false;
      try {
        ok = await askConsent(state.lecture.text.length, preset.label);
      } catch (e) {
        console.error('[a17] the consent step failed', e);
        toast(t(state.lang, 'err.other'));
        return;
      }
      if (!ok) return;
      state.consentIds.add(state.lecture.id);
    }
    state.providerLabel = preset.label;
  }

  state.activeKeys = keys;
  $('paneExtracted').hidden = true;
  $('paneProgress').hidden = false;
  $('results').hidden = true;
  buildProgressRows(keys);
  $('cancelBtn').hidden = false;
  $('progressStatus').textContent = '';
  const controller = new AbortController();
  state.controller = controller;
  $('cancelBtn').onclick = () => { controller.abort(); $('progressStatus').textContent = t(state.lang, 'err.aborted'); };

  const { outputs, meta } = await runGeneration({
    mode: state.mode,
    keys,
    lecture: state.lecture,
    settings: state.settings,
    lang: state.lang,
    signal: controller.signal,
    onProgress: (key, patch) => setRowState(key, patch)
  });

  state.outputs = outputs;
  state.meta = meta;
  state.activeKeys = keys;
  state.staleOutputs = false;
  const produced = keys.filter((k) => outputCount(k, outputs) > 0);
  if (!produced.length) {
    const firstErr = keys.map((k) => outputs[k] && outputs[k].error).find(Boolean) || 'err.other';
    const vars = (outputs[keys[0]] || {}).vars || {};
    $('progressStatus').textContent = t(state.lang, firstErr, vars);
    $('cancelBtn').textContent = t(state.lang, 'progress.retry');
    $('cancelBtn').hidden = false;
    $('cancelBtn').onclick = () => { startProcessing(); };
    return;
  }
  $('paneProgress').hidden = true;
  renderResultsWired();
  setDirty(true);
  await saveToLibrary();
  $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- editing the extracted text ----------
// Editing the preview must reach the outputs: blocks and sections are rebuilt from the
// new text, so a re-run generates from what the user actually sees.
function rebuildBlocks(oldBlocks, text) {
  const prev = new Map();
  (oldBlocks || []).forEach((b) => { if (b && b.text) prev.set(String(b.text).trim(), b.type); });
  const raw = String(text).replace(/\r\n?/g, '\n');
  let paras = raw.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (paras.length < 2) paras = raw.split(/\n/).map((p) => p.trim()).filter(Boolean);
  const out = [];
  const budget = Math.max(2, Math.round(paras.length * 0.35));
  let headings = 0;
  for (const p of paras) {
    const known = prev.get(p);
    if (known) {
      out.push({ type: known, text: p });
      if (known !== 'p') headings++;
      continue;
    }
    if (headings < budget && looksLikeHeading(p)) {
      out.push({ type: 'h1', text: p });
      headings++;
      continue;
    }
    out.push({ type: 'p', text: p });
  }
  return out.length ? out : blocksFromPlainText(text);
}

// Applies an edit still waiting on the debounce, reading the textarea itself. Called
// before generation, before every export, and on blur, so a click right after typing can
// never generate or export from the pre-edit blocks.
let previewDirty = false;

function flushPreviewEdit() {
  if (!state.lecture) return;
  if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; }
  if (!previewDirty) return;
  const el = $('previewArea');
  if (!el) return;
  applyPreviewEdit(el.value);
}

function applyPreviewEdit(text) {
  if (!state.lecture) return;
  previewDirty = false;
  const blocks = rebuildBlocks(state.lecture.blocks, text);
  state.lecture.text = text;
  state.lecture.blocks = blocks;
  state.lecture.sections = sectionize(blocks);
  updateMetaLine();
  refreshResultsMeta();
  if (state.activeKeys.length) markOutputsStale();
  if (gateAvailable() && ocr.confirmGate.required && typeof ocr.confirmGate.require === 'function') {
    try { ocr.confirmGate.require(state.lecture.text); } catch (e) { /* the gate keeps its own state */ }
  }
}

function markOutputsStale() {
  state.staleOutputs = true;
  const results = $('results');
  if (!results || results.hidden) return;
  let note = document.getElementById('a17Stale');
  if (!note) {
    note = document.createElement('p');
    note.id = 'a17Stale';
    note.className = 'a17-stale';
    const head = results.querySelector('.results-head');
    if (head && head.parentNode) head.parentNode.insertBefore(note, head.nextSibling);
    else results.insertBefore(note, results.firstChild);
  }
  note.textContent = x('stale.outputs');
  note.hidden = false;
}

function clearStaleNote() {
  const note = document.getElementById('a17Stale');
  if (note) note.hidden = true;
}

function refreshResultsMeta() {
  const el = $('resultsMeta');
  if (!el || !state.lecture || !state.meta) return;
  const lang = state.lang;
  const parts = [];
  parts.push(countOf(state.lecture.text.length, 'unit.char', lang, state.dict));
  parts.push(countOf(state.lecture.sections.length, 'unit.section', lang, state.dict));
  parts.push(state.meta.mode === 'provider' ? t(lang, 'mode.providerName') : t(lang, 'mode.localName'));
  el.textContent = parts.join(' · ');
}

// ---------- library ----------
function fmtStamp(ts, lang) {
  const d = new Date(ts || Date.now());
  if (isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (lang === 'ar') {
    const toAr = (v) => String(v).replace(/[0-9]/g, (c) => '٠١٢٣٤٥٦٧٨٩'[+c]);
    return `${toAr(day)}/${toAr(m)}/${toAr(y)} — ${toAr(hh)}:${toAr(mm)}`;
  }
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')} ${hh}:${mm}`;
}

function libraryTitle(rec) {
  return (rec.title && String(rec.title).trim()) || t(state.lang, 'brand');
}

async function saveToLibrary() {
  if (!state.lecture) return;
  const producedKeys = state.activeKeys.filter((k) => outputCount(k, state.outputs) > 0);
  const rec = {
    id: state.lecture.id,
    title: libraryTitle(state.lecture),
    createdAt: state.lecture.createdAt || Date.now(),
    chars: state.lecture.text.length,
    sections: state.lecture.sections.length,
    source: state.lecture.source || '',
    mode: state.meta.mode,
    keys: producedKeys,
    blocks: state.lecture.blocks || [],
    text: state.lecture.text || '',
    outputs: state.outputs || {},
    meta: state.meta || {}
  };
  await persistLecture(rec);
}

async function persistLecture(rec) {
  try {
    const res = await saveLecture(rec);
    state.lastSavedAt = Date.now();
    setDirty(false);
    await clearDraft();
    renderLibrary();
    renderStorageMeter(res.usage);
    if (res.usage.ratio >= WARN_RATIO) warnLowSpace();
    return true;
  } catch (e) {
    return handleStorageError(e, rec);
  }
}

async function handleStorageError(e, rec) {
  const lang = state.lang;
  const code = (e && e.code) || 'write';
  const detail = (e && e.detail) || {};
  const usage = usageFromIndex();
  if (code === 'full') {
    const victim = detail.victim;
    const head = x('storage.full', {
      title: libraryTitle(rec),
      size: fmtBytes(detail.needed || 0, lang),
      used: fmtBytes(usage.used, lang),
      cap: fmtBytes(usage.cap || CAP_BYTES, lang)
    });
    if (!victim) {
      toast(head);
      await keepAsDraft(rec);
      return false;
    }
    const question = x('storage.victim', { title: victim.title, size: fmtBytes(victim.bytes, lang) });
    const ok = await askConfirm(x('storage.title'), head + '\n\n' + question, x('storage.deleteVictim'), x('storage.keepAll'));
    if (!ok) {
      toast(x('storage.notSaved'));
      await keepAsDraft(rec);
      renderStorageMeter();
      return false;
    }
    try {
      await deleteLecture(victim.id);
    } catch (err) {
      toast(x('storage.writeFail', { msg: (err && err.message) || '' }));
      await keepAsDraft(rec);
      return false;
    }
    try {
      await saveLecture(rec);
      state.lastSavedAt = Date.now();
      setDirty(false);
      await clearDraft();
      renderLibrary();
      renderStorageMeter();
      toast(x('storage.savedAfterEvict', { gone: victim.title, title: libraryTitle(rec) }));
      return true;
    } catch (err2) {
      toast(x('storage.writeFail', { msg: (err2 && err2.message) || '' }));
      await keepAsDraft(rec);
      renderLibrary();
      renderStorageMeter();
      return false;
    }
  }
  if (code === 'browserQuota') {
    toast(x('storage.browserQuota'));
  } else if (code === 'unavailable') {
    toast(x('storage.unavailable'));
  } else {
    toast(x('storage.writeFail', { msg: detail.message || code }));
  }
  await keepAsDraft(rec);
  renderStorageMeter();
  return false;
}

async function keepAsDraft(rec) {
  await saveDraft({
    savedAt: Date.now(),
    title: rec.title,
    lecture: { id: rec.id, title: rec.title, text: rec.text, blocks: rec.blocks, sections: [], source: rec.source, createdAt: rec.createdAt },
    outputs: rec.outputs,
    meta: rec.meta,
    activeKeys: rec.keys,
    mode: state.mode
  });
}

function renderLibrary() {
  const list = $('libList');
  if (!list) return;
  const lang = state.lang;
  const q = (($('libSearch') && $('libSearch').value) || '').trim().toLowerCase();
  const all = readIndex();
  const arr = all.filter((it) => !q || String(it.title || '').toLowerCase().includes(q));
  list.innerHTML = '';
  arr.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'lib-row';
    const when = fmtStamp(item.createdAt, lang);
    const meta = `${countOf(item.chars || 0, 'unit.char', lang, state.dict)} · ${countOf(item.sections || 1, 'unit.section', lang, state.dict)} · ${when}`;
    li.innerHTML = `<div class="lib-main"><div class="lib-title">${esc(item.title || '')}</div><div class="lib-meta">${esc(meta)}</div></div>`;
    const open = document.createElement('button');
    open.className = 'ghost-btn';
    open.textContent = t(lang, 'lib.open');
    open.addEventListener('click', () => openLibraryItem(item));
    const del = document.createElement('button');
    del.className = 'quiet-btn icon-only';
    del.setAttribute('aria-label', t(lang, 'lib.delete'));
    del.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-trash"/></svg>';
    del.addEventListener('click', () => deleteLibraryItem(item));
    li.appendChild(open);
    li.appendChild(del);
    list.appendChild(li);
  });
  $('libEmpty').hidden = arr.length > 0;
  $('libCount').textContent = all.length ? countOf(all.length, 'unit.lecture', lang, state.dict) : '';
}

async function openLibraryItem(item) {
  let rec = null;
  try { rec = await getLecture(item.id); } catch (e) { rec = null; }
  if (!rec) {
    toast(t(state.lang, 'err.other'));
    renderLibrary();
    return;
  }
  state.lecture = {
    id: rec.id,
    title: rec.title,
    text: rec.text || '',
    blocks: rec.blocks || [],
    sections: [],
    source: rec.source,
    createdAt: rec.createdAt
  };
  const secCount = rec.sections || 1;
  state.lecture.sections = chunkBlocks(state.lecture.blocks, secCount);
  state.outputs = rec.outputs || {};
  state.meta = rec.meta || { mode: rec.mode || 'local', sections: secCount, provider: state.settings.provider };
  state.activeKeys = OUTPUT_KEYS.filter((k) => outputCount(k, state.outputs) > 0);
  state.providerLabel = presetOf(state.settings.provider).label;
  state.staleOutputs = false;
  showExtracted();
  clearStaleNote();
  renderResultsWired();
  setDirty(false);
  $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function chunkBlocks(blocks, n) {
  if (!blocks || !blocks.length) return [];
  const target = Math.ceil(blocks.length / Math.max(1, n));
  const out = [];
  for (let i = 0; i < blocks.length; i += target) out.push(blocks.slice(i, i + target));
  return out.length ? out : [blocks];
}

async function deleteLibraryItem(item) {
  try {
    await deleteLecture(item.id);
  } catch (e) {
    toast(x('storage.writeFail', { msg: (e && e.message) || '' }));
    return;
  }
  renderLibrary();
  renderStorageMeter();
  toast(t(state.lang, 'lib.deleted', { title: item.title }), t(state.lang, 'lib.undo'), async () => {
    try {
      const rec = await getLecture(item.id);
      if (rec) return;
      await saveLecture({
        id: item.id, title: item.title, createdAt: item.createdAt, chars: item.chars,
        sections: item.sections, source: item.source, mode: item.mode, keys: item.keys,
        blocks: item.blocks || [], text: item.text || '', outputs: item.outputs || {}, meta: item.meta || {}
      });
      renderLibrary();
      renderStorageMeter();
    } catch (e) {
      toast(x('storage.writeFail', { msg: (e && e.message) || '' }));
    }
  });
}

// ---------- storage meter and library bundle ----------
function ensureStorageMeter() {
  if (document.getElementById('a17Storage')) return;
  const section = document.getElementById('library');
  if (!section) return;
  const box = document.createElement('div');
  box.id = 'a17Storage';
  box.className = 'a17-storage';
  box.innerHTML = '<div class="a17-storage-bar"><span></span></div>'
    + '<p id="a17StorageText"></p><p class="a17-note" id="a17StorageNote" hidden></p>';
  const tools = section.querySelector('.library-tools');
  if (tools && tools.parentNode) tools.parentNode.insertBefore(box, tools.nextSibling);
  else section.insertBefore(box, section.firstChild.nextSibling);
}

function ensureBundleBar() {
  if (document.getElementById('a17Bundle')) return;
  const section = document.getElementById('library');
  if (!section) return;
  const bar = document.createElement('div');
  bar.id = 'a17Bundle';
  bar.className = 'a17-bundle';
  bar.innerHTML = '<button type="button" id="a17BundleExport"></button>'
    + '<button type="button" id="a17BundleImport"></button>'
    + '<input type="file" id="a17BundleFile" accept=".zip,application/zip" hidden>';
  const meter = document.getElementById('a17Storage');
  if (meter && meter.parentNode) meter.parentNode.insertBefore(bar, meter.nextSibling);
  else section.appendChild(bar);
  $('a17BundleExport').addEventListener('click', doExportBundle);
  $('a17BundleImport').addEventListener('click', () => $('a17BundleFile').click());
  $('a17BundleFile').addEventListener('change', doImportBundle);
}

function renderStorageMeter(usageIn) {
  ensureStorageMeter();
  ensureBundleBar();
  const lang = state.lang;
  const usage = usageIn || usageFromIndex();
  const box = document.getElementById('a17Storage');
  if (!box) return;
  const pct = Math.min(100, Math.round((usage.ratio || 0) * 1000) / 10);
  const bar = box.querySelector('.a17-storage-bar span');
  if (bar) bar.style.width = pct + '%';
  box.classList.toggle('is-warn', (usage.ratio || 0) >= WARN_RATIO);
  const text = document.getElementById('a17StorageText');
  if (text) {
    text.textContent = `${x('storage.title')} · ${x('storage.used', {
      used: fmtBytes(usage.used || 0, lang),
      cap: fmtBytes(usage.cap || CAP_BYTES, lang),
      n: fmtNum(usage.count || 0, lang)
    })} (${pct}%)`;
  }
  const note = document.getElementById('a17StorageNote');
  if (note && (usage.ratio || 0) < WARN_RATIO) { note.hidden = true; note.textContent = ''; }
  const be = document.getElementById('a17BundleExport');
  if (be) be.textContent = x('bundle.export');
  const bi = document.getElementById('a17BundleImport');
  if (bi) bi.textContent = x('bundle.import');
  renderProtection();
}

// ---------- durable storage protection card ----------
// One place that says, plainly: the library is on this device only, this is
// when it was last backed up, and this is what keeps the browser from clearing
// it. No reassurance the app cannot keep.
function renderProtection() {
  const section = document.getElementById('library');
  if (!section) return;
  const lang = state.lang;
  let box = document.getElementById('a17Protect');
  if (!box) {
    box = document.createElement('div');
    box.id = 'a17Protect';
    box.className = 'a17-protect';
    box.style.cssText = 'margin:14px 0 6px;padding:14px 16px;border:1px solid var(--line);border-radius:12px;background:#fff';
    const anchor = document.getElementById('a17Bundle') || document.getElementById('a17Storage');
    if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(box, anchor.nextSibling);
    else section.appendChild(box);
  }
  const scope = libraryScope();
  box.innerHTML = '';
  const add = (text, cls, tag) => {
    const p = document.createElement(tag || 'p');
    if (cls) p.className = cls;
    p.textContent = text;
    p.style.margin = '0 0 6px';
    box.appendChild(p);
    return p;
  };
  const button = (label, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ghost-btn';
    b.textContent = label;
    b.style.marginInlineEnd = '8px';
    b.addEventListener('click', onClick);
    box.appendChild(b);
    return b;
  };

  const head = add(t(lang, 'lib.protectTitle'), 'hint');
  head.style.fontWeight = '600';
  add(t(lang, 'lib.deviceOnly'));

  if (scope.persisted) {
    add(t(lang, 'lib.persistGranted'));
  } else if (scope.supported === false) {
    add(t(lang, 'lib.persistUnsupported'));
  } else {
    add(t(lang, 'lib.persistAsk'));
    button(t(lang, 'lib.persistAskBtn'), async () => {
      const res = await requestPersistentStorage({ force: true });
      renderStorageMeter();
      toast(res && res.persisted ? t(state.lang, 'lib.persistGranted') : t(state.lang, 'lib.persistUnsupported'));
    });
  }

  const when = scope.backupAt ? fmtStamp(scope.backupAt, lang) : '';
  add(when ? t(lang, 'lib.backupAt', { when }) : t(lang, 'lib.backupNever'));
  button(t(lang, 'lib.backupNow'), async () => {
    await doExportBundle();
    renderStorageMeter();
  });

  if (!isStandalone()) {
    const h2 = add(t(lang, 'lib.installTitle'));
    h2.style.fontWeight = '600';
    h2.style.marginTop = '10px';
    add(t(lang, 'lib.installBody'));
    if (canPromptInstall()) {
      button(t(lang, 'lib.installBtn'), async () => {
        await promptInstall();
        renderStorageMeter();
      });
    } else if (isIosSafari()) {
      add(t(lang, 'lib.installIosBody'));
    }
  }
  if (isIosSafari()) add(t(lang, 'lib.persistIos'));
}

// ---------- values table: a row the student does not trust can go ----------
// The table is drawn by render.js; the delete control is attached here so the
// table stays one component and the action lives with the app's state.
let valueObserver = null;

function wireValueDeletes() {
  const panels = document.getElementById('panels');
  if (!panels) return;
  if (panels.dataset.a17DelBound !== '1') {
    panels.dataset.a17DelBound = '1';
    panels.addEventListener('click', onValueRowDelete);
  }
  if (!valueObserver && typeof MutationObserver !== 'undefined') {
    valueObserver = new MutationObserver(() => tagValueRows());
    valueObserver.observe(panels, { childList: true, subtree: true });
  }
  tagValueRows();
}

function tagValueRows() {
  const rows = state.outputs && state.outputs.values;
  if (!Array.isArray(rows) || !rows.length) return;
  const table = document.querySelector('#panels table');
  if (!table) return;
  const headRow = table.querySelector('thead tr');
  if (headRow && headRow.dataset.a17Tagged !== '1') {
    headRow.dataset.a17Tagged = '1';
    const th = document.createElement('th');
    th.setAttribute('aria-label', t(state.lang, 'values.deleteRow'));
    th.style.padding = '8px 6px';
    th.style.borderBottom = '1px solid var(--line-strong)';
    headRow.appendChild(th);
  }
  const trs = table.querySelectorAll('tbody tr');
  Array.prototype.forEach.call(trs, (tr, i) => {
    if (tr.dataset.a17Tagged === '1' || i >= rows.length) return;
    tr.dataset.a17Tagged = '1';
    const td = document.createElement('td');
    td.style.padding = '8px 6px';
    td.style.borderBottom = '1px solid var(--line)';
    td.style.verticalAlign = 'top';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiet-btn icon-only';
    btn.dataset.a17Del = String(i);
    btn.title = t(state.lang, 'values.deleteRow');
    btn.setAttribute('aria-label', t(state.lang, 'values.deleteRow'));
    btn.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-trash"/></svg>';
    td.appendChild(btn);
    tr.appendChild(td);
  });
}

async function onValueRowDelete(ev) {
  const target = ev.target && ev.target.closest ? ev.target.closest('[data-a17-del]') : null;
  if (!target) return;
  const idx = Number(target.dataset.a17Del);
  const rows = state.outputs && state.outputs.values;
  if (!Array.isArray(rows) || !Number.isInteger(idx) || idx < 0 || idx >= rows.length) return;
  rows.splice(idx, 1);
  renderResultsWired();
  toast(t(state.lang, 'values.deleted'));
  if (state.lecture && state.lecture.id && state.lastSavedAt) {
    try { await saveToLibrary(); } catch (e) { /* the table change stays on screen either way */ }
  }
}

function renderResultsWired() {
  renderResults(state);
  wireValueDeletes();
}

function warnLowSpace() {
  const lang = state.lang;
  const victim = evictionCandidate();
  const note = document.getElementById('a17StorageNote');
  if (!note) return;
  if (!victim) { note.hidden = true; return; }
  note.textContent = x('storage.warn', {
    title: victim.title,
    size: fmtBytes(victim.bytes, lang)
  });
  note.hidden = false;
}

async function doExportBundle() {
  try {
    const rows = await listFull();
    if (!rows.length) { toast(x('bundle.empty')); return; }
    const { blob } = await exportBundle(rows);
    const name = `مكتبة-مداراسة-${new Date().toISOString().slice(0, 10)}.zip`;
    downloadBlob(name, blob);
    toast(x('bundle.exported', { n: fmtNum(rows.length, state.lang) }));
  } catch (e) {
    toast(x('bundle.bad'));
  }
}

async function doImportBundle(ev) {
  const input = ev && ev.target;
  const file = input && input.files && input.files[0];
  if (!file) return;
  try {
    const res = await importBundle(file);
    renderLibrary();
    renderStorageMeter();
    toast(x('bundle.imported', {
      n: fmtNum(res.imported, state.lang),
      s: fmtNum(res.skipped, state.lang),
      f: fmtNum(res.failed.length, state.lang)
    }));
  } catch (e) {
    const code = (e && e.code) || 'bundle.bad';
    toast(x(code === 'bundle.bad' ? 'bundle.bad' : code));
  } finally {
    if (input) input.value = '';
  }
}

// ---------- exports ----------
// Every export button exports every produced output; the labels say so and the toast
// reports the real number instead of a fixed one.
function labelExports() {
  const all = x('export.all');
  const setLabel = (id, text, title) => {
    const el = $(id);
    if (!el) return;
    const span = el.querySelector('span');
    if (span) span.textContent = text; else el.textContent = text;
    if (title) el.setAttribute('title', title);
  };
  setLabel('expMd', `Markdown — ${all}`, all);
  setLabel('expDocx', `Word — ${all}`, all);
  setLabel('expPdf', x('export.pdf.text'), x('export.pdf.text'));
  setLabel('expPrint', t(state.lang, 'export.print'), t(state.lang, 'export.print'));
  setLabel('expAll', `${t(state.lang, 'export.all')} (.zip)`);
}

function writtenList(names) {
  return (names || []).join('، ');
}

async function doExport(format) {
  if (!state.outputs || !state.activeKeys.length) { toast(x('export.none')); return; }
  flushPreviewEdit();
  const keys = exportableKeys(state, state.activeKeys);
  if (!keys.length) { toast(x('export.none')); return; }
  try {
    const res = await exportOne(state, keys, format);
    if (res.kind === 'pdf-image') {
      toast(x('export.pdf.image'));
      return;
    }
    if (state.staleOutputs) { toast(x('stale.outputs')); return; }
    toast(x('export.count', {
      n: fmtNum(res.count, state.lang),
      list: writtenList(res.names)
    }), t(state.lang, 'export.print'), () => window.print());
  } catch (e) {
    toast(t(state.lang, 'toast.exportFailed'));
  }
}

async function doExportAll() {
  if (!state.outputs || !state.activeKeys.length) { toast(x('export.none')); return; }
  flushPreviewEdit();
  const keys = exportableKeys(state, state.activeKeys);
  if (!keys.length) { toast(x('export.none')); return; }
  try {
    const res = await exportAllZip(state, keys);
    toast(x('export.count', { n: fmtNum(res.count, state.lang), list: writtenList(res.names) }));
  } catch (e) {
    toast(t(state.lang, 'toast.exportFailed'));
  }
}

// ---------- draft autosave and the leave guard ----------
let autosaveTimer = null;
let previewTimer = null;

function setDirty(v) { state.dirty = !!v; }

function scheduleAutosave() {
  setDirty(true);
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => { saveDraftNow(); }, 1200);
}

async function saveDraftNow() {
  if (!state.lecture || !state.lecture.text) return;
  const draft = {
    savedAt: Date.now(),
    title: libraryTitle(state.lecture),
    lecture: {
      id: state.lecture.id,
      title: state.lecture.title,
      text: state.lecture.text,
      blocks: state.lecture.blocks,
      sections: [],
      source: state.lecture.source,
      createdAt: state.lecture.createdAt
    },
    outputs: state.outputs,
    meta: state.meta,
    activeKeys: state.activeKeys,
    mode: state.mode,
    staleOutputs: state.staleOutputs
  };
  await saveDraft(draft);
}

async function maybeRestoreDraft() {
  const pointer = draftPointer();
  if (!pointer || !pointer.chars) return;
  if (Date.now() - (pointer.savedAt || 0) > 7 * 24 * 3600 * 1000) return;
  toast(x('draft.found', {
    when: fmtStamp(pointer.savedAt, state.lang),
    title: pointer.title || t(state.lang, 'brand'),
    chars: fmtNum(pointer.chars, state.lang)
  }), x('draft.restore'), restoreDraft);
}

async function restoreDraft() {
  const draft = await loadDraft();
  if (!draft || !draft.lecture) return;
  state.lecture = {
    id: draft.lecture.id,
    title: draft.lecture.title,
    text: draft.lecture.text || '',
    blocks: draft.lecture.blocks || [],
    sections: [],
    source: draft.lecture.source,
    createdAt: draft.lecture.createdAt
  };
  state.lecture.sections = chunkBlocks(state.lecture.blocks, 1);
  state.outputs = draft.outputs || {};
  state.meta = draft.meta || { mode: draft.mode || 'local', sections: 1 };
  state.activeKeys = (draft.activeKeys && draft.activeKeys.length)
    ? draft.activeKeys.filter((k) => OUTPUT_KEYS.includes(k))
    : OUTPUT_KEYS.filter((k) => outputCount(k, state.outputs) > 0);
  showExtracted();
  if (state.activeKeys.length) {
    renderResultsWired();
    if (draft.staleOutputs) markOutputsStale();
  }
  setDirty(true);
}

function guardLeave() {
  window.addEventListener('beforeunload', (e) => {
    if (!state.dirty || !state.lecture) return undefined;
    saveDraftNow();
    e.preventDefault();
    e.returnValue = x('draft.leave');
    return e.returnValue;
  });
}

// ---------- wiring ----------
function wire() {
  $('langToggle').addEventListener('click', () => {
    state.lang = state.lang === 'ar' ? 'en' : 'ar';
    saveSettings();
    applyLang();
  });
  $('settingsBtn').addEventListener('click', openSettings);
  $('settingsClose').addEventListener('click', closeSettings);
  $('settingsCancel').addEventListener('click', closeSettings);
  $('settingsSave').addEventListener('click', saveSettingsFromForm);
  $('settingsModal').addEventListener('click', (e) => { if (e.target === $('settingsModal')) closeSettings(); });
  $('provSelect').addEventListener('change', () => {
    const preset = presetOf($('provSelect').value);
    $('baseUrl').value = preset.base;
    $('modelName').value = preset.model;
    const help = $('providerHelp');
    help.textContent = t(state.lang, preset.help);
    if (preset.keyUrl) {
      help.innerHTML = `${esc(t(state.lang, preset.help))} <a href="${preset.keyUrl}" target="_blank" rel="noopener">${esc(t(state.lang, 'settings.getKey'))}</a>`;
    }
  });

  $('tabUpload').addEventListener('click', () => switchTab('upload'));
  $('tabPaste').addEventListener('click', () => switchTab('paste'));
  $('resetBtn').addEventListener('click', resetCard);
  $('brandHome').addEventListener('click', (e) => { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); });

  const dz = $('dropzone');
  dz.addEventListener('click', () => $('fileInput').click());
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } });
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('is-over'); }));
  dz.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  $('ocrBtn').addEventListener('click', async () => {
    const file = state.sourceFile;
    if (!file) return;
    const btn = $('ocrBtn');
    const note = $('ocrNote');
    btn.disabled = true;
    note.hidden = false;
    note.textContent = state.lang === 'ar' ? 'جاري قراءة الصفحات صورًا…' : 'Reading the pages as images…';
    try {
      const res = await extractWithOcr(file, {
        onStatus: (i, n) => { note.textContent = state.lang === 'ar' ? `قراءة الصفحة ${fmtNum(i, state.lang)} من ${fmtNum(n, state.lang)}…` : `Page ${i} of ${n}…`; }
      });
      state.lecture = res;
      showExtracted();
      const unread = res.ocr && res.ocr.unreadPages && res.ocr.unreadPages.length;
      note.hidden = false;
      note.textContent = state.lang === 'ar'
        ? `قُرئ ${fmtNum(res.ocr.pagesRead, state.lang)} صفحة، ${fmtNum(res.ocr.chars, state.lang)} حرفًا` + (unread ? ` — ${fmtNum(unread, state.lang)} صفحة لم تُقرأ` : ' — راجع النص قبل المعالجة')
        : `${res.ocr.pagesRead} pages read, ${res.ocr.chars} characters` + (unread ? ` — ${unread} page(s) could not be read` : ' — review the text before processing');
    } catch (e) {
      note.textContent = e.code === 'ocr.noEngine'
        ? (state.lang === 'ar' ? 'محرك القراءة مش محفوظ على الجهاز. بعد أول زيارة، المحاضرات العربية تشتغل أوفلاين؛ أول صفحة إنجليزية محتاجة اتصال مرة واحدة.' : 'The reading engine is not cached on this device. After one visit, Arabic lectures work offline; the first English page needs one online visit.')
        : (state.lang === 'ar' ? 'تعذّرت قراءة الملف صورًا.' : 'The file could not be read as images.');
    } finally {
      btn.disabled = false;
    }
  });
  $('fileInput').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) handleFile(f);
  });
  $('sampleBtnUpload').addEventListener('click', loadSample);
  $('sampleBtnPaste').addEventListener('click', () => { $('pasteArea').value = SAMPLE_TEXT; handlePaste(); });
  $('extractBtn').addEventListener('click', handlePaste);
  $('pasteArea').addEventListener('input', () => clearError('errPaste'));

  $('previewToggle').addEventListener('click', () => {
    const open = $('previewToggle').getAttribute('aria-expanded') === 'true';
    $('previewToggle').setAttribute('aria-expanded', open ? 'false' : 'true');
    $('previewWrap').hidden = open;
  });
  $('previewArea').addEventListener('input', () => {
    if (!state.lecture) return;
    const value = $('previewArea').value;
    state.lecture.text = value;
    previewDirty = true;
    updateMetaLine();
    scheduleAutosave();
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => { previewTimer = null; if (previewDirty) applyPreviewEdit($('previewArea').value); }, 120);
  });
  $('previewArea').addEventListener('blur', () => flushPreviewEdit());
  $('titleInput').addEventListener('input', () => {
    if (!state.lecture) return;
    state.lecture.title = $('titleInput').value.trim();
    scheduleAutosave();
  });
  document.querySelectorAll('.mode-opt').forEach((b) => {
    b.addEventListener('click', () => {
      if (b.dataset.mode === 'provider' && !state.settings.apiKey && !isKeylessProvider()) {
        setMode('provider');
        openSettings();
        return;
      }
      setMode(b.dataset.mode);
    });
  });
  $('processBtn').addEventListener('click', startProcessing);

  $('expMd').addEventListener('click', () => doExport('md'));
  $('expDocx').addEventListener('click', () => doExport('docx'));
  $('expPdf').addEventListener('click', () => doExport('pdf'));
  $('expPrint').addEventListener('click', () => window.print());
  $('expAll').addEventListener('click', doExportAll);

  $('libSearch').addEventListener('input', renderLibrary);
  $('navHow').addEventListener('click', () => $('how').scrollIntoView({ behavior: 'smooth' }));
  $('navLib').addEventListener('click', () => $('library').scrollIntoView({ behavior: 'smooth' }));
  ensureCameraButton();

  // Durable storage: ask once at start, and again whenever the browser offers to
  // install the app (a standalone app is kept differently from a tab).
  watchInstallPrompt();
  window.addEventListener('a17-install-available', () => { renderStorageMeter(); });
  requestPersistentStorage().then(() => { renderStorageMeter(); }).catch(() => {});

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('settingsModal').hidden) closeSettings();
      if (!$('consentModal').hidden) $('consentCancel').click();
      const c = document.getElementById('a17Confirm');
      if (c && !c.hidden) { const btn = document.getElementById('a17ConfirmCancel'); if (btn) btn.click(); }
    }
  });
}

const NAV_IDS = ['navHow', 'navLib'];

function applyMobileNav() {
  const narrow = window.matchMedia('(max-width: 767px)').matches;
  NAV_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (narrow) {
      el.style.display = 'inline-flex';
      el.style.alignItems = 'center';
      el.style.justifyContent = 'center';
      el.style.minHeight = '44px';
      el.style.paddingInline = '10px';
    } else {
      el.style.display = '';
      el.style.alignItems = '';
      el.style.justifyContent = '';
      el.style.minHeight = '';
      el.style.paddingInline = '';
    }
  });
}

// ---------- 2) touch targets on the buttons this shell injects ----------
function applyTouchTargets() {
  ['a17BundleExport', 'a17BundleImport', 'a17CameraBtn'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.minHeight = '44px';
    el.style.display = 'inline-flex';
    el.style.alignItems = 'center';
    el.style.justifyContent = 'center';
    el.style.paddingInline = '16px';
  });
}

// ---------- 3) reading text at 16px ----------
// Paragraph copy ships at .8rem (12.8px) in several places, each from its own rule, so a
// rule aimed at a container cannot lift it: the paragraph's own font-size wins. A list of
// class names only covers the ones someone remembered, so the floor is applied to what the
// element is - every paragraph, whatever class it carries - plus the text being read.
//
// This runs from a MutationObserver, so it must stay cheap: a paragraph is measured once
// and then marked, and the selector skips the marked ones. Measuring every paragraph of a
// 200-page lecture on every pass is what turns a 120ms debounce into a stalled main thread,
// which is how a control can appear to do nothing at all.
const TYPED_ATTR = 'data-a17-fs';

function isParagraphCopy(el) {
  if (!el || el.tagName !== 'P') return false;
  return (el.textContent || '').trim().length >= 20;
}

function raiseTo16(el) {
  if (!el || el.getAttribute(TYPED_ATTR)) return;
  if (parseFloat(getComputedStyle(el).fontSize) < 16) el.style.fontSize = '16px';
  el.setAttribute(TYPED_ATTR, '1');
}

function applyTypeScale() {
  const untyped = `p:not([${TYPED_ATTR}])`;
  const list = document.querySelectorAll(untyped);
  for (let i = 0; i < list.length; i++) {
    if (isParagraphCopy(list[i])) raiseTo16(list[i]);
  }
  // The preview is the lecture text itself, in a textarea rather than a paragraph.
  const preview = document.getElementById('previewArea');
  if (preview) raiseTo16(preview);
}

let layoutTimer = null;
function applyLayoutFixes() {
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(() => {
    // A layout fix must never take the page down with it: this runs on every DOM change.
    try {
      applyMobileNav();
      applyTouchTargets();
      applyTypeScale();
    } catch (e) { /* a broken fix stays a broken fix, not a broken app */ }
  }, 120);
}

function watchLayout() {
  applyLayoutFixes();
  window.addEventListener('resize', applyLayoutFixes);
  window.addEventListener('orientationchange', applyLayoutFixes);
  if (typeof MutationObserver === 'function') {
    const obs = new MutationObserver(() => applyLayoutFixes());
    obs.observe(document.body, { childList: true, subtree: true });
  }
}

function registerSw() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

async function init() {
  loadSettings();
  wire();
  applyLang();
  switchTab('upload');
  setMode('local');
  renderLibrary();
  renderStorageMeter();
  guardLeave();
  watchLayout();
  maybeRestoreDraft();
  registerSw();
  try {
    const moved = await migrateLegacyLibrary();
    if (moved && moved.migrated) {
      renderLibrary();
      renderStorageMeter();
      toast(x('storage.migrated', { n: fmtNum(moved.migrated, state.lang) }));
    }
  } catch (e) { /* the old library stays where it is */ }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
