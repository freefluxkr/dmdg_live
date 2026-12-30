/* books.dmdg-live.com 4-Layer Capture & Scrape Shield
 * 1. Full-viewport dynamic forensic watermark + MutationObserver tamper guard
 * 2. Capture shortcut & focus-loss privacy blur veil
 * 3. Copy / Select / Drag / Right-click / Print block
 * 4. Canvas pixel watermarking & anti-scrape hardening
 */
(function () {
  'use strict';
  if (window.DMDG_BOOKS_SHIELD) return;

  var SID_KEY = 'dmdg_books_sid';
  var WM_ID = 'dmdg-forensic-wm';
  var VEIL_ID = 'dmdg-privacy-veil';
  var STYLE_ID = 'dmdg-shield-style';
  var TOAST_ID = 'dmdg-shield-toast';
  var BLUR_CLASS = 'dmdg-shield-blurred';

  var ADMIN_EMAILS = {
    'tuesvonita@gmail.com': true,
    'dmdg.official@gmail.com': true
  };
  var currentIdentity = '';
  var watermarkExempt = false;
  var tempVeilTimer = null;
  var toastTimer = null;
  var isApplyingSelf = false;
  var observer = null;

  function isAdminEmail(email) {
    return Boolean(ADMIN_EMAILS[String(email || '').trim().toLowerCase()]);
  }

  function getSessionId() {
    try {
      var sid = localStorage.getItem(SID_KEY);
      if (!sid || !/^GUEST-[0-9A-F]{6}$/.test(sid)) {
        var bytes = new Uint8Array(3);
        if (window.crypto && window.crypto.getRandomValues) {
          window.crypto.getRandomValues(bytes);
        } else {
          for (var i = 0; i < 3; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        var hex = Array.prototype.map.call(bytes, function (b) {
          return ('0' + b.toString(16)).slice(-2).toUpperCase();
        }).join('');
        sid = 'GUEST-' + hex;
        localStorage.setItem(SID_KEY, sid);
      }
      return sid;
    } catch (_) {
      return 'GUEST-SESSION';
    }
  }

  var sessionSid = getSessionId();

  function getKstTimestamp() {
    var d = new Date(Date.now() + 9 * 3600 * 1000);
    var yyyy = d.getUTCFullYear();
    var mm = ('0' + (d.getUTCMonth() + 1)).slice(-2);
    var dd = ('0' + d.getUTCDate()).slice(-2);
    var hh = ('0' + d.getUTCHours()).slice(-2);
    var mi = ('0' + d.getUTCMinutes()).slice(-2);
    return yyyy + '-' + mm + '-' + dd + ' ' + hh + ':' + mi + ' KST';
  }

  function getWatermarkLabel() {
    var who = (currentIdentity || '').trim() || sessionSid;
    return who + ' · ' + getKstTimestamp() + ' · books.dmdg-live.com 무단복제금지';
  }

  function escXml(s) {
    return String(s || '').replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c];
    });
  }

  function buildWatermarkDataUri(label) {
    var safe = escXml(label);
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="680" height="320" viewBox="0 0 680 320">' +
        '<g transform="translate(340,160) rotate(-24)">' +
          '<text x="0" y="-22" text-anchor="middle" font-family="Pretendard,sans-serif" font-size="13" font-weight="800" fill="#0f172a" stroke="#ffffff" stroke-width="2" paint-order="stroke" stroke-opacity="0.75">' + safe + '</text>' +
          '<text x="0" y="34" text-anchor="middle" font-family="Pretendard,sans-serif" font-size="11" font-weight="700" fill="#f8fafc" stroke="#0f172a" stroke-width="2" paint-order="stroke" stroke-opacity="0.85">' + safe + '</text>' +
        '</g>' +
      '</svg>';
    return 'url("data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) + '")';
  }

  function isEditableTarget(el) {
    if (!el) return false;
    var tag = (el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA') return true;
    if (el.isContentEditable) return true;
    return Boolean(el.closest && el.closest('input, textarea, [contenteditable="true"]'));
  }

  function notify(msg) {
    if (typeof window.showToast === 'function') {
      try {
        window.showToast(msg);
        return;
      } catch (_) {}
    }
    var body = document.body;
    if (!body) return;
    var el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = TOAST_ID;
      el.style.cssText =
        'position:fixed;bottom:1.5rem;right:1.5rem;z-index:2147482900;background:rgba(15,23,42,0.96);' +
        'border:1px solid rgba(251,191,36,0.6);color:#f8fafc;padding:0.75rem 1.15rem;border-radius:12px;' +
        'font-size:0.84rem;font-family:Pretendard,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,0.45);max-width:380px;';
      body.appendChild(el);
    }
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (el) el.style.display = 'none';
    }, 3600);
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var head = document.head || document.documentElement;
    if (!head) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent =
      'body { -webkit-user-select: none !important; user-select: none !important; -webkit-touch-callout: none !important; }\n' +
      'input, textarea { -webkit-user-select: text !important; user-select: text !important; }\n' +
      'img, canvas { -webkit-user-drag: none !important; user-drag: none !important; }\n' +
      'html.' + BLUR_CLASS + ' body > *:not(#' + VEIL_ID + '):not(#' + WM_ID + '):not(#' + TOAST_ID + ') {\n' +
      '  filter: blur(22px) brightness(0.3) !important;\n' +
      '  pointer-events: none !important;\n' +
      '}\n' +
      '@media print {\n' +
      '  html, body, body * { display: none !important; visibility: hidden !important; }\n' +
      '}';
    head.appendChild(style);
  }

  function removeWatermark() {
    var wm = document.getElementById(WM_ID);
    if (!wm) return;
    isApplyingSelf = true;
    try {
      wm.remove();
    } finally {
      isApplyingSelf = false;
    }
  }

  function ensureWatermark() {
    if (watermarkExempt) {
      removeWatermark();
      return;
    }
    var body = document.body;
    if (!body) return;
    isApplyingSelf = true;
    try {
      var wm = document.getElementById(WM_ID);
      if (!wm) {
        wm = document.createElement('div');
        wm.id = WM_ID;
        wm.setAttribute('aria-hidden', 'true');
        body.appendChild(wm);
      }
      var bgUri = buildWatermarkDataUri(getWatermarkLabel());
      wm.style.cssText =
        'position:fixed !important;inset:0 !important;width:100vw !important;height:100vh !important;' +
        'z-index:2147482000 !important;pointer-events:none !important;user-select:none !important;' +
        '-webkit-user-select:none !important;display:block !important;visibility:visible !important;' +
        'opacity:0.09 !important;background-repeat:repeat !important;background-position:0 0 !important;' +
        'background-image:' + bgUri + ' !important;';
    } finally {
      isApplyingSelf = false;
    }
  }

  function ensureVeil() {
    var body = document.body;
    if (!body) return null;
    var veil = document.getElementById(VEIL_ID);
    if (!veil) {
      isApplyingSelf = true;
      try {
        veil = document.createElement('div');
        veil.id = VEIL_ID;
        veil.style.cssText =
          'position:fixed !important;inset:0 !important;z-index:2147482500 !important;display:none;' +
          'align-items:center;justify-content:center;padding:1.5rem;' +
          'backdrop-filter:blur(24px);-webkit-backdrop-filter:blur(24px);' +
          'background:rgba(7,15,34,0.92);color:#f8fafc;font-family:Pretendard,sans-serif;';
        veil.innerHTML =
          '<div style="max-width:460px;width:100%;text-align:center;padding:2rem 1.75rem;border-radius:20px;' +
          'background:linear-gradient(155deg,rgba(15,26,52,0.96),rgba(29,34,89,0.92));' +
          'border:1.5px solid rgba(251,191,36,0.55);box-shadow:0 24px 60px rgba(0,0,0,0.6);">' +
            '<div style="font-size:1.35rem;font-weight:900;color:#fde68a;margin-bottom:0.7rem;">🔒 화면 보호 모드 작동 중</div>' +
            '<div id="dmdg-veil-msg" style="font-size:0.92rem;line-height:1.65;color:#cbd5e1;">' +
              'books.dmdg-live.com 보안 열람실은 화면 캡처 및 무단 복제를 제한합니다. 브라우저 창을 클릭하면 열람 화면으로 복귀합니다.' +
            '</div>' +
          '</div>';
        veil.addEventListener('click', function () {
          if (document.hasFocus() && !document.hidden) {
            hideVeil();
          }
        });
        body.appendChild(veil);
      } finally {
        isApplyingSelf = false;
      }
    }
    return veil;
  }

  function showVeil(customMsg, durationMs) {
    var veil = ensureVeil();
    if (!veil) return;
    var msgEl = document.getElementById('dmdg-veil-msg');
    if (msgEl) {
      msgEl.textContent = customMsg ||
        'books.dmdg-live.com 보안 열람실은 화면 캡처 및 무단 복제를 제한합니다. 브라우저 창을 클릭하면 열람 화면으로 복귀합니다.';
    }
    document.documentElement.classList.add(BLUR_CLASS);
    veil.style.display = 'flex';
    clearTimeout(tempVeilTimer);
    if (durationMs && durationMs > 0) {
      tempVeilTimer = setTimeout(function () {
        if (document.hasFocus() && !document.hidden) {
          hideVeil();
        }
      }, durationMs);
    }
  }

  function hideVeil() {
    clearTimeout(tempVeilTimer);
    document.documentElement.classList.remove(BLUR_CLASS);
    var veil = document.getElementById(VEIL_ID);
    if (veil) veil.style.display = 'none';
  }

  function checkWatermarkIntegrity() {
    if (watermarkExempt || isApplyingSelf || !document.body) return;
    var wm = document.getElementById(WM_ID);
    if (!wm) {
      ensureWatermark();
      showVeil('보안 워터마크 변조가 감지되어 화면을 일시 보호합니다.', 3000);
      notify('보안 워터마크는 제거할 수 없습니다.');
      return;
    }
    var cs = window.getComputedStyle(wm);
    var rect = wm.getBoundingClientRect();
    var op = parseFloat(cs.opacity);
    var tampered =
      cs.display === 'none' ||
      cs.visibility === 'hidden' ||
      !isFinite(op) ||
      op < 0.05 ||
      rect.width < window.innerWidth * 0.9 ||
      rect.height < window.innerHeight * 0.9;
    if (tampered) {
      ensureWatermark();
      showVeil('보안 워터마크 변조가 감지되어 화면을 일시 보호합니다.', 3000);
      notify('보안 워터마크는 숨기거나 축소할 수 없습니다.');
    }
  }

  function bindEvents() {
    window.addEventListener('blur', function () {
      showVeil();
    });
    window.addEventListener('focus', function () {
      if (!document.hidden) hideVeil();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) showVeil();
      else if (document.hasFocus()) hideVeil();
    });

    window.addEventListener('beforeprint', function () {
      showVeil('인쇄 및 PDF 저장이 차단되어 있습니다.');
    });
    window.addEventListener('afterprint', function () {
      if (document.hasFocus() && !document.hidden) hideVeil();
    });

    document.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      notify('books.dmdg-live.com 보안 열람실에서는 우클릭이 제한됩니다.');
    }, true);

    document.addEventListener('dragstart', function (e) {
      e.preventDefault();
    }, true);

    document.addEventListener('selectstart', function (e) {
      if (!isEditableTarget(e.target)) {
        e.preventDefault();
      }
    }, true);

    ['copy', 'cut'].forEach(function (evtName) {
      document.addEventListener(evtName, function (e) {
        if (!isEditableTarget(e.target)) {
          e.preventDefault();
          notify('무단 복제 방지를 위해 텍스트 복사가 제한됩니다.');
        }
      }, true);
    });

    function handleKey(e) {
      var k = (e.key || '').toLowerCase();
      var mod = e.ctrlKey || e.metaKey;
      var editable = isEditableTarget(document.activeElement);

      if (e.key === 'PrintScreen' || e.code === 'PrintScreen') {
        e.preventDefault();
        showVeil('화면 캡처 단축키가 감지되어 화면을 보호합니다.', 2500);
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText('').catch(function () {});
          }
        } catch (_) {}
        notify('화면 캡처가 제한되어 있습니다.');
        return;
      }

      if (
        e.key === 'F12' ||
        (mod && e.shiftKey && (k === 'i' || k === 'j' || k === 'c' || k === 's')) ||
        (e.metaKey && e.shiftKey && (k === '3' || k === '4' || k === '5'))
      ) {
        e.preventDefault();
        showVeil('캡처 또는 개발자 도구 단축키가 감지되어 화면을 보호합니다.', 2500);
        notify('보안 열람실에서는 캡처 및 개발자 도구 단축키가 제한됩니다.');
        return;
      }

      if (mod && (k === 'p' || k === 's' || k === 'u')) {
        e.preventDefault();
        notify('books.dmdg-live.com에서는 저장, 인쇄 및 소스 보기가 제한됩니다.');
        return;
      }

      if (mod && (k === 'c' || k === 'a') && !editable) {
        e.preventDefault();
        notify('무단 복제 방지를 위해 복사 및 전체 선택이 제한됩니다.');
      }
    }

    document.addEventListener('keydown', handleKey, true);
    document.addEventListener('keyup', function (e) {
      if (e.key === 'PrintScreen' || e.code === 'PrintScreen') {
        handleKey(e);
      }
    }, true);
  }

  function initDom() {
    injectStyle();
    ensureWatermark();
    ensureVeil();
    if (!observer && document.body && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(function () {
        checkWatermarkIntegrity();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden']
      });
    }
  }

  function stampPdfCanvas(canvas) {
    if (watermarkExempt || !canvas || !canvas.getContext) return;
    try {
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      var w = canvas.width;
      var h = canvas.height;
      if (!w || !h) return;
      var label = getWatermarkLabel();
      ctx.save();
      var fontSize = Math.max(14, Math.round(w / 46));
      ctx.font = '700 ' + fontSize + 'px Pretendard, sans-serif';
      ctx.fillStyle = 'rgba(15, 23, 42, 0.09)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var stepX = Math.max(360, Math.round(w * 0.45));
      var stepY = Math.max(220, Math.round(h * 0.24));
      for (var y = -h * 0.2; y < h * 1.2; y += stepY) {
        for (var x = -w * 0.2; x < w * 1.2; x += stepX) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(-24 * Math.PI / 180);
          ctx.fillText(label, 0, 0);
          ctx.restore();
        }
      }
      ctx.restore();
    } catch (_) {}
  }

  function lockCanvasExport(canvas) {
    if (!canvas) return;
    try {
      Object.defineProperty(canvas, 'toDataURL', {
        configurable: false,
        value: function () {
          notify('보안 열람실에서는 이미지 추출이 차단됩니다.');
          return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
        }
      });
      Object.defineProperty(canvas, 'toBlob', {
        configurable: false,
        value: function (cb) {
          notify('보안 열람실에서는 이미지 추출이 차단됩니다.');
          if (typeof cb === 'function') cb(null);
        }
      });
    } catch (_) {}
  }

  function encodeZeroWidth(text) {
    var out = '\u200B';
    for (var i = 0; i < text.length; i++) {
      var bin = ('00000000' + text.charCodeAt(i).toString(2)).slice(-8);
      for (var b = 0; b < 8; b++) {
        out += bin[b] === '1' ? '\u200C' : '\u200D';
      }
    }
    return out + '\uFEFF';
  }

  function fingerprintArticle(articleEl) {
    if (!articleEl) return;
    try {
      var raw = ((currentIdentity || '').trim() || sessionSid) + '|' + getKstTimestamp();
      var zw = encodeZeroWidth(raw);
      var targets = articleEl.querySelectorAll('p, li');
      for (var i = 0; i < targets.length; i++) {
        if (i % 2 === 0 && !targets[i].getAttribute('data-dmdg-fp')) {
          targets[i].setAttribute('data-dmdg-fp', '1');
          var span = document.createElement('span');
          span.setAttribute('aria-hidden', 'true');
          span.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;';
          span.textContent = zw;
          targets[i].appendChild(span);
        }
      }
    } catch (_) {}
  }

  function setIdentity(email, isAdminFlag) {
    currentIdentity = String(email || '').trim();
    watermarkExempt = Boolean(isAdminFlag) || isAdminEmail(currentIdentity);
    if (watermarkExempt) {
      removeWatermark();
      hideVeil();
    } else {
      ensureWatermark();
    }
  }

  bindEvents();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDom);
  } else {
    initDom();
  }
  setInterval(ensureWatermark, 60000);
  setInterval(checkWatermarkIntegrity, 1500);

  window.DMDG_BOOKS_SHIELD = {
    setIdentity: setIdentity,
    stampPdfCanvas: stampPdfCanvas,
    lockCanvasExport: lockCanvasExport,
    fingerprintArticle: fingerprintArticle
  };
})();
