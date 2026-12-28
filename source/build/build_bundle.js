#!/usr/bin/env node
/**
 * A17 build: one deployable folder for the GitHub Pages path.
 *
 *   node test/build_bundle.js [--src DIR] [--out DIR]
 *
 * Produces, in --out (default ../dist):
 *   index.html     inline CSS + inline app JS, CSP meta whose script/style hashes
 *                  are computed here from the exact inline bytes
 *   sw.js          version stamped from the output contents + generated precache list
 *   assets/boot.js vendor lazy-loader + pre-paint state
 *   fonts/         only the woff2 subsets fonts.css references
 *   vendor/        pdf.js + pdf worker (separate file) + mammoth + jszip (loaded on use)
 *   icons/ manifest.webmanifest
 *
 * The build fails loudly if any referenced file is missing, so the deploy has no 404s.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const SRC = path.resolve(argOf('src', process.env.A17_SRC || path.resolve(__dirname, '..', 'a17')));
const OUT = path.resolve(argOf('out', process.env.A17_OUT || path.resolve(__dirname, '..', 'dist')));

const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');
const readBin = (p) => fs.readFileSync(path.join(SRC, p));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const b64 = (buf) => crypto.createHash('sha256').update(buf).digest('base64');

const problems = [];
const need = (p) => {
  if (!fs.existsSync(path.join(SRC, p))) {
    problems.push('missing file: ' + p);
    return false;
  }
  return true;
};

// ---------------------------------------------------------------- CSS
const cssParts = ['fonts.css', 'assets/styles.css', 'assets/perf.css'];
cssParts.forEach(need);
const css = cssParts.map((p) => `/* ===== ${p} ===== */\n` + read(p)).join('\n');

// every url() in the CSS must resolve to a file we ship
const cssUrls = Array.from(new Set(Array.from(css.matchAll(/url\(([^)]+)\)/g), (m) => m[1].trim().replace(/^['"]|['"]$/g, ''))))
  .filter((u) => !/^(data:|https?:|#)/.test(u));
const fontFiles = cssUrls.filter((u) => /\.woff2?$/.test(u));
cssUrls.filter((u) => !/\.woff2?$/.test(u)).forEach((u) => problems.push('CSS references a non-font asset this build does not ship: ' + u));
fontFiles.forEach(need);

// ---------------------------------------------------------------- app JS
// Each module keeps its own scope. They used to be concatenated into one script, so a
// top-level name declared twice silently overwrote the earlier one (outputTitle in
// render.js vs export.js, groupByHeadings in text.js vs local.js). Now every module is
// an IIFE that receives its imports from a module table and returns only its exports.
// The module graph is read from the files themselves: static `import { } from './x.js'`
// edges, topologically sorted from app.js. A module nothing imports statically is a lazy
// module: shipped as its own file (and precached) instead of being inlined.
const ASSET_DIR = path.join(SRC, 'assets');
const ENTRY = 'app';
const assetModules = fs.readdirSync(ASSET_DIR)
  .filter((f) => f.endsWith('.js') && f !== 'boot.js')
  .map((f) => path.basename(f, '.js'));
const staticEdges = new Map();
for (const name of assetModules) {
  const src = read(`assets/${name}.js`);
  staticEdges.set(name, Array.from(
    src.matchAll(/^import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/([\w.-]+)\.js['"]/gm),
    (m) => m[1]
  ));
}
const ORDER = [];
const mark = new Map();
(function visit(name, trail) {
  if (mark.get(name) === 1) return;
  if (mark.get(name) === 0) {
    problems.push('circular static import: ' + trail.concat(name).join(' -> '));
    return;
  }
  if (!staticEdges.has(name)) {
    problems.push(`${trail[trail.length - 1] || 'app'}.js imports './${name}.js' which does not exist`);
    return;
  }
  mark.set(name, 0);
  for (const dep of staticEdges.get(name)) visit(dep, trail.concat(name));
  mark.set(name, 1);
  ORDER.push(name);
})(ENTRY, []);
const lazyAssetModules = assetModules.filter((n) => !ORDER.includes(n)).map((n) => `assets/${n}.js`);
if (!ORDER.includes(ENTRY)) problems.push('app.js is not reachable in the module graph');
ORDER.forEach((name) => need(`assets/${name}.js`));

const allowedDup = new Set(
  [].concat(argOf('allow-dup', ''), process.env.A17_ALLOW_DUP || '')
    .join(',').split(',').map((s) => s.trim()).filter(Boolean)
);

const modules = new Map();
const dynamicImports = [];
const problemsBefore = problems.length;

for (const name of ORDER) {
  const file = `assets/${name}.js`;
  let src = read(file);
  const imports = [];
  const exported = new Set();

  src = src.replace(/^import\s*\{([\s\S]*?)\}\s*from\s*['"]\.\/([\w.-]+)\.js['"];?/gm, (m, names, from) => {
    names.split(',').map((s) => s.trim()).filter(Boolean).forEach((raw) => {
      const parts = raw.split(/\s+as\s+/).map((s) => s.trim());
      imports.push({ name: parts[0], as: parts[1] || parts[0], from });
    });
    return '';
  });
  if (/^import\s/m.test(src)) problems.push(`${file}: import form this build cannot scope (only "import { a, b } from './x.js'")`);

  src = src.replace(/^export\s*\{([^}]*)\};?/gm, (m, names) => {
    names.split(',').map((s) => s.trim()).filter(Boolean)
      .forEach((raw) => {
        const parts = raw.split(/\s+as\s+/).map((s) => s.trim());
        exported.add(parts[1] || parts[0]);
      });
    return '';
  });
  src = src.replace(/^export\s+(const|let|var|function|class|async\s+function)\s+([A-Za-z_$][\w$]*)/gm, (m, kw, id) => {
    exported.add(id);
    return `${kw.replace(/\s+/g, ' ')} ${id}`;
  });
  if (/^export\s/m.test(src)) problems.push(`${file}: export form this build cannot scope`);
  if (/^(?:const|let|var)\s*[{\[]/m.test(src)) problems.push(`${file}: top-level destructuring declaration, the duplicate-name check would miss it`);

  // import('./x.js') used to resolve next to assets/app.js; inlined, it must resolve under assets/.
  src = src.replace(/import\(\s*['"]\.\/([\w.-]+)\.js['"]\s*\)/g, (m, name) => {
    const exists = fs.existsSync(path.join(SRC, 'assets', name + '.js'));
    dynamicImports.push({ module: name, exists });
    if (!exists) return "Promise.reject(new Error('a17:module-missing:" + name + "'))";
    return "import(new URL('assets/" + name + ".js', document.baseURI).href)";
  });

  const decls = Array.from(src.matchAll(/^(?:const|let|var|function|class|async\s+function)\s+([A-Za-z_$][\w$]*)/gm), (m) => m[1]);
  modules.set(name, { name, file, src, imports, exported, decls });
}

// every import must exist in the module it names, and must come earlier in ORDER
for (const mod of modules.values()) {
  for (const imp of mod.imports) {
    const target = modules.get(imp.from);
    if (!target) {
      problems.push(`${mod.file}: imports from './${imp.from}.js' which is not part of the build`);
      continue;
    }
    if (!target.exported.has(imp.name)) {
      problems.push(`${mod.file}: imports { ${imp.name} } from './${imp.from}.js' but that module does not export it`);
    }
    if (ORDER.indexOf(imp.from) > ORDER.indexOf(mod.name)) {
      problems.push(`${mod.file}: imports from './${imp.from}.js' which the build loads later (circular or wrong ORDER)`);
    }
  }
}

// a top-level name declared in two modules is exactly the silent-override bug: fail
const owners = new Map();
for (const mod of modules.values()) {
  for (const name of mod.decls) {
    if (!owners.has(name)) owners.set(name, []);
    owners.get(name).push(mod.file);
  }
}
const duplicates = Array.from(owners.entries())
  .filter(([, files]) => files.length > 1)
  .map(([name, files]) => ({ name, files }));
const blockingDup = duplicates.filter((d) => !allowedDup.has(d.name));
for (const d of blockingDup) {
  problems.push(`duplicate top-level name "${d.name}" in ${d.files.join(' and ')} — rename it in one of them (or pass --allow-dup ${d.name} while both teams fix their side)`);
}
for (const d of duplicates.filter((x) => allowedDup.has(x.name))) {
  console.warn(`WARN duplicate top-level name "${d.name}" in ${d.files.join(' and ')} — isolated by module scope, allowed for now`);
}

if (problems.length > problemsBefore) {
  console.error('BUILD FAILED:\n - ' + problems.join('\n - '));
  process.exit(1);
}

const appJs = 'var __a17mods = Object.create(null);\n\n' + ORDER.map((name) => {
  const mod = modules.get(name);
  const head = mod.imports
    .map((imp) => `const { ${imp.name}${imp.as !== imp.name ? ': ' + imp.as : ''} } = __a17mods['${imp.from}'];`)
    .join('\n');
  const returns = Array.from(mod.exported).join(', ');
  return `/* ---- ${name}.js ---- */\n__a17mods['${name}'] = (function () {\n'use strict';\n${head ? head + '\n' : ''}${mod.src}\nreturn { ${returns} };\n})();`;
}).join('\n\n');

// pdf.js worker is a real file next to the bundle, not a base64 blob
const workerLine = /lib\.GlobalWorkerOptions\.workerSrc = [^;]+;/;
if (!workerLine.test(appJs)) problems.push('extract.js: pdf worker line not found (build cannot point it at vendor/pdf.worker.min.js)');
let appJsFinal = appJs.replace(
  workerLine,
  "lib.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.js', document.baseURI).href;"
);

// An inline script ends at the first literal </script, so a template string in the app
// (storage.js builds a viewer page) would truncate the bundle. Escaping is semantics-free
// inside strings, regexes and comments.
const rawScriptClosers = (appJsFinal.match(/<\/script/gi) || []).length;
appJsFinal = appJsFinal.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
if (rawScriptClosers) console.log('escaped', rawScriptClosers, 'literal </script in the inline bundle');

// import.meta only exists in a module. Everything inlined here runs as one classic
// script, so a leftover import.meta breaks the whole artifact at parse time.
{
  const hits = [];
  let owner = 'index.html';
  appJsFinal.split('\n').forEach((line, i) => {
    const marker = /\/\* ---- ([\w.-]+)\.js ---- \*\//.exec(line);
    if (marker) owner = marker[1] + '.js';
    if (/\bimport\.meta\b/.test(line)) hits.push(owner + ' line ' + (i + 1) + ': ' + line.trim().slice(0, 100));
  });
  if (hits.length) {
    problems.push('import.meta survived into the inlined bundle (it only works in a module): ' + hits.join(' | '));
  }
}

// ---------------------------------------------------------------- vendor + shell files
const VENDOR = ['vendor/pdf.min.js', 'vendor/pdf.worker.min.js', 'vendor/mammoth.browser.min.js', 'vendor/jszip.min.js'];
VENDOR.forEach(need);

// Anything else under vendor/ (OCR: tesseract core + worker + traineddata, jscanify) is shipped
// as-is: never inlined into the document, never precached. It is fetched on first OCR use only.
function walkDir(dir, base) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = base + '/' + e.name;
    return e.isDirectory() ? walkDir(path.join(dir, e.name), rel) : [rel];
  });
}
const vendorExtra = walkDir(path.join(SRC, 'vendor'), 'vendor')
  .filter((p) => !VENDOR.includes(p))
  .filter((p) => !/osd\.traineddata(\.gz)?$/.test(p)) // OCR does not need the script-detection model
  .filter((p) => true); // engines ship from the repo now; nothing is served from a CDN

// App modules the app loads on demand (camera, OCR) are shipped as files and precached:
// they are small, and they must work offline. Anything in ORDER is inlined instead.
// Export assets the PDF writer needs offline. They are warmed into the cache after
// activation, not during install: the first visit stays small.
const DEFERRED_NAMES = ['vendor/fontkit.umd.min.js', 'vendor/bidi.min.js', 'vendor/NotoSansArabic-Regular.ttf'];
const DEFERRED = vendorExtra.filter((p) => DEFERRED_NAMES.includes(p) || /\.ttf$/.test(p));

const LAZY_MODULES = lazyAssetModules;
need('assets/boot.js');
need('sw.js');
need('manifest.webmanifest');
const ICONS = ['icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
ICONS.forEach(need);

// ---------------------------------------------------------------- HTML
let html = read('index.html');

const cssRegion = /<!-- build:css -->[\s\S]*?<!-- \/build:css -->/;
const jsRegion = /<!-- build:js -->[\s\S]*?<!-- \/build:js -->/;
if (!cssRegion.test(html)) problems.push('index.html: build:css region missing');
if (!jsRegion.test(html)) problems.push('index.html: build:js region missing');
const cspTag = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/;
if (!cspTag.test(html)) problems.push('index.html: CSP meta missing');

if (problems.length) {
  console.error('BUILD FAILED:\n - ' + problems.join('\n - '));
  process.exit(1);
}

html = html.replace(cssRegion, () => `<style>\n${css}\n</style>`);
html = html.replace(jsRegion, () => `<script>\n${appJsFinal}\n</script>`);

// ---------------------------------------------------------------- flat mode
// --flat puts every asset in the repo root under a unique name and rewrites every
// reference, so the folder can be uploaded as loose files (no token, no subfolders).
const FLAT = args.includes('--flat');
const flatNames = new Map();
let applyFlat = (text) => text;
if (FLAT) {
  const fontName = (rel) => {
    for (const m of css.matchAll(/\/\* ([\w-]+) \*\/\s*@font-face\s*\{([\s\S]*?)\}/g)) {
      const file = /url\(fonts\/([^)]+)\)/.exec(m[2]);
      if (!file || 'fonts/' + file[1] !== rel) continue;
      const family = /font-family: '([^']+)'/.exec(m[2])[1];
      const weight = /font-weight: (\d+)/.exec(m[2])[1];
      const slug = family.indexOf('IBM Plex') === 0 ? 'plex' : family.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      return 'font-' + slug + '-' + m[1] + '-' + weight + '.woff2';
    }
    return 'font-' + rel.slice(6);
  };
  const flatName = (rel) => {
    if (rel === 'index.html' || rel === 'sw.js' || rel === 'manifest.webmanifest') return rel;
    if (rel.indexOf('fonts/') === 0) return fontName(rel);
    if (rel.indexOf('icons/') === 0) return rel.slice(6);
    if (rel.indexOf('assets/') === 0) return rel.slice(7);
    if (rel.indexOf('vendor/tesseract/') === 0) return 'vendor-tesseract-' + rel.slice(17);
    if (rel.indexOf('vendor/') === 0) return 'vendor-' + rel.slice(7);
    return rel.replace(/\//g, '-');
  };
  const all = ['index.html', 'sw.js', 'manifest.webmanifest', 'assets/boot.js']
    .concat(VENDOR, vendorExtra, LAZY_MODULES, ICONS, fontFiles);
  const seen = new Map();
  for (const rel of all) {
    const flat = flatName(rel);
    if (seen.has(flat)) problems.push('flat name collision: ' + rel + ' and ' + seen.get(flat) + ' both map to ' + flat);
    seen.set(flat, rel);
    flatNames.set(rel, flat);
  }
  // OCR assets are often addressed by prefix at runtime (vendor/tesseract/<lang>.traineddata.gz)
  flatNames.set('vendor/tesseract/', 'vendor-tesseract-');
  const keys = Array.from(flatNames.keys()).sort((x, y) => y.length - x.length);
  applyFlat = (text) => {
    let out = text;
    // dynamic path builders: assetUrl('vendor/' + name) must follow the flat layout too
    out = out.split("'vendor/'").join("'vendor-'").split('"vendor/"').join('"vendor-"');
    out = out.split("'assets/'").join("''").split('"assets/"').join('""');
    for (const k of keys) out = out.split('./' + k).join(flatNames.get(k)).split(k).join(flatNames.get(k));
    return out;
  };
  html = applyFlat(html);
}


// hashes are computed from the bytes that ended up inline, so they always match
const inlineScripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (m) => m[1]);
const inlineStyles = Array.from(html.matchAll(/<style>([\s\S]*?)<\/style>/g), (m) => m[1]);
const scriptHashes = inlineScripts.map((s) => `'sha256-${b64(Buffer.from(s, 'utf8'))}'`);
const styleHashes = inlineStyles.map((s) => `'sha256-${b64(Buffer.from(s, 'utf8'))}'`);

html = html.replace(cspTag, (m, content) => {
  const add = (base, directive, hashes) => {
    if (!hashes.length) return base;
    const re = new RegExp('(^|;\\s*)' + directive + '(?![-\\w])([^;]*)');
    if (!re.test(base)) return base;
    return base.replace(re, (full, lead, rest) => `${lead}${directive}${rest} ${hashes.join(' ')}`);
  };
  let next = content.trim().replace(/;$/, '');
  next = add(next, 'script-src', scriptHashes);
  next = add(next, 'style-src', styleHashes);
  return `<meta http-equiv="Content-Security-Policy" content="${next}">`;
});

// the CSP must carry a hash for every inline block, or the app would not boot
const cspNow = (html.match(cspTag) || [])[1] || '';
const hashCount = (cspNow.match(/'sha256-/g) || []).length;
const wantHashes = inlineScripts.length + inlineStyles.length;
if (hashCount !== wantHashes) {
  problems.push(`CSP carries ${hashCount} hashes but the page has ${inlineScripts.length} inline script(s) and ${inlineStyles.length} inline style(s)`);
}
const scriptPart = (cspNow.match(/script-src([^;]*)/) || [])[1] || '';
if (!/'sha256-/.test(scriptPart)) problems.push('CSP script-src has no hash for the inline app bundle');
if (problems.length) {
  console.error('BUILD FAILED:\n - ' + problems.join('\n - '));
  process.exit(1);
}

// ---------------------------------------------------------------- write output
fs.rmSync(OUT, { recursive: true, force: true });
const writeOut = (rel, data) => {
  const target = path.join(OUT, FLAT ? (flatNames.get(rel) || rel) : rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
};

writeOut('index.html', html);
writeOut('assets/boot.js', applyFlat(read('assets/boot.js')));
writeOut('manifest.webmanifest', applyFlat(read('manifest.webmanifest')));
VENDOR.forEach((p) => writeOut(p, readBin(p)));
vendorExtra.forEach((p) => writeOut(p, readBin(p)));
// A lazily-shipped module is a real ES module, so its static imports would be fetched as
// separate files at run time. Anything it imports from an inlined module is served from the
// registry the app already built instead, and dynamic imports of inlined modules resolve to
// that same registry. Without this, flat mode fetches /providers.js and 404s.
function transformLazy(rel) {
  const lazyName = path.basename(rel, '.js');
  let src = read(rel);
  const missing = [];

  src = src.replace(/^import\s*\{([\s\S]*?)\}\s*from\s*['"]\.\/([\w.-]+)\.js['"];?/gm, (m, names, from) => {
    const list = names.split(',').map((s) => s.trim()).filter(Boolean);
    if (!ORDER.includes(from)) return m; // another lazy module: both ship side by side, './x.js' still resolves
    const mod = modules.get(from);
    list.forEach((raw) => {
      const local = raw.split(/\s+as\s+/).map((s) => s.trim());
      if (!mod || !mod.exported.has(local[0])) missing.push(`${lazyName}.js imports { ${local[0]} } from './${from}.js', which does not export it`);
    });
    const binds = list.map((raw) => raw.replace(/\s+as\s+/, ': ')).join(', ');
    return `const { ${binds} } = window.__a17mods['${from}'];`;
  });

  src = src.replace(/import\(\s*['"]\.\/([\w.-]+)\.js['"]\s*\)/g, (m, from) => {
    if (!ORDER.includes(from)) return m;
    return `Promise.resolve(window.__a17mods['${from}'])`;
  });

  if (missing.length) problems.push.apply(problems, missing);
  if (/^import\s/m.test(src)) problems.push(`${rel}: an import form this build cannot rewrite survived in a lazily-shipped module`);
  return src;
}

LAZY_MODULES.forEach((p) => writeOut(p, applyFlat(transformLazy(p))));
ICONS.forEach((p) => writeOut(p, readBin(p)));
fontFiles.forEach((p) => writeOut(p, readBin(p)));

// service worker: generated precache list (only files that exist) + a version that
// changes whenever any deployed byte changes
const SHELL = ['./', './manifest.webmanifest', './assets/boot.js', './icons/icon-192.png', './icons/icon-512.png']
  .concat(LAZY_MODULES.map((p) => './' + p));
const SHELL_OUT = SHELL.map((u) => {
  const rel = u.replace(/^\.\//, '');
  if (!rel) return u;
  return FLAT ? (flatNames.get(rel) || rel) : u;
});
SHELL.forEach((u) => {
  if (/^(\.\/)?(vendor|fonts)\//.test(u)) problems.push('precache must stay shell-only, it lists ' + u);
});
SHELL.forEach((u) => {
  const rel = u.replace(/^\.\//, '');
  const onDisk = FLAT ? (flatNames.get(rel) || rel) : rel;
  if (rel && !fs.existsSync(path.join(OUT, onDisk))) problems.push('precache entry does not exist: ' + rel);
});
if (problems.length) {
  console.error('BUILD FAILED:\n - ' + problems.join('\n - '));
  process.exit(1);
}

const walk = (dir, base = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const rel = base ? base + '/' + d.name : d.name;
  return d.isDirectory() ? walk(path.join(dir, d.name), rel) : [rel];
});
const version = sha256(walk(OUT).sort().map((rel) => rel + ':' + sha256(fs.readFileSync(path.join(OUT, rel)))).join('|')).slice(0, 12);

let sw = read('sw.js');
if (!/__A17_SHELL__/.test(sw) || !/__A17_VERSION__/.test(sw)) problems.push('sw.js: build placeholders missing');
// The engine list is derived from what the build actually shipped, so an engine that
// moves or a new one (the OCR set) cannot be silently left out of the offline warm.
// What the offline warm fetches. Two OCR files are deliberately left out: the two core
// builds are alternatives and only one can run on a given device, and eng.traineddata is
// 2.95 MB an Arabic lecture never touches. They are still shipped and still cached on
// first use; the warm just does not spend a student's data on them.
const WARM_SKIP = /ocr-eng\.traineddata|ocr-core-lstm\.wasm/;
const ENGINE_SRC = (p) => /^vendor\//.test(p) && /\.(js|gz)$/.test(p) && !/\.ttf$/.test(p)
  && DEFERRED_NAMES.indexOf(p) === -1 && p.indexOf('vendor/tesseract/') !== 0 && !WARM_SKIP.test(p);
const engineList = (flat) => Array.from(new Set(
  [].concat(VENDOR, vendorExtra).filter(ENGINE_SRC).map((p) => (flat ? (flatNames.get(p) || p) : './' + p))
));
const engFlat = JSON.stringify(engineList(true).length ? engineList(true) : ['vendor-pdf.min.js'], null, 2);
const engDir = JSON.stringify(engineList(false).length ? engineList(false) : ['./vendor/pdf.min.js'], null, 2);
const stampSw = (v) => sw
  .replace('__A17_SHELL__', JSON.stringify(SHELL_OUT))
  .replace('__A17_DEFERRED__', JSON.stringify(DEFERRED.map((p) => (FLAT ? (flatNames.get(p) || p) : './' + p))))
  .replace('__A17_VERSION__', v)
  .replace(/const ENGINES_FLAT = \[[^\]]*\];/, 'const ENGINES_FLAT = ' + engFlat + ';')
  .replace(/const ENGINES_DIR = \[[^\]]*\];/, 'const ENGINES_DIR = ' + engDir + ';');
// The stamp above hashes everything except sw.js (which is written after it). Fold the
// stamped service worker back in, so two builds that differ only in sw.js - a different
// engine list, a different warm set - cannot carry the same version string.
const swProvisional = stampSw(version);
const version2 = sha256(version + '|' + sha256(swProvisional)).slice(0, 12);
sw = stampSw(version2);
writeOut('sw.js', sw);
console.log('built ' + OUT + ' version ' + version2);

// ---------------------------------------------------------------- report
const files = walk(OUT).sort().map((rel) => ({ path: rel, bytes: fs.statSync(path.join(OUT, rel)).size }));
const report = {
  built_at: new Date().toISOString(),
  source: SRC,
  out: OUT,
  version: version2,
  html_bytes: Buffer.byteLength(html),
  inline_script_bytes: inlineScripts.reduce((n, s) => n + Buffer.byteLength(s), 0),
  inline_style_bytes: inlineStyles.reduce((n, s) => n + Buffer.byteLength(s), 0),
  csp: (html.match(cspTag) || [])[1] || '',
  flat: FLAT,
  flat_names: Array.from(flatNames.entries()),
  precache: SHELL_OUT,
  ocr_assets: 'The OCR engine and language data ship with the app as vendor-ocr-* files; nothing is fetched from a CDN at runtime. What the service worker warms after the first visit: the Arabic traineddata, the SIMD core, tesseract.min.js and worker.min.js. Shipped but NOT warmed (cached on first use, which is online by definition): vendor-ocr-eng.traineddata.gz and the non-SIMD core, vendor-ocr-core-lstm.wasm.js.',
  ocr_warm: engineList(true).filter((n) => /ocr-/.test(n)),
  modules_inlined: ORDER,
  dynamic_imports: dynamicImports,
  deferred_precache: DEFERRED.map((p) => './' + p),
  files
};
writeOut('build-report.json', JSON.stringify(report, null, 2));

console.log('stamp', version, '->', version2);
console.log('index.html', report.html_bytes, 'bytes; inline js', report.inline_script_bytes, '; inline css', report.inline_style_bytes);
console.log('files', files.length, 'total', files.reduce((n, f) => n + f.bytes, 0), 'bytes');
console.log('csp', report.csp);
