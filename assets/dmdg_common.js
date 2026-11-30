/* DMDG 공통 로고 홈 버튼 v2 (Theme 7: Deep Indigo / Jade Teal / Sunset Orange)
   - 모든 페이지에서 '당목담글' 로고 → https://dmdg-live.com/ 복귀
   - 일반 페이지 : 페이지 최상단 바(in-flow, 기존 헤더 위) + 스크롤 시 좌하단 둥근 버튼
   - 앱형 페이지(body flex/grid, 100vh 셸, admin/reader 등): 레이아웃을 건드리지 않도록 좌하단 둥근 버튼만 상시 표시
   - 사용법: <script src="https://dmdg-live.com/assets/dmdg_common.js" defer></script>
   - 강제 모드: <body data-dmdg-home="fab"> (버튼만) / "bar" (바) / data-no-dmdg-home (끔) */
(function () {
  'use strict';
  if (window.__dmdgHomeInit) return;
  window.__dmdgHomeInit = true;
  try { if (window.top !== window.self) return; } catch (e) { return; }

  var HOME = 'https://dmdg-live.com/';
  var LOGO = 'https://dmdg-live.com/assets/dmdg_logo_128.png';
  var host = location.hostname;
  var isMain = (host === 'dmdg-live.com' || host === 'www.dmdg-live.com') &&
    (location.pathname === '/' || /^\/index(\.html)?$/.test(location.pathname));
  if (isMain) return; /* 메인은 자체 헤더 로고 사용 */

  function isAppShell() {
    var b = document.body, cs = getComputedStyle(b);
    if (/grid/.test(cs.display)) return true;
    if (/flex/.test(cs.display) && (!/column/.test(cs.flexDirection) || cs.justifyContent === 'center')) return true;
    if (/hidden|clip/.test(getComputedStyle(document.documentElement).overflowY) || /hidden|clip/.test(cs.overflowY)) return true;
    var vh = window.innerHeight, kids = b.children;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i], ks = getComputedStyle(k);
      if (ks.position === 'fixed' || ks.position === 'absolute' || ks.display === 'none') continue;
      var h = k.offsetHeight;
      if (h >= vh * 0.95 && h <= vh * 1.02 && /auto|hidden|scroll/.test(ks.overflowY)) return true;
      if (/^\s*(100vh|100dvh)\s*$/.test(ks.height) || k.style.height === '100vh') return true;
    }
    return false;
  }

  function init() {
    var body = document.body;
    if (!body || body.hasAttribute('data-no-dmdg-home')) return;
    var mode = body.getAttribute('data-dmdg-home') || (isAppShell() ? 'fab' : 'bar');
    var label = '당목담글 · DMDG 메인으로';

    var css = document.createElement('style');
    css.id = 'dmdg-home-style';
    css.textContent =
      '#dmdg-home-bar{box-sizing:border-box;display:flex;align-items:center;gap:10px;height:48px;padding:0 14px;' +
      'background:linear-gradient(90deg,#3B3E79 0%,#0D7A6F 70%,#F06E28 100%);color:#fff;font:700 14px/1 "Pretendard","Noto Sans KR",system-ui,sans-serif;' +
      'position:relative;z-index:2147483000;width:auto;align-self:stretch;flex:none}' +
      '#dmdg-home-bar a{display:inline-flex;align-items:center;gap:9px;color:#fff;text-decoration:none}' +
      '#dmdg-home-bar img{width:34px;height:34px;border-radius:50%;background:#fff;border:2px solid rgba(255,255,255,.85);object-fit:cover;box-shadow:0 2px 8px rgba(0,0,0,.25);transition:transform .15s}' +
      '#dmdg-home-bar a:hover img{transform:scale(1.08)}' +
      '#dmdg-home-bar .dmdg-home-sub{font-weight:500;font-size:12px;opacity:.85}' +
      '#dmdg-home-fab{position:fixed;bottom:12px;left:10px;z-index:2147483001;display:inline-flex;align-items:center;justify-content:center;' +
      'width:40px;height:40px;border-radius:50%;background:#fff;box-shadow:0 4px 12px rgba(59,62,121,.4);border:2px solid #3B3E79;' +
      'text-decoration:none;opacity:0;pointer-events:none;transition:opacity .2s,transform .15s}' +
      '#dmdg-home-fab.show{opacity:.85;pointer-events:auto}' +
      '#dmdg-home-fab:hover{opacity:1;transform:scale(1.08)}' +
      '#dmdg-home-fab img{width:100%;height:100%;border-radius:50%;object-fit:cover;display:block}' +
      '@media(max-width:600px){#dmdg-home-bar .dmdg-home-sub{display:none}}' +
      '@media print{#dmdg-home-bar,#dmdg-home-fab{display:none!important}}';
    document.head.appendChild(css);

    if (mode !== 'fab') {
      var bar = document.createElement('div');
      bar.id = 'dmdg-home-bar';
      bar.setAttribute('role', 'navigation');
      bar.setAttribute('aria-label', 'DMDG 메인 이동');
      bar.innerHTML = '<a href="' + HOME + '" title="' + label + '"><img src="' + LOGO + '" alt="DMDG 당목담글 로고">' +
        '<span>DMDG 당목담글</span><span class="dmdg-home-sub">← 메인으로</span></a>';
      body.insertBefore(bar, body.firstChild);
      /* body 패딩/여백이 있는 페이지에서도 전폭으로 */
      var cs = getComputedStyle(body);
      var pt = parseFloat(cs.paddingTop) || 0, pr = parseFloat(cs.paddingRight) || 0, pl = parseFloat(cs.paddingLeft) || 0;
      if (pt || pr || pl) {
        bar.style.margin = '-' + pt + 'px -' + pr + 'px 10px -' + pl + 'px';
      }
    }

    var fab = document.createElement('a');
    fab.id = 'dmdg-home-fab';
    fab.href = HOME;
    fab.title = label;
    fab.setAttribute('aria-label', label);
    fab.innerHTML = '<img src="' + LOGO + '" alt="DMDG 당목담글 로고">';
    body.appendChild(fab);

    function onScroll() {
      var y = window.scrollY || document.documentElement.scrollTop || 0;
      fab.classList.toggle('show', mode === 'fab' || y > 60);
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
