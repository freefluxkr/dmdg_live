const crypto = require("crypto");
const zlib = require("zlib");
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { runCrossAudit } = require("./cross_audit_engine");
const { onDocumentCreated } = require("firebase-functions/v2/firestore");
const { setGlobalOptions } = require("firebase-functions/v2");
const admin = require("firebase-admin");

admin.initializeApp();

// 글로벌 설정 적용: 2세대 함수 배포 지역 및 오류가 있는 기본 compute 계정 우회를 위한 서비스 계정 지정
setGlobalOptions({
  region: "us-central1",
  serviceAccount: "dmdg-live@appspot.gserviceaccount.com"
});

const BASIC_EXAM_COLLECTIONS = {
  sql: "sql_exam_submissions",
  math: "ai_math_exam_submissions",
  data: "ai_data_exam_submissions",
  python: "python_ai_exam_submissions"
};

const ADVANCED_EXAM_IDS = [
  "smartcar_lakehouse",
  "graphrag_mcp",
  "continual_memory"
];

/**
 * 음성 릴레이/기부 시 월 최대 3회까지 무료 평가 횟수(+5회) 지급 공통 트랜잭션
 */
async function grantMonthlyVoiceReward(uid) {
  if (!uid) return;
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const maxRewardsPerMonth = 3;
  const userRef = admin.firestore().collection("users").doc(uid);

  await admin.firestore().runTransaction(async (transaction) => {
    const userDoc = await transaction.get(userRef);
    if (!userDoc.exists) {
      transaction.set(userRef, {
        free_evals: 8,
        reward_month: currentMonth,
        monthly_reward_count: 1
      }, { merge: true });
      return;
    }

    const userData = userDoc.data();
    let currentRewardMonth = userData.reward_month || "";
    let monthlyCount = userData.monthly_reward_count || 0;

    if (currentRewardMonth !== currentMonth) {
      currentRewardMonth = currentMonth;
      monthlyCount = 0;
    }

    if (monthlyCount < maxRewardsPerMonth) {
      transaction.set(userRef, {
        free_evals: admin.firestore.FieldValue.increment(5),
        reward_month: currentRewardMonth,
        monthly_reward_count: monthlyCount + 1
      }, { merge: true });
    }
  });
}

function normalizeName(name) {
  return String(name || "").replace(/\s+/g, "").toLowerCase();
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function parseTimestampMs(rawTs, fallback) {
  if (!rawTs) return fallback;
  if (typeof rawTs.toMillis === "function") return rawTs.toMillis();
  const ms = new Date(rawTs).getTime();
  return Number.isFinite(ms) ? ms : fallback;
}

function normalizeScoreValue(rawScore) {
  const n = Number(rawScore);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 10) / 10;
}

// 1. 텍스트 번역 프록시 함수 (Gemini 2.5 Flash 이용 - v2)
exports.translateText = onCall({
  secrets: ["GEMINI_API_KEY"],
  timeoutSeconds: 60,
  memory: "256MiB"
}, async (request) => {
  const { text, targetLang } = request.data || {};
  if (!text || !targetLang) {
    throw new HttpsError("invalid-argument", "필수 파라미터가 누락되었습니다.");
  }

  const apiKey = process.env.GEMINI_API_KEY || request.data.apiKey;
  if (!apiKey) {
    throw new HttpsError("failed-precondition", "서버 API 키가 구성되지 않았습니다.");
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;
  const prompt = `Translate the following literary/poetic sentence into the language with ISO 639-1 code "${targetLang}" naturally while maintaining its warm, comforting, and emotional tone. Respond ONLY with the translated text without any explanation, markdown, prefix, or quotation marks:\n\n"${text}"`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        contents: [{
          parts: [{ text: prompt }]
        }]
      })
    });

    if (!response.ok) {
      const errJson = await response.json();
      console.error("Gemini Translation API Error:", errJson);
      throw new HttpsError("internal", errJson.error?.message || "Gemini 번역 API 호출 실패");
    }

    const resData = await response.json();
    const translatedText = resData.candidates?.[0]?.content?.parts?.[0]?.text || "";

    return {
      translatedText: translatedText.trim()
    };
  } catch (err) {
    console.error("번역 에러 발생:", err);
    throw new HttpsError("internal", err.message || "번역 처리 중 문제가 발생했습니다.");
  }
});

// 2. 음성 발음 평가 프록시 함수 (Gemini 1.5 Flash 텍스트 분석 이용 - v2)
exports.evaluatePronunciation = onCall({
  secrets: ["GEMINI_API_KEY"],
  timeoutSeconds: 60,
  memory: "256MiB"
}, async (request) => {
  const { originalText, audioBase64, mimeType } = request.data || {};
  if (!originalText || !audioBase64) {
    throw new HttpsError("invalid-argument", "평가에 필요한 정보(오디오 데이터 등)가 누락되었습니다.");
  }

  let isPremium = false;
  let hasFreeCount = false;
  const uid = request.auth ? request.auth.uid : null;

  if (uid) {
    const userDoc = await admin.firestore().collection("users").doc(uid).get();
    if (userDoc.exists) {
      const data = userDoc.data();
      if (data.premium === true) {
        isPremium = true;
      }
      if (typeof data.free_evals === "number" && data.free_evals > 0) {
        hasFreeCount = true;
      }
    } else {
      hasFreeCount = true;
      await admin.firestore().collection("users").doc(uid).set({ free_evals: 3 }, { merge: true });
    }
  }

  const apiKey = process.env.GEMINI_API_KEY || request.data.apiKey;
  if (!apiKey) {
    throw new HttpsError("failed-precondition", "서버 API 키가 구성되지 않았습니다.");
  }

  if (!request.data.apiKey && !isPremium && !hasFreeCount) {
    throw new HttpsError("permission-denied", "무료 평가 횟수가 소진되었습니다. 프리미엄 결제 또는 API 키 등록이 필요합니다.");
  }

  if (!request.data.apiKey && !isPremium && hasFreeCount && uid) {
    await admin.firestore().collection("users").doc(uid).set({
      free_evals: admin.firestore.FieldValue.increment(-1)
    }, { merge: true });
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${apiKey}`;

  const prompt = `당신은 최고 수준의 아나운서 발음 코칭을 담당하는 한국어 음성학 전문가입니다.
사용자가 낭독해야 할 '원래 목표 문장'과, 사용자가 직접 녹음한 음성 파일이 제공됩니다.
제공된 음성을 직접 듣고 STT(Speech-to-Text)를 수행한 후, '원래 목표 문장'과 비교하여 발음, 억양, 속도 등을 엄밀하게 분석해 주세요.
절대 대충 평가하지 말고, 유료 프리미엄 과외를 받는 고객이 납득할 수 있는 수준의 날카롭고 전문적인 피드백을 제공해야 합니다.
만약 오디오에서 아무 소리도 들리지 않는다면 빈 소음이라고 명확히 지적해주세요.

원래 목표 문장: "${originalText}"

다음 형식의 JSON 데이터로만 응답해 주세요. 마크다운 기호나 추가 텍스트 없이 순수한 JSON만 반환해야 합니다.
{
  "score": <0~100 사이의 정수 (발음 정확도 점수)>,
  "good": "<사용자 발음의 장점과 칭찬 포인트 (다정하고 온화한 격려 톤)>",
  "improve": "<사용자가 발음을 개선할 수 있는 구체적인 피드백>",
  "bad_words": [
    {
      "word": "<원래 목표 문장에서 잘못 발음되거나 누락된 단어 (특수기호 제외)>",
      "meaning": "<이 한국어 단어의 사전적 의미나 뜻을 간결하게 설명 (한국어로 작성)>"
    }
  ]
}`;

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: mimeType || "audio/webm",
                data: audioBase64
              }
            }
          ]
        }],
        generationConfig: {
          responseMimeType: "application/json"
        }
      })
    });

    if (!response.ok) {
      const errJson = await response.json();
      console.error("Gemini Evaluation API Error:", errJson);
      throw new HttpsError("internal", errJson.error?.message || "Gemini 평가 API 호출 실패");
    }

    const resData = await response.json();
    let rawJsonString = resData.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    rawJsonString = rawJsonString.replace(/```json/g, "").replace(/```/g, "").trim();

    let result;
    try {
      result = JSON.parse(rawJsonString);
    } catch (parseErr) {
      console.error("JSON 파싱 에러:", rawJsonString);
      throw new HttpsError("internal", "AI 피드백 데이터를 분석하는 데 실패했습니다.");
    }

    return {
      score: result.score || 0,
      good: result.good || "목소리 기부 감사합니다! 따뜻한 음성이 돋보입니다.",
      improve: result.improve || "자음과 모음을 한 글자씩 차분하고 또박또박 발음해 보세요.",
      bad_words: result.bad_words || []
    };
  } catch (err) {
    throw new HttpsError("internal", err.message || "발음 평가 중 서버 오류가 발생했습니다.");
  }
});

// 3. 기존 relays 컬렉션 음성 기부 시 무료 평가 횟수 월간 보상 트리거
exports.onVoiceDonated = onDocumentCreated("relays/{docId}", async (event) => {
  const data = event.data ? event.data.data() : null;
  if (!data || !data.userId) return;
  await grantMonthlyVoiceReward(data.userId);
});

// 4. 신규 voice_relays 컬렉션 음성 이어읽기 등록 시 무료 평가 횟수 월간 보상 트리거
exports.onVoiceRelayCreated = onDocumentCreated("voice_relays/{docId}", async (event) => {
  const data = event.data ? event.data.data() : null;
  if (!data || !data.userId) return;
  await grantMonthlyVoiceReward(data.userId);
});

// 5. 포트원(PortOne v2) 실전 결제 사후 위변조 검증 & 원장 기록 (onCall)
// PORTONE_API_SECRET 미등록 상태에서도 배포 가능하도록 런타임 process.env 체크 적용
exports.verifyPortOnePayment = onCall({
  timeoutSeconds: 30,
  memory: "256MiB"
}, async (request) => {
  const { paymentId, expectedAmount, bookId, option } = request.data || {};
  if (!paymentId) {
    throw new HttpsError("invalid-argument", "paymentId가 누락되었습니다.");
  }

  const apiSecret = process.env.PORTONE_API_SECRET;
  if (!apiSecret) {
    throw new HttpsError("failed-precondition", "서버 PORTONE_API_SECRET 환경변수가 구성되지 않았습니다.");
  }

  try {
    const response = await fetch(`https://api.portone.io/payments/${encodeURIComponent(paymentId)}`, {
      method: "GET",
      headers: {
        "Authorization": `PortOne ${apiSecret}`,
        "Content-Type": "application/json"
      }
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error("포트원 결제 조회 실패:", response.status, errText);
      throw new HttpsError("internal", "포트원 결제 조회에 실패했습니다.");
    }

    const payment = await response.json();
    const actualAmount = payment.amount?.total;
    const status = payment.status;

    if (status !== "PAID") {
      throw new HttpsError("failed-precondition", `결제 미완료 상태입니다: ${status}`);
    }

    if (expectedAmount && Number(actualAmount) !== Number(expectedAmount)) {
      throw new HttpsError("permission-denied", `결제 금액 불일치(위변조 의심): 결제금액(${actualAmount}) != 요청금액(${expectedAmount})`);
    }

    const uid = request.auth ? request.auth.uid : null;
    const paidAt = payment.paidAt || new Date().toISOString();
    const db = admin.firestore();

    await db.collection("payments").doc(String(paymentId)).set({
      paymentId: String(paymentId),
      uid: uid,
      bookId: bookId || null,
      option: option || null,
      paidAmount: Number(actualAmount) || 0,
      status: "PAID",
      paidAt: paidAt,
      verifiedAt: admin.firestore.FieldValue.serverTimestamp(),
      source: "verifyPortOnePayment"
    }, { merge: true });

    if (uid && bookId) {
      await db.collection("users").doc(uid).set({
        purchasedBooks: admin.firestore.FieldValue.arrayUnion(String(bookId)),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
    }

    return {
      success: true,
      paymentId: paymentId,
      paidAmount: actualAmount,
      status: status,
      paidAt: paidAt
    };
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    console.error("포트원 결제 검증 중 에러:", err);
    throw new HttpsError("internal", err.message || "결제 검증 처리 중 오류가 발생했습니다.");
  }
});

// 6. 포트원(PortOne v2) 비동기 결제 웹훅 수신기 (onRequest)
exports.portOneWebhook = onRequest({
  cors: true,
  timeoutSeconds: 30,
  memory: "256MiB"
}, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }

  const body = req.body || {};
  const paymentId = body.data?.paymentId || body.payment_id || body.paymentId;
  if (!paymentId) {
    res.status(400).json({ ok: false, error: "Missing paymentId in webhook payload" });
    return;
  }

  const apiSecret = process.env.PORTONE_API_SECRET;
  if (!apiSecret) {
    res.status(503).json({ ok: false, error: "PORTONE_API_SECRET is not configured" });
    return;
  }

  try {
    const response = await fetch(`https://api.portone.io/payments/${encodeURIComponent(paymentId)}`, {
      method: "GET",
      headers: {
        "Authorization": `PortOne ${apiSecret}`,
        "Content-Type": "application/json"
      }
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error("포트원 웹훅 재조회 실패:", response.status, errText);
      res.status(502).json({ ok: false, error: "Failed to query PortOne payment status" });
      return;
    }

    const payment = await response.json();
    const status = payment.status || "UNKNOWN";
    const paidAmount = payment.amount?.total || 0;
    const paidAt = payment.paidAt || new Date().toISOString();

    await admin.firestore().collection("payments").doc(String(paymentId)).set({
      paymentId: String(paymentId),
      status: status,
      paidAmount: Number(paidAmount) || 0,
      paidAt: paidAt,
      webhookType: body.type || null,
      webhookReceivedAt: admin.firestore.FieldValue.serverTimestamp(),
      source: "portOneWebhook"
    }, { merge: true });

    res.status(200).json({
      ok: true,
      paymentId: String(paymentId),
      status: status
    });
  } catch (err) {
    console.error("포트원 웹훅 처리 에러:", err);
    res.status(500).json({ ok: false, error: err.message || "Webhook processing failed" });
  }
});

// 7. 이메일 / 성명 기반 7대 시험 성적 일괄 조회 및 통합 exam_results 동기화 (onCall)
exports.lookupExamResultsByEmail = onCall({
  timeoutSeconds: 30,
  memory: "256MiB"
}, async (request) => {
  const { email, studentName, syncToUnified } = request.data || {};
  const cleanEmail = normalizeEmail(email);
  const cleanName = String(studentName || "").trim();
  const normName = normalizeName(cleanName);

  if (!cleanEmail && !normName) {
    throw new HttpsError("invalid-argument", "email 또는 studentName 중 하나 이상을 입력해야 합니다.");
  }

  const db = admin.firestore();
  const bestByExam = {};

  function considerRecord(examId, score, ts, sourceCol) {
    const validScore = normalizeScoreValue(score);
    if (validScore === null) return;
    const prev = bestByExam[examId];
    if (!prev || validScore > prev.score || (validScore === prev.score && ts > prev.ts)) {
      bestByExam[examId] = {
        examId: examId,
        score: validScore,
        ts: ts,
        sourceCollection: sourceCol
      };
    }
  }

  function matchesTarget(docData) {
    if (!docData) return false;
    const docEmail = normalizeEmail(docData.email);
    const docName = normalizeName(docData.studentName);
    if (cleanEmail && docEmail && docEmail === cleanEmail) return true;
    if (normName && docName && docName === normName) return true;
    return false;
  }

  // 7-1. 기초 4대 시험 컬렉션 조회
  for (const [examId, colName] of Object.entries(BASIC_EXAM_COLLECTIONS)) {
    let docs = [];
    if (cleanEmail) {
      try {
        const emailSnap = await db.collection(colName).where("email", "==", cleanEmail).limit(50).get();
        docs = docs.concat(emailSnap.docs);
      } catch (_) { }
    }
    if (normName) {
      try {
        const recentSnap = await db.collection(colName).orderBy("submittedAt", "desc").limit(300).get();
        docs = docs.concat(recentSnap.docs);
      } catch (_) {
        const fallbackSnap = await db.collection(colName).limit(300).get();
        docs = docs.concat(fallbackSnap.docs);
      }
    }
    for (const d of docs) {
      const data = d.data();
      if (!matchesTarget(data)) continue;
      considerRecord(examId, data.score100, parseTimestampMs(data.submittedAt, Date.now()), colName);
    }
  }

  // 7-2. 심화 3대 시험 컬렉션 조회
  {
    let advDocs = [];
    if (cleanEmail) {
      try {
        const emailSnap = await db.collection("dmdg_advanced_exam_submissions").where("email", "==", cleanEmail).limit(100).get();
        advDocs = advDocs.concat(emailSnap.docs);
      } catch (_) { }
    }
    if (normName) {
      try {
        const recentSnap = await db.collection("dmdg_advanced_exam_submissions").orderBy("submittedAt", "desc").limit(300).get();
        advDocs = advDocs.concat(recentSnap.docs);
      } catch (_) {
        const fallbackSnap = await db.collection("dmdg_advanced_exam_submissions").limit(300).get();
        advDocs = advDocs.concat(fallbackSnap.docs);
      }
    }
    for (const d of advDocs) {
      const data = d.data();
      if (!data || !ADVANCED_EXAM_IDS.includes(data.examId)) continue;
      if (!matchesTarget(data)) continue;
      considerRecord(data.examId, data.score100, parseTimestampMs(data.submittedAt || data.ts, Date.now()), "dmdg_advanced_exam_submissions");
    }
  }

  // 7-3. 통합 exam_results 컬렉션 조회
  {
    let unifiedDocs = [];
    if (cleanEmail) {
      try {
        const emailSnap = await db.collection("exam_results").where("email", "==", cleanEmail).limit(100).get();
        unifiedDocs = unifiedDocs.concat(emailSnap.docs);
      } catch (_) { }
    }
    if (normName) {
      try {
        const nameSnap = await db.collection("exam_results").where("studentNameNormalized", "==", normName).limit(100).get();
        unifiedDocs = unifiedDocs.concat(nameSnap.docs);
      } catch (_) { }
    }
    for (const d of unifiedDocs) {
      const data = d.data();
      if (!data || !data.examId || data.isSummary === true) continue;
      if (!matchesTarget(data)) continue;
      considerRecord(data.examId, data.score100, parseTimestampMs(data.submittedAt, Date.now()), "exam_results");
    }
  }

  const scores = {};
  for (const [examId, info] of Object.entries(bestByExam)) {
    scores[examId] = info.score;
  }

  let syncedSummaryId = null;
  if (syncToUnified === true && Object.keys(bestByExam).length > 0) {
    const hashSeed = cleanEmail || normName;
    const summaryId = "summary_" + crypto.createHash("sha256").update(hashSeed).digest("hex").slice(0, 24);
    await db.collection("exam_results").doc(summaryId).set({
      isSummary: true,
      email: cleanEmail || null,
      studentName: cleanName || null,
      studentNameNormalized: normName || null,
      scores: scores,
      details: bestByExam,
      matchedCount: Object.keys(bestByExam).length,
      syncedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    syncedSummaryId = summaryId;
  }

  return {
    matchedCount: Object.keys(bestByExam).length,
    scores: scores,
    details: bestByExam,
    syncedSummaryId: syncedSummaryId
  };
});

const BOOK_CUTOVER_ISO = "2027-01-01T00:00:00+09:00";
const BOOK_CUTOVER_MS = Date.parse(BOOK_CUTOVER_ISO);

// 8. A.C.E.S PDF 성적표 및 유료 전자책 15분 만료 보안 다운로드 URL 발급 (onCall)
exports.issueSecureReportUrl = onCall({
  timeoutSeconds: 30,
  memory: "256MiB"
}, async (request) => {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError("unauthenticated", "보안 다운로드 링크 발급을 위해 로그인이 필요합니다.");
  }

  const uid = request.auth.uid;
  const callerEmail = normalizeEmail(request.auth.token && request.auth.token.email);
  const db = admin.firestore();
  const userSnap = await db.collection("users").doc(uid).get();
  const userData = userSnap.exists ? (userSnap.data() || {}) : {};
  const isAdmin = Boolean((callerEmail && BOOK_ADMIN_EMAILS.has(callerEmail)) || userData.role === "admin");

  if (Date.now() < BOOK_CUTOVER_MS && !isAdmin) {
    throw new HttpsError(
      "failed-precondition",
      "PDF 파일 다운로드는 2027년 1월 1일부터 가능합니다. 2026년 12월 31일까지는 웹 보안 뷰어에서 무료로 열람만 가능합니다."
    );
  }

  const { storagePath, type, bookId } = request.data || {};
  if (!storagePath || typeof storagePath !== "string") {
    throw new HttpsError("invalid-argument", "storagePath가 누락되었습니다.");
  }

  const cleanPath = storagePath.replace(/^\/+/, "");
  if (cleanPath.includes("..") || cleanPath.includes("\\")) {
    throw new HttpsError("invalid-argument", "허용되지 않은 파일 경로입니다.");
  }

  if (type === "report") {
    if (!isAdmin && !cleanPath.startsWith(`reports/${uid}/`)) {
      throw new HttpsError("permission-denied", "본인의 A.C.E.S 성적표 리포트만 다운로드할 수 있습니다.");
    }
  } else if (type === "ebook") {
    if (!bookId || typeof bookId !== "string") {
      throw new HttpsError("invalid-argument", "전자책/오디오북 조회에는 bookId가 필요합니다.");
    }
    if (!cleanPath.startsWith(`ebooks/${bookId}/`)) {
      throw new HttpsError("permission-denied", "요청한 도서 경로와 bookId가 일치하지 않습니다.");
    }

    let hasPurchased = isAdmin || userData.premium === true;
    if (!hasPurchased) {
      const purchasedBooks = userData.purchasedBooks;
      if (Array.isArray(purchasedBooks) && purchasedBooks.includes(bookId)) {
        hasPurchased = true;
      }
    }

    if (!hasPurchased) {
      const paySnap = await db.collection("payments")
        .where("uid", "==", uid)
        .where("bookId", "==", bookId)
        .where("status", "==", "PAID")
        .limit(1)
        .get();
      if (!paySnap.empty) {
        hasPurchased = true;
      }
    }

    if (!hasPurchased) {
      throw new HttpsError("permission-denied", "결제 완료 내역이 확인되지 않아 다운로드 링크를 발급할 수 없습니다.");
    }
  } else {
    throw new HttpsError("invalid-argument", "지원하지 않는 type 입니다. ('report' 또는 'ebook')");
  }

  const expiresMs = Date.now() + 15 * 60 * 1000;
  try {
    const file = admin.storage().bucket().file(cleanPath);
    const signOpts = {
      action: "read",
      expires: expiresMs
    };
    if (type === "ebook") {
      signOpts.responseDisposition = `attachment; filename="dmdg_book_${bookId}.pdf"`;
    }
    const [signedUrl] = await file.getSignedUrl(signOpts);
    return {
      url: signedUrl,
      storagePath: cleanPath,
      expiresAt: new Date(expiresMs).toISOString()
    };
  } catch (err) {
    console.error("Signed URL 발급 오류:", err);
    throw new HttpsError("internal", err.message || "보안 다운로드 링크 생성에 실패했습니다.");
  }
});

// ============================================================================
// DMDG Books (https://books.dmdg-live.com/) 독점 열람실 엔드포인트
// - ~2026-12-31 23:59:59 KST: 내장 PDF.js 스트리밍 (방안 C)
// - 2027-01-01 00:00:00 KST~: 회원/인증 전용 웹 리더 자동 전환 (방안 B)
// ============================================================================

const ALLOWED_BOOK_IDS = new Set([
  "22400",
  "22216", "22215", "22192", "22085", "22015", "21989", "21988", "21982", "21972",
  "21951", "21909", "21910", "21911", "21942", "21943", "21944",
  "21891", "21889", "21887", "21868", "21858", "21842",
  "21781", "21777", "21755", "21754", "21753",
  "21841", "21793", "21748", "21747", "21746", "21733", "21701", "21695", "21683", "21665", "21658"
]);

const FREE_OPEN_BOOK_IDS = ALLOWED_BOOK_IDS;

const BOOK_ADMIN_EMAILS = new Set([
  "tuesvonita@gmail.com",
  "dmdg.official@gmail.com"
]);

const VALID_VIP_CODES = new Set([
  "dmdg_service"
]);

const BOOK_PASS_SECRET = process.env.BOOK_PASS_SECRET || crypto
  .createHash("sha256")
  .update("dmdg-live-books-pass-2026-2027:" + (process.env.GCLOUD_PROJECT || "dmdg-live"))
  .digest("hex");

function signBookPassToken(payload) {
  const dataB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", BOOK_PASS_SECRET).update(dataB64).digest("base64url");
  return `${dataB64}.${sig}`;
}

function verifyBookPassToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [dataB64, sig] = parts;
  if (!dataB64 || !sig) return null;
  const expectedSig = crypto.createHmac("sha256", BOOK_PASS_SECRET).update(dataB64).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(dataB64, "base64url").toString("utf8"));
    if (!parsed || typeof parsed.exp !== "number" || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

const ALLOWED_VIEWER_ORIGINS = new Set([
  "https://books.dmdg-live.com",
  "https://dmdg-books.pages.dev",
  "https://dmdg-live.com",
  "https://www.dmdg-live.com",
  "https://library.dmdg-live.com",
  "https://dmdg-library.pages.dev",
  "https://showcase.dmdg-live.com",
  "https://dmdg-showcase.pages.dev",
  "https://audit.dmdg-live.com",
  "https://redpen.dmdg-live.com",
  "https://career.dmdg-live.com",
  "https://dmdg-audit.pages.dev",
  "https://freefluxkr.github.io",
  "https://malssam.com",
  "https://dmdg-malssam.web.app"
]);

function isAllowedViewerOrigin(origin) {
  if (!origin || typeof origin !== "string") return false;
  if (ALLOWED_VIEWER_ORIGINS.has(origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

async function resolveBookEntitlement(authObj, bookId) {
  if (!authObj || !authObj.uid) {
    return {
      isAuthenticated: false,
      email: null,
      hasFullAccess: false,
      tier: "guest",
      tierLabel: "비회원"
    };
  }

  const uid = authObj.uid;
  const email = normalizeEmail(authObj.token && authObj.token.email);
  const db = admin.firestore();

  if (email && BOOK_ADMIN_EMAILS.has(email)) {
    return {
      isAuthenticated: true,
      email,
      hasFullAccess: true,
      tier: "admin",
      tierLabel: "관리자"
    };
  }

  const userSnap = await db.collection("users").doc(uid).get();
  const userData = userSnap.exists ? (userSnap.data() || {}) : {};

  if (userData.role === "admin") {
    return {
      isAuthenticated: true,
      email: email || userData.email || null,
      hasFullAccess: true,
      tier: "admin",
      tierLabel: "관리자"
    };
  }

  if (userData.premium === true) {
    return {
      isAuthenticated: true,
      email: email || userData.email || null,
      hasFullAccess: true,
      tier: "pro",
      tierLabel: "Pro 구독 회원"
    };
  }

  if (userData.bookPassActive === true) {
    const expMs = userData.bookPassExpiresAt ? parseTimestampMs(userData.bookPassExpiresAt, 0) : 0;
    if (!expMs || Date.now() <= expMs) {
      return {
        isAuthenticated: true,
        email: email || userData.email || null,
        hasFullAccess: true,
        tier: userData.bookPassTier || "vip",
        tierLabel: "VIP 패스 회원"
      };
    }
  }

  if (Array.isArray(userData.purchasedBooks) && userData.purchasedBooks.includes(String(bookId))) {
    return {
      isAuthenticated: true,
      email: email || userData.email || null,
      hasFullAccess: true,
      tier: "single",
      tierLabel: "단건 소장 회원"
    };
  }

  const paySnap = await db.collection("payments")
    .where("uid", "==", uid)
    .where("bookId", "==", String(bookId))
    .where("status", "==", "PAID")
    .limit(1)
    .get();
  if (!paySnap.empty) {
    return {
      isAuthenticated: true,
      email: email || userData.email || null,
      hasFullAccess: true,
      tier: "single",
      tierLabel: "단건 소장 회원"
    };
  }

  return {
    isAuthenticated: true,
    email: email || userData.email || null,
    hasFullAccess: false,
    tier: "member_free",
    tierLabel: "무료 회원"
  };
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Buf(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data || ""), "utf8");
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 6 });
    const crc = crc32Buf(rawBuf);

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034B50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0x0800, 6);
    localHdr.writeUInt16LE(8, 8);
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(0x5421, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(compBuf.length, 18);
    localHdr.writeUInt32LE(rawBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    localParts.push(localHdr, nameBuf, compBuf);

    const centralHdr = Buffer.alloc(46);
    centralHdr.writeUInt32LE(0x02014B50, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0x0800, 8);
    centralHdr.writeUInt16LE(8, 10);
    centralHdr.writeUInt16LE(0, 12);
    centralHdr.writeUInt16LE(0x5421, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(compBuf.length, 20);
    centralHdr.writeUInt32LE(rawBuf.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE(0, 38);
    centralHdr.writeUInt32LE(offset, 42);

    centralParts.push(centralHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + compBuf.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054B50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

const LANG_EXT_MAP = {
  python: ".py", py: ".py",
  javascript: ".js", js: ".js",
  typescript: ".ts", ts: ".ts",
  bash: ".sh", sh: ".sh", shell: ".sh", zsh: ".sh",
  powershell: ".ps1", ps1: ".ps1",
  sql: ".sql",
  yaml: ".yaml", yml: ".yaml",
  json: ".json",
  html: ".html", htm: ".html",
  css: ".css",
  dockerfile: ".dockerfile", docker: ".dockerfile",
  rust: ".rs", rs: ".rs",
  go: ".go",
  java: ".java",
  c: ".c",
  cpp: ".cpp", "c++": ".cpp",
  toml: ".toml",
  ini: ".ini",
  xml: ".xml",
  mermaid: ".mmd"
};

function extractBookSourceZipEntries(bookId, readerData) {
  const title = (readerData && readerData.title) || `Book ${bookId}`;
  const chapters = Array.isArray(readerData && readerData.chapters) ? readerData.chapters : [];
  const entries = [];
  const readmeLines = [
    `# ${title} (Book ${bookId})`,
    "",
    "> DMDG Books 웹 리더 전용 전체 소스코드 아카이브",
    "> 본 패키지는 내장 PDF 뷰어에서는 제공되지 않으며, 웹 리더 인증 회원에게만 제공됩니다.",
    ""
  ];

  const fenceRe = /```([a-zA-Z0-9_+#.-]*)\r?\n([\s\S]*?)```/g;
  let totalFiles = 0;

  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i] || {};
    const subj = String(ch.subject || `Chapter ${i + 1}`).trim();
    const md = String(ch.content_md || "");
    const chFolder = `ch${String(i).padStart(2, "0")}`;
    let chCount = 0;
    const chFiles = [];

    let m;
    fenceRe.lastIndex = 0;
    while ((m = fenceRe.exec(md)) !== null) {
      const lang = String(m[1] || "txt").toLowerCase().trim();
      const code = String(m[2] || "").replace(/\r\n/g, "\n").trimEnd();
      if (code.trim().length < 10) continue;

      chCount += 1;
      totalFiles += 1;
      const ext = LANG_EXT_MAP[lang] || ".txt";
      const filePath = `${chFolder}/code_${String(chCount).padStart(2, "0")}${ext}`;
      entries.push({ name: filePath, data: Buffer.from(code + "\n", "utf8") });
      chFiles.push(`  - \`${filePath}\` (${lang || "text"})`);
    }

    if (chFiles.length > 0) {
      readmeLines.push(`## ${chFolder} — ${subj} (${chFiles.length}개)`);
      readmeLines.push(...chFiles);
      readmeLines.push("");
    }
  }

  if (totalFiles === 0) {
    readmeLines.push("이 도서에는 별도로 추출 가능한 코드 블록이 포함되어 있지 않습니다.");
  } else {
    readmeLines.splice(4, 0, `총 추출 코드 파일 수: **${totalFiles}개**`);
  }

  entries.unshift({ name: "README.md", data: Buffer.from(readmeLines.join("\n") + "\n", "utf8") });
  return { entries, totalFiles };
}

// 9. books.dmdg-live.com 전용 내장 PDF 스트리밍 (~2026-12-31 무료 / 2027-01-01 이후 인증 전용)
exports.streamBookPdf = onRequest({
  timeoutSeconds: 60,
  memory: "512MiB"
}, async (req, res) => {
  const origin = req.headers.origin || "";
  const originAllowed = isAllowedViewerOrigin(origin);
  res.setHeader("Vary", "Origin");

  if (originAllowed) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, X-DMDG-Viewer, X-DMDG-Pass-Token");
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
    res.setHeader("Access-Control-Max-Age", "3600");
  }

  if (req.method === "OPTIONS") {
    if (!originAllowed) {
      res.status(403).json({
        ok: false,
        code: "ORIGIN_FORBIDDEN",
        message: "이 도서는 https://books.dmdg-live.com/ 전용 뷰어에서만 열람할 수 있습니다."
      });
      return;
    }
    res.status(204).send("");
    return;
  }

  const secFetchDest = String(req.headers["sec-fetch-dest"] || "").toLowerCase();
  const viewerHeader = String(req.headers["x-dmdg-viewer"] || "");
  if (req.method !== "GET" || !originAllowed || secFetchDest === "document" || viewerHeader !== "books-pdfjs") {
    res.status(403).json({
      ok: false,
      code: "ORIGIN_FORBIDDEN",
      message: "이 도서는 https://books.dmdg-live.com/ 전용 뷰어에서만 열람할 수 있습니다."
    });
    return;
  }

  const bookId = String((req.query && req.query.bookId) || "").trim();
  if (!ALLOWED_BOOK_IDS.has(bookId)) {
    res.status(403).json({
      ok: false,
      code: "BOOK_NOT_ALLOWED",
      message: "열람 허용 대상 도서가 아닙니다."
    });
    return;
  }

  const isSourceZip = String((req.query && req.query.source) || "") === "1";
  const isDownload = String((req.query && req.query.download) || "") === "1";

  if (isSourceZip) {
    let sourceAuthorized = false;
    let isAuthenticated = false;

    const passToken = String(req.headers["x-dmdg-pass-token"] || "").trim();
    const verifiedPass = verifyBookPassToken(passToken);
    if (verifiedPass) {
      isAuthenticated = true;
      sourceAuthorized = true;
    }

    if (!sourceAuthorized) {
      const authHeader = String(req.headers.authorization || "");
      const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
      if (bearerMatch) {
        let decoded;
        try {
          decoded = await admin.auth().verifyIdToken(bearerMatch[1].trim());
          isAuthenticated = true;
        } catch (_) {
          res.status(401).json({
            ok: false,
            code: "UNAUTHENTICATED",
            message: "인증 토큰이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요."
          });
          return;
        }
        const entitlement = await resolveBookEntitlement({ uid: decoded.uid, token: decoded }, bookId);
        if (entitlement.hasFullAccess) {
          sourceAuthorized = true;
        }
      }
    }

    if (!isAuthenticated) {
      res.status(401).json({
        ok: false,
        code: "UNAUTHENTICATED",
        message: "전체 소스코드 다운로드는 웹 리더 로그인 및 유료/VIP 인증 후 이용 가능합니다."
      });
      return;
    }
    if (!sourceAuthorized) {
      res.status(403).json({
        ok: false,
        code: "SOURCE_FORBIDDEN",
        message: "전체 소스코드 다운로드는 웹 리더 유료·구독·VIP 인증 회원 전용 기능입니다."
      });
      return;
    }

    try {
      const jsonFile = admin.storage().bucket().file(`ebooks/${bookId}/reader.json`);
      const [rawBuf] = await jsonFile.download();
      const readerData = JSON.parse(rawBuf.toString("utf8"));
      const { entries } = extractBookSourceZipEntries(bookId, readerData);
      const zipBuffer = buildZipBuffer(entries);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="dmdg_book_${bookId}_source_code.zip"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      res.status(200).send(zipBuffer);
      return;
    } catch (err) {
      console.error(`streamBookPdf source zip error (bookId=${bookId}):`, err);
      res.status(500).json({
        ok: false,
        code: "SOURCE_ZIP_FAILED",
        message: "소스코드 ZIP 생성 중 오류가 발생했습니다."
      });
      return;
    }
  }

  if (isDownload) {
    const authHeader = String(req.headers.authorization || "");
    const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!bearerMatch) {
      res.status(401).json({
        ok: false,
        code: "UNAUTHENTICATED",
        message: "PDF 다운로드를 위해 Google 로그인이 필요합니다."
      });
      return;
    }

    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(bearerMatch[1].trim());
    } catch (_) {
      res.status(401).json({
        ok: false,
        code: "UNAUTHENTICATED",
        message: "인증 토큰이 만료되었거나 유효하지 않습니다. 다시 로그인해 주세요."
      });
      return;
    }

    const uid = decoded.uid;
    const email = normalizeEmail(decoded.email);
    const db = admin.firestore();
    const userSnap = await db.collection("users").doc(uid).get();
    const userData = userSnap.exists ? (userSnap.data() || {}) : {};
    const isAdmin = Boolean((email && BOOK_ADMIN_EMAILS.has(email)) || userData.role === "admin");

    if (!isAdmin && Date.now() < BOOK_CUTOVER_MS) {
      res.status(403).json({
        ok: false,
        code: "DOWNLOAD_BEFORE_CUTOVER",
        message: "PDF 파일 다운로드는 2027년 1월 1일부터 가능합니다. 현재는 무료 열람만 지원합니다."
      });
      return;
    }

    let hasDownloadAccess =
      isAdmin ||
      userData.premium === true ||
      (Array.isArray(userData.purchasedBooks) && userData.purchasedBooks.includes(bookId));

    if (!hasDownloadAccess) {
      const paySnap = await db.collection("payments")
        .where("uid", "==", uid)
        .where("bookId", "==", bookId)
        .where("status", "==", "PAID")
        .limit(1)
        .get();
      if (!paySnap.empty) {
        hasDownloadAccess = true;
      }
    }

    if (!hasDownloadAccess) {
      res.status(403).json({
        ok: false,
        code: "DOWNLOAD_FORBIDDEN",
        message: "결제 완료 내역이 확인되지 않아 PDF를 다운로드할 수 없습니다."
      });
      return;
    }
  } else if (Date.now() >= BOOK_CUTOVER_MS && !FREE_OPEN_BOOK_IDS.has(bookId)) {
    const passToken = String(req.headers["x-dmdg-pass-token"] || "").trim();
    const verifiedPass = verifyBookPassToken(passToken);

    if (!verifiedPass) {
      const authHeader = String(req.headers.authorization || "");
      const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
      if (!bearerMatch) {
        res.status(403).json({
          ok: false,
          code: "CUTOVER_TO_WEB_READER",
          message: "2026-12-31 무료 PDF 열람이 종료되었습니다. 2027-01-01부터 회원/인증 전용 웹 리더를 이용해 주세요."
        });
        return;
      }

      let decoded;
      try {
        decoded = await admin.auth().verifyIdToken(bearerMatch[1].trim());
      } catch (_) {
        res.status(403).json({
          ok: false,
          code: "CUTOVER_TO_WEB_READER",
          message: "인증 토큰이 유효하지 않습니다. 웹 리더에서 다시 로그인해 주세요."
        });
        return;
      }

      const entitlement = await resolveBookEntitlement({ uid: decoded.uid, token: decoded }, bookId);
      if (!entitlement.hasFullAccess) {
        res.status(403).json({
          ok: false,
          code: "CUTOVER_TO_WEB_READER",
          message: "2026-12-31 무료 PDF 열람이 종료되었습니다. 2027-01-01부터 회원/인증 전용 웹 리더를 이용해 주세요."
        });
        return;
      }
    }
  }

  try {
    const file = admin.storage().bucket().file(`ebooks/${bookId}/book.pdf`);
    const [pdfBuffer] = await file.download();
    const disposition = isDownload ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${disposition}; filename="dmdg_book_${bookId}.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.status(200).send(pdfBuffer);
  } catch (err) {
    console.error(`streamBookPdf error (bookId=${bookId}):`, err);
    res.status(500).json({
      ok: false,
      code: "PDF_STREAM_FAILED",
      message: "PDF 파일을 불러오는 중 오류가 발생했습니다."
    });
  }
});

// 10. 2027-01-01 회원/인증 전용 웹 리더 및 목차/권한 정책 조회 (onCall)
exports.getBookReader = onCall({
  timeoutSeconds: 60,
  memory: "512MiB"
}, async (request) => {
  const bookId = String((request.data && request.data.bookId) || "").trim();
  if (!ALLOWED_BOOK_IDS.has(bookId)) {
    throw new HttpsError("permission-denied", "열람 허용 대상 도서가 아닙니다.");
  }

  const nowMs = Date.now();
  const isPost2027 = nowMs >= BOOK_CUTOVER_MS;
  const isFreePdfView = FREE_OPEN_BOOK_IDS.has(bookId);
  const daysUntilCutover = Math.max(0, Math.ceil((BOOK_CUTOVER_MS - nowMs) / 86400000));
  const policy = {
    serverNowIso: new Date(nowMs).toISOString(),
    cutoverIso: BOOK_CUTOVER_ISO,
    isPost2027,
    isFreePdfView,
    isFreeOpenBook: false,
    activePhase: isFreePdfView ? "pdf_free_web_paid" : (isPost2027 ? "web_member_2027" : "pdf_free_2026"),
    daysUntilCutover
  };

  let entitlement = await resolveBookEntitlement(request.auth, bookId);
  if (!entitlement.hasFullAccess) {
    const passToken = String((request.data && request.data.passToken) || "").trim();
    const verifiedPass = verifyBookPassToken(passToken);
    if (verifiedPass) {
      entitlement = {
        isAuthenticated: entitlement.isAuthenticated,
        email: entitlement.email,
        hasFullAccess: true,
        tier: verifiedPass.tier || "vip",
        tierLabel: verifiedPass.tierLabel || "VIP 초대코드 회원",
        passVerified: true
      };
    }
  }

  let readerData;
  try {
    const file = admin.storage().bucket().file(`ebooks/${bookId}/reader.json`);
    const [rawBuf] = await file.download();
    readerData = JSON.parse(rawBuf.toString("utf8"));
  } catch (err) {
    console.error(`getBookReader storage error (bookId=${bookId}):`, err);
    throw new HttpsError("internal", "도서 원고 데이터를 불러오는 데 실패했습니다.");
  }

  const rawChapters = Array.isArray(readerData.chapters) ? readerData.chapters : [];
  const firstNonPartIdx = rawChapters.findIndex((ch) => !ch.is_part);
  const freeMaxIdx = firstNonPartIdx >= 0 ? Math.min(firstNonPartIdx, 3) : 1;
  const gatedChapters = rawChapters.map((ch, idx) => {
    const unlocked = entitlement.hasFullAccess || idx <= freeMaxIdx;
    return {
      index: idx,
      id: ch.id,
      subject: ch.subject || `Chapter ${idx + 1}`,
      depth: Number(ch.depth || 0),
      parent_id: ch.parent_id || null,
      is_part: Boolean(ch.is_part),
      locked: !unlocked,
      content_md: unlocked ? (ch.content_md || "") : ""
    };
  });

  return {
    policy,
    entitlement,
    book: {
      id: readerData.id || Number(bookId),
      title: readerData.title || `Book ${bookId}`,
      summary: readerData.summary || "",
      chapter_count: gatedChapters.length,
      chapters: gatedChapters
    }
  };
});

// 11. VIP / 초대코드 인증을 통한 회원 열람 패스 부여 (onCall)
exports.redeemBookAccessCode = onCall({
  timeoutSeconds: 30,
  memory: "256MiB"
}, async (request) => {
  const code = String((request.data && request.data.code) || "").trim();
  if (!code) {
    throw new HttpsError("invalid-argument", "인증 코드를 입력해 주세요.");
  }

  const db = admin.firestore();
  let passTier = "vip";

  if (!VALID_VIP_CODES.has(code)) {
    const codeDoc = await db.collection("book_invite_codes").doc(code).get();
    if (!codeDoc.exists) {
      throw new HttpsError("permission-denied", "유효하지 않은 초대코드입니다.");
    }
    const codeData = codeDoc.data() || {};
    if (codeData.active === false) {
      throw new HttpsError("permission-denied", "비활성화된 초대코드입니다.");
    }
    if (codeData.expiresAt) {
      const expMs = parseTimestampMs(codeData.expiresAt, 0);
      if (expMs && Date.now() > expMs) {
        throw new HttpsError("permission-denied", "만료된 초대코드입니다.");
      }
    }
    if (codeData.tier) {
      passTier = String(codeData.tier);
    }
  }

  if (request.auth && request.auth.uid) {
    await db.collection("users").doc(request.auth.uid).set({
      bookPassActive: true,
      bookPassTier: passTier,
      bookPassCode: code,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
  }

  const expiresAtMs = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const tierLabel = "VIP 초대코드 회원";
  const passToken = signBookPassToken({
    tier: passTier,
    tierLabel,
    code,
    exp: expiresAtMs
  });

  return {
    ok: true,
    tier: passTier,
    tierLabel,
    passToken,
    expiresAt: new Date(expiresAtMs).toISOString()
  };
});

// ============================================================================
// 비공개 Firebase Storage PDF 보안 스트리밍 엔드포인트 (Vault + Showcase)
// - ~2026-12-31 23:59:59 KST: 전용 웹 뷰어 무료 열람 / 파일 다운로드 전면 차단(403)
// - 2027-01-01 00:00:00 KST~: 유료/인증 회원 본문 제공 및 다운로드 오픈
// ============================================================================

async function checkVaultOrShowcaseAuth(req, docOrBookId) {
  const passToken = String(req.headers["x-dmdg-pass-token"] || "").trim();
  const verifiedPass = verifyBookPassToken(passToken);
  if (verifiedPass) {
    return { authorized: true, tier: verifiedPass.tier || "vip", mode: "pass" };
  }

  const authHeader = String(req.headers.authorization || "");
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!bearerMatch) {
    return { authorized: false };
  }

  try {
    const decoded = await admin.auth().verifyIdToken(bearerMatch[1].trim());
    const entitlement = await resolveBookEntitlement({ uid: decoded.uid, token: decoded }, docOrBookId);
    if (entitlement.hasFullAccess) {
      return { authorized: true, tier: entitlement.tier, mode: "firebase_auth" };
    }
  } catch (_) { }

  return { authorized: false };
}

function handleViewerCorsPreflight(req, res, methods, allowHeaders) {
  const origin = req.headers.origin || "";
  const originAllowed = isAllowedViewerOrigin(origin);
  res.setHeader("Vary", "Origin");

  if (originAllowed) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", methods);
    res.setHeader("Access-Control-Allow-Headers", allowHeaders);
    res.setHeader("Access-Control-Max-Age", "3600");
  }

  if (req.method === "OPTIONS") {
    if (!originAllowed) {
      res.status(403).json({
        ok: false,
        code: "ORIGIN_FORBIDDEN",
        message: "허용된 DMDG 공식 웹 뷰어에서만 접근할 수 있습니다."
      });
      return { handled: true, originAllowed };
    }
    res.status(204).send("");
    return { handled: true, originAllowed };
  }

  return { handled: false, originAllowed };
}

// 12. PDF Vault 비공개 스트리밍 (~2026-12-31 무료 본문 / 2027~ 미인증 시 valid 샘플만)
exports.streamVaultPdf = onRequest({
  timeoutSeconds: 60,
  memory: "512MiB"
}, async (req, res) => {
  const cors = handleViewerCorsPreflight(req, res, "GET, OPTIONS", "Authorization, X-DMDG-Viewer, X-DMDG-Pass-Token");
  if (cors.handled) return;

  const secFetchDest = String(req.headers["sec-fetch-dest"] || "").toLowerCase();
  const viewerHeader = String(req.headers["x-dmdg-viewer"] || "");
  if (req.method !== "GET" || !cors.originAllowed || secFetchDest === "document" || viewerHeader !== "vault-pdfjs") {
    res.status(403).json({
      ok: false,
      code: "ORIGIN_FORBIDDEN",
      message: "이 문서는 DMDG PDF 보안 열람실 전용 뷰어에서만 열람할 수 있습니다."
    });
    return;
  }

  const docId = String((req.query && req.query.docId) || "").trim();
  if (!/^[A-Za-z0-9가-힣._-]{3,160}$/.test(docId) || docId.includes("..")) {
    res.status(400).json({
      ok: false,
      code: "INVALID_DOC_ID",
      message: "유효하지 않은 문서 ID입니다."
    });
    return;
  }

  let variant = "original";
  if (Date.now() >= BOOK_CUTOVER_MS) {
    const authRes = await checkVaultOrShowcaseAuth(req, docId);
    if (!authRes.authorized) {
      variant = "valid";
    }
  }

  const objectPath = `vault_pdfs/${docId}/${variant}.pdf`;
  try {
    const file = admin.storage().bucket().file(objectPath);
    const [pdfBuffer] = await file.download();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'inline; filename="dmdg_vault_document.pdf"');
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("X-DMDG-Vault-Variant", variant);
    res.status(200).send(pdfBuffer);
  } catch (err) {
    console.error(`streamVaultPdf error (${objectPath}):`, err);
    res.status(404).json({
      ok: false,
      code: "VAULT_PDF_NOT_FOUND",
      message: "요청한 보안 문서를 찾을 수 없습니다."
    });
  }
});

// 13. PDF Vault 파일 다운로드 게이트 (2027-01-01 이전 전면 403 차단)
exports.downloadVaultPdf = onRequest({
  timeoutSeconds: 60,
  memory: "512MiB"
}, async (req, res) => {
  const cors = handleViewerCorsPreflight(req, res, "GET, OPTIONS", "Authorization, X-DMDG-Viewer, X-DMDG-Pass-Token");
  if (cors.handled) return;

  if (Date.now() < BOOK_CUTOVER_MS) {
    res.status(403).json({
      ok: false,
      code: "PDF_DOWNLOAD_LOCKED_UNTIL_2027",
      message: "PDF 파일 다운로드는 2027년 1월 1일부터 가능합니다. 2026년 12월 31일까지는 웹 보안 뷰어에서 무료로 열람만 가능합니다."
    });
    return;
  }

  if (req.method !== "GET" || !cors.originAllowed) {
    res.status(403).json({ ok: false, code: "ORIGIN_FORBIDDEN", message: "허용되지 않은 요청입니다." });
    return;
  }

  const docId = String((req.query && req.query.docId) || "").trim();
  const variant = String((req.query && req.query.variant) || "valid").trim().toLowerCase();
  if (!/^[A-Za-z0-9가-힣._-]{3,160}$/.test(docId) || docId.includes("..") || !["valid", "expired", "original"].includes(variant)) {
    res.status(400).json({ ok: false, code: "INVALID_REQUEST", message: "잘못된 요청 파라미터입니다." });
    return;
  }

  if (variant === "original") {
    const authRes = await checkVaultOrShowcaseAuth(req, docId);
    if (!authRes.authorized) {
      res.status(402).json({
        ok: false,
        code: "ORIGINAL_DOWNLOAD_REQUIRES_PAID",
        message: "원본 PDF 다운로드는 단건 소장 또는 All-Pass/VIP 인증 회원 전용입니다."
      });
      return;
    }
  }

  const objectPath = `vault_pdfs/${docId}/${variant}.pdf`;
  try {
    const file = admin.storage().bucket().file(objectPath);
    const [pdfBuffer] = await file.download();
    const encoded = encodeURIComponent(`${docId}_${variant}.pdf`);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="dmdg_${variant}.pdf"; filename*=UTF-8''${encoded}`);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).send(pdfBuffer);
  } catch (err) {
    console.error(`downloadVaultPdf error (${objectPath}):`, err);
    res.status(404).json({ ok: false, code: "PDF_NOT_FOUND", message: "파일을 찾을 수 없습니다." });
  }
});

// 14. PDF Vault 정적 모드용 VIP/초대코드 인증 (HTTP POST)
exports.redeemVaultCode = onRequest({
  timeoutSeconds: 30,
  memory: "256MiB"
}, async (req, res) => {
  const cors = handleViewerCorsPreflight(req, res, "POST, OPTIONS", "Content-Type, Authorization");
  if (cors.handled) return;

  if (req.method !== "POST" || !cors.originAllowed) {
    res.status(403).json({ ok: false, code: "ORIGIN_FORBIDDEN", message: "허용되지 않은 요청입니다." });
    return;
  }

  const code = String((req.body && req.body.code) || "").trim();
  if (!code) {
    res.status(400).json({ ok: false, detail: "인증 코드를 입력해 주세요." });
    return;
  }

  let passTier = "vip";
  if (!VALID_VIP_CODES.has(code)) {
    const codeDoc = await admin.firestore().collection("book_invite_codes").doc(code).get();
    if (!codeDoc.exists) {
      res.status(403).json({ ok: false, detail: "유효하지 않은 초대코드입니다." });
      return;
    }
    const codeData = codeDoc.data() || {};
    if (codeData.active === false) {
      res.status(403).json({ ok: false, detail: "비활성화된 초대코드입니다." });
      return;
    }
    if (codeData.expiresAt) {
      const expMs = parseTimestampMs(codeData.expiresAt, 0);
      if (expMs && Date.now() > expMs) {
        res.status(403).json({ ok: false, detail: "만료된 초대코드입니다." });
        return;
      }
    }
    if (codeData.tier) passTier = String(codeData.tier);
  }

  const expiresAtMs = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const tierLabel = "VIP 초대코드 회원";
  const passToken = signBookPassToken({
    tier: passTier,
    tierLabel,
    code,
    exp: expiresAtMs
  });

  res.status(200).json({
    ok: true,
    tier: passTier,
    label: tierLabel,
    passToken,
    expiresAt: new Date(expiresAtMs).toISOString()
  });
});

// 15. 아카데미 학생 쇼케이스 PDF 비공개 스트리밍
exports.streamShowcasePdf = onRequest({
  timeoutSeconds: 60,
  memory: "512MiB"
}, async (req, res) => {
  const cors = handleViewerCorsPreflight(req, res, "GET, OPTIONS", "Authorization, X-DMDG-Viewer, X-DMDG-Pass-Token");
  if (cors.handled) return;

  const secFetchDest = String(req.headers["sec-fetch-dest"] || "").toLowerCase();
  const viewerHeader = String(req.headers["x-dmdg-viewer"] || "");
  if (req.method !== "GET" || !cors.originAllowed || secFetchDest === "document" || viewerHeader !== "showcase-pdfjs") {
    res.status(403).json({
      ok: false,
      code: "ORIGIN_FORBIDDEN",
      message: "이 자료는 DMDG 아카데미 쇼케이스 전용 뷰어에서만 열람할 수 있습니다."
    });
    return;
  }

  let cleanPath = String((req.query && req.query.path) || "").trim();
  cleanPath = cleanPath.replace(/^(\.\.\/)+/, "").replace(/^\.\//, "").replace(/^\/+/, "");
  if (
    !cleanPath.startsWith("assets/files/") ||
    !cleanPath.toLowerCase().endsWith(".pdf") ||
    cleanPath.includes("..") ||
    cleanPath.includes("\\") ||
    cleanPath.includes("\0")
  ) {
    res.status(400).json({
      ok: false,
      code: "INVALID_SHOWCASE_PATH",
      message: "허용되지 않은 쇼케이스 PDF 경로입니다."
    });
    return;
  }

  // 삼성 AXI 심화 2 전체 컨텐츠 비공개/제거 요청에 따른 서버사이드 차단
  if (/^assets\/files\/(adv2_analysis|stage1|mini|final|axi_adv2_final|axi_adv2_improved)\//i.test(cleanPath)) {
    res.status(404).json({
      ok: false,
      code: "SHOWCASE_PDF_REMOVED",
      message: "요청한 쇼케이스 PDF는 삭제되었습니다."
    });
    return;
  }

  if (Date.now() >= BOOK_CUTOVER_MS) {
    const authRes = await checkVaultOrShowcaseAuth(req, cleanPath);
    if (!authRes.authorized) {
      res.status(403).json({
        ok: false,
        code: "CUTOVER_REQUIRED",
        message: "2026-12-31 무료 열람 기간이 종료되었습니다. 2027-01-01부터 인증 회원 전용으로 열람할 수 있습니다."
      });
      return;
    }
  }

  const objectPath = `showcase_pdfs/${cleanPath}`;
  try {
    const file = admin.storage().bucket().file(objectPath);
    const [pdfBuffer] = await file.download();
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'inline; filename="dmdg_showcase_document.pdf"');
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.status(200).send(pdfBuffer);
  } catch (err) {
    console.error(`streamShowcasePdf error (${objectPath}):`, err);
    res.status(404).json({
      ok: false,
      code: "SHOWCASE_PDF_NOT_FOUND",
      message: "요청한 쇼케이스 PDF를 찾을 수 없습니다."
    });
  }
});

function getKstDateKey(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
}

async function verifyBearerUser(req) {
  const authHeader = String(req.headers.authorization || "");
  if (!authHeader.startsWith("Bearer ")) return null;
  const idToken = authHeader.slice(7).trim();
  if (!idToken) return null;
  try {
    return await admin.auth().verifyIdToken(idToken);
  } catch (_) {
    return null;
  }
}

async function resolveUserQuotaPolicy(uid) {
  const db = admin.firestore();
  const userSnap = await db.collection("users").doc(uid).get();
  const userData = userSnap.exists ? (userSnap.data() || {}) : {};
  const purchasedBookCount = Array.isArray(userData.purchasedBooks) ? userData.purchasedBooks.length : 0;

  let isPro = userData.premium === true;
  if (!isPro && userData.bookPassActive === true) {
    const expMs = userData.bookPassExpiresAt ? parseTimestampMs(userData.bookPassExpiresAt, 0) : 0;
    if (!expMs || Date.now() <= expMs) {
      isPro = true;
    }
  }

  if (isPro) {
    return {
      plan: "pro",
      planLabel: userData.bookPassActive ? "패스 / 구독 이용권" : "Pro 구독 이용권",
      dailyLimit: 50,
      purchasedBookCount
    };
  }

  return {
    plan: "free_trial",
    planLabel: "무료 체험 (~2026.12.31)",
    dailyLimit: 2,
    purchasedBookCount
  };
}

function setAuditCorsHeaders(req, res, methods = "POST, OPTIONS") {
  const origin = String(req.headers.origin || "");
  const allowedOrigin = !origin || isAllowedViewerOrigin(origin) || /^https:\/\/([a-z0-9-]+\.)?(dmdg-live\.com|pages\.dev)$/i.test(origin);
  if (allowedOrigin && origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", methods);
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return allowedOrigin;
}

// 16. 이력서·자소서 ↔ GitHub ↔ 지원기업(JD) 3자 교차검증 서비스 (Zero-Retention + Google Auth 일일 무료 제한)
exports.runCareerCrossAudit = onRequest({
  secrets: ["GEMINI_API_KEY", "GITHUB_TOKEN"],
  timeoutSeconds: 180,
  memory: "512MiB"
}, async (req, res) => {
  const allowedOrigin = setAuditCorsHeaders(req, res, "POST, OPTIONS");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ ok: false, code: "METHOD_NOT_ALLOWED", message: "POST 요청만 허용됩니다." });
    return;
  }

  if (req.headers.origin && !allowedOrigin) {
    res.status(403).json({ ok: false, code: "ORIGIN_FORBIDDEN", message: "허용되지 않은 도메인 오리진입니다." });
    return;
  }

  const decodedUser = await verifyBearerUser(req);
  if (!decodedUser || !decodedUser.uid) {
    res.status(401).json({
      ok: false,
      code: "AUTH_REQUIRED",
      message: "실제 3자 교차검증은 Google 로그인이 필요합니다."
    });
    return;
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const resumeText = String(body.resume_text || "").trim();
  const company = String(body.company || "").trim();
  const department = String(body.department || "").trim();
  const position = String(body.position || "").trim();

  if (!resumeText || !company) {
    res.status(400).json({
      ok: false,
      code: "INVALID_INPUT",
      message: "지원 회사명과 이력서/자소서 본문은 필수 입력 항목입니다."
    });
    return;
  }

  const uid = decodedUser.uid;
  const dateKey = getKstDateKey();
  const policy = await resolveUserQuotaPolicy(uid);
  const db = admin.firestore();
  const usageRef = db.collection("daily_usage").doc(`${uid}_${dateKey}`);
  const expiresAt = admin.firestore.Timestamp.fromDate(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));

  let reservedCount = 0;
  try {
    const txRes = await db.runTransaction(async (tx) => {
      const snap = await tx.get(usageRef);
      const prevCount = snap.exists ? Number((snap.data() || {}).count || 0) : 0;
      if (prevCount >= policy.dailyLimit) {
        return { allowed: false, count: prevCount };
      }
      const nextCount = prevCount + 1;
      tx.set(usageRef, {
        uid,
        dateKey,
        count: nextCount,
        plan: policy.plan,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        expiresAt
      }, { merge: true });
      return { allowed: true, count: nextCount };
    });

    if (!txRes.allowed) {
      res.status(429).json({
        ok: false,
        code: "DAILY_LIMIT_EXCEEDED",
        message: `오늘의 무료 3자 교차검증 한도(일 ${policy.dailyLimit}회)를 모두 사용하셨습니다. 내일 00:00(KST)에 초기화됩니다.`,
        quota: {
          used: txRes.count,
          limit: policy.dailyLimit,
          remaining: 0,
          plan: policy.plan,
          planLabel: policy.planLabel,
          dateKey
        }
      });
      return;
    }
    reservedCount = txRes.count;
  } catch (quotaErr) {
    console.error("daily_usage transaction error:", quotaErr.message || quotaErr);
    res.status(500).json({ ok: false, code: "QUOTA_CHECK_FAILED", message: "사용량 확인 중 오류가 발생했습니다." });
    return;
  }

  try {
    const report = await runCrossAudit({
      company,
      department,
      position,
      jd_text: String(body.jd_text || ""),
      jd_image_base64: String(body.jd_image_base64 || ""),
      jd_image_mime: String(body.jd_image_mime || ""),
      resume_text: resumeText,
      github_repos: Array.isArray(body.github_repos) ? body.github_repos : [],
      github_username: String(body.github_username || ""),
      author_emails: Array.isArray(body.author_emails) ? body.author_emails : [],
      max_files_per_repo: Number(body.max_files_per_repo || 8),
      strictness_level: Number(body.strictness_level || 3),
      career_track: String(body.career_track || ""),
      aces_profile: body.aces_profile && typeof body.aces_profile === "object" ? body.aces_profile : null
    }, {
      geminiApiKey: process.env.GEMINI_API_KEY || "",
      groqApiKey: process.env.GROQ_API_KEY || "",
      githubToken: process.env.GITHUB_TOKEN || ""
    });

    res.status(200).json({
      ok: true,
      report,
      quota: {
        used: reservedCount,
        limit: policy.dailyLimit,
        remaining: Math.max(0, policy.dailyLimit - reservedCount),
        plan: policy.plan,
        planLabel: policy.planLabel,
        dateKey
      }
    });
  } catch (err) {
    // 분석 실패 시 선차감한 일일 횟수 복구
    try {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(usageRef);
        if (!snap.exists) return;
        const cur = Number((snap.data() || {}).count || 0);
        if (cur > 0) {
          tx.set(usageRef, { count: cur - 1, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        }
      });
    } catch (_) { }
    console.error("runCareerCrossAudit error:", err.message || err);
    res.status(500).json({
      ok: false,
      code: "CROSS_AUDIT_FAILED",
      message: err.message || "교차 검증 처리 중 오류가 발생했습니다."
    });
  }
});

// 17. 우측 상단 계정 설정(⚙️) 드롭다운용 구독·잔여 횟수 조회 API
exports.getAccountQuota = onRequest({
  timeoutSeconds: 30,
  memory: "256MiB"
}, async (req, res) => {
  const allowedOrigin = setAuditCorsHeaders(req, res, "GET, POST, OPTIONS");

  if (req.method === "OPTIONS") {
    res.status(204).send("");
    return;
  }

  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ ok: false, code: "METHOD_NOT_ALLOWED", message: "GET 또는 POST 요청만 허용됩니다." });
    return;
  }

  if (req.headers.origin && !allowedOrigin) {
    res.status(403).json({ ok: false, code: "ORIGIN_FORBIDDEN", message: "허용되지 않은 도메인 오리진입니다." });
    return;
  }

  const decodedUser = await verifyBearerUser(req);
  if (!decodedUser || !decodedUser.uid) {
    res.status(401).json({ ok: false, code: "AUTH_REQUIRED", message: "Google 로그인이 필요합니다." });
    return;
  }

  try {
    const uid = decodedUser.uid;
    const dateKey = getKstDateKey();
    const policy = await resolveUserQuotaPolicy(uid);
    const usageSnap = await admin.firestore().collection("daily_usage").doc(`${uid}_${dateKey}`).get();
    const usedToday = usageSnap.exists ? Number((usageSnap.data() || {}).count || 0) : 0;

    res.status(200).json({
      ok: true,
      uid,
      email: decodedUser.email || "",
      displayName: decodedUser.name || "",
      plan: policy.plan,
      planLabel: policy.planLabel,
      auditDailyLimit: policy.dailyLimit,
      auditUsedToday: usedToday,
      auditRemainingToday: Math.max(0, policy.dailyLimit - usedToday),
      dateKey,
      purchasedBookCount: policy.purchasedBookCount,
      downloadPolicy: "~2026.12.31 웹 무료 열람 · 2027.01.01 PDF 다운로드 오픈"
    });
  } catch (err) {
    console.error("getAccountQuota error:", err.message || err);
    res.status(500).json({ ok: false, code: "QUOTA_FETCH_FAILED", message: "계정 상태 조회 중 오류가 발생했습니다." });
  }
});
