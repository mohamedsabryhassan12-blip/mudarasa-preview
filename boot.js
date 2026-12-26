/* A17 boot — runs before the app bundle.
 *
 * 1. Applies the saved language before the first paint, so no text reflows after boot.
 * 2. Keeps the vendor libraries out of the first load: pdf.js, mammoth and JSZip are
 *    fetched the first time something actually needs them, behind small facades the
 *    app can call the same way it called the eager globals.
 * 3. Holds the work card in a "getting ready" state until the app is really wired.
 */
(function () {
  'use strict';
  var w = window;
  var d = document;
  var html = d.documentElement;
  var LS_SETTINGS = 'a17.settings.v1';

  /* ---- 1. saved language, before first paint ---- */
  var lang = 'ar';
  try {
    var raw = w.localStorage.getItem(LS_SETTINGS);
    if (raw) {
      var saved = JSON.parse(raw);
      if (saved && (saved.lang === 'en' || saved.lang === 'ar')) lang = saved.lang;
    }
  } catch (e) { /* storage blocked: keep Arabic */ }
  html.setAttribute('lang', lang);
  html.setAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
  html.setAttribute('data-boot-lang', lang);

  var bootText = d.getElementById('bootText');
  if (bootText) {
    var wanted = bootText.getAttribute(lang === 'en' ? 'data-boot-en' : 'data-boot-ar');
    if (wanted) bootText.textContent = wanted;
  }

  /* ---- 2. vendor scripts on first use ---- */
  var loading = {};

  function inject(src, globalName) {
    if (!loading[src]) {
      loading[src] = new Promise(function (resolve, reject) {
        var s = d.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = function () { resolve(w[globalName]); };
        s.onerror = function () {
          delete loading[src];
          reject(new Error('a17:vendor-failed:' + src));
        };
        (d.head || html).appendChild(s);
      });
    }
    return loading[src];
  }

  function handOver(name, value) {
    Object.defineProperty(w, name, { value: value, writable: true, configurable: true, enumerable: true });
  }

  /* pdf.js: extract.js reads window.pdfjsLib synchronously, so hand it a facade that
     starts the download on the first getDocument() and forwards the worker URL. */
  var pdfReal = null;
  var pdfLoading = null;
  var pdfFacade = {
    GlobalWorkerOptions: {},
    getDocument: function (options) {
      return {
        promise: loadPdf().then(function (lib) {
          if (!lib || typeof lib.getDocument !== 'function') throw new Error('a17:vendor-broken:pdf');
          return lib.getDocument(options).promise;
        })
      };
    }
  };

  function loadPdf() {
    if (!pdfLoading) {
      var wantedWorker = pdfFacade.GlobalWorkerOptions.workerSrc;
      handOver('pdfjsLib', undefined); // let pdf.js install its own global
      pdfLoading = inject('vendor-pdf.min.js', 'pdfjsLib').then(function (lib) {
        pdfReal = lib || w.pdfjsLib || null;
        if (pdfReal && pdfReal.GlobalWorkerOptions && !pdfReal.GlobalWorkerOptions.workerSrc && wantedWorker) {
          pdfReal.GlobalWorkerOptions.workerSrc = wantedWorker;
        }
        handOver('pdfjsLib', pdfReal);
        return pdfReal;
      });
    }
    return pdfLoading;
  }

  /* mammoth: every call in extract.js is awaited, so a promise-returning facade is enough. */
  var mammothReal = null;
  var mammothLoading = null;
  var mammothFacade = {
    convertToHtml: function (input) {
      return loadMammoth().then(function (m) { return m.convertToHtml(input); });
    },
    extractRawText: function (input) {
      return loadMammoth().then(function (m) { return m.extractRawText(input); });
    }
  };

  function loadMammoth() {
    if (!mammothLoading) {
      handOver('mammoth', undefined);
      mammothLoading = inject('vendor-mammoth.browser.min.js', 'mammoth').then(function (lib) {
        mammothReal = lib || w.mammoth || null;
        handOver('mammoth', mammothReal);
        return mammothReal;
      });
    }
    return mammothLoading;
  }

  /* JSZip: extract.js only awaits loadAsync, but export.js constructs one synchronously,
     so the export buttons are gated below and the facade covers the async path. */
  var jszipReal = null;
  var jszipLoading = null;
  var jszipFacade = function () {
    throw new Error('a17:vendor-pending:jszip');
  };
  jszipFacade.loadAsync = function (data, options) {
    return loadJsZip().then(function (Z) { return Z.loadAsync(data, options); });
  };
  jszipFacade.load = jszipFacade.loadAsync;

  function loadJsZip() {
    if (!jszipLoading) {
      handOver('JSZip', undefined);
      jszipLoading = inject('vendor-jszip.min.js', 'JSZip').then(function (lib) {
        jszipReal = lib || w.JSZip || null;
        handOver('JSZip', jszipReal);
        return jszipReal;
      });
    }
    return jszipLoading;
  }

  // Before the facades are replaced, plain reads of these globals must not throw.
  handOver('pdfjsLib', pdfFacade);
  handOver('mammoth', mammothFacade);
  handOver('JSZip', jszipFacade);

  w.__a17Vendor = { pdf: loadPdf, mammoth: loadMammoth, jszip: loadJsZip };

  // Word / download-all build a zip: fetch JSZip on the first such click, then replay it.
  d.addEventListener('click', function (event) {
    if (jszipReal) return;
    var target = event.target;
    var btn = target && target.closest ? target.closest('#expDocx, #expAll') : null;
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.stopImmediatePropagation) event.stopImmediatePropagation();
    btn.setAttribute('aria-busy', 'true');
    loadJsZip().then(function () {
      btn.removeAttribute('aria-busy');
      btn.click();
    }, function () {
      btn.removeAttribute('aria-busy');
      btn.click(); // let the app report the failure in its own words
    });
  }, true);

  /* ---- 3. a file that is only pictures ----
     extract.js dispatches these while it reads a whole file as page images: a
     photographed handout has no text layer at all, so the read is the only way
     to a lecture and it can run for minutes on a phone. It gets a cancel next
     to the upload status, and when it cannot run the preview says why in the
     same words the rest of the app uses, instead of the file ending in a
     message with nothing to press. */
  var ocrCancel = null;

  function isArabic() { return (html.getAttribute('lang') || 'ar') !== 'en'; }

  function clearCancel() {
    if (ocrCancel && ocrCancel.parentNode) ocrCancel.parentNode.removeChild(ocrCancel);
    ocrCancel = null;
  }

  function showCancel() {
    if (ocrCancel) return;
    var status = d.getElementById('uploadStatus');
    if (!status || !status.parentNode) return;
    var btn = d.createElement('button');
    btn.type = 'button';
    btn.className = 'preview-toggle';
    btn.id = 'a17OcrCancel';
    btn.textContent = isArabic() ? 'إلغاء القراءة' : 'Cancel reading';
    btn.addEventListener('click', function (event) {
      event.preventDefault();
      btn.disabled = true;
      btn.textContent = isArabic() ? 'جارٍ الإلغاء…' : 'Cancelling…';
      try { d.dispatchEvent(new CustomEvent('a17:cancel-extraction')); } catch (e) { /* older engine */ }
    });
    status.parentNode.insertBefore(btn, status.nextSibling);
    ocrCancel = btn;
  }

  // The app relabels this control for a readable PDF; for a file with no text
  // layer the honest label is the plain one.
  function resetOcrCopy() {
    var label = d.getElementById('ocrBtnLabel');
    var note = d.getElementById('ocrNote');
    if (label) {
      label.textContent = isArabic()
        ? 'النص طالع بحروف مقلوبة؟ اقرأه صور'
        : 'Text looks garbled? Read it as images';
    }
    if (note) { note.textContent = ''; note.hidden = true; }
  }

  function markNoText(detail) {
    var why = detail && detail.reason;
    var btn = d.getElementById('ocrBtn');
    var label = d.getElementById('ocrBtnLabel');
    var note = d.getElementById('ocrNote');
    var ar = isArabic();
    if (label) {
      label.textContent = ar ? 'اقرأه صور — الملف صور بلا نص' : 'Read as images — this file has no text layer';
    }
    if (note) {
      if (why === 'ocr.noEngine' || why === 'ocr.unavailable') {
        note.textContent = ar
          ? 'محرك القراءة غير محفوظ على الجهاز — تحتاج اتصالًا واحدًا أول مرة، ثم يبقى على الجهاز.'
          : 'The reading engine is not cached on this device — one connection is needed the first time, then it stays on the device.';
      } else if (why === 'ocr.cancelled') {
        note.textContent = ar
          ? 'أُلغيت القراءة. اضغط «اقرأه صور» لتبدأ من جديد.'
          : 'Reading was cancelled. Press “Read as images” to start again.';
      } else {
        note.textContent = ar
          ? 'الملف كله صور بلا طبقة نص، فلم يظهر نص للاستخراج. اضغط «اقرأه صور» ليُقرأ على الجهاز — الملف الطويل قد يستغرق دقائق.'
          : 'The file is all page images with no text layer, so there was no text to extract. Press “Read as images” to read it on this device — a long file can take minutes.';
      }
      note.hidden = false;
    }
    if (btn) btn.hidden = false;
  }

  d.addEventListener('a17:ocr-start', function () {
    showCancel();
    resetOcrCopy();
  });
  d.addEventListener('a17:ocr-end', function () { clearCancel(); });
  d.addEventListener('a17:ocr-pending', function (event) {
    clearCancel();
    // The app opens the preview right after the extraction resolves and relabels
    // the control there, so this waits one task to have the last word.
    var detail = event && event.detail;
    setTimeout(function () { markNoText(detail); }, 0);
  });
  d.addEventListener('change', function (event) {
    var t = event.target;
    if (t && t.id === 'fileInput') { clearCancel(); resetOcrCopy(); }
  }, true);

  /* ---- 4. leave the "getting ready" state once the app has wired itself ---- */
  function markReady() {
    if (!html.classList.contains('app-booting')) return;
    html.classList.remove('app-booting');
    var veil = d.getElementById('bootVeil');
    if (veil && veil.parentNode) veil.parentNode.removeChild(veil);
    var card = d.getElementById('workCard');
    if (card) card.removeAttribute('aria-busy');
  }

  if (d.readyState === 'loading') {
    d.addEventListener('DOMContentLoaded', function () { setTimeout(markReady, 0); });
  } else {
    setTimeout(markReady, 0);
  }
  // never leave the card stuck behind the veil
  setTimeout(markReady, 8000);
})();
