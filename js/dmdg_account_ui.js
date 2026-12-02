/**
 * dmdg_account_ui.js
 * DMDG 공통 Google 단일 로그인 & 우측 상단 계정/설정(⚙️) 드롭다운 UI 모듈
 * - Google 로그인 단독 고정 (카카오 등 타 소셜 로그인 미지원)
 * - 구독 상태, 오늘 남은 AI 교차검증 횟수, PDF 다운로드 정책 표시 & Sign Out
 */
(function (global) {
  'use strict';

  const QUOTA_ENDPOINT = 'https://us-central1-dmdg-live.cloudfunctions.net/getAccountQuota';
  const DEFAULT_FIREBASE_CONFIG = {
    apiKey: 'AIzaSyBcS8aS5yHk2KFNYPImXslsFkSyoBwYrKI',
    authDomain: 'dmdg-live.firebaseapp.com',
    projectId: 'dmdg-live',
    storageBucket: 'dmdg-live.firebasestorage.app',
    messagingSenderId: '357433220336',
    appId: '1:357433220336:web:1a8914811da09123a0f635',
    measurementId: 'G-RRYE7JKKWX'
  };

  let _initialized = false;
  let _mountEl = null;
  let _theme = 'dark';
  let _currentUser = null;
  let _quotaCache = null;
  let _dropdownOpen = false;
  let _pendingLoginResolvers = [];
  let _authBound = false;

  function ensureFirebaseAuth() {
    if (typeof global.firebase === 'undefined') {
      throw new Error('Firebase SDK가 아직 로드되지 않았습니다.');
    }
    if (!global.firebaseConfig) {
      global.firebaseConfig = DEFAULT_FIREBASE_CONFIG;
    }
    if (!global.firebase.apps || !global.firebase.apps.length) {
      global.firebase.initializeApp(global.firebaseConfig);
    }
    if (typeof global.firebase.auth !== 'function') {
      throw new Error('Firebase Auth SDK가 로드되지 않았습니다.');
    }
    return global.firebase.auth();
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function injectStyles() {
    if (document.getElementById('dmdg-account-ui-style')) return;
    const style = document.createElement('style');
    style.id = 'dmdg-account-ui-style';
    style.textContent = `
      .dmdg-acc-wrap { position: relative; display: inline-flex; align-items: center; gap: 6px; font-family: 'Pretendard', 'Noto Sans KR', system-ui, sans-serif; z-index: 1000; }
      .dmdg-acc-btn {
        display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 13px;
        border-radius: 9999px; font-size: 12.5px; font-weight: 700; cursor: pointer;
        border: 1px solid rgba(148, 163, 184, 0.35); transition: all 0.18s ease; white-space: nowrap;
      }
      .dmdg-acc-wrap.theme-dark .dmdg-acc-btn {
        background: rgba(15, 23, 42, 0.78); color: #F8FAFC;
      }
      .dmdg-acc-wrap.theme-dark .dmdg-acc-btn:hover {
        background: rgba(30, 41, 59, 0.95); border-color: rgba(56, 189, 248, 0.7);
      }
      .dmdg-acc-wrap.theme-light .dmdg-acc-btn {
        background: #FFFFFF; color: #0F172A; border-color: #CBD5E1; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
      }
      .dmdg-acc-wrap.theme-light .dmdg-acc-btn:hover {
        background: #F8FAFC; border-color: #1D2863;
      }
      .dmdg-acc-pill {
        display: inline-flex; align-items: center; gap: 7px; height: 36px; padding: 0 6px 0 12px;
        border-radius: 9999px; font-size: 12.5px; font-weight: 700;
        border: 1px solid rgba(56, 189, 248, 0.38);
      }
      .dmdg-acc-wrap.theme-dark .dmdg-acc-pill {
        background: rgba(15, 23, 42, 0.82); color: #F8FAFC;
      }
      .dmdg-acc-wrap.theme-light .dmdg-acc-pill {
        background: #FFFFFF; color: #0F172A; border-color: #CBD5E1; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
      }
      .dmdg-acc-name {
        max-width: 118px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .dmdg-acc-gear {
        display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px;
        border-radius: 50%; border: none; cursor: pointer; font-size: 14px; transition: transform 0.2s, background 0.15s;
        background: rgba(148, 163, 184, 0.18); color: inherit;
      }
      .dmdg-acc-gear:hover { transform: rotate(35deg); background: rgba(56, 189, 248, 0.28); }
      .dmdg-acc-dropdown {
        position: absolute; top: calc(100% + 8px); right: 0; width: 292px; padding: 14px;
        border-radius: 14px; background: #0F172A; color: #F8FAFC;
        border: 1px solid rgba(56, 189, 248, 0.35); box-shadow: 0 20px 45px rgba(2, 6, 23, 0.65);
        z-index: 2147483500; display: none; text-align: left;
      }
      .dmdg-acc-dropdown.open { display: block; }
      .dmdg-acc-dd-head { border-bottom: 1px solid rgba(148, 163, 184, 0.18); padding-bottom: 10px; margin-bottom: 10px; }
      .dmdg-acc-dd-name { font-size: 14px; font-weight: 800; color: #FFFFFF; }
      .dmdg-acc-dd-email { font-size: 11.5px; color: #94A3B8; margin-top: 2px; word-break: break-all; }
      .dmdg-acc-dd-row {
        display: flex; justify-content: space-between; align-items: center; gap: 8px;
        padding: 6px 0; font-size: 12px; color: #CBD5E1;
      }
      .dmdg-acc-dd-badge {
        display: inline-block; padding: 2px 8px; border-radius: 9999px; font-size: 11px; font-weight: 800;
        background: rgba(16, 185, 129, 0.18); color: #34D399; border: 1px solid rgba(16, 185, 129, 0.35);
      }
      .dmdg-acc-dd-badge.pro {
        background: rgba(245, 158, 11, 0.2); color: #FBBF24; border-color: rgba(245, 158, 11, 0.45);
      }
      .dmdg-acc-dd-note {
        margin-top: 8px; padding: 8px 10px; border-radius: 8px; font-size: 11px; line-height: 1.45;
        background: rgba(30, 41, 59, 0.85); color: #94A3B8; border: 1px solid rgba(148, 163, 184, 0.15);
      }
      .dmdg-acc-dd-actions { display: flex; gap: 8px; margin-top: 12px; }
      .dmdg-acc-dd-btn {
        flex: 1; padding: 8px 10px; border-radius: 8px; font-size: 12px; font-weight: 700; cursor: pointer;
        border: 1px solid rgba(148, 163, 184, 0.25); background: #1E293B; color: #E2E8F0; transition: background 0.15s;
      }
      .dmdg-acc-dd-btn:hover { background: #334155; }
      .dmdg-acc-dd-btn.logout { background: rgba(220, 38, 38, 0.16); color: #FCA5A5; border-color: rgba(220, 38, 38, 0.35); }
      .dmdg-acc-dd-btn.logout:hover { background: rgba(220, 38, 38, 0.3); }

      /* Google Login Modal */
      #dmdgLoginModalBackdrop {
        position: fixed; inset: 0; background: rgba(2, 6, 23, 0.72); backdrop-filter: blur(5px);
        z-index: 2147483600; display: none; align-items: center; justify-content: center; padding: 16px;
      }
      #dmdgLoginModalBackdrop.open { display: flex; }
      .dmdg-login-modal {
        width: 100%; max-width: 420px; background: #0F172A; color: #F8FAFC;
        border: 1px solid rgba(56, 189, 248, 0.4); border-radius: 18px; padding: 24px 22px;
        box-shadow: 0 25px 60px rgba(0, 0, 0, 0.7); text-align: center;
        font-family: 'Pretendard', 'Noto Sans KR', system-ui, sans-serif;
      }
      .dmdg-login-modal h3 { margin: 8px 0 6px; font-size: 18px; font-weight: 800; color: #FFFFFF; }
      .dmdg-login-modal p { margin: 0 0 16px; font-size: 13px; color: #CBD5E1; line-height: 1.55; }
      .dmdg-google-btn {
        width: 100%; padding: 12px 16px; border-radius: 10px; border: 1px solid #CBD5E1;
        background: #FFFFFF; color: #0F172A; font-size: 14px; font-weight: 800; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center; gap: 10px;
        box-shadow: 0 4px 14px rgba(15, 23, 42, 0.25); transition: transform 0.15s, background 0.15s;
      }
      .dmdg-google-btn:hover { background: #F8FAFC; transform: translateY(-1px); }
      .dmdg-google-btn:disabled { opacity: 0.65; cursor: not-allowed; }
      .dmdg-login-cancel {
        margin-top: 10px; background: transparent; border: none; color: #94A3B8;
        font-size: 12.5px; cursor: pointer; padding: 6px 12px;
      }
      .dmdg-login-cancel:hover { color: #FFFFFF; }
      .dmdg-login-err {
        margin-top: 10px; padding: 8px 10px; border-radius: 8px; font-size: 11.5px; line-height: 1.45;
        background: rgba(220, 38, 38, 0.18); color: #FCA5A5; border: 1px solid rgba(220, 38, 38, 0.35);
        display: none; text-align: left;
      }

      @media (max-width: 640px) {
        .dmdg-acc-name { max-width: 66px; }
        .dmdg-acc-btn { padding: 0 10px; font-size: 12px; height: 34px; }
        .dmdg-acc-pill { height: 34px; padding: 0 5px 0 10px; }
      }
    `;
    document.head.appendChild(style);
  }

  function ensureLoginModal() {
    let backdrop = document.getElementById('dmdgLoginModalBackdrop');
    if (backdrop) return backdrop;
    backdrop = document.createElement('div');
    backdrop.id = 'dmdgLoginModalBackdrop';
    backdrop.innerHTML = `
      <div class="dmdg-login-modal" role="dialog" aria-modal="true" aria-labelledby="dmdgLoginModalTitle">
        <div style="font-size: 28px;">🔐</div>
        <h3 id="dmdgLoginModalTitle">Google 계정 로그인 필요</h3>
        <p id="dmdgLoginModalReason">본 기능은 Google 로그인 후 무료로 이용하실 수 있습니다.</p>
        <button type="button" id="dmdgGoogleSignInTrigger" class="dmdg-google-btn">
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#FFC107" d="M43.611,20.083H42V20H24v8h11.303c-1.649,4.657-6.08,8-11.303,8c-6.627,0-12-5.373-12-12c0-6.627,5.373-12,12-12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C12.955,4,4,12.955,4,24c0,11.045,8.955,20,20,20c11.045,0,20-8.955,20-20C44,22.659,43.862,21.35,43.611,20.083z"/>
            <path fill="#FF3D00" d="M6.306,14.691l6.571,4.819C14.655,15.108,18.961,12,24,12c3.059,0,5.842,1.154,7.961,3.039l5.657-5.657C34.046,6.053,29.268,4,24,4C16.318,4,9.656,8.337,6.306,14.691z"/>
            <path fill="#4CAF50" d="M24,44c5.166,0,9.86-1.977,13.409-5.192l-6.19-5.238C29.211,35.091,26.715,36,24,36c-5.202,0-9.619-3.317-11.283-7.946l-6.522,5.025C9.505,39.556,16.227,44,24,44z"/>
            <path fill="#1976D2" d="M43.611,20.083H42V20H24v8h11.303c-0.792,2.237-2.231,4.166-4.087,5.571c0.001-0.001,0.002-0.001,0.003-0.002l6.19,5.238C36.971,39.205,44,34,44,24C44,22.659,43.862,21.35,43.611,20.083z"/>
          </svg>
          <span>Google 계정으로 계속하기</span>
        </button>
        <div id="dmdgLoginErrBox" class="dmdg-login-err"></div>
        <button type="button" id="dmdgLoginCancelBtn" class="dmdg-login-cancel">취소하고 돌아가기</button>
        <div style="margin-top: 10px; font-size: 11px; color: #64748B;">
          ※ 어뷰징 방지 및 안전한 이용권 관리를 위해 Google 단일 로그인만 지원합니다.
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    const cancelBtn = backdrop.querySelector('#dmdgLoginCancelBtn');
    const signInBtn = backdrop.querySelector('#dmdgGoogleSignInTrigger');

    const closeWithCancel = () => {
      backdrop.classList.remove('open');
      const errBox = backdrop.querySelector('#dmdgLoginErrBox');
      if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
      while (_pendingLoginResolvers.length) {
        const p = _pendingLoginResolvers.shift();
        p.reject(new Error('LOGIN_CANCELLED'));
      }
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeWithCancel();
    });
    cancelBtn.addEventListener('click', closeWithCancel);

    signInBtn.addEventListener('click', async () => {
      const errBox = backdrop.querySelector('#dmdgLoginErrBox');
      if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
      signInBtn.disabled = true;
      try {
        const user = await signInWithGoogle();
        backdrop.classList.remove('open');
        while (_pendingLoginResolvers.length) {
          const p = _pendingLoginResolvers.shift();
          p.resolve(user);
        }
      } catch (err) {
        if (err && err.code === 'auth/popup-closed-by-user') {
          if (errBox) {
            errBox.style.display = 'block';
            errBox.textContent = '로그인 창이 닫혔습니다. 다시 시도해 주세요.';
          }
        } else if (err && err.code === 'auth/unauthorized-domain') {
          if (errBox) {
            errBox.style.display = 'block';
            errBox.textContent = `현재 도메인(${location.hostname})이 Firebase Authentication 승인 도메인에 등록되지 않았습니다. 관리자에게 도메인 승인을 요청해 주세요.`;
          }
        } else {
          if (errBox) {
            errBox.style.display = 'block';
            errBox.textContent = `로그인 오류: ${(err && err.message) || err}`;
          }
        }
      } finally {
        signInBtn.disabled = false;
      }
    });

    return backdrop;
  }

  async function signInWithGoogle() {
    const auth = ensureFirebaseAuth();
    const provider = new global.firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      const cred = await auth.signInWithPopup(provider);
      _currentUser = cred.user || auth.currentUser;
      syncUserDocSafe(_currentUser);
      render();
      refreshQuota().catch(() => {});
      return _currentUser;
    } catch (err) {
      if (err && err.code === 'auth/popup-blocked') {
        await auth.signInWithRedirect(provider);
        return null;
      }
      throw err;
    }
  }

  async function syncUserDocSafe(user) {
    if (!user) return;
    try {
      if (global.DMDGFirebaseBackend && typeof global.DMDGFirebaseBackend.syncUserProfile === 'function') {
        await global.DMDGFirebaseBackend.syncUserProfile({
          uid: user.uid,
          email: user.email,
          displayName: user.displayName
        });
        return;
      }
      if (typeof global.firebase !== 'undefined' && typeof global.firebase.firestore === 'function') {
        const db = global.firebase.firestore();
        await db.collection('users').doc(user.uid).set({
          uid: user.uid,
          email: String(user.email || '').trim().toLowerCase(),
          displayName: String(user.displayName || '사용자').trim(),
          lastLoginAt: global.firebase.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      }
    } catch (_) {
      // 프로필 동기화 실패가 로그인 흐름을 차단하지 않도록 무시
    }
  }

  async function getIdToken(forceRefresh = false) {
    try {
      const auth = ensureFirebaseAuth();
      const user = auth.currentUser || _currentUser;
      if (!user) return null;
      return await user.getIdToken(Boolean(forceRefresh));
    } catch (_) {
      return null;
    }
  }

  async function refreshQuota() {
    const token = await getIdToken(false);
    if (!token) {
      _quotaCache = null;
      render();
      return null;
    }
    try {
      const resp = await fetch(QUOTA_ENDPOINT, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      if (data && data.ok) {
        _quotaCache = data;
        render();
        return data;
      }
    } catch (_) {
      // 네트워크 일시 오류 시 기존 캐시 유지
    }
    return _quotaCache;
  }

  function updateQuotaFromResponse(quotaObj) {
    if (!quotaObj || typeof quotaObj !== 'object') return;
    _quotaCache = Object.assign({}, _quotaCache || {}, {
      ok: true,
      plan: quotaObj.plan || (_quotaCache && _quotaCache.plan) || 'free_trial',
      planLabel: quotaObj.planLabel || (_quotaCache && _quotaCache.planLabel) || '무료 체험 (~2026.12.31)',
      auditDailyLimit: typeof quotaObj.limit === 'number' ? quotaObj.limit : (_quotaCache && _quotaCache.auditDailyLimit) || 2,
      auditUsedToday: typeof quotaObj.used === 'number' ? quotaObj.used : (_quotaCache && _quotaCache.auditUsedToday) || 0,
      auditRemainingToday: typeof quotaObj.remaining === 'number' ? quotaObj.remaining : (_quotaCache && _quotaCache.auditRemainingToday) || 0,
      dateKey: quotaObj.dateKey || (_quotaCache && _quotaCache.dateKey) || ''
    });
    render();
  }

  function getDisplayLabel(user) {
    if (!user) return '';
    if (user.displayName && user.displayName.trim()) return user.displayName.trim();
    if (user.email) return user.email.split('@')[0];
    return 'Google 계정';
  }

  function render() {
    if (!_mountEl) return;
    const cls = `dmdg-acc-wrap theme-${_theme === 'light' ? 'light' : 'dark'}`;
    if (!_currentUser) {
      _dropdownOpen = false;
      _mountEl.innerHTML = `
        <div class="${cls}">
          <button type="button" class="dmdg-acc-btn" id="dmdgAccSignInBtn" title="Google 계정으로 로그인">
            <span>🔑</span>
            <span>Google 로그인</span>
          </button>
        </div>
      `;
      const btn = _mountEl.querySelector('#dmdgAccSignInBtn');
      if (btn) {
        btn.addEventListener('click', () => {
          requireGoogleLogin('DMDG AI 직무진단 · RedPen 교차검증 · 이용권 상태를 관리하려면 Google 계정으로 로그인하세요.').catch(() => {});
        });
      }
      return;
    }

    const name = getDisplayLabel(_currentUser);
    const email = _currentUser.email || '';
    const q = _quotaCache || {};
    const planLabel = q.planLabel || '무료 체험 (~2026.12.31)';
    const isPro = q.plan === 'pro';
    const limit = typeof q.auditDailyLimit === 'number' ? q.auditDailyLimit : 2;
    const rem = typeof q.auditRemainingToday === 'number' ? q.auditRemainingToday : limit;
    const booksCount = typeof q.purchasedBookCount === 'number' ? q.purchasedBookCount : 0;
    const dlPolicy = q.downloadPolicy || '~12/31 웹 무료 열람 · 2027.01.01 PDF 오픈';

    _mountEl.innerHTML = `
      <div class="${cls}">
        <div class="dmdg-acc-pill" title="${escapeHtml(email || name)}">
          <span style="font-size:13px;">👤</span>
          <span class="dmdg-acc-name">${escapeHtml(name)}</span>
          <button type="button" class="dmdg-acc-gear" id="dmdgAccGearBtn" aria-label="계정 및 구독 설정" aria-expanded="${_dropdownOpen ? 'true' : 'false'}">⚙️</button>
        </div>
        <div class="dmdg-acc-dropdown ${_dropdownOpen ? 'open' : ''}" id="dmdgAccDropdown">
          <div class="dmdg-acc-dd-head">
            <div class="dmdg-acc-dd-name">${escapeHtml(name)}</div>
            <div class="dmdg-acc-dd-email">${escapeHtml(email)}</div>
          </div>
          <div class="dmdg-acc-dd-row">
            <span>구독 상태</span>
            <span class="dmdg-acc-dd-badge ${isPro ? 'pro' : ''}">${escapeHtml(planLabel)}</span>
          </div>
          <div class="dmdg-acc-dd-row">
            <span>오늘 남은 교차검증</span>
            <strong style="color:#38BDF8;">${rem} / ${limit}회</strong>
          </div>
          <div class="dmdg-acc-dd-row">
            <span>소장 도서 / PDF</span>
            <strong style="color:#E2E8F0;">${booksCount > 0 ? `${booksCount}권 소장` : '무료 열람 중'}</strong>
          </div>
          <div class="dmdg-acc-dd-note">
            📥 ${escapeHtml(dlPolicy)}
          </div>
          <div class="dmdg-acc-dd-actions">
            <button type="button" class="dmdg-acc-dd-btn" id="dmdgAccRefreshBtn">🔄 새로고침</button>
            <button type="button" class="dmdg-acc-dd-btn logout" id="dmdgAccSignOutBtn">로그아웃</button>
          </div>
        </div>
      </div>
    `;

    const gearBtn = _mountEl.querySelector('#dmdgAccGearBtn');
    const refreshBtn = _mountEl.querySelector('#dmdgAccRefreshBtn');
    const signOutBtn = _mountEl.querySelector('#dmdgAccSignOutBtn');

    if (gearBtn) {
      gearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        _dropdownOpen = !_dropdownOpen;
        render();
        if (_dropdownOpen) refreshQuota().catch(() => {});
      });
    }
    if (refreshBtn) {
      refreshBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        refreshQuota().catch(() => {});
      });
    }
    if (signOutBtn) {
      signOutBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await signOut();
      });
    }
  }

  async function requireGoogleLogin(reasonMessage) {
    const auth = ensureFirebaseAuth();
    if (auth.currentUser) {
      _currentUser = auth.currentUser;
      return _currentUser;
    }
    const backdrop = ensureLoginModal();
    const reasonEl = backdrop.querySelector('#dmdgLoginModalReason');
    if (reasonEl && reasonMessage) {
      reasonEl.textContent = reasonMessage;
    }
    backdrop.classList.add('open');
    return new Promise((resolve, reject) => {
      _pendingLoginResolvers.push({ resolve, reject });
    });
  }

  async function signOut() {
    const auth = ensureFirebaseAuth();
    await auth.signOut();
    _currentUser = null;
    _quotaCache = null;
    _dropdownOpen = false;
    render();
  }

  function bindGlobalEventsOnce() {
    if (_authBound) return;
    _authBound = true;
    document.addEventListener('click', (e) => {
      if (!_dropdownOpen || !_mountEl) return;
      if (!_mountEl.contains(e.target)) {
        _dropdownOpen = false;
        render();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && _dropdownOpen) {
        _dropdownOpen = false;
        render();
      }
    });
  }

  function init(mountSelector, options = {}) {
    injectStyles();
    bindGlobalEventsOnce();
    _theme = options.theme === 'light' ? 'light' : 'dark';
    _mountEl = typeof mountSelector === 'string'
      ? document.querySelector(mountSelector)
      : mountSelector;

    try {
      const auth = ensureFirebaseAuth();
      _currentUser = auth.currentUser || null;
      if (!_initialized) {
        _initialized = true;
        auth.onAuthStateChanged((user) => {
          _currentUser = user || null;
          if (_currentUser) {
            syncUserDocSafe(_currentUser);
            refreshQuota().catch(() => {});
          } else {
            _quotaCache = null;
          }
          render();
        });
      }
    } catch (err) {
      console.warn('DMDGAccount init deferred/failed:', err.message || err);
    }
    render();
  }

  global.DMDGAccount = Object.freeze({
    init,
    getUser: () => _currentUser,
    getIdToken,
    refreshQuota,
    updateQuotaFromResponse,
    requireGoogleLogin,
    signOut
  });
})(window);
