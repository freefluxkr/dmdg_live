const START_MS = Date.parse("2026-12-02T14:40:00+09:00");
const END_MS = Date.parse("2026-12-06T23:59:59+09:00");
const REOPEN_MS = Date.parse("2026-12-07T00:00:00+09:00");
const BYPASS_SECRET = "dmdg2026renewal";
const BYPASS_COOKIE = "dmdg_renewal_bypass";

function escapeHtml(str) {
  return String(str || "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function hasCookie(cookieHeader, name, expectedVal) {
  if (!cookieHeader) return false;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k === name && v === expectedVal) return true;
  }
  return false;
}

function renderHtml(hostname) {
  const safeHost = escapeHtml(hostname);
  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>당목담글 (DMDG LIVE) | 서비스 리뉴얼 안내</title>
  <style>
    :root {
      --indigo: #3B3E79;
      --teal: #0D7A6F;
      --orange: #F06E28;
      --bg-deep: #0b1224;
      --card-bg: rgba(15, 23, 42, 0.88);
      --text-main: #f8fafc;
      --text-sub: #cbd5e1;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
      font-family: "Pretendard", "Noto Sans KR", system-ui, -apple-system, sans-serif;
      color: var(--text-main);
      background-color: var(--bg-deep);
      background-image:
        radial-gradient(ellipse 75% 55% at 15% 15%, rgba(59, 62, 121, 0.55), transparent 60%),
        radial-gradient(ellipse 70% 50% at 85% 20%, rgba(13, 122, 111, 0.45), transparent 60%),
        radial-gradient(ellipse 65% 50% at 50% 90%, rgba(240, 110, 40, 0.25), transparent 65%),
        linear-gradient(155deg, #0b1224 0%, #151c3a 55%, #0e222a 100%);
    }
    .card {
      width: 100%;
      max-width: 640px;
      background: var(--card-bg);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-top: 4px solid var(--orange);
      border-radius: 24px;
      padding: 2.5rem 2rem;
      box-shadow: 0 28px 65px rgba(0, 0, 0, 0.55);
      text-align: center;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      padding: 0.38rem 0.95rem;
      border-radius: 9999px;
      font-size: 0.78rem;
      font-weight: 800;
      letter-spacing: 0.04em;
      background: linear-gradient(90deg, rgba(59, 62, 121, 0.55), rgba(13, 122, 111, 0.55));
      border: 1px solid rgba(240, 110, 40, 0.55);
      color: #fed7aa;
      margin-bottom: 1.25rem;
    }
    h1 {
      font-size: 1.75rem;
      font-weight: 900;
      line-height: 1.35;
      margin-bottom: 0.85rem;
      background: linear-gradient(135deg, #ffffff 10%, #bae6fd 55%, #fed7aa 100%);
      -webkit-background-clip: text;
      background-clip: text;
      color: transparent;
    }
    .lead {
      font-size: 0.98rem;
      line-height: 1.7;
      color: var(--text-sub);
      margin-bottom: 1.6rem;
    }
    .schedule-box {
      text-align: left;
      background: rgba(2, 6, 23, 0.58);
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 16px;
      padding: 1.2rem 1.35rem;
      margin-bottom: 1.5rem;
      display: grid;
      gap: 0.7rem;
      font-size: 0.9rem;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.75rem;
      flex-wrap: wrap;
      border-bottom: 1px dashed rgba(255, 255, 255, 0.09);
      padding-bottom: 0.55rem;
    }
    .row:last-child { border-bottom: none; padding-bottom: 0; }
    .label { color: #94a3b8; font-weight: 700; font-size: 0.84rem; }
    .val { color: #f8fafc; font-weight: 800; }
    .val.accent { color: #5eead4; }
    .val.host { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #fdba74; }
    .countdown-wrap {
      background: linear-gradient(90deg, rgba(59, 62, 121, 0.35), rgba(13, 122, 111, 0.35));
      border: 1px solid rgba(94, 234, 212, 0.3);
      border-radius: 14px;
      padding: 1rem;
      margin-bottom: 1.25rem;
    }
    .countdown-title {
      font-size: 0.78rem;
      color: #99f6e4;
      font-weight: 700;
      margin-bottom: 0.35rem;
    }
    .countdown-timer {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 1.45rem;
      font-weight: 900;
      color: #ffffff;
      letter-spacing: 0.04em;
    }
    .footer {
      font-size: 0.8rem;
      color: #94a3b8;
      line-height: 1.6;
    }
    @media (max-width: 520px) {
      .card { padding: 2rem 1.25rem; }
      h1 { font-size: 1.42rem; }
      .countdown-timer { font-size: 1.18rem; }
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">🚧 SERVICE RENEWAL IN PROGRESS</div>
    <h1>더 나은 서비스를 위해<br />리뉴얼 중입니다</h1>
    <p class="lead">
      현재 <strong>당목담글 (DMDG LIVE)</strong> 전 서비스 통합 UI/UX 개편 및 시스템 고도화 작업을 진행하고 있습니다.
      이용에 불편을 드려 죄송하며, 작업 완료 즉시 정상 서비스로 자동 전환됩니다.
    </p>

    <section class="schedule-box">
      <div class="row">
        <span class="label">📅 점검 · 리뉴얼 기간</span>
        <span class="val">2026년 12월 2일(수) 14:40 ~ 2026년 12월 6일(일) 23:59 (KST)</span>
      </div>
      <div class="row">
        <span class="label">🚀 정상 재오픈 예정</span>
        <span class="val accent">2026년 12월 7일(월) 00:00 (KST) 자동 복구</span>
      </div>
      <div class="row">
        <span class="label">🌐 접속 요청 도메인</span>
        <span class="val host">${safeHost}</span>
      </div>
    </section>

    <section class="countdown-wrap">
      <div class="countdown-title">정상 서비스 재오픈까지 남은 시간</div>
      <div class="countdown-timer" id="countdown">--일 --시간 --분 --초</div>
    </section>

    <p class="footer">
      DMDG LIVE · 서재관 · 말쌈관 · 직무진단 · 위키북스<br />
      잠시 후 다시 방문해 주시면 더욱 완성도 높은 서비스로 찾아뵙겠습니다.
    </p>
  </main>

  <script>
    (function () {
      var target = ${REOPEN_MS};
      var el = document.getElementById("countdown");
      function tick() {
        var diff = target - Date.now();
        if (diff <= 0) {
          el.textContent = "재오픈 시각 도달 — 새로고침 중...";
          setTimeout(function () { location.reload(); }, 1500);
          return;
        }
        var d = Math.floor(diff / 86400000);
        var h = Math.floor((diff % 86400000) / 3600000);
        var m = Math.floor((diff % 3600000) / 60000);
        var s = Math.floor((diff % 60000) / 1000);
        el.textContent = d + "일 " + String(h).padStart(2, "0") + "시간 " + String(m).padStart(2, "0") + "분 " + String(s).padStart(2, "0") + "초";
      }
      tick();
      setInterval(tick, 1000);
    })();
  </script>
</body>
</html>`;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const adminParam = url.searchParams.get("dmdg_admin_preview");

    if (adminParam === BYPASS_SECRET) {
      url.searchParams.delete("dmdg_admin_preview");
      return new Response(null, {
        status: 302,
        headers: {
          Location: url.toString(),
          "Set-Cookie": `${BYPASS_COOKIE}=1; Path=/; Max-Age=43200; Secure; HttpOnly; SameSite=Lax`,
          "Cache-Control": "no-store"
        }
      });
    }

    if (adminParam === "off") {
      url.searchParams.delete("dmdg_admin_preview");
      return new Response(null, {
        status: 302,
        headers: {
          Location: url.toString(),
          "Set-Cookie": `${BYPASS_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`,
          "Cache-Control": "no-store"
        }
      });
    }

    const forceTest = url.searchParams.get("dmdg_maintenance_test") === "1";
    const hasBypass = hasCookie(request.headers.get("Cookie"), BYPASS_COOKIE, "1");
    const now = Date.now();
    const inWindow = now >= START_MS && now <= END_MS;

    if ((!inWindow && !forceTest) || (hasBypass && !forceTest)) {
      return fetch(request);
    }

    const baseHeaders = {
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
      "Retry-After": "Sun, 06 Dec 2026 15:00:00 GMT",
      "X-Robots-Tag": "noindex, nofollow",
      "X-DMDG-Maintenance": "active"
    };

    const accept = request.headers.get("Accept") || "";
    if (accept.includes("application/json") && !accept.includes("text/html")) {
      return new Response(
        JSON.stringify({
          status: "maintenance",
          message: "DMDG 서비스 리뉴얼 중입니다.",
          windowKST: "2026-12-02 14:40 ~ 2026-12-06 23:59",
          reopenAtKST: "2026-12-07T00:00:00+09:00"
        }),
        {
          status: 503,
          headers: {
            ...baseHeaders,
            "Content-Type": "application/json; charset=utf-8"
          }
        }
      );
    }

    return new Response(renderHtml(url.hostname), {
      status: 503,
      headers: {
        ...baseHeaders,
        "Content-Type": "text/html; charset=utf-8"
      }
    });
  }
};
