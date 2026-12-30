/**
 * DMDG A.C.E.S 공인 시험 성적 무결성 검증 & 임의 수정 차단 모듈
 * - 7대 시험 점수의 임의 입력, URL 파라미터 조작(?score=100), DevTools DOM 변조 방지
 * - 심화 3대 시험: 시험 완료 시 무결성 서명 토큰 발급 (데모 샘플은 연동 차단)
 * - 기초 4대 시험: Firebase Firestore(dmdg-live) 실명 기반 공인 응시 기록 조회 연동
 */
(function (global) {
  'use strict';

  const STORAGE_KEY = 'dmdg_aces_verified_scores_v1';
  const REPORTS_STORAGE_KEY = 'dmdg_aces_saved_reports_v1';
  const SIG_SALT = 'DMDG::ACES::LOCK::2026::INTEGRITY';
  const EXAM_ORDER = [
    'sql',
    'math',
    'data',
    'python',
    'smartcar_lakehouse',
    'graphrag_mcp',
    'continual_memory'
  ];

  const EXAM_CONFIG = {
    sql: {
      inputId: 'exam_sql',
      badgeId: 'badge_exam_sql',
      collection: 'sql_exam_submissions',
      label: 'SQL 실무 평가'
    },
    math: {
      inputId: 'exam_math',
      badgeId: 'badge_exam_math',
      collection: 'ai_math_exam_submissions',
      label: 'AI·LLM 사전수학'
    },
    data: {
      inputId: 'exam_data',
      badgeId: 'badge_exam_data',
      collection: 'ai_data_exam_submissions',
      label: 'AI 데이터 분석'
    },
    python: {
      inputId: 'exam_python',
      badgeId: 'badge_exam_python',
      collection: 'python_ai_exam_submissions',
      label: '파이썬 & ML/DL'
    },
    smartcar_lakehouse: {
      inputId: 'exam_smartcar',
      badgeId: 'badge_exam_smartcar',
      collection: 'dmdg_advanced_exam_submissions',
      label: '[심화 1] 자율주행 레이크하우스'
    },
    graphrag_mcp: {
      inputId: 'exam_graphrag',
      badgeId: 'badge_exam_graphrag',
      collection: 'dmdg_advanced_exam_submissions',
      label: '[심화 2] FastMCP·GraphRAG'
    },
    continual_memory: {
      inputId: 'exam_memory',
      badgeId: 'badge_exam_memory',
      collection: 'dmdg_advanced_exam_submissions',
      label: '[심화 3] 지속 메모리·모델정렬'
    }
  };

  const FIREBASE_CFG = {
    apiKey: 'AIzaSyBcS8aS5yHk2KFNYPImXslsFkSyoBwYrKI',
    authDomain: 'dmdg-live.firebaseapp.com',
    projectId: 'dmdg-live',
    storageBucket: 'dmdg-live.firebasestorage.app',
    messagingSenderId: '357433220336',
    appId: '1:357433220336:web:1a8914811da09123a0f635'
  };

  // Closure-protected verified state (not directly exposed as mutable plain object)
  const _verifiedState = Object.create(null);

  function _normalizeScore(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return null;
    const rounded = Math.round(n * 10) / 10;
    if (rounded < 0 || rounded > 100) return null;
    return rounded;
  }

  function _hash32(str, seed) {
    let h = (0x811c9dc5 ^ (seed >>> 0)) >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b) >>> 0;
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35) >>> 0;
    h ^= h >>> 16;
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function computeExamSig(examId, score, ts, studentName, source) {
    const payload = [
      SIG_SALT,
      String(examId || ''),
      String(score),
      String(ts || 0),
      String(studentName || '').trim(),
      String(source || 'exam')
    ].join('|');
    const p1 = _hash32(payload, 0x13579bdf);
    const p2 = _hash32(payload.split('').reverse().join(''), 0x2468ace0);
    return p1 + p2;
  }

  function _isValidRecord(examId, rec) {
    if (!rec || !EXAM_CONFIG[examId]) return false;
    const score = _normalizeScore(rec.score);
    if (score === null) return false;
    const ts = Number(rec.ts);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    const expected = computeExamSig(examId, score, ts, rec.studentName || '', rec.source || 'exam');
    return rec.sig === expected;
  }

  function _readRawStorage() {
    try {
      const raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function _writeVerifiedStorage() {
    try {
      const out = {};
      Object.keys(_verifiedState).forEach(function (examId) {
        out[examId] = Object.assign({}, _verifiedState[examId]);
      });
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
    } catch (_) {}
  }

  function _setVerifiedRecord(examId, score, ts, studentName, source) {
    const normScore = _normalizeScore(score);
    if (normScore === null || !EXAM_CONFIG[examId]) return null;
    const cleanName = String(studentName || '응시자').trim();
    const cleanSource = String(source || 'exam');
    const sig = computeExamSig(examId, normScore, ts, cleanName, cleanSource);
    const rec = Object.freeze({
      examId: examId,
      score: normScore,
      ts: Number(ts),
      studentName: cleanName,
      source: cleanSource,
      sig: sig
    });
    _verifiedState[examId] = rec;
    _writeVerifiedStorage();
    return rec;
  }

  function hydrateFromStorage() {
    const stored = _readRawStorage();
    Object.keys(EXAM_CONFIG).forEach(function (examId) {
      delete _verifiedState[examId];
      const rec = stored[examId];
      if (_isValidRecord(examId, rec)) {
        _verifiedState[examId] = Object.freeze({
          examId: examId,
          score: _normalizeScore(rec.score),
          ts: Number(rec.ts),
          studentName: String(rec.studentName || ''),
          source: String(rec.source || 'exam'),
          sig: rec.sig
        });
      }
    });
  }

  /**
   * 심화 시험 완료 시 호출 (실제 응시 완료만 허용, 샘플 데모는 호출 금지)
   */
  function recordOfficialExamScore(examId, score100, studentName) {
    hydrateFromStorage();
    const ts = Date.now();
    const cleanName = String(studentName || '응시자').trim() || '응시자';
    const rec = _setVerifiedRecord(examId, score100, ts, cleanName, 'official_exam');
    if (!rec) return '';
    try {
      const db = _getFirestore();
      if (db && EXAM_CONFIG[examId] && EXAM_CONFIG[examId].collection) {
        const docId = `ADV-${examId}-${ts}-${Math.random().toString(36).slice(2, 7)}`;
        db.collection(EXAM_CONFIG[examId].collection).doc(docId).set({
          id: docId,
          examId: rec.examId,
          studentName: rec.studentName,
          score100: rec.score,
          ts: rec.ts,
          submittedAt: new Date(rec.ts).toISOString(),
          sig: rec.sig
        }).catch(function () {});
      }
    } catch (_) {}
    const params = new URLSearchParams();
    params.set('exam', rec.examId);
    params.set('score', String(rec.score));
    params.set('ts', String(rec.ts));
    params.set('name', rec.studentName);
    params.set('sig', rec.sig);
    return params.toString();
  }

  /**
   * URL 서명 파라미터 및 로컬 저장소 무결성 동시 검증
   */
  function verifyPortalState(searchStr) {
    hydrateFromStorage();
    const params = new URLSearchParams(searchStr || global.location.search || '');
    const examId = params.get('exam');
    const scoreRaw = params.get('score');
    const tsRaw = params.get('ts');
    const nameRaw = params.get('name') || '';
    const sigRaw = params.get('sig') || '';

    let urlResult = { hasUrlExam: false, urlTampered: false, examId: null, score: null };

    if (examId || scoreRaw !== null) {
      urlResult.hasUrlExam = true;
      urlResult.examId = examId;
      const normScore = _normalizeScore(scoreRaw);
      const tsNum = Number(tsRaw);
      if (EXAM_CONFIG[examId] && normScore !== null && Number.isFinite(tsNum) && tsNum > 0 && sigRaw) {
        const expected = computeExamSig(examId, normScore, tsNum, nameRaw, 'official_exam');
        if (sigRaw === expected) {
          _setVerifiedRecord(examId, normScore, tsNum, nameRaw, 'official_exam');
          urlResult.score = normScore;
        } else {
          urlResult.urlTampered = true;
        }
      } else {
        urlResult.urlTampered = true;
      }
    }

    return {
      urlResult: urlResult,
      scores: getAllVerifiedScores()
    };
  }

  function _getFirestore() {
    if (typeof global.firebase === 'undefined' || typeof global.firebase.firestore !== 'function') {
      return null;
    }
    try {
      if (!global.firebase.apps || !global.firebase.apps.length) {
        global.firebase.initializeApp(FIREBASE_CFG);
      }
      return global.firebase.firestore();
    } catch (_) {
      return null;
    }
  }

  /**
   * Firebase Firestore에서 응시자 실명으로 7대 공인 시험(기초 4대 + 심화 3대) 성적 조회 및 서명 잠금
   */
  async function lookupFirestoreScoresByName(studentName) {
    const cleanName = String(studentName || '').trim();
    if (!cleanName) {
      throw new Error('응시자 성명을 입력해 주세요.');
    }

    const db = _getFirestore();
    if (!db) {
      throw new Error('Firebase Firestore 연결을 초기화할 수 없습니다. 인터넷 연결을 확인해 주세요.');
    }

    const basicIds = ['sql', 'math', 'data', 'python'];
    const advIds = ['smartcar_lakehouse', 'graphrag_mcp', 'continual_memory'];
    const matchedDetails = [];
    const normQueryName = cleanName.replace(/\s+/g, '').toLowerCase();

    for (let i = 0; i < basicIds.length; i++) {
      const examId = basicIds[i];
      const cfg = EXAM_CONFIG[examId];
      let snap = null;
      try {
        snap = await db.collection(cfg.collection).orderBy('submittedAt', 'desc').limit(300).get();
      } catch (_) {
        snap = await db.collection(cfg.collection).limit(300).get();
      }

      if (!snap || snap.empty) continue;

      let bestRecord = null;
      snap.docs.forEach(function (doc) {
        const d = doc.data();
        if (!d) return;
        const recName = String(d.studentName || '').trim();
        if (recName.replace(/\s+/g, '').toLowerCase() !== normQueryName) return;
        const sc = _normalizeScore(d.score100);
        if (sc === null) return;
        const recTs = d.submittedAt ? new Date(d.submittedAt).getTime() : Date.now();
        if (!bestRecord || recTs > bestRecord.ts) {
          bestRecord = { score: sc, ts: Number.isFinite(recTs) ? recTs : Date.now() };
        }
      });

      if (bestRecord) {
        _setVerifiedRecord(examId, bestRecord.score, bestRecord.ts, cleanName, 'firestore');
        matchedDetails.push({ examId: examId, label: cfg.label, score: bestRecord.score });
      }
    }

    // 심화 3대 시험 Firestore 조회
    try {
      let advSnap = null;
      try {
        advSnap = await db.collection('dmdg_advanced_exam_submissions').orderBy('submittedAt', 'desc').limit(300).get();
      } catch (_) {
        advSnap = await db.collection('dmdg_advanced_exam_submissions').limit(300).get();
      }
      if (advSnap && !advSnap.empty) {
        const advBest = {};
        advSnap.docs.forEach(function (doc) {
          const d = doc.data();
          if (!d || advIds.indexOf(d.examId) === -1) return;
          const recName = String(d.studentName || '').trim();
          if (recName.replace(/\s+/g, '').toLowerCase() !== normQueryName) return;
          const sc = _normalizeScore(d.score100);
          if (sc === null) return;
          const recTs = d.submittedAt ? new Date(d.submittedAt).getTime() : (Number(d.ts) || Date.now());
          if (!advBest[d.examId] || recTs > advBest[d.examId].ts) {
            advBest[d.examId] = { score: sc, ts: Number.isFinite(recTs) ? recTs : Date.now() };
          }
        });
        advIds.forEach(function (examId) {
          if (advBest[examId]) {
            _setVerifiedRecord(examId, advBest[examId].score, advBest[examId].ts, cleanName, 'firestore');
            matchedDetails.push({ examId: examId, label: EXAM_CONFIG[examId].label, score: advBest[examId].score });
          }
        });
      }
    } catch (_) {}

    return {
      matchedCount: matchedDetails.length,
      matchedDetails: matchedDetails,
      scores: getAllVerifiedScores()
    };
  }

  function getVerifiedRecord(examId) {
    const rec = _verifiedState[examId];
    return rec ? Object.assign({}, rec) : null;
  }

  function getAllVerifiedScores() {
    const out = {};
    Object.keys(EXAM_CONFIG).forEach(function (examId) {
      const rec = _verifiedState[examId];
      out[examId] = rec ? rec.score : 0;
    });
    return out;
  }

  function getVerifiedCount() {
    return Object.keys(_verifiedState).length;
  }

  function clearVerifiedScores() {
    Object.keys(_verifiedState).forEach(function (k) {
      delete _verifiedState[k];
    });
    try {
      global.localStorage.removeItem(STORAGE_KEY);
    } catch (_) {}
  }

  /**
   * 심화 시험 완료 시 호출 — Firestore 저장을 실제로 await하고 클라우드 저장 여부를 반환
   */
  async function saveOfficialExamScoreAsync(examId, score100, studentName) {
    hydrateFromStorage();
    const ts = Date.now();
    const cleanName = String(studentName || '응시자').trim() || '응시자';
    const rec = _setVerifiedRecord(examId, score100, ts, cleanName, 'official_exam');
    if (!rec) return { signedQuery: '', record: null, savedToCloud: false };
    let savedToCloud = false;
    try {
      const db = _getFirestore();
      if (db && EXAM_CONFIG[examId] && EXAM_CONFIG[examId].collection) {
        const docId = `ADV-${examId}-${ts}-${Math.random().toString(36).slice(2, 7)}`;
        await db.collection(EXAM_CONFIG[examId].collection).doc(docId).set({
          id: docId,
          examId: rec.examId,
          studentName: rec.studentName,
          score100: rec.score,
          ts: rec.ts,
          submittedAt: new Date(rec.ts).toISOString(),
          sig: rec.sig
        });
        savedToCloud = true;
      }
    } catch (_) {}
    const params = new URLSearchParams();
    params.set('exam', rec.examId);
    params.set('score', String(rec.score));
    params.set('ts', String(rec.ts));
    params.set('name', rec.studentName);
    params.set('sig', rec.sig);
    return {
      signedQuery: params.toString(),
      record: rec,
      savedToCloud: savedToCloud
    };
  }

  /**
   * 심화 시험: 추후 본인 이름으로 저장된 성적 조회 (dmdg_advanced_exam_submissions)
   */
  async function lookupAdvancedExamByName(examId, studentName) {
    const cleanName = String(studentName || '').trim();
    if (!cleanName) {
      throw new Error('응시자 성명을 입력해 주세요.');
    }
    const normQueryName = cleanName.replace(/\s+/g, '').toLowerCase();
    const history = [];

    const db = _getFirestore();
    if (db) {
      try {
        let snap = null;
        try {
          snap = await db.collection('dmdg_advanced_exam_submissions').orderBy('submittedAt', 'desc').limit(300).get();
        } catch (_) {
          snap = await db.collection('dmdg_advanced_exam_submissions').limit(300).get();
        }
        if (snap && !snap.empty) {
          snap.docs.forEach(function (doc) {
            const d = doc.data();
            if (!d || d.examId !== examId) return;
            const recName = String(d.studentName || '').trim();
            if (recName.replace(/\s+/g, '').toLowerCase() !== normQueryName) return;
            const sc = _normalizeScore(d.score100);
            if (sc === null) return;
            const recTs = d.submittedAt ? new Date(d.submittedAt).getTime() : (Number(d.ts) || Date.now());
            history.push({
              id: d.id || doc.id,
              examId: d.examId,
              studentName: recName,
              score100: sc,
              ts: Number.isFinite(recTs) ? recTs : Date.now(),
              submittedAt: d.submittedAt || new Date(recTs || Date.now()).toISOString(),
              sig: d.sig || computeExamSig(examId, sc, recTs || Date.now(), recName, 'official_exam')
            });
          });
        }
      } catch (_) {}
    }

    // 로컬 검증 저장소 병합
    hydrateFromStorage();
    const localRec = _verifiedState[examId];
    if (localRec && String(localRec.studentName || '').replace(/\s+/g, '').toLowerCase() === normQueryName) {
      const exists = history.some(function (h) {
        return Math.abs(h.ts - localRec.ts) < 2000 && h.score100 === localRec.score;
      });
      if (!exists) {
        history.push({
          id: 'LOCAL-' + examId + '-' + localRec.ts,
          examId: localRec.examId,
          studentName: localRec.studentName,
          score100: localRec.score,
          ts: localRec.ts,
          submittedAt: new Date(localRec.ts).toISOString(),
          sig: localRec.sig
        });
      }
    }

    history.sort(function (a, b) { return b.ts - a.ts; });
    const latest = history.length > 0 ? history[0] : null;
    if (latest) {
      _setVerifiedRecord(examId, latest.score100, latest.ts, latest.studentName, 'firestore');
    }
    return {
      found: Boolean(latest),
      record: latest,
      history: history
    };
  }

  function _readLocalReports() {
    try {
      const raw = global.localStorage.getItem(REPORTS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function _writeLocalReports(list) {
    try {
      global.localStorage.setItem(REPORTS_STORAGE_KEY, JSON.stringify(list.slice(0, 100)));
    } catch (_) {}
  }

  /**
   * A.C.E.S 진단 리포트 저장 (exam_results 컬렉션 — firestore.rules 허용 규칙 준수)
   */
  async function saveAcesDiagnosisReport(studentName, payload) {
    const cleanName = String(studentName || '').trim();
    if (!cleanName) {
      throw new Error('저장할 본인 성명을 입력해 주세요.');
    }
    const ts = Date.now();
    const rawScore = Number(payload && payload.score100);
    const clampedScore = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore * 10) / 10)) : 0;
    const docId = `ACES-${ts}-${Math.random().toString(36).slice(2, 7)}`;
    const record = {
      id: docId,
      examId: 'aces_report',
      studentName: cleanName,
      score100: clampedScore,
      modeLabel: String((payload && payload.modeLabel) || ''),
      reportType: String((payload && payload.reportType) || 'self'),
      scores6: Array.isArray(payload && payload.scores6) ? payload.scores6.map(function (v) { return Math.max(0, Math.min(100, Math.round(Number(v) || 0))); }) : [0, 0, 0, 0, 0, 0],
      topJobName: String((payload && payload.topJobName) || ''),
      topJobProb: Number((payload && payload.topJobProb) || 0),
      submittedAt: new Date(ts).toISOString(),
      ts: ts
    };

    const localList = _readLocalReports();
    localList.unshift(record);
    _writeLocalReports(localList);

    let savedToCloud = false;
    const db = _getFirestore();
    if (db) {
      try {
        await db.collection('exam_results').doc(docId).set(record);
        savedToCloud = true;
      } catch (_) {}
    }

    return {
      record: record,
      savedToCloud: savedToCloud
    };
  }

  /**
   * A.C.E.S 진단 리포트 본인 이름 조회 (exam_results 컬렉션 + localStorage 병합)
   */
  async function lookupAcesDiagnosisByName(studentName) {
    const cleanName = String(studentName || '').trim();
    if (!cleanName) {
      throw new Error('조회할 본인 성명을 입력해 주세요.');
    }
    const normQueryName = cleanName.replace(/\s+/g, '').toLowerCase();
    const mapById = new Map();

    _readLocalReports().forEach(function (item) {
      if (!item || item.examId !== 'aces_report') return;
      if (String(item.studentName || '').replace(/\s+/g, '').toLowerCase() !== normQueryName) return;
      mapById.set(item.id, item);
    });

    const db = _getFirestore();
    if (db) {
      try {
        let snap = null;
        try {
          snap = await db.collection('exam_results').orderBy('submittedAt', 'desc').limit(300).get();
        } catch (_) {
          snap = await db.collection('exam_results').limit(300).get();
        }
        if (snap && !snap.empty) {
          snap.docs.forEach(function (doc) {
            const d = doc.data();
            if (!d || d.examId !== 'aces_report') return;
            if (String(d.studentName || '').replace(/\s+/g, '').toLowerCase() !== normQueryName) return;
            const id = d.id || doc.id;
            mapById.set(id, Object.assign({}, d, { id: id }));
          });
        }
      } catch (_) {}
    }

    const history = Array.from(mapById.values()).sort(function (a, b) {
      const tb = Number(b.ts) || new Date(b.submittedAt || 0).getTime() || 0;
      const ta = Number(a.ts) || new Date(a.submittedAt || 0).getTime() || 0;
      return tb - ta;
    });

    return {
      found: history.length > 0,
      record: history.length > 0 ? history[0] : null,
      history: history
    };
  }

  global.DMDGScoreLock = Object.freeze({
    EXAM_CONFIG: EXAM_CONFIG,
    EXAM_ORDER: EXAM_ORDER,
    computeExamSig: computeExamSig,
    recordOfficialExamScore: recordOfficialExamScore,
    saveOfficialExamScoreAsync: saveOfficialExamScoreAsync,
    lookupAdvancedExamByName: lookupAdvancedExamByName,
    saveAcesDiagnosisReport: saveAcesDiagnosisReport,
    lookupAcesDiagnosisByName: lookupAcesDiagnosisByName,
    verifyPortalState: verifyPortalState,
    lookupFirestoreScoresByName: lookupFirestoreScoresByName,
    getVerifiedRecord: getVerifiedRecord,
    getAllVerifiedScores: getAllVerifiedScores,
    getVerifiedCount: getVerifiedCount,
    clearVerifiedScores: clearVerifiedScores
  });
})(window);

