// Provider layer v2: Gemini, Groq, OpenAI, the free Mudarasa gateway and any
// OpenAI-compatible endpoint.
//
// Rules this file enforces:
//  - A key never travels in a URL. Gemini gets `x-goog-api-key`, everything else
//    gets `Authorization: Bearer`. Nothing here ever logs a URL or a key, and
//    every error body is redacted before it reaches the UI.
//  - "Custom" endpoints go through a domain allowlist. A host we do not know
//    needs an explicit, stored grant from the user before a key is sent to it.
//  - Model ids are discovered at runtime from `/models`; the baked-in ids are
//    only a last resort, so a provider renaming a model does not break the app.
//  - The free gateway answers for itself (CORS, per-IP limits, provider
//    rotation on 429). Cloudflare Workers AI is deliberately not called from
//    the page: it does not send CORS headers.

const LS_HOSTS = 'a17.customHosts.v1';
const LS_MODELS = 'a17.models.v1';

export const GATEWAY_TRIAL_MAX_CHARS = 3000;

// The free gateway stays out of the provider list until a real Worker is
// deployed. Flip `enabled` and paste the Worker URL only after a real request
// against it came back green: a menu entry that cannot work is worse than no
// entry at all.
export const GATEWAY = {
  enabled: false,
  base: '',
  accessCode: ''
};

export function gatewayReady() {
  const base = String(GATEWAY.base || '');
  return !!(GATEWAY.enabled && /^https:[/]{2}[a-z0-9.-]+[.]workers[.]dev[/]v1[/]?$/i.test(base));
}

export function visiblePresets() {
  return PRESETS.filter((p) => p.id !== 'gateway' || gatewayReady());
}

// A stored setting can point at a provider that is no longer offered.
export function normalizeSettings(settings) {
  const s = Object.assign({}, settings || {});
  if (s.provider === 'gateway' && !gatewayReady()) s.provider = 'gemini';
  if (s.provider === 'gateway') s.baseUrl = '';
  return s;
}
const MODEL_CACHE_MS = 6 * 60 * 60 * 1000;

// Hosts we already know are model providers: allowed without a grant.
export const KNOWN_HOSTS = {
  'generativelanguage.googleapis.com': 'Google Gemini',
  'api.groq.com': 'Groq',
  'api.openai.com': 'OpenAI',
  'api.mistral.ai': 'Mistral',
  'openrouter.ai': 'OpenRouter',
  'api.cohere.ai': 'Cohere',
  'api.together.xyz': 'Together',
  'api.deepseek.com': 'DeepSeek',
  'api.fireworks.ai': 'Fireworks',
  'api.x.ai': 'xAI',
  'api.perplexity.ai': 'Perplexity'
};

export const PRESETS = [
  {
    id: 'gateway', label: 'بوابة مُداراسة المجانية', kind: 'gateway',
    base: '',
    model: 'auto',
    keyUrl: '',
    help: 'settings.helpGateway',
    hidden: true,
    trialMaxChars: GATEWAY_TRIAL_MAX_CHARS
  },
  {
    id: 'gemini', label: 'Google Gemini', kind: 'gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    model: '',
    fallbackModel: 'gemini-3.8-flash',
    keyUrl: 'https://aistudio.google.com/app/apikey',
    help: 'settings.helpGemini',
    prefer: [/flash-lite/i, /flash/i, /pro/i],
    deny: /embedding|aqa|imagen|veo|tts|image|live|native-audio|computer-use|robotics|gemma/i,
    // every current Gemini flash/pro reads images; only the image *generators*
    // are excluded here
    visionPrefer: [/flash-lite/i, /flash/i, /pro/i, /gemini/i],
    visionDeny: /embedding|aqa|imagen|veo|tts|live|native-audio|computer-use|robotics|nano-banana|image/i
  },
  {
    id: 'groq', label: 'Groq', kind: 'openai',
    base: 'https://api.groq.com/openai/v1',
    model: '',
    fallbackModel: 'openai/gpt-oss-20b',
    keyUrl: 'https://console.groq.com/keys',
    help: 'settings.helpGroq',
    prefer: [/gpt-oss-20b/i, /llama-3\.1-8b-instant/i, /gpt-oss-120b/i, /llama/i],
    deny: /whisper|tts|guard|embed|vision|distil-whisper|playai/i,
    visionPrefer: [/llama-4.*(scout|maverick)/i, /maverick/i, /scout/i, /llama-4/i],
    visionDeny: /whisper|tts|guard|embed|distil-whisper|playai|instant|gpt-oss/i
  },
  {
    id: 'openai', label: 'OpenAI', kind: 'openai',
    base: 'https://api.openai.com/v1',
    model: '',
    fallbackModel: 'gpt-4o-mini',
    keyUrl: 'https://platform.openai.com/account/api-keys',
    help: 'settings.helpOpenai',
    prefer: [/mini/i, /nano/i, /^gpt-4/i, /^gpt/i],
    deny: /embed|tts|whisper|dall|moderation|image|audio|realtime|transcribe|sora/i,
    visionPrefer: [/^gpt-4o/i, /^gpt-4\.1/i, /^gpt-5/i, /^o4/i, /^o3/i, /vision/i],
    visionDeny: /embed|tts|whisper|dall|moderation|audio|realtime|transcribe|sora|image-1|search/i
  },
  {
    id: 'custom', label: 'مخصص — OpenAI-compatible', kind: 'openai',
    base: '', model: '',
    keyUrl: '',
    help: 'settings.helpCustom',
    allowlist: true
  }
];

export function presetOf(id) {
  return PRESETS.find((p) => p.id === id) || PRESETS[0];
}

export class ProviderError extends Error {
  constructor(code, vars) { super(code); this.code = code; this.vars = vars || {}; }
}

const SYSTEM = 'أنت مساعد مذاكرة يعمل بالعربية الفصحى. تلتزم بالنص المعطى ولا تخترع معلومات ليست فيه. '
  + 'تخرج JSON صحيحًا فقط، بلا أي نص قبله أو بعده، وبلا علامات تنسيق.';

// ---------- Arabic reasons ----------
// Every failure the provider layer can produce, explained in plain Arabic so the
// UI never has to show a bare status code.
export const ERR_AR = {
  'err.noKey': 'مفيش مفتاح محفوظ. الصق مفتاحًا في الإعدادات، أو اختار البوابة المجانية من قائمة المزوّد.',
  'err.customHost': 'النطاق «{host}» مش في قائمة النطاقات المسموحة، ولو كمّلت هيتبعتله مفتاحك. لو واثق فيه، اسمح له مرة واحدة من الإعدادات.',
  'err.customHttp': 'العنوان «{host}» مش مؤمّن (http). المفتاح كان هيسير مكشوف على الشبكة. استخدم https، أو localhost للتجربة المحلية.',
  'err.baseUrl': 'رابط الواجهة غلط — المزوّد رد 404. اتأكد إن الرابط صح وبيوقف عند /v1 (مثال: https://api.groq.com/openai/v1).',
  'err.modelMissing': 'المزوّد مش لاقي الموديل «{model}». من الموديلات المتاحة عنده: {models}. اختار واحد منهم من الإعدادات.',
  'err.modelNone': 'المزوّد رد بقائمة موديلات مفيهاش موديل نصّي يصلح. اتأكد إن المفتاح بيتاع حساب فيه صلاحية على الموديلات.',
  'err.networkCors': 'المتصفح مقدرش يوصل للمزوّد. أشهر سبب: النطاق مش سامح للمتصفح (CORS)، أو النت مقطوع. جرّب البوابة المجانية لو المزوّد مش سامح للمتصفح.',
  'err.auth': 'المزوّد رفض المفتاح ({detail}). اتأكد إن المفتاح صح وكامل، وإن الحساب عليه صلاحية على الموديل.',
  'err.http': 'المزوّد رفض الطلب (رمز {code}). {detail}',
  'err.ratelimit': 'المزوّد مشغول أو وصلت لحد الطلبات (429). استنى دقيقة وجرّب تاني، أو حوّل على مزوّد تاني.',
  'err.trialLimit': 'وصلت لحد التجربة المجانية ({perDay} طلبات في اليوم). جرّب بكرة، أو حط مفتاحك الخاص.',
  'err.trialCharLimit': 'وضع التجريب المجاني بياخد محاضرة لحد {max} حرف. للمحاضرات الأطول استخدم وضع المفتاح.',
  'err.gatewayDown': 'البوابة المجانية مش متاحة دلوقتي ({detail}). جرّب بعد شوية أو استخدم مفتاحك.',
  'err.gatewayUrl': 'رابط البوابة لسه افتراضي. حط رابط الـ Worker بتاعك من الإعدادات.',
  'err.gatewayDisabled': 'البوابة المجانية لسه مش منشورة، فمش ظاهرة في القائمة. استخدم مفتاحك، أو استنى ما تتفتح.',
  'err.noVisionModel': 'المزوّد ده مفيهوش موديل بيقرا صور عند حسابك (المتاح: {models}). قراءة الصور هتتم بمحرك الجهاز لوحده، أو غيّر المزوّد لمزوّد عنده موديل رؤية.',
  'err.parse': 'المزوّد رد برد غير مفهوم. جرّب تاني، أو غيّر الموديل.',
  'err.other': 'حصل خطأ أثناء المعالجة. جرّب تاني.',
  'err.aborted': 'أُلغي الطلب.'
};

export function errorText(code, vars, lang) {
  const ar = ERR_AR[code] || ERR_AR.err.other;
  if (lang !== 'en') return fill(ar, vars);
  const en = {
    'err.noKey': 'No key saved. Paste a key in settings, or use the free gateway.',
    'err.customHost': 'The host “{host}” is not on the allowlist and would receive your key. Allow it once in settings if you trust it.',
    'err.customHttp': '“{host}” is not secure (http); the key would travel in the clear. Use https, or localhost for local testing.',
    'err.baseUrl': 'The base URL looks wrong — the provider answered 404. Check it ends at /v1.',
    'err.modelMissing': 'The provider does not know the model “{model}”. Available: {models}. Pick one in settings.',
    'err.modelNone': 'The provider listed no usable text model for this key.',
    'err.networkCors': 'The browser could not reach the provider. Usually CORS, or the connection is down. Try the free gateway.',
    'err.auth': 'The provider rejected the key ({detail}).',
    'err.http': 'The provider rejected the request (code {code}). {detail}',
    'err.ratelimit': 'The provider is rate-limiting (429). Wait a minute or switch provider.',
    'err.trialLimit': 'The free trial limit is used up ({perDay} requests a day). Try tomorrow, or use your own key.',
    'err.trialCharLimit': 'Trial mode takes lectures up to {max} characters. Use key mode for longer ones.',
    'err.gatewayDown': 'The free gateway is unavailable ({detail}). Try later or use your own key.',
    'err.gatewayUrl': 'The gateway URL is still the placeholder. Paste your Worker URL in settings.',
    'err.gatewayDisabled': 'The free gateway is not deployed yet, so it is not offered. Use your own key, or wait for it to open.',
    'err.noVisionModel': 'This provider has no image-reading model on your account (available: {models}). The page will be read by the on-device engine only, or switch to a provider with a vision model.',
    'err.parse': 'The provider returned an unreadable response. Try again or change the model.',
    'err.other': 'Something went wrong. Try again.',
    'err.aborted': 'Request cancelled.'
  };
  return fill(en[code] || en['err.other'], vars);
}

function fill(s, vars) {
  if (!vars) return s;
  let out = s;
  for (const k of Object.keys(vars)) {
    if (vars[k] === undefined || vars[k] === null || vars[k] === '') continue;
    out = out.split('{' + k + '}').join(String(vars[k]));
  }
  return out.replace(/\s*\(\s*\)/g, '').replace(/\{[a-zA-Z]+\}/g, '—').trim();
}

// ---------- key hygiene ----------
// Anything that leaves this module (error text, detail, a log line) passes
// through here first, so a provider that echoes the key back cannot leak it.
export function redact(text, settings) {
  let s = String(text == null ? '' : text);
  const key = settings && settings.apiKey ? String(settings.apiKey) : '';
  s = s.replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"']*/gi, '$1[محذوف]');
  if (key && key.length >= 6) s = s.split(key).join('[المفتاح محذوف]');
  s = s.replace(/((?:x-goog-api-key|authorization)\s*[:=]\s*)(bearer\s+)?[A-Za-z0-9._\-]{8,}/gi, '$1$2[محذوف]');
  s = s.replace(/AIza[0-9A-Za-z._\-]{20,}/g, '[محذوف]');
  s = s.replace(/gsk_[A-Za-z0-9]{10,}/g, '[محذوف]');
  s = s.replace(/sk-[A-Za-z0-9._\-]{10,}/g, '[محذوف]');
  return s;
}

function detailOf(text, settings) {
  return redact(String(text || '').slice(0, 400), settings);
}

// A base URL pasted with `?key=…` would put the key back in the URL. Strip it
// and tell the caller so the UI can say what it did.
export function sanitizeBaseUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return { base: '', removed: [] };
  const removed = [];
  let base = value;
  try {
    const u = new URL(value);
    for (const name of Array.from(u.searchParams.keys())) {
      if (/key|token|auth|secret/i.test(name)) {
        removed.push(name);
        u.searchParams.delete(name);
      }
    }
    if (removed.length) base = u.toString().replace(/\?$/, '');
  } catch (e) {
    const m = /^(.*?)\?(.*)$/.exec(value);
    if (m && /key|token|auth|secret/i.test(m[2])) {
      removed.push('query');
      base = m[1];
    }
  }
  return { base, removed };
}

// ---------- custom endpoint allowlist ----------
export function hostOf(baseUrl) {
  try { return new URL(baseUrl).hostname.toLowerCase(); } catch (e) { return ''; }
}

function readGrants() {
  try {
    const raw = localStorage.getItem(LS_HOSTS);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

function writeGrants(arr) {
  try { localStorage.setItem(LS_HOSTS, JSON.stringify(Array.from(new Set(arr)).slice(0, 50))); }
  catch (e) { /* storage full: the grant simply does not persist */ }
}

export function grantedHosts() { return readGrants(); }

export function grantHost(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return false;
  const arr = readGrants();
  if (!arr.includes(h)) { arr.push(h); writeGrants(arr); }
  return true;
}

export function revokeHost(host) {
  writeGrants(readGrants().filter((h) => h !== String(host || '').toLowerCase()));
}

// What happens if the user picks this base URL: allowed, known, or needs a grant.
export function classifyEndpoint(baseUrl) {
  const raw = String(baseUrl || '').trim();
  if (!raw) return { ok: false, code: 'err.baseUrl', host: '' };
  let u;
  try { u = new URL(raw); } catch (e) { return { ok: false, code: 'err.baseUrl', host: '' }; }
  const host = u.hostname.toLowerCase();
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');
  if (u.protocol !== 'https:' && !local) return { ok: false, code: 'err.customHttp', host, https: false, local };
  const known = Object.prototype.hasOwnProperty.call(KNOWN_HOSTS, host) || host.endsWith('.workers.dev');
  const granted = readGrants().includes(host);
  return { ok: known || granted || local, code: known || granted || local ? '' : 'err.customHost', host, https: u.protocol === 'https:', local, known, granted };
}

export function needsCustomConsent(baseUrl) {
  const c = classifyEndpoint(baseUrl);
  return !c.ok && c.code === 'err.customHost' ? c : null;
}

function assertEndpointAllowed(baseUrl) {
  const c = classifyEndpoint(baseUrl);
  if (!c.ok) throw new ProviderError(c.code, { host: c.host });
  return c;
}

// ---------- request plumbing ----------
function baseOf(settings, preset) {
  const chosen = preset.id === 'gateway'
    ? (GATEWAY.base || settings.baseUrl || preset.base)
    : (settings.baseUrl || preset.base);
  return sanitizeBaseUrl(chosen).base.replace(/\/+$/, '');
}

function headersFor(settings, preset, kind) {
  if (preset.id === 'gateway') {
    const h = { 'Content-Type': 'application/json' };
    if (settings.accessCode) h['x-mdr-access'] = settings.accessCode;
    return h;
  }
  if (kind === 'gemini') return { 'Content-Type': 'application/json', 'x-goog-api-key': settings.apiKey };
  return settings.apiKey
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.apiKey}` }
    : { 'Content-Type': 'application/json' };
}

function mapStatus(status, body, settings, ctx) {
  const detail = detailOf(body, settings);
  if (status === 401 || status === 403) return new ProviderError('err.auth', { detail });
  if (status === 429) {
    const wait = ctx && ctx.retryAfter;
    return new ProviderError(ctx && ctx.trial ? 'err.trialLimit' : 'err.ratelimit', { perDay: (ctx && ctx.perDay) || 3, wait });
  }
  if (status === 404) return new ProviderError('err.baseUrl', { detail });
  if (status === 400 || status === 422) {
    if (/(api[ _-]?key|token|credential)[^.]{0,40}(not valid|invalid|expired|missing|required)/i.test(detail)
      || /(invalid|incorrect)[^.]{0,20}(api[ _-]?key|key)/i.test(detail)) {
      return new ProviderError('err.auth', { detail });
    }
    if (/model/i.test(detail) && /(not found|does not exist|unknown|invalid model|no such)/i.test(detail)) {
      return new ProviderError('err.modelMissing', { model: ctx && ctx.model, models: (ctx && ctx.available || []).slice(0, 6).join('، ') });
    }
    return new ProviderError('err.http', { code: status, detail });
  }
  if (status === 413) return new ProviderError('err.trialCharLimit', { max: ctx && ctx.max });
  if (status >= 500) return new ProviderError('err.http', { code: status, detail });
  return new ProviderError('err.http', { code: status, detail });
}

async function requestJson(url, opts, settings, ctx) {
  let res;
  try {
    res = await fetch(url, opts);
  } catch (e) {
    if (e && e.name === 'AbortError') throw new ProviderError('err.aborted');
    throw new ProviderError('err.networkCors', { detail: detailOf(e && e.message, settings) });
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    let parsed = null;
    try { parsed = JSON.parse(text); } catch (e) { /* not json */ }
    const trial = !!(parsed && parsed.error && (parsed.error.code === 'trial_limit' || parsed.error.code === 'trial_char_limit'));
    if (trial && parsed.error.code === 'trial_char_limit') {
      throw new ProviderError('err.trialCharLimit', { max: (parsed.error && parsed.error.max) || ctx && ctx.max });
    }
    const retryAfter = res.headers && res.headers.get ? res.headers.get('retry-after') : '';
    throw mapStatus(res.status, text, settings, Object.assign({}, ctx, { trial, retryAfter }));
  }
  try { return JSON.parse(text); } catch (e) { throw new ProviderError('err.parse'); }
}

// ---------- model discovery ----------
function readModelCache(presetId) {
  try {
    const raw = localStorage.getItem(LS_MODELS);
    const all = raw ? JSON.parse(raw) : {};
    const hit = all[presetId];
    if (hit && Date.now() - hit.at < MODEL_CACHE_MS && Array.isArray(hit.ids)) return hit.ids;
  } catch (e) { /* ignore */ }
  return null;
}

function writeModelCache(presetId, ids) {
  try {
    const raw = localStorage.getItem(LS_MODELS);
    const all = raw ? JSON.parse(raw) : {};
    all[presetId] = { at: Date.now(), ids: ids.slice(0, 200) };
    localStorage.setItem(LS_MODELS, JSON.stringify(all));
  } catch (e) { /* ignore */ }
}

export function clearModelCache(presetId) {
  try {
    const raw = localStorage.getItem(LS_MODELS);
    const all = raw ? JSON.parse(raw) : {};
    if (presetId) delete all[presetId]; else Object.keys(all).forEach((k) => delete all[k]);
    localStorage.setItem(LS_MODELS, JSON.stringify(all));
  } catch (e) { /* ignore */ }
}

function rankModels(ids, preset) {
  const deny = preset.deny || /$^/;
  const prefer = preset.prefer || [];
  const usable = ids.filter((id) => typeof id === 'string' && id && !deny.test(id));
  const score = (id) => {
    for (let i = 0; i < prefer.length; i++) if (prefer[i].test(id)) return i;
    return prefer.length + 1;
  };
  return usable
    .map((id) => ({ id, s: score(id) + (/preview|experimental|exp-|beta/i.test(id) ? 0.5 : 0) }))
    .sort((a, b) => a.s - b.s)
    .map((x) => x.id);
}

const VISION_GENERIC = [/vision/i, /-vl\b/i, /vl-/i, /llava/i, /pixtral/i, /maverick/i, /scout/i, /gemma-4/i];

// Models that can actually look at a page image. A text-only model such as
// Groq's gpt-oss would answer a 400, so the vision pass picks its own model
// instead of reusing the text one.
export function pickVisionModel(ids, preset) {
  const prefer = (preset && preset.visionPrefer) || VISION_GENERIC;
  const deny = (preset && preset.visionDeny) || /$^/;
  const usable = (ids || []).filter((id) => typeof id === 'string' && id && !deny.test(id));
  const score = (id) => {
    for (let i = 0; i < prefer.length; i++) if (prefer[i].test(id)) return i;
    return prefer.length + 1;
  };
  const ranked = usable
    .map((id) => ({ id, s: score(id) }))
    .filter((x) => x.s < prefer.length + 1)
    .sort((a, b) => a.s - b.s);
  return ranked.length ? ranked[0].id : '';
}

export function pickModel(ids, preset) {
  const ranked = rankModels(ids || [], preset);
  if (ranked.length) return ranked[0];
  const fb = preset.fallbackModel;
  if (fb && (ids || []).includes(fb)) return fb;
  return fb || '';
}

export async function listModels({ settings, signal, refresh } = {}) {
  const preset = presetOf(settings.provider);
  const base = baseOf(settings, preset);
  if (!base) throw new ProviderError('err.baseUrl', {});
  if (!refresh) {
    const cached = readModelCache(preset.id);
    if (cached) return cached;
  }
  const url = preset.kind === 'gemini' ? `${base}/models?pageSize=200` : `${base}/models`;
  const data = await requestJson(url, {
    method: 'GET',
    headers: headersFor(settings, preset, preset.kind),
    signal
  }, settings, {});
  let ids = [];
  if (preset.kind === 'gemini') {
    ids = ((data && data.models) || [])
      .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  } else {
    ids = ((data && data.data) || []).map((m) => String(m.id || '')).filter(Boolean);
    if (!ids.length) ids = ((data && data.models) || []).map((m) => String(m.id || m.name || '')).filter(Boolean);
  }
  if (!ids.length) throw new ProviderError('err.modelNone');
  const usable = rankModels(ids, preset);
  if (!usable.length) throw new ProviderError('err.modelNone');
  writeModelCache(preset.id, usable);
  return usable;
}

export async function resolveModel({ settings, signal, refresh } = {}) {
  const preset = presetOf(settings.provider);
  if (preset.id === 'gateway') return 'auto';
  if (settings.model) return settings.model;
  let ids = [];
  try { ids = await listModels({ settings, signal, refresh }); }
  catch (e) {
    if (e.code === 'err.modelNone' || e.code === 'err.parse') throw e;
    if (preset.fallbackModel) return preset.fallbackModel;
    throw e;
  }
  const picked = pickModel(ids, preset);
  if (!picked) throw new ProviderError('err.modelNone');
  return picked;
}

// ---------- chat ----------
function geminiParts(user, image) {
  const parts = [{ text: user }];
  if (image && image.base64) {
    parts.push({ inlineData: { mimeType: image.mimeType || 'image/jpeg', data: image.base64 } });
  }
  return parts;
}

async function callGemini({ settings, preset, model, system, user, maxTokens, json, image, signal, available }) {
  const base = baseOf(settings, preset);
  const url = `${base}/models/${encodeURIComponent(model)}:generateContent`;
  const generationConfig = { temperature: json ? 0.3 : 0.2 };
  if (maxTokens) generationConfig.maxOutputTokens = maxTokens;
  if (json) generationConfig.responseMimeType = 'application/json';
  const data = await requestJson(url, {
    method: 'POST',
    headers: headersFor(settings, preset, 'gemini'),
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: geminiParts(user, image) }],
      generationConfig
    }),
    signal
  }, settings, { model, available });
  const cand = data && data.candidates && data.candidates[0];
  const parts = (cand && cand.content && cand.content.parts) || [];
  const text = parts.map((p) => p.text || '').join('');
  if (!text) {
    const reason = cand && cand.finishReason;
    throw new ProviderError(reason === 'SAFETY' || reason === 'BLOCKED' ? 'err.other' : 'err.parse');
  }
  return text;
}

async function callOpenAiCompatible({ settings, preset, model, system, user, maxTokens, json, image, signal, available }) {
  const base = baseOf(settings, preset);
  const url = `${base}/chat/completions`;
  const content = image && image.base64
    ? [
      { type: 'text', text: user },
      { type: 'image_url', image_url: { url: `data:${image.mimeType || 'image/jpeg'};base64,${image.base64}` } }
    ]
    : user;
  const messages = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content });
  const body = { model, messages, temperature: json ? 0.3 : 0.2 };
  if (maxTokens) body.max_tokens = maxTokens;
  if (json) body.response_format = { type: 'json_object' };

  const send = async (payload) => requestJson(url, {
    method: 'POST',
    headers: headersFor(settings, preset, 'openai'),
    body: JSON.stringify(payload),
    signal
  }, settings, { model, available, trial: preset.id === 'gateway', max: preset.trialMaxChars });

  let data;
  try {
    data = await send(body);
  } catch (e) {
    // Some endpoints reject response_format, and newer OpenAI models want
    // max_completion_tokens instead of max_tokens.
    const retryable = e.code === 'err.http' && (e.vars.code === 400 || e.vars.code === 422);
    if (!retryable) throw e;
    const alt = Object.assign({}, body);
    delete alt.response_format;
    if (body.max_tokens) { delete alt.max_tokens; alt.max_completion_tokens = body.max_tokens; }
    data = await send(alt);
  }
  const msg = data && data.choices && data.choices[0] && data.choices[0].message;
  const text = msg && (typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content)
    ? msg.content.map((c) => c.text || '').join('') : '');
  if (!text) throw new ProviderError('err.parse');
  return text;
}

async function complete({ settings, system, user, maxTokens, json, image, signal, available, modelOverride }) {
  const preset = presetOf(settings.provider);
  const base = baseOf(settings, preset);
  if (preset.id === 'gateway' && !gatewayReady()) throw new ProviderError('err.gatewayDisabled');
  if (preset.kind !== 'gateway' && preset.allowlist) assertEndpointAllowed(base);
  if (preset.id !== 'gateway' && !settings.apiKey) throw new ProviderError('err.noKey');
  const model = preset.id === 'gateway'
    ? 'auto'
    : (modelOverride || settings.model || await resolveModel({ settings, signal }));
  const args = { settings, preset, model, system, user, maxTokens, json, image, signal, available };
  return preset.kind === 'gemini' ? callGemini(args) : callOpenAiCompatible(args);
}

export async function callModel({ settings, user, signal }) {
  const text = await complete({ settings, system: SYSTEM, user, json: true, signal });
  return parseJson(text);
}

// Plain text completion, used by "test connection" and by OCR's vision pass.
export async function callText({ settings, system, user, maxTokens, signal }) {
  return complete({ settings, system: system || '', user, maxTokens, json: false, signal });
}

// Which model will read the page image. Cached discovery, then a vision-capable
// pick; the text model is only used if it is itself vision-capable.
export async function resolveVisionModel({ settings, signal, refresh } = {}) {
  const preset = presetOf(settings.provider);
  if (preset.id === 'gateway') return 'auto';
  if (settings.visionModel) return settings.visionModel;
  let ids = [];
  try { ids = await listModels({ settings, signal, refresh }); }
  catch (e) { throw e; }
  const picked = pickVisionModel(ids, preset);
  if (picked) return picked;
  if (settings.model && pickVisionModel([settings.model], preset)) return settings.model;
  throw new ProviderError('err.noVisionModel', { models: ids.slice(0, 6).join('، ') });
}

export async function visionAvailable({ settings, signal } = {}) {
  try {
    await resolveVisionModel({ settings, signal });
    return true;
  } catch (e) {
    return false;
  }
}

export async function callVision({ settings, base64, mimeType, prompt, maxTokens, signal }) {
  if (!base64) throw new ProviderError('err.other', { detail: 'no image data' });
  const model = await resolveVisionModel({ settings, signal });
  return complete({
    settings,
    system: 'أنت ناسخ نص دقيق. تنسخ ما في الصورة حرفيًا بلا تعليق ولا إضافة.',
    user: prompt,
    image: { base64, mimeType: mimeType || 'image/jpeg' },
    maxTokens: maxTokens || 2000,
    json: false,
    signal,
    modelOverride: model
  });
}

// ---------- connection test ----------
// A real 16-token round trip, not a ping: discovery, model pick, auth, CORS and
// quota all get exercised, and the answer says which one failed and why.
export async function testConnection({ settings, signal } = {}) {
  const started = Date.now();
  const preset = presetOf(settings.provider);
  const result = { ok: false, provider: preset.id, providerLabel: preset.label, model: '', latencyMs: 0, models: [], code: '', message: '' };

  if (preset.id === 'gateway') {
    if (!gatewayReady()) {
      result.code = 'err.gatewayDisabled';
      result.message = errorText(result.code, {}, settings.lang);
      return result;
    }
  } else if (!settings.apiKey) {
    result.code = 'err.noKey';
    result.message = errorText(result.code, {}, settings.lang);
    return result;
  } else if (preset.allowlist) {
    const c = classifyEndpoint(baseOf(settings, preset));
    if (!c.ok) {
      result.code = c.code;
      result.host = c.host;
      result.message = errorText(c.code, { host: c.host }, settings.lang);
      return result;
    }
  }

  try {
    let ids = [];
    try { ids = await listModels({ settings, signal, refresh: true }); }
    catch (e) { if (preset.id === 'gateway') throw e; }
    result.models = rankModels(ids, preset).slice(0, 8);
    const model = preset.id === 'gateway' ? 'auto' : (settings.model || pickModel(ids, preset) || preset.fallbackModel);
    result.model = model;
    const text = await complete({
      settings,
      system: '',
      user: 'اكتب كلمة: تم',
      maxTokens: 16,
      json: false,
      signal,
      available: result.models
    });
    result.ok = true;
    result.sample = String(text || '').trim().slice(0, 40);
  } catch (e) {
    const code = e && e.code ? e.code : 'err.other';
    result.code = code;
    result.vars = (e && e.vars) || {};
    result.message = errorText(code, Object.assign({ models: result.models.join('، ') }, result.vars), settings.lang);
  }
  result.latencyMs = Date.now() - started;
  return result;
}

// ---------- parsing helpers ----------
function stripFences(s) {
  let t = String(s || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  return t;
}

export function parseJson(text) {
  const raw = stripFences(text);
  const candidates = [raw];
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first > 0 || last < raw.length - 1) candidates.push(raw.slice(first, last + 1));
  for (const c of candidates) {
    if (!c) continue;
    try { return JSON.parse(c); } catch (e) { /* next */ }
    try { return JSON.parse(c.replace(/,\s*([}\]])/g, '$1')); } catch (e) { /* next */ }
  }
  throw new ProviderError('err.parse');
}

const JSON_RULES = 'أعد JSON فقط، بلا شرح ولا نص خارج JSON. اعتمد على النص المعطى فقط، ولا تخترع معلومات.';

export const PROMPTS = {
  bilingual: (ctx, text) => `${ctx}\n\nحوّل هذا المقطع إلى محاضرة ثنائية اللغة، فقرة بفقرة: العربية كما هي، وتحتها ترجمة إنجليزية أمينة.\n`
    + `أعد JSON بالشكل: {"pairs":[{"ar":"الفقرة كما هي","en":"English translation"}]}\n`
    + `قواعد: لا تختصر، لا تضف معلومات، حافظ على كل فقرات المقطع. ${JSON_RULES}\n\nالنص:\n"""${text}"""`,
  mindmap: (ctx, text) => `${ctx}\n\nاستخرج خريطة ذهنية من هذا المقطع: عنوان رئيسي، ثم فروع حتى ثلاثة مستويات.\n`
    + `أعد JSON بالشكل: {"title":"...","children":[{"label":"...","children":[{"label":"...","children":[]}]}]}\n`
    + `قواعد: كل تسمية حتى ٦٠ حرفًا، من ٣ إلى ٦ فروع، بلا تكرار، اعتمد على النص فقط. ${JSON_RULES}\n\nالنص:\n"""${text}"""`,
  mcq: (ctx, text) => `${ctx}\n\nاكتب خمسة أسئلة اختيار من متعدد من هذا المقطع فقط.\n`
    + `أعد JSON بالشكل: {"questions":[{"stem":"...","options":["...","...","...","..."],"answerIndex":0,"explanation":"..."}]}\n`
    + `قواعد: أربعة خيارات، إجابة واحدة صحيحة، والخيارات الخاطئة معقولة ومأخوذة من المادة نفسها، والتعليل يذكر سبب الصحة استنادًا إلى النص. ${JSON_RULES}\n\nالنص:\n"""${text}"""`,
  summary: (ctx, text) => `${ctx}\n\nاكتب ملخصًا لهذا المقطع: خلاصة عربية من ١٢٠ إلى ٢٠٠ كلمة، ثم ترجمتها الإنجليزية، ثم من ٣ إلى ٦ نقاط مفتاحية بالعربية.\n`
    + `أعد JSON بالشكل: {"summary_ar":"...","summary_en":"...","bullets":["...","..."]}\n`
    + `${JSON_RULES}\n\nالنص:\n"""${text}"""`,
  essay: (ctx, text) => `${ctx}\n\nاكتب من ثلاثة إلى خمسة أسئلة مقالية مفتوحة من هذا المقطع، بأفعال متنوعة (اشرح، قارن، حلّل، لماذا، كيف).\n`
    + `أعد JSON بالشكل: {"questions":[{"question":"...","modelAnswer":"...","keyPoints":["...","..."]}]}\n`
    + `قواعد: الإجابة النموذجية مبنية على النص فقط، ومن ٢ إلى ٤ نقاط مفتاحية. ${JSON_RULES}\n\nالنص:\n"""${text}"""`
};

export const MERGE_SUMMARY_PROMPT = (ctx, parts) => `${ctx}\n\nهذه ملخصات مقاطع المحاضرة بالترتيب. ادمجها في ملخص واحد متماسك بلا تكرار.\n`
  + `أعد JSON بالشكل: {"summary_ar":"...","summary_en":"...","bullets":["..."]}\n${JSON_RULES}\n\n`
  + parts.map((p, i) => `المقطع ${i + 1}:\n"""${p}"""`).join('\n\n');

export function providerLabel(settings) {
  return presetOf(settings.provider).label;
}

// ---------- settings UI helpers ----------
// One call from the settings screen: a "test connection" button that runs the
// real round trip and prints the Arabic reason when it fails. It mounts into a
// container the app owns, so index.html only needs a single <div id="connTest">.
export function mountConnectionTest({ mount, getSettings, onResult }) {
  const host = typeof mount === 'string' ? document.getElementById(mount) : mount;
  if (!host) return null;
  host.innerHTML = '';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ghost-btn';
  btn.textContent = 'اختبر الاتصال';
  const status = document.createElement('p');
  status.className = 'hint conn-status';
  status.setAttribute('aria-live', 'polite');
  status.style.margin = '0.4rem 0 0';
  const models = document.createElement('p');
  models.className = 'hint conn-models';
  models.style.margin = '0.2rem 0 0';
  host.appendChild(btn);
  host.appendChild(status);
  host.appendChild(models);

  btn.addEventListener('click', async () => {
    const settings = getSettings();
    btn.disabled = true;
    status.style.color = '';
    status.textContent = 'جارٍ الاختبار — طلب حقيقي بحد ١٦ توكن…';
    models.textContent = '';
    try {
      const r = await testConnection({ settings });
      if (r.ok) {
        status.style.color = '#1f7a4d';
        status.textContent = `الاتصال شغال — الموديل «${r.model}» رد في ${r.latencyMs} مللي ثانية.`;
      } else {
        status.style.color = '#A53627';
        status.textContent = r.message;
      }
      if (r.models && r.models.length) {
        models.textContent = 'الموديلات المتاحة عند المزوّد: ' + r.models.join(' · ');
      }
      if (onResult) onResult(r);
      return r;
    } finally {
      btn.disabled = false;
    }
  });
  return { button: btn, status, models };
}

// Fill a <select> with the models the provider actually lists right now.
export async function fillModelPicker({ select, settings, onError }) {
  const el = typeof select === 'string' ? document.getElementById(select) : select;
  if (!el) return [];
  try {
    const ids = await listModels({ settings, refresh: true });
    el.innerHTML = '';
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = 'تلقائي — أفضل موديل متاح';
    el.appendChild(auto);
    ids.forEach((id) => {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = id;
      el.appendChild(o);
    });
    if (settings.model && !ids.includes(settings.model)) {
      const o = document.createElement('option');
      o.value = settings.model;
      o.textContent = settings.model + ' (غير موجود عند المزوّد)';
      el.appendChild(o);
    }
    el.value = settings.model || '';
    return ids;
  } catch (e) {
    if (onError) onError(e);
    return [];
  }
}
