/**
 * DMDG RedPen x A.C.E.S Cross-Audit Engine (Node 22, Zero External Dependencies)
 * - 3-Way Cross-Validation: Resume/Cover Letter <-> GitHub Code/Commits <-> Target Company/Department/JD
 * - Zero-Retention + Double PII Masking + 0-Token Deterministic Scanner + Free LLM Multi-Fallback
 * - Evidence Hallucination Guard (evidence_verifier) + 5-Level Strictness + Company-Adaptive Persona
 */

"use strict";

const crypto = require("crypto");

const EXCLUDED_PATH_PREFIXES = [
  "node_modules/",
  "dist/",
  "build/",
  ".git/",
  "vendor/",
  "__pycache__/",
  ".next/",
  "target/",
  ".venv/",
  "venv/",
];

const HIGH_PRIORITY_BASENAMES = new Set([
  "readme",
  "readme.md",
  "readme.txt",
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "build.gradle",
  "build.gradle.kts",
  "pom.xml",
  "go.mod",
  "cargo.toml",
  "docker-compose.yml",
  "docker-compose.yaml",
  "dockerfile",
]);

const CODE_EXTS = new Set([
  ".py", ".js", ".jsx", ".ts", ".tsx", ".java", ".kt", ".go", ".rs",
  ".sql", ".yml", ".yaml", ".json", ".md", ".sh", ".cs", ".cpp",
]);

const REPO_NAME_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const STRICTNESS_LEVELS = {
  1: {
    level: 1,
    name: "아주 부드럽게",
    short: "Lv.1 멘토 모드",
    badge: "🟢 아주 부드럽게 · 따뜻하지만 핵심은 짚는 멘토",
    cutoff: 60,
    penalty: 0.55,
    tone: "친절하고 격려하는 사수/멘토 어조. 치명적 오기재(타사명·깨진 링크·사업부 착각)만 짚고, 강점과 보완 방향을 희망적으로 제시합니다.",
  },
  2: {
    level: 2,
    name: "부드럽게",
    short: "Lv.2 표준 HR",
    badge: "🔵 부드럽게 · 차분한 실무 인사담당자",
    cutoff: 65,
    penalty: 0.75,
    tone: "차분하고 정중한 인사담당자 어조. 문장 구조, 빠진 수치, 기본적인 코드 근거 부족을 알기 쉽게 설명합니다.",
  },
  3: {
    level: 3,
    name: "보통",
    short: "Lv.3 실무 면접관",
    badge: "🟡 보통 · 객관적 실무 면접관",
    cutoff: 70,
    penalty: 1.0,
    tone: "객관적이고 직설적인 실무 면접관 어조. 서류 주장과 실제 GitHub 코드 간의 괴리를 균형 있게 지적합니다.",
  },
  4: {
    level: 4,
    name: "깐깐하게",
    short: "Lv.4 현업 팀장",
    badge: "🟠 깐깐하게 · 날카로운 현업 기술/사업 팀장",
    cutoff: 75,
    penalty: 1.25,
    tone: "날카로운 시니어 팀장 어조. 커밋 기여도, 예외 처리·테스트 부재, 지원 부서 R&R 불일치를 집요하게 추궁합니다.",
  },
  5: {
    level: 5,
    name: "아주 깐깐하게",
    short: "Lv.5 INFJ-A 무자비",
    badge: "🔴 아주 깐깐하게 · INFJ-A 무관용 검열관",
    cutoff: 80,
    penalty: 1.5,
    tone: "감정과 온정적 변명을 배제한 INFJ-A 극단적 완벽주의 검열관 어조. 사소한 오탈자, 미사여구, 1회 커밋 덤프, 사업부·법인 착각을 가차 없이 Red Flag로 적발하고 압박 꼬리질문을 던집니다(단, 비속어/인신공격 금지).",
  },
};

const COMPANY_FACT_PRESETS = [
  {
    id: "toshiba_korea",
    aliases: ["도시바코리아", "도시바 코리아", "toshibakorea", "toshiba korea", "toshiba electronics korea", "도시바"],
    official_name: "도시바 코리아 (Toshiba Electronics Korea)",
    persona_title: "도시바 코리아 시니어 HR & B2B 사업부 심사관",
    business_model: "B2B 엔터프라이즈 스토리지(HDD/SSD), 반도체, 산업용 전자부품 중심 기술·B2B 영업 조직",
    domain_focus: ["B2B 엔터프라이즈 고객사 대응", "스토리지/반도체 제품군 기술 이해", "본사·파트너 매트릭스 협업", "정량 매출/수주 성과"],
    known_pitfalls: [
      { terms: ["노트북", "다이나북", "dynabook", "tv", "레그자", "세탁기", "냉장고", "백색가전"], label: "매각·종료된 B2C(노트북/TV/가전) 사업을 현 주력 사업으로 착각", severity: "high" },
    ],
  },
  {
    id: "lg_cns",
    aliases: ["lgcns", "lg cns", "엘지씨엔에스", "엘지 cns"],
    official_name: "LG CNS",
    persona_title: "LG CNS D&A/클라우드 AM 수석 심사관",
    business_model: "엔터프라이즈 DX/AX, 데이터 레이크하우스, 클라우드 애플리케이션 현대화(AM), DAP·에이전틱 AI 구축",
    domain_focus: ["대규모 데이터 파이프라인 무결성", "프로덕션 트러블슈팅 및 예외처리", "MSA/컨테이너/CI·CD 실무", "엔터프라이즈 GenAI ROI"],
    known_pitfalls: [
      { terms: ["단순 튜토리얼", "toy project"], label: "운영 트래픽·장애 대응 없는 해피패스 PoC 수준 서술", severity: "medium" },
    ],
  },
  {
    id: "samsung_sds",
    aliases: ["삼성sds", "삼성 sds", "samsungsds", "samsung sds"],
    official_name: "삼성SDS",
    persona_title: "삼성SDS Gen.AI·SCP 아키텍처 수석 심사관",
    business_model: "SCP 클라우드, 엔터프라이즈 생성형 AI 플랫폼 FabriX, Brity Copilot, 기업 보안 RAG & 거버넌스",
    domain_focus: ["데이터 주권·PII/시크릿 유출 차단", "RAG 환각 통제 및 정확도 지표", "엔터프라이즈 권한 제어·비용 효율"],
    known_pitfalls: [
      { terms: ["퍼블릭 무료 전송", "보안 검토 생략"], label: "기업 기밀·보안 거버넌스 인식 결여", severity: "high" },
    ],
  },
  {
    id: "kakaopay",
    aliases: ["카카오페이", "kakaopay", "kakao pay"],
    official_name: "카카오페이",
    persona_title: "카카오페이 결제플랫폼 테크 리드 심사관",
    business_model: "대규모 금융·결제 트래픽 처리, 분산 트랜잭션 정합성, 24/365 무중단 고가용성",
    domain_focus: ["동시성 제어(분산 락/멱등성)", "결제 정산 정합성", "서킷 브레이커·장애 격리", "성능 수치 실측 근거"],
    known_pitfalls: [],
  },
  {
    id: "toss",
    aliases: ["토스", "toss", "비바리퍼블리카", "토스페이먼츠", "토스뱅크", "토스증권"],
    official_name: "토스 (Toss / 계열사)",
    persona_title: "토스 코어 엔지니어링 & 프로덕트 오너 심사관",
    business_model: "초고속 사용자 실험, 극한의 안정성과 자동화 테스트, 높은 자율·책임(DRI) 문화",
    domain_focus: ["테스트 자동화 및 엣지 케이스 방어", "장애 재발 방지(Post-mortem) 문화", "비즈니스 임팩트 정량화"],
    known_pitfalls: [],
  },
  {
    id: "naver",
    aliases: ["네이버", "naver", "네이버클라우드", "naver cloud"],
    official_name: "NAVER / 네이버클라우드",
    persona_title: "NAVER 플랫폼 엔지니어링 & 검색·AI 심사관",
    business_model: "초대규모 검색/트래픽 서빙, HyperCLOVA X, 클라우드·분산 스토리지·프론트엔드 최적화",
    domain_focus: ["알고리즘/자료구조 기반 병목 개선", "대용량 캐시·검색 인덱싱", "웹/서버 성능 계측 지표"],
    known_pitfalls: [],
  },
  {
    id: "hyundai_autoever",
    aliases: ["현대오토에버", "hyundai autoever", "오토에버"],
    official_name: "현대오토에버",
    persona_title: "현대오토에버 모빌리티 SW·클라우드 심사관",
    business_model: "SDV 차량 소프트웨어, 커넥티드카 클라우드(CCS), 스마트팩토리 및 글로벌 ERP/인프라",
    domain_focus: ["안정적 표준 아키텍처 준수", "실시간 텔레메트리/스트리밍 처리", "품질·보안·형상관리"],
    known_pitfalls: [],
  },
];

const TECH_PATTERNS = [
  { name: "Redis", resumeRe: /\bredis\b|레디스|분산\s*락/i, repoRe: /\b(redis|ioredis|redisson|aioredis)\b/i },
  { name: "Kafka", resumeRe: /\bkafka\b|카프카|메시지\s*큐|이벤트\s*기반/i, repoRe: /\b(kafka|kafkajs|confluent-kafka|aiokafka|spring-kafka)\b/i },
  { name: "Docker", resumeRe: /\bdocker\b|도커|컨테이너/i, repoRe: /(dockerfile|docker-compose|\.dockerignore|\bdocker\b)/i },
  { name: "Kubernetes", resumeRe: /\b(kubernetes|k8s)\b|쿠버네티스/i, repoRe: /\b(kubernetes|k8s|helm|deployment\.ya?ml|ingress)\b/i },
  { name: "FastAPI", resumeRe: /\bfastapi\b/i, repoRe: /\bfastapi\b/i },
  { name: "LangGraph / LangChain", resumeRe: /\b(langgraph|langchain)\b|에이전트\s*그래프/i, repoRe: /\b(langgraph|langchain)\b/i },
  { name: "RAG / VectorDB", resumeRe: /\brag\b|검색\s*증강|벡터\s*db|pgvector|pinecone|chroma/i, repoRe: /\b(pgvector|chromadb|pinecone|faiss|qdrant|fts5|rag)\b/i },
  { name: "React / Next.js", resumeRe: /\b(react|next\.?js|typescript)\b|리액트/i, repoRe: /\b(react|next|typescript)\b/i },
  { name: "Spring Boot / JPA", resumeRe: /\b(spring\s*boot|spring|jpa)\b|스프링/i, repoRe: /\b(spring-boot|springframework|jpa|build\.gradle|pom\.xml)\b/i },
  { name: "PyTorch / ML", resumeRe: /\b(pytorch|tensorflow|scikit-learn|qlora|lora)\b|파인튜닝/i, repoRe: /\b(torch|pytorch|tensorflow|sklearn|peft|transformers)\b/i },
  { name: "Test Automation (pytest/Jest/JUnit)", resumeRe: /(테스트\s*커버리지|단위\s*테스트|tdd|\bpytest\b|\bjest\b|\bvitest\b|\bjunit\b)/i, repoRe: /\b(pytest|jest|vitest|junit|unittest|mocha)\b|test_/i },
  { name: "CI/CD", resumeRe: /\b(ci\/cd|github\s*actions|jenkins)\b|무중단\s*배포/i, repoRe: /(\.github\/workflows|jenkinsfile|gitlab-ci)/i },
];

const SECRET_LEAK_RE = [
  { label: "OpenAI API Key 패턴 노출", re: /sk-[A-Za-z0-9_-]{20,}/ },
  { label: "Google/Gemini API Key 패턴 노출", re: /AIza[0-9A-Za-z_-]{25,}/ },
  { label: "GitHub PAT 토큰 노출", re: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { label: "하드코딩된 비밀번호/시크릿 의심", re: /(?:api_key|secret_key|password|passwd|private_key)\s*[:=]\s*["'][A-Za-z0-9_!@#$%^&*-]{8,}["']/i },
];

function maskPii(text) {
  let out = String(text || "");
  let rrn = 0;
  let phone = 0;
  let email = 0;

  out = out.replace(/\b\d{6}-?[1-4]\d{6}\b/g, () => {
    rrn += 1;
    return "[RRN]";
  });
  out = out.replace(/(?:\+?82[-.\s]?|0)(?:1[016789]|2|[3-6]\d)[-.\s]?\d{3,4}[-.\s]?\d{4}\b/g, () => {
    phone += 1;
    return "[PHONE]";
  });
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, () => {
    email += 1;
    return "[EMAIL]";
  });

  return {
    maskedText: out,
    counts: { rrn, phone, email, total: rrn + phone + email },
  };
}

function parseGitHubRepoRef(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;

  let candidate = s;
  if (/^https?:\/\//i.test(s)) {
    let u;
    try {
      u = new URL(s);
    } catch {
      return null;
    }
    if (u.hostname.toLowerCase() !== "github.com" && u.hostname.toLowerCase() !== "www.github.com") {
      return null;
    }
    const parts = u.pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length < 2) return null;
    candidate = `${parts[0]}/${parts[1]}`;
  } else if (s.includes("..") || s.includes("\\") || s.includes("://")) {
    return null;
  }

  candidate = candidate.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
  if (!REPO_NAME_RE.test(candidate) || candidate.includes("..")) {
    return null;
  }
  return candidate;
}

function normalizeCode(text) {
  return String(text || "")
    .trim()
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter(Boolean)
    .join("\n");
}

function isExcludedPath(pathStr) {
  const lower = String(pathStr || "").toLowerCase();
  return EXCLUDED_PATH_PREFIXES.some((pre) => lower.startsWith(pre));
}

function hasPriorityOrCodeExt(pathStr) {
  const lower = String(pathStr || "").toLowerCase();
  const base = lower.split("/").pop() || "";
  if (HIGH_PRIORITY_BASENAMES.has(base)) return true;
  if (lower.startsWith(".github/workflows/")) return true;
  const dot = base.lastIndexOf(".");
  if (dot >= 0 && CODE_EXTS.has(base.slice(dot))) return true;
  return false;
}

async function fetchJsonSafe(url, headers, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { headers, signal: controller.signal });
    const text = await resp.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { ok: resp.ok, status: resp.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextSafe(url, headers, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { headers, signal: controller.signal });
    if (!resp.ok) return null;
    const text = await resp.text();
    return text.slice(0, 14000);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function collectGitHubSnapshot({
  repos = [],
  githubUsername = "",
  authorEmails = [],
  maxFilesPerRepo = 8,
  githubToken = "",
}) {
  const headers = {
    "Accept": "application/vnd.github+json",
    "User-Agent": "DMDG-CrossAudit/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (githubToken) {
    headers["Authorization"] = `Bearer ${githubToken}`;
  }

  const parsedRepos = [];
  const snapshotErrors = [];
  for (const r of (repos || []).slice(0, 5)) {
    const clean = parseGitHubRepoRef(r);
    if (!clean) {
      snapshotErrors.push(`유효하지 않거나 허용되지 않는 저장소 형식 제외됨: ${String(r).slice(0, 80)}`);
    } else if (!parsedRepos.includes(clean)) {
      parsedRepos.push(clean);
    }
  }

  const targetUser = String(githubUsername || "").trim().toLowerCase();
  const targetEmails = new Set((authorEmails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean));
  const safeMaxFiles = Math.max(2, Math.min(12, Number(maxFilesPerRepo) || 8));

  const snapshot = {
    repos: [],
    repo_meta: [],
    manifests: [],
    tree_sample: [],
    commits: [],
    author_stats: {
      total_recent_commits: 0,
      author_matched_commits: 0,
      author_ratio: 0,
      forked_repos: 0,
    },
    snippets: [],
    snapshot_errors: snapshotErrors,
  };

  for (const fullRepo of parsedRepos) {
    const metaRes = await fetchJsonSafe(`https://api.github.com/repos/${fullRepo}`, headers);
    if (!metaRes.ok || !metaRes.json) {
      snapshot.snapshot_errors.push(`[${fullRepo}] 메타데이터 조회 실패 (HTTP ${metaRes.status})`);
      continue;
    }
    const meta = metaRes.json;
    const defaultBranch = meta.default_branch || "main";
    snapshot.repos.push(fullRepo);
    snapshot.repo_meta.push({
      repo: fullRepo,
      default_branch: defaultBranch,
      language: meta.language || "Unknown",
      fork: Boolean(meta.fork),
      stars: Number(meta.stargazers_count || 0),
      pushed_at: meta.pushed_at || null,
    });
    if (meta.fork) snapshot.author_stats.forked_repos += 1;

    // Fetch recent commits
    const commitsRes = await fetchJsonSafe(`https://api.github.com/repos/${fullRepo}/commits?per_page=25`, headers);
    const commitItems = Array.isArray(commitsRes.json) ? commitsRes.json : [];
    const matchedCommits = [];
    for (const c of commitItems) {
      const login = (c.author && c.author.login ? c.author.login : "").toLowerCase();
      const email = (c.commit && c.commit.author && c.commit.author.email ? c.commit.author.email : "").toLowerCase();
      const name = (c.commit && c.commit.author && c.commit.author.name ? c.commit.author.name : "").toLowerCase();
      const isAuthor = !targetUser || login === targetUser || targetEmails.has(email) || (targetUser && email.includes(targetUser)) || (targetUser && name === targetUser);
      const rec = {
        repo: fullRepo,
        sha: String(c.sha || "").slice(0, 8),
        full_sha: String(c.sha || ""),
        author_login: login || name || "unknown",
        date: (c.commit && c.commit.author && c.commit.author.date) || "",
        message: String((c.commit && c.commit.message) || "").split("\n")[0].slice(0, 140),
        is_target_author: isAuthor,
      };
      snapshot.commits.push(rec);
      if (isAuthor) matchedCommits.push(rec);
    }
    snapshot.author_stats.total_recent_commits += commitItems.length;
    snapshot.author_stats.author_matched_commits += matchedCommits.length;

    const headSha = (commitItems[0] && commitItems[0].sha) || defaultBranch;

    // Fetch recursive git tree
    const treeRes = await fetchJsonSafe(`https://api.github.com/repos/${fullRepo}/git/trees/${encodeURIComponent(defaultBranch)}?recursive=1`, headers);
    const treeList = (treeRes.ok && treeRes.json && Array.isArray(treeRes.json.tree)) ? treeRes.json.tree : [];
    const validBlobs = treeList
      .filter((t) => t.type === "blob" && !isExcludedPath(t.path) && (Number(t.size || 0) < 120000))
      .map((t) => t.path);

    snapshot.tree_sample.push(...validBlobs.slice(0, 60).map((p) => `${fullRepo}/${p}`));

    const manifestFiles = validBlobs.filter((p) => {
      const lower = p.toLowerCase();
      const base = lower.split("/").pop() || "";
      return HIGH_PRIORITY_BASENAMES.has(base) || lower.startsWith(".github/workflows/");
    });
    for (const mf of manifestFiles) {
      snapshot.manifests.push(`${fullRepo}/${mf}`);
    }

    const codeFiles = validBlobs.filter((p) => hasPriorityOrCodeExt(p) && !manifestFiles.includes(p));
    const chosenPaths = [...manifestFiles.slice(0, 5), ...codeFiles.slice(0, Math.max(0, safeMaxFiles - Math.min(5, manifestFiles.length)))].slice(0, safeMaxFiles);

    // Fetch raw file snippets in parallel (bounded batch)
    const rawResults = await Promise.all(
      chosenPaths.map(async (filePath) => {
        const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
        const rawUrl = `https://raw.githubusercontent.com/${fullRepo}/${headSha}/${encodedPath}`;
        const rawText = await fetchTextSafe(rawUrl, { "User-Agent": "DMDG-CrossAudit/1.0" });
        if (!rawText) return null;
        const allLines = rawText.split(/\r?\n/).slice(0, 220);
        const content = allLines.join("\n");
        const endLine = Math.max(1, allLines.length);
        return {
          repo: fullRepo,
          file_path: filePath,
          commit_sha: String(headSha).slice(0, 8),
          github_url: `https://github.com/${fullRepo}/blob/${headSha}/${encodedPath}#L1-L${endLine}`,
          start_line: 1,
          end_line: endLine,
          content,
          lines: allLines,
        };
      })
    );

    for (const item of rawResults) {
      if (item) snapshot.snippets.push(item);
    }
  }

  const tot = snapshot.author_stats.total_recent_commits;
  snapshot.author_stats.author_ratio = tot > 0 ? Math.round((snapshot.author_stats.author_matched_commits / tot) * 100) / 100 : 1.0;

  return snapshot;
}

function buildDynamicPersona(company, department, position, jdText, strictnessLevel) {
  const lvlNum = Math.max(1, Math.min(5, Number(strictnessLevel) || 3));
  const strict = STRICTNESS_LEVELS[lvlNum];

  const compClean = String(company || "").trim() || "지원 기업";
  const deptClean = String(department || "").trim() || "지원 부서";
  const posClean = String(position || "").trim() || "핵심 직무";
  const compKey = compClean.replace(/\s+/g, "").toLowerCase();

  let matched = null;
  for (const preset of COMPANY_FACT_PRESETS) {
    if (preset.aliases.some((al) => compKey.includes(al.replace(/\s+/g, "").toLowerCase()))) {
      matched = preset;
      break;
    }
  }

  if (matched) {
    return {
      company: compClean,
      official_name: matched.official_name,
      department: deptClean,
      position: posClean,
      persona_title: `${matched.official_name} · ${deptClean} ${lvlNum >= 4 ? "수석 팀장" : "현업 면접관"} (AI 페르소나)`,
      business_model: matched.business_model,
      domain_focus: matched.domain_focus,
      known_pitfalls: matched.known_pitfalls,
      preset_matched: true,
      strictness: strict,
    };
  }

  const jdKeywords = [];
  for (const tp of TECH_PATTERNS) {
    if (tp.resumeRe.test(jdText || "")) jdKeywords.push(tp.name);
  }

  return {
    company: compClean,
    official_name: compClean,
    department: deptClean,
    position: posClean,
    persona_title: `${compClean} · ${deptClean} ${posClean} 채용 심사관 (동적 AI 페르소나)`,
    business_model: `${compClean} ${deptClean} 조직의 실무 R&R 및 제출 JD 요구사항 중심 평가`,
    domain_focus: jdKeywords.length > 0 ? jdKeywords : ["직무 핵심 역량 입증", "서류-코드 정합성", "협업 및 문제해결 깊이"],
    known_pitfalls: [],
    preset_matched: false,
    strictness: strict,
  };
}

function runDeterministicCrossScan(resumeText, snapshot, targetRole, persona) {
  const corpus = [
    ...(snapshot.manifests || []),
    ...(snapshot.tree_sample || []),
    ...(snapshot.snippets || []).map((s) => `${s.file_path}\n${s.content}`),
  ].join("\n");

  const hasGitHubData = (snapshot.snippets && snapshot.snippets.length > 0) || (snapshot.tree_sample && snapshot.tree_sample.length > 0);
  const stackMatches = [];

  for (const tp of TECH_PATTERNS) {
    const inResume = tp.resumeRe.test(resumeText);
    const inRepo = hasGitHubData ? tp.repoRe.test(corpus) : null;
    if (inResume || inRepo) {
      stackMatches.push({
        tech: tp.name,
        mentioned_in_resume: inResume,
        evidenced_in_github: inRepo,
        status: inResume && inRepo === true ? "verified" : inResume && inRepo === false ? "missing_in_repo" : !inResume && inRepo === true ? "hidden_asset" : "no_repo_provided",
      });
    }
  }

  // Secret leakage scan across snippets
  const secretAlerts = [];
  for (const sn of snapshot.snippets || []) {
    for (const pat of SECRET_LEAK_RE) {
      if (pat.re.test(sn.content)) {
        secretAlerts.push({ repo: sn.repo, file_path: sn.file_path, label: pat.label, github_url: sn.github_url });
      }
    }
  }

  // Company-specific pitfall check + cross-company copy-paste check
  const companyRedFlags = [];
  for (const pit of persona.known_pitfalls || []) {
    const hitTerm = pit.terms.find((t) => resumeText.toLowerCase().includes(t.toLowerCase()));
    if (hitTerm) {
      companyRedFlags.push({ term: hitTerm, label: pit.label, severity: pit.severity });
    }
  }

  // Cross-company copy/paste detector: another preset company name appears in resume while targeting different company
  for (const preset of COMPANY_FACT_PRESETS) {
    if (preset.official_name === persona.official_name) continue;
    const hitAlias = preset.aliases.find((al) => al.length >= 3 && resumeText.toLowerCase().includes(al.toLowerCase()));
    if (hitAlias && !targetRole.company.toLowerCase().includes(hitAlias.toLowerCase())) {
      companyRedFlags.push({
        term: hitAlias,
        label: `지원 기업(${targetRole.company}) 서류에 타사명('${hitAlias}') 혼입 의심 (복붙 점검 필요)`,
        severity: "high",
      });
    }
  }

  const singleCommitDump = snapshot.repos && snapshot.repos.length > 0 && snapshot.commits.length <= 2;

  return {
    has_github_data: hasGitHubData,
    stack_matches: stackMatches,
    secret_alerts: secretAlerts,
    company_red_flags: companyRedFlags,
    single_commit_dump: singleCommitDump,
    forked_repos: snapshot.author_stats ? snapshot.author_stats.forked_repos : 0,
    author_ratio: snapshot.author_stats ? snapshot.author_stats.author_ratio : 1.0,
  };
}

function verifyEvidenceAgainstSnapshot(auditedClaims, snapshot) {
  const snippetIndex = new Map();
  for (const item of snapshot.snippets || []) {
    if (item.repo && item.file_path) {
      snippetIndex.set(`${item.repo}::${item.file_path}`, item);
    }
  }

  const warnings = [];
  const verifiedClaims = (auditedClaims || []).map((claim) => {
    const kept = [];
    for (const ev of claim.evidence || []) {
      const key = `${ev.repo || ""}::${ev.file_path || ""}`;
      const entry = snippetIndex.get(key);
      if (!entry) {
        warnings.push(`[${claim.claim_id}] 스냅샷에 없는 파일 증거 제거: ${ev.repo}/${ev.file_path}`);
        continue;
      }

      const snapStart = Number(entry.start_line || 1);
      const snapEnd = Number(entry.end_line || snapStart);
      let sLine = Number(ev.start_line || snapStart);
      let eLine = Number(ev.end_line || snapEnd);
      if (sLine <= 0 || eLine <= 0 || sLine > eLine) {
        warnings.push(`[${claim.claim_id}] 잘못된 라인 범위(${sLine}-${eLine}) 보정: ${ev.file_path}`);
        sLine = snapStart;
        eLine = snapEnd;
      }

      const linesArr = Array.isArray(entry.lines) ? entry.lines : String(entry.content || "").split(/\r?\n/);
      let refText = entry.content || "";
      if (linesArr.length > 0) {
        sLine = Math.max(1, Math.min(sLine, linesArr.length));
        eLine = Math.max(sLine, Math.min(eLine, linesArr.length));
        refText = linesArr.slice(sLine - 1, eLine).join("\n");
      }

      const normEv = normalizeCode(ev.snippet);
      const normSnap = normalizeCode(entry.content);
      let finalSnippet = String(ev.snippet || "");

      if (!normEv) {
        warnings.push(`[${claim.claim_id}] 빈 코드 스니펫 증거 제거: ${ev.file_path}`);
        continue;
      }

      if (!normSnap.includes(normEv)) {
        const partial = normEv.split("\n").find((ln) => ln.length >= 12 && normSnap.includes(ln));
        if (partial) {
          warnings.push(`[${claim.claim_id}] 스니펫 일부 불일치로 실제 스냅샷 라인 대체: ${ev.file_path}:${sLine}-${eLine}`);
          finalSnippet = refText || entry.content;
        } else {
          warnings.push(`[${claim.claim_id}] 스냅샷과 불일치하는 환각 스니펫 제거: ${ev.file_path}:${sLine}-${eLine}`);
          continue;
        }
      }

      const validHighlights = (Array.isArray(ev.highlight_lines) ? ev.highlight_lines : []).filter(
        (ln) => Number(ln) >= sLine && Number(ln) <= eLine
      );

      kept.push({
        repo: ev.repo,
        file_path: ev.file_path,
        commit_sha: entry.commit_sha || ev.commit_sha || "",
        github_url: entry.github_url || `https://github.com/${ev.repo}/blob/${entry.commit_sha || "main"}/${ev.file_path}#L${sLine}-L${eLine}`,
        start_line: sLine,
        end_line: eLine,
        highlight_lines: validHighlights,
        snippet: finalSnippet,
        evidence_status: ["supporting", "contradictory", "insufficient"].includes(ev.evidence_status) ? ev.evidence_status : "insufficient",
        note: String(ev.note || ""),
      });
    }

    let verdict = claim.verdict || "weak_evidence";
    let riskLevel = claim.risk_level || "medium";
    if (kept.length === 0 && (verdict === "verified" || verdict === "contradiction_suspected")) {
      warnings.push(`[${claim.claim_id}] 유효 코드 증거 부재로 verdict '${verdict}' -> 'weak_evidence' 하향`);
      verdict = "weak_evidence";
      if (riskLevel === "high") riskLevel = "medium";
    }

    return { ...claim, verdict, risk_level: riskLevel, evidence: kept };
  });

  return { verifiedClaims, warnings };
}

function matchWikidocsPrescriptions(resumeText, jdText, claims, detScan) {
  const combined = `${resumeText}\n${jdText}\n${JSON.stringify(claims || [])}`;
  const out = [];

  if (/wsl2|exaone|fastapi|langgraph|rag|로컬|에이전트|fts5|sqlite/i.test(combined)) {
    out.push({
      book_id: "22192",
      title: "위키독스 27권 · WSL2 Ubuntu × VRAM 3GB 로컬 AI 에이전트 풀스택 (v2)",
      reason: "FastAPI · LangGraph · SQLite RAG · systemd 무중단 관제 실무 구현 근거 보강 추천",
      url: "https://wikidocs.net/book/22192",
    });
  }
  if (/docker|샌드박스|wsl|보안|격리|컨테이너/i.test(combined) || detScan.secret_alerts.length > 0) {
    out.push({
      book_id: "21889",
      title: "위키독스 · WSL2와 Docker로 보안 샌드박스 환경 구축하기",
      reason: "컨테이너 격리, .env 시크릿 관리 및 안전한 실행 환경 보강 추천",
      url: "https://wikidocs.net/book/21889",
    });
  }
  out.push({
    book_id: "aces",
    title: "DMDG A.C.E.S 6축 직무 적합도 정밀 진단",
    reason: "Math·Coding·Data·GenAI·Biz·Arch 6축 역량 점수로 객관적 보완 로드맵 확인",
    url: "https://dmdg-live.com/career_aces.html",
  });
  out.push({
    book_id: "catalog",
    title: "DMDG 위키독스 실무 기술 교재 전체 카탈로그",
    reason: "부족한 기술 스택별 핵심 챕터 및 시뮬레이터 연계 학습",
    url: "https://books.dmdg-live.com",
  });
  return out.slice(0, 4);
}

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

function sanitizeInlineImage(base64Raw, mimeRaw) {
  const b64 = String(base64Raw || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  const mime = String(mimeRaw || "").trim().toLowerCase();
  if (!b64 || !ALLOWED_IMAGE_MIMES.has(mime)) return null;
  if (b64.length > 3 * 1024 * 1024) return null;
  if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
  return { mimeType: mime, data: b64 };
}

function computeRadar6Axis(summary, claims, detScan, persona) {
  const clamp = (n) => Math.max(15, Math.min(99, Math.round(n)));
  const total = Math.max(1, (claims || []).length);
  const verified = (claims || []).filter((c) => c.verdict === "verified").length;
  const contradicted = (claims || []).filter((c) => c.verdict === "contradiction_suspected").length;

  const jdFit = clamp(summary.jd_fit_score || 60);
  const codeConsistency = clamp(summary.consistency_score || 60);
  const companyFit = clamp(
    90 - (detScan.company_red_flags?.length || 0) * 28 - contradicted * 6 + (persona.preset_matched ? 4 : 0)
  );
  const problemSolving = clamp(
    Math.round((jdFit * 0.5 + codeConsistency * 0.5)) - (detScan.single_commit_dump ? 12 : 0)
  );
  const evidenceStrength = clamp(
    45 + Math.round((verified / total) * 45) - (detScan.has_github_data ? 0 : 12) + (detScan.author_ratio ? Math.round(detScan.author_ratio * 8) : 0)
  );
  const docSecurity = clamp(
    94 - (detScan.secret_alerts?.length || 0) * 35 - (detScan.company_red_flags?.length || 0) * 14 - contradicted * 5
  );

  return {
    jd_fit: jdFit,
    code_consistency: codeConsistency,
    company_fit: companyFit,
    problem_solving: problemSolving,
    evidence_strength: evidenceStrength,
    doc_security: docSecurity,
  };
}

async function callGeminiJson(model, systemPrompt, userPayload, apiKey, inlineImage = null) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const parts = [{ text: JSON.stringify(userPayload) }];
  if (inlineImage) {
    parts.push({ inlineData: { mimeType: inlineImage.mimeType, data: inlineImage.data } });
  }
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ parts }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
      },
    }),
  });
  if (!resp.ok) {
    const errTxt = await resp.text();
    throw new Error(`Gemini ${model} HTTP ${resp.status}: ${errTxt.slice(0, 220)}`);
  }
  const data = await resp.json();
  const txt = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
  if (!txt.trim()) throw new Error(`Gemini ${model} empty response`);
  return JSON.parse(txt);
}

async function callGroqJson(systemPrompt, userPayload, apiKey) {
  const resp = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "llama-3.3-70b-versatile",
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: JSON.stringify(userPayload) },
      ],
    }),
  });
  if (!resp.ok) {
    const errTxt = await resp.text();
    throw new Error(`Groq HTTP ${resp.status}: ${errTxt.slice(0, 220)}`);
  }
  const data = await resp.json();
  const txt = data.choices?.[0]?.message?.content || "{}";
  return JSON.parse(txt);
}

async function callFreeLlmWithFallback({ systemPrompt, userPayload, geminiApiKey, groqApiKey, inlineImage = null }) {
  const errors = [];
  if (geminiApiKey) {
    for (const model of ["gemini-2.5-flash", "gemini-2.0-flash"]) {
      try {
        const parsed = await callGeminiJson(model, systemPrompt, userPayload, geminiApiKey, inlineImage);
        return { modelUsed: model, data: parsed, errors };
      } catch (err) {
        errors.push(err.message);
      }
    }
  }
  if (groqApiKey) {
    try {
      const parsed = await callGroqJson(systemPrompt, userPayload, groqApiKey);
      return { modelUsed: "groq:llama-3.3-70b", data: parsed, errors };
    } catch (err) {
      errors.push(err.message);
    }
  }
  return { modelUsed: "deterministic_fallback", data: null, errors };
}

function buildDeterministicFallbackReport(resumeText, snapshot, targetRole, persona, detScan) {
  const sentences = resumeText
    .split(/\r?\n|(?<=[.!?다요]\s)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 14)
    .slice(0, 6);

  const claims = [];
  let idx = 1;

  for (const rf of detScan.company_red_flags) {
    claims.push({
      claim_id: `clm_${String(idx++).padStart(2, "0")}`,
      source_section: "지원 동기 / 기업 이해",
      original_text: `키워드 '${rf.term}' 포함 서술 감지`,
      claim_type: "company_context",
      verdict: "contradiction_suspected",
      risk_level: rf.severity,
      evidence: [],
      critique: `[${persona.persona_title}] ${rf.label}. 지원 기업(${persona.official_name})의 현재 주력 사업(${persona.business_model}) 기준으로 전면 수정이 필요합니다.`,
      rewrite_guide: {
        rewritten_claim: `${persona.official_name}의 핵심 사업 영역(${persona.domain_focus[0] || targetRole.department})과 직결되는 본인의 실무 역량을 중심으로 지원 동기를 재작성하세요.`,
        code_or_readme_todos: [`서류 내 '${rf.term}' 관련 문구를 삭제하고 ${persona.official_name} 최신 사업보고서·채용공고 용어로 치환`],
      },
      follow_up_questions: [
        {
          question: `${persona.official_name} ${targetRole.department}의 현재 실제 비즈니스 모델과 과거 매각/분리 사업을 정확히 구분해 설명해 보시겠어요?`,
          key_points: ["정확한 법인 및 사업부 이해", "B2B/B2C 구조 구분", "지원 부서 R&R 인지"],
        },
      ],
    });
  }

  for (const sm of detScan.stack_matches.slice(0, 5)) {
    const matchedLine = sentences.find((s) => s.toLowerCase().includes(sm.tech.split(/[\s/]/)[0].toLowerCase())) || `${sm.tech} 활용 역량 주장`;
    const firstSnippet = (snapshot.snippets || []).find((sn) => sn.content.toLowerCase().includes(sm.tech.split(/[\s/]/)[0].toLowerCase()));
    const verdict = sm.status === "verified" ? "verified" : sm.status === "missing_in_repo" ? "contradiction_suspected" : "weak_evidence";
    const riskLevel = sm.status === "verified" ? "low" : sm.status === "missing_in_repo" ? "high" : "medium";

    claims.push({
      claim_id: `clm_${String(idx++).padStart(2, "0")}`,
      source_section: "기술 스택 / 경력 기술",
      original_text: matchedLine,
      claim_type: "tech_stack",
      verdict,
      risk_level: riskLevel,
      evidence: firstSnippet
        ? [{
            repo: firstSnippet.repo,
            file_path: firstSnippet.file_path,
            commit_sha: firstSnippet.commit_sha,
            github_url: firstSnippet.github_url,
            start_line: firstSnippet.start_line,
            end_line: Math.min(firstSnippet.end_line, 20),
            highlight_lines: [firstSnippet.start_line],
            snippet: (firstSnippet.lines || []).slice(0, 8).join("\n"),
            evidence_status: sm.status === "verified" ? "supporting" : "insufficient",
            note: sm.status === "verified" ? `저장소 내 ${sm.tech} 관련 코드/의존성 확인됨` : "직접적 핵심 로직 확인 부족",
          }]
        : [],
      critique: sm.status === "verified"
        ? `GitHub 스냅샷에서 ${sm.tech} 사용 흔적이 확인되었습니다. 성능 개선 수치나 트러블슈팅 과정을 더 구체화하면 합격 가능성이 높아집니다.`
        : sm.status === "missing_in_repo"
        ? `이력서에 '${sm.tech}'를 강조했으나 제출된 GitHub 저장소 트리·의존성 파일에서 관련 구현 흔적이 확인되지 않았습니다.`
        : `해당 주장을 뒷받침할 공개 코드 스냅샷 근거가 부족합니다. 관련 레포지토리 링크나 아키텍처 설명을 보강하세요.`,
      rewrite_guide: {
        rewritten_claim: sm.status === "verified"
          ? `${sm.tech}을 적용해 모듈을 구현하고(관련 파일 확인), 예외 상황 처리 및 동작 검증을 완료했습니다.`
          : `${sm.tech} 학습·적용 범위를 실제 구현 코드 수준에 맞춰 솔직하게 기술하거나, 해당 모듈 커밋을 레포지토리에 보강하세요.`,
        code_or_readme_todos: [`README.md에 ${sm.tech} 선택 이유와 트러블슈팅 사례 정리`, `핵심 로직 단위 테스트 추가`],
      },
      follow_up_questions: [
        {
          question: `${sm.tech}를 선택하신 기술적 근거와, 적용 전후로 측정한 정량적 지표 변화는 무엇인가요?`,
          key_points: ["대안 기술 비교", "병목 계측 수치", "예외/장애 대응"],
        },
      ],
    });
  }

  if (claims.length === 0) {
    claims.push({
      claim_id: "clm_01",
      source_section: "직무 역량 요약",
      original_text: sentences[0] || resumeText.slice(0, 120),
      claim_type: "general",
      verdict: "weak_evidence",
      risk_level: "medium",
      evidence: [],
      critique: "이력서 내 정량 성과 수치(예: 응답속도, 처리량, 매출)와 GitHub 코드 연결성이 부족합니다.",
      rewrite_guide: {
        rewritten_claim: "구체적인 문제 상황(Before), 본인이 직접 설계·구현한 해결책, 측정 가능한 결과(After) 구조로 문장을 재작성하세요.",
        code_or_readme_todos: ["대표 프로젝트 GitHub URL 연결 및 README 아키텍처 다이어그램 추가"],
      },
      follow_up_questions: [
        { question: "가장 어려웠던 기술/업무 문제를 본인의 힘으로 해결한 구체적 사례를 설명해 주세요.", key_points: ["문제 정의", "본인 기여도", "검증 결과"] },
      ],
    });
  }

  const jdReqs = String(targetRole.jd_text || "")
    .split(/[,\n.]/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 4)
    .slice(0, 5);

  const jdGapMatrix = (jdReqs.length > 0 ? jdReqs : persona.domain_focus).map((req, i) => {
    const keyToken = req.split(/\s+/)[0];
    const inRes = resumeText.toLowerCase().includes(keyToken.toLowerCase());
    const inGh = detScan.has_github_data && snapshot.snippets.some((sn) => sn.content.toLowerCase().includes(keyToken.toLowerCase()));
    return {
      req_id: `req_${String(i + 1).padStart(2, "0")}`,
      requirement: req,
      mentioned_in_resume: inRes,
      evidenced_in_github: inGh ? "yes" : inRes ? "partial" : "no",
      action: inRes && inGh ? "우수 — 면접 대비 트러블슈팅 수치만 보강" : inRes ? "GitHub 코드/README 근거 연결 필요" : `서류에 '${req}' 관련 경험 보완 필수`,
    };
  });

  return { claims, jd_gap_matrix: jdGapMatrix };
}

function computeScoresAndBanner(claims, jdGapMatrix, detScan, persona, fallbackEngine) {
  const weights = { verified: 100, weak_evidence: 58, contradiction_suspected: 18 };
  let consistency = claims.length > 0
    ? Math.round(claims.reduce((acc, c) => acc + (weights[c.verdict] || 55), 0) / claims.length)
    : 55;

  // Apply strictness penalty & deterministic red-flag deductions
  const pen = persona.strictness.penalty;
  const redPenalty = detScan.company_red_flags.length * Math.round(14 * pen)
    + detScan.secret_alerts.length * Math.round(16 * pen)
    + (detScan.single_commit_dump ? Math.round(10 * pen) : 0);
  consistency = Math.max(10, Math.min(99, consistency - redPenalty));

  let jdFit = 65;
  if (jdGapMatrix && jdGapMatrix.length > 0) {
    const pts = jdGapMatrix.map((g) => {
      const m = g.mentioned_in_resume ? 55 : 15;
      const gh = g.evidenced_in_github === "yes" ? 45 : g.evidenced_in_github === "partial" ? 25 : 0;
      return m + gh;
    });
    jdFit = Math.max(15, Math.min(99, Math.round(pts.reduce((a, b) => a + b, 0) / pts.length) - detScan.company_red_flags.length * 10));
  }

  const overall = Math.max(12, Math.min(99, Math.round(consistency * 0.55 + jdFit * 0.45)));
  const highRiskCount = claims.filter((c) => c.risk_level === "high").length + detScan.secret_alerts.length + detScan.company_red_flags.filter((f) => f.severity === "high").length;
  const verifiedCount = claims.filter((c) => c.verdict === "verified").length;
  const cutoff = persona.strictness.cutoff;

  let verdictBanner;
  if (overall >= cutoff && highRiskCount === 0) {
    verdictBanner = {
      status: "PASS",
      theme: "pass",
      label: `🎉 서류 통과 유력 (PASS · 기준 ${cutoff}점 이상 달성)`,
      headline: `${persona.official_name} ${persona.department} 기준과 GitHub 코드 실증이 탄탄히 맞물렸습니다! 예상 꼬리질문만 점검하면 합격권입니다.`,
    };
  } else if (overall >= cutoff - 15 && detScan.company_red_flags.filter((f) => f.severity === "high").length === 0) {
    verdictBanner = {
      status: "REVISE",
      theme: "hope",
      label: `🌅 보완 후 재도전 권장 (REVISE · 기준 ${cutoff}점까지 ${Math.max(1, cutoff - overall)}점 부족)`,
      headline: `핵심 잠재력은 충분합니다! 아래 'Before → After 수정 가이드'와 '코드 TODO'만 고치면 충분히 합격권(${cutoff}점+)으로 도약할 수 있습니다.`,
    };
  } else {
    verdictBanner = {
      status: "REJECT",
      theme: "rose",
      label: `🚨 치명적 결함 다수 — 반려 (${persona.strictness.short} 기준 미달)`,
      headline: `지원 기업/사업부 착각, 시크릿 유출, 또는 코드-서류 불일치가 포착되었습니다. 제출 전 반드시 고위험 Red Flag부터 제거하세요.`,
    };
  }

  return {
    summary: {
      overall_score: overall,
      consistency_score: consistency,
      jd_fit_score: jdFit,
      high_risk_count: highRiskCount,
      verified_count: verifiedCount,
      cutoff_score: cutoff,
      engine_mode: fallbackEngine,
    },
    verdict_banner: verdictBanner,
  };
}

function clamp100(val) {
  return Math.max(0, Math.min(100, Math.round(Number(val) || 0)));
}

function buildStrategicPositioning(careerTrack, summary, detScan, persona, acesProfile) {
  const track = careerTrack === "experienced" ? "experienced" : careerTrack === "junior" ? "junior" : "";
  const trackLabel = track === "experienced" ? "경력 / 시니어" : track === "junior" ? "신입 / 주니어" : "일반 트랙";
  const hasGithub = (detScan?.stack_matches || []).some((m) => m.evidenced_in_github !== null);
  const highRisk = Number(summary?.high_risk_count || 0);
  const overall = Number(summary?.overall_score || 60);
  const consistency = Number(summary?.consistency_score || 60);

  let currentAssessment = `${trackLabel} 기준 종합 ${overall}점(정합성 ${consistency}점)으로 평가되었습니다.`;
  let recommendedPivot = "핵심 성과와 JD 필수 요구 역량을 1:1로 매칭해 상단 요약(Summary)에 배치하세요.";
  const actionBullets = [];

  if (detScan?.company_red_flags?.length > 0) {
    recommendedPivot = `${persona.official_name} ${persona.department} 사업 구조에 맞게 B2B/B2C 관점을 전면 재정렬하세요.`;
    actionBullets.push("지원 사업부의 실제 고객·매출 구조 기준으로 프로젝트 설명을 다시 쓰세요.");
  } else if (track === "experienced") {
    if (highRisk > 0 || consistency < 70) {
      recommendedPivot = "경력직 심사에서 근거 약한 규모/수치 표현은 감점 요인이 됩니다. 직접 주도한 트러블슈팅 2건과 정량 지표를 전면 배치하는 전략으로 전환하세요.";
      actionBullets.push("과장 우려 문장은 '내가 직접 설계·개선한 범위(Before→After)' 수치로 교체하세요.");
      actionBullets.push("운영/장애 대응·비용 절감·레이턴시 개선 등 실무 임팩트를 맨 위로 올리세요.");
    } else {
      recommendedPivot = "경력직 요구 수준에 부합하는 안정적 포지셔닝입니다. 아키텍처 의사결정 근거(Trade-off)를 강조하면 시니어 경쟁력이 높아집니다.";
      actionBullets.push("면접 대비용으로 기술 선택 이유와 대안 비교표를 포트폴리오 첫 장에 추가하세요.");
    }
  } else if (track === "junior") {
    if (highRisk > 0) {
      recommendedPivot = "신입/주니어 트랙에서 무리한 시니어급 아키텍처 과장은 역효과가 납니다. '문제 정의 → 실험·시행착오 → 검증' 중심의 성장형 주니어 포지셔닝으로 전환하세요.";
      actionBullets.push("단독 구축이 아닌 팀/개인 기여 범위를 명확히 구분해 신뢰도를 높이세요.");
    } else {
      recommendedPivot = "신입 기준 탄탄한 포지셔닝입니다. 구현 과정과 테스트·배포 자동화 경험을 부각해 즉시 투입 가능한 주니어로 포지셔닝하세요.";
      actionBullets.push("README에 실행 방법, 아키텍처 다이어그램, 트러블슈팅 1건 이상을 명시하세요.");
    }
  } else {
    recommendedPivot = hasGithub
      ? "서류 주장과 GitHub 코드 증거의 연결 고리를 강화하는 실증형 포지셔닝을 권장합니다."
      : "비개발 직군 또는 GitHub 미제출 지원으로 서류·JD 정합성 중심 심사가 적용되었습니다. 정량 성과와 협업 지표를 강화하세요.";
  }

  if (acesProfile && Array.isArray(acesProfile.weakAxes) && acesProfile.weakAxes.length > 0) {
    actionBullets.push(`A.C.E.S 약점 축(${acesProfile.weakAxes.join(", ")})을 보완하는 단기 실습·사이드 프로젝트를 1건 이상 추가하세요.`);
  }
  if (actionBullets.length < 2) {
    actionBullets.push("채용공고(JD) 필수 키워드 중 서류에 누락된 항목을 경력/프로젝트 불릿에 직접 반영하세요.");
  }

  return {
    track,
    track_label: trackLabel,
    current_assessment: currentAssessment,
    recommended_pivot: recommendedPivot,
    action_bullets: actionBullets.slice(0, 3),
  };
}

function computeAcesCrossSynthesis(acesProfile, summary, persona) {
  if (!acesProfile || typeof acesProfile !== "object" || !Array.isArray(acesProfile.scores) || acesProfile.scores.length !== 6) {
    return null;
  }
  const scores = acesProfile.scores.map((v) => clamp100(v));
  const acesMean = Math.round((scores.reduce((a, b) => a + b, 0) / 6) * 10) / 10;
  const redpenScore = clamp100(summary?.overall_score || 0);
  const consistency = clamp100(summary?.consistency_score || 0);
  const verifiedCount = Number(summary?.verified_count || 0);
  const highRiskCount = Number(summary?.high_risk_count || 0);
  const cutoff = Number(persona?.strictness?.cutoff || 70);

  const combinedScore = clamp100(redpenScore * 0.65 + acesMean * 0.35);
  const combinedVerdict = combinedScore >= cutoff ? "PASS" : combinedScore >= cutoff - 12 ? "BORDERLINE" : "REJECT";
  const isOfficial = acesProfile.kind === "official";

  const gapInsights = [];
  if ((acesMean >= 70 || scores.some((s) => s >= 80)) && (consistency < 70 || verifiedCount === 0)) {
    gapInsights.push({
      type: "high_skill_low_evidence",
      badge: "🔍 고역량 · 저증빙",
      title: "보유 역량에 비해 서류·GitHub 증빙이 부족합니다",
      detail: `A.C.E.S 역량 평균은 ${acesMean}점으로 우수하지만 서류-코드 정합성(${consistency}점) 또는 코드 입증(${verifiedCount}건)이 낮습니다. 강점 영역의 실제 성과 수치와 코드 링크를 이력서 상단에 배치하세요.`,
    });
  }
  if ((acesMean < 60 || scores.some((s) => s < 50)) && (highRiskCount >= 1 || consistency < 65)) {
    gapInsights.push({
      type: "low_skill_overclaim",
      badge: "🚨 저역량 · 과포장 위험",
      title: "기초 역량 대비 서류 표현이 과포장되어 있습니다",
      detail: `A.C.E.S 평균(${acesMean}점) 대비 서류 상의 고위험 지적(${highRiskCount}건)이 감지되었습니다. 압박 면접에서 역량이 들통날 위험이 높으니 표현 수위를 사실 기반으로 낮추고 약점 축을 보완하세요.`,
    });
  }
  if (acesMean >= 68 && consistency >= 72 && highRiskCount === 0) {
    gapInsights.push({
      type: "aligned_strength",
      badge: "✅ 역량 · 서류 고일관성",
      title: "진단 역량과 서류·코드 증빙이 균형을 이룹니다",
      detail: `A.C.E.S(${acesMean}점)와 RedPen(${redpenScore}점)이 안정적으로 맞물려 통합 합격 점수 ${combinedScore}점을 기록했습니다.`,
    });
  }
  if (gapInsights.length === 0) {
    gapInsights.push({
      type: "balanced_revise",
      badge: "⚖️ 보완 권장",
      title: "역량과 서류 사이의 미세 갭을 다듬으면 합격권입니다",
      detail: `통합 점수 ${combinedScore}점(기준 ${cutoff}점)입니다. 약점 축 보완과 JD 누락 키워드 반영을 병행하세요.`,
    });
  }

  return {
    enabled: true,
    verification_kind: isOfficial ? "official" : "self",
    verification_badge: isOfficial ? "🔒 7대 공인시험 결합" : "비공인 자가진단 결합",
    aces_mean: acesMean,
    redpen_score: redpenScore,
    combined_score: combinedScore,
    combined_verdict: combinedVerdict,
    cutoff_score: cutoff,
    top_job_name: String(acesProfile.topJobName || ""),
    tier: String(acesProfile.tier || ""),
    tier_title: String(acesProfile.tierTitle || ""),
    aces_scores: scores,
    gap_insights: gapInsights,
  };
}

async function runCrossAudit(input, envSecrets = {}) {
  const company = String(input.company || "").trim();
  const department = String(input.department || "").trim();
  const position = String(input.position || "").trim();
  const jdText = String(input.jd_text || "").trim();
  const careerTrack = String(input.career_track || "").trim();
  const acesProfile = input.aces_profile && typeof input.aces_profile === "object" ? input.aces_profile : null;
  const inlineImage = sanitizeInlineImage(input.jd_image_base64, input.jd_image_mime);
  const strictnessLevel = Number(input.strictness_level || 3);

  const piiResult = maskPii(input.resume_text || "");
  if (!piiResult.maskedText.trim()) {
    throw new Error("이력서/자기소개서 내용이 비어 있습니다.");
  }

  const targetRole = { company, department, position, jd_text: jdText };
  const persona = buildDynamicPersona(company, department, position, jdText, strictnessLevel);

  const snapshot = (input.github_repos && input.github_repos.length > 0)
    ? await collectGitHubSnapshot({
        repos: input.github_repos,
        githubUsername: input.github_username || "",
        authorEmails: input.author_emails || [],
        maxFilesPerRepo: input.max_files_per_repo || 8,
        githubToken: envSecrets.githubToken || "",
      })
    : { repos: [], repo_meta: [], manifests: [], tree_sample: [], commits: [], author_stats: { total_recent_commits: 0, author_matched_commits: 0, author_ratio: 1.0, forked_repos: 0 }, snippets: [], snapshot_errors: [] };

  const detScan = runDeterministicCrossScan(piiResult.maskedText, snapshot, targetRole, persona);
  const trackLabel = careerTrack === "experienced" ? "경력 / 시니어" : careerTrack === "junior" ? "신입 / 주니어" : "일반 트랙";
  const hasGithubProvided = Boolean((input.github_repos && input.github_repos.length > 0) || (input.github_username && String(input.github_username).trim()));

  const systemPrompt = `당신은 '${persona.persona_title}'입니다.
기업 실체: ${persona.official_name} | 사업 구조: ${persona.business_model}
지원 트랙: ${trackLabel} | 핵심 평가 포인트: ${persona.domain_focus.join(", ")}
검증 강도(${persona.strictness.badge}): ${persona.strictness.tone}

[중요 규칙]
1. 제출된 이력서 문장, GitHub 스냅샷(스니펫/커밋/의존성), 지원 기업/부서 JD${inlineImage ? "(첨부된 JD 화면 캡처 이미지 포함)" : ""}, 그리고 사전 정량 스캔 결과(deterministic_scan)를 3자 교차 검증하세요.
2. 스냅샷에 존재하지 않는 파일, 라인 번호, 코드를 절대 지어내지 마세요.${!hasGithubProvided ? "\n3. GitHub 저장소가 미제출(비개발 직군 또는 선택 생략)이므로 코드 부재 자체만으로 과도한 감점을 하지 말고 서류-JD 정합성과 실무 정량 근거 중심으로 평가하세요." : ""}
4. 반드시 아래 JSON 스키마로만 응답하세요:
{
  "claims": [
    {
      "claim_id": "clm_01",
      "source_section": "섹션명",
      "original_text": "이력서 원문 주장",
      "claim_type": "tech_stack|architecture|metric|company_context",
      "verdict": "verified|weak_evidence|contradiction_suspected",
      "risk_level": "low|medium|high",
      "evidence": [
        {
          "repo": "owner/repo",
          "file_path": "실제 스냅샷 내 경로",
          "commit_sha": "sha",
          "start_line": 1,
          "end_line": 20,
          "highlight_lines": [1, 2],
          "snippet": "스냅샷 실제 코드 일부",
          "evidence_status": "supporting|contradictory|insufficient",
          "note": "판정 사유"
        }
      ],
      "critique": "${persona.strictness.name} 강도로 작성한 날카롭고 구체적인 지적",
      "rewrite_guide": {
        "rewritten_claim": "사실에 부합하면서 설득력 있게 다듬은 수정 문장",
        "code_or_readme_todos": ["코드/README 보완 액션 1", "액션 2"]
      },
      "follow_up_questions": [
        {"question": "예상 압박 면접 질문", "key_points": ["답변 핵심 키워드 1", "키워드 2"]}
      ]
    }
  ],
  "jd_gap_matrix": [
    {
      "req_id": "req_01",
      "requirement": "JD 필수/우대 요구 역량",
      "mentioned_in_resume": true,
      "evidenced_in_github": "yes|partial|no",
      "action": "구체적 보완 액션"
    }
  ]
}`;

  const userPayload = {
    target_role: targetRole,
    persona,
    deterministic_scan: detScan,
    resume_and_cover_letter_masked: piiResult.maskedText.slice(0, 12000),
    github_snapshot_summary: {
      repos: snapshot.repo_meta,
      manifests: snapshot.manifests,
      author_stats: snapshot.author_stats,
      commits: snapshot.commits.slice(0, 15),
      snippets: (snapshot.snippets || []).map((s) => ({
        repo: s.repo,
        file_path: s.file_path,
        commit_sha: s.commit_sha,
        start_line: s.start_line,
        end_line: s.end_line,
        content: s.content.slice(0, 2600),
      })),
    },
  };

  const llmRes = await callFreeLlmWithFallback({
    systemPrompt,
    userPayload,
    geminiApiKey: envSecrets.geminiApiKey || "",
    groqApiKey: envSecrets.groqApiKey || "",
    inlineImage,
  });

  const rawResult = (llmRes.data && Array.isArray(llmRes.data.claims) && llmRes.data.claims.length > 0)
    ? llmRes.data
    : buildDeterministicFallbackReport(piiResult.maskedText, snapshot, targetRole, persona, detScan);

  const { verifiedClaims, warnings } = verifyEvidenceAgainstSnapshot(rawResult.claims, snapshot);
  const jdGapMatrix = Array.isArray(rawResult.jd_gap_matrix) ? rawResult.jd_gap_matrix : [];
  const { summary, verdict_banner } = computeScoresAndBanner(verifiedClaims, jdGapMatrix, detScan, persona, llmRes.modelUsed);
  const radar6Axis = computeRadar6Axis(summary, verifiedClaims, detScan, persona);
  const prescriptions = matchWikidocsPrescriptions(piiResult.maskedText, jdText, verifiedClaims, detScan);
  const unregisteredCompanyNotice = persona.preset_matched === false
    ? `선택하신 기업('${persona.official_name}')은 7대 프리셋 외 기업(또는 테스트 회사명)입니다. 실제 기업 공식 심사·실사가 아니며 입력하신 채용공고(JD) 기반 AI 모의 검증 결과입니다.`
    : "";
  const strategicPositioning = buildStrategicPositioning(careerTrack, summary, detScan, persona, acesProfile);
  const acesCrossSynthesis = computeAcesCrossSynthesis(acesProfile, summary, persona);

  return {
    audit_id: `aud_${crypto.randomBytes(6).toString("hex")}`,
    generated_at: new Date().toISOString(),
    career_track: careerTrack || "",
    strictness_level: persona.strictness.level,
    jd_image_used: Boolean(inlineImage),
    unregistered_company_notice: unregisteredCompanyNotice,
    dynamic_persona: persona,
    verdict_banner,
    summary,
    strategic_positioning: strategicPositioning,
    aces_cross_synthesis: acesCrossSynthesis,
    radar_6axis: radar6Axis,
    claims: verifiedClaims,
    jd_gap_matrix: jdGapMatrix,
    deterministic_findings: detScan,
    github_summary: {
      repos: snapshot.repo_meta,
      manifests: snapshot.manifests,
      author_stats: snapshot.author_stats,
      snippet_count: snapshot.snippets.length,
      snapshot_errors: snapshot.snapshot_errors,
    },
    wikidocs_prescriptions: prescriptions,
    pii_masking_summary: piiResult.counts,
    audit_warnings: [...warnings, ...llmRes.errors],
    zero_retention: true,
    disclaimer:
      "본 리포트의 심사관은 실제 기업의 인사담당자·현직자 또는 공식 제휴 기관이 아니며 AI 시뮬레이션 페르소나입니다. 제출된 서류와 코드는 서버에 저장되지 않고 진단 직후 메모리에서 파기됩니다.",
  };
}

module.exports = {
  STRICTNESS_LEVELS,
  COMPANY_FACT_PRESETS,
  maskPii,
  parseGitHubRepoRef,
  collectGitHubSnapshot,
  buildDynamicPersona,
  runDeterministicCrossScan,
  verifyEvidenceAgainstSnapshot,
  matchWikidocsPrescriptions,
  sanitizeInlineImage,
  computeRadar6Axis,
  buildStrategicPositioning,
  computeAcesCrossSynthesis,
  runCrossAudit,
};
