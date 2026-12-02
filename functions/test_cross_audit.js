"use strict";

const assert = require("assert");
const {
  maskPii,
  parseGitHubRepoRef,
  collectGitHubSnapshot,
  buildDynamicPersona,
  verifyEvidenceAgainstSnapshot,
  sanitizeInlineImage,
  buildStrategicPositioning,
  computeAcesCrossSynthesis,
  runCrossAudit,
} = require("./cross_audit_engine");

async function main() {
  // 1. PII Masking
  const pii = maskPii("홍길동 연락처 010-1234-5678, 이메일 test.user@gmail.com, 주민번호 990101-1234567");
  assert(!pii.maskedText.includes("010-1234-5678"));
  assert(!pii.maskedText.includes("test.user@gmail.com"));
  assert(!pii.maskedText.includes("990101-1234567"));
  assert.strictEqual(pii.counts.total, 3);
  console.log("[PASS] Test 1: maskPii (3/3 redacted)");

  // 2. GitHub Repo Ref & SSRF Protection
  assert.strictEqual(parseGitHubRepoRef("octocat/Hello-World"), "octocat/Hello-World");
  assert.strictEqual(parseGitHubRepoRef("https://github.com/octocat/Hello-World.git"), "octocat/Hello-World");
  assert.strictEqual(parseGitHubRepoRef("https://evil.com/octocat/Hello-World"), null);
  assert.strictEqual(parseGitHubRepoRef("http://127.0.0.1:8080/a/b"), null);
  assert.strictEqual(parseGitHubRepoRef("../../etc/passwd"), null);
  console.log("[PASS] Test 2: parseGitHubRepoRef SSRF protection");

  // 3. Evidence Verifier Hallucination Filter
  const fakeSnapshot = {
    snippets: [
      {
        repo: "dev-kim/payment-core",
        file_path: "src/LockService.ts",
        commit_sha: "abc12345",
        github_url: "https://github.com/dev-kim/payment-core/blob/abc12345/src/LockService.ts#L1-L4",
        start_line: 1,
        end_line: 4,
        content: "const localLock = new Map();\nif (localLock.has(id)) return;\nlocalLock.set(id, true);",
        lines: ["const localLock = new Map();", "if (localLock.has(id)) return;", "localLock.set(id, true);"],
      },
    ],
  };
  const rawClaims = [
    {
      claim_id: "c1",
      verdict: "verified",
      risk_level: "high",
      evidence: [
        { repo: "dev-kim/payment-core", file_path: "src/NonExistent.ts", start_line: 1, end_line: 5, snippet: "fake" },
        { repo: "dev-kim/payment-core", file_path: "src/LockService.ts", start_line: 1, end_line: 3, snippet: "totally hallucinated code line not present" },
      ],
    },
    {
      claim_id: "c2",
      verdict: "contradiction_suspected",
      risk_level: "high",
      evidence: [
        { repo: "dev-kim/payment-core", file_path: "src/LockService.ts", start_line: -5, end_line: 99, highlight_lines: [1, 999], snippet: "const localLock = new Map();" },
      ],
    },
  ];
  const { verifiedClaims, warnings } = verifyEvidenceAgainstSnapshot(rawClaims, fakeSnapshot);
  assert.strictEqual(verifiedClaims[0].evidence.length, 0);
  assert.strictEqual(verifiedClaims[0].verdict, "weak_evidence");
  assert.strictEqual(verifiedClaims[1].evidence.length, 1);
  assert.deepStrictEqual(verifiedClaims[1].evidence[0].highlight_lines, [1]);
  assert(warnings.length >= 3);
  console.log(`[PASS] Test 3: verifyEvidenceAgainstSnapshot (${warnings.length} hallucinations/bounds caught)`);

  // 4. Dynamic Company Persona + 5 Strictness Levels
  const toshiba = buildDynamicPersona("도시바 코리아", "엔터프라이즈 영업", "B2B 어카운트 매니저", "스토리지 영업", 5);
  assert.strictEqual(toshiba.preset_matched, true);
  assert.strictEqual(toshiba.strictness.cutoff, 80);
  const custom = buildDynamicPersona("스타트업 알파", "AI플랫폼", "MLOps 엔지니어", "Docker Kubernetes FastAPI", 1);
  assert.strictEqual(custom.preset_matched, false);
  assert.strictEqual(custom.strictness.cutoff, 60);
  console.log("[PASS] Test 4: Dynamic Company Persona & 5-level strictness");

  // 5. Full Deterministic Audit Run (Toshiba B2C Red Flag)
  const report = await runCrossAudit({
    company: "도시바 코리아",
    department: "스토리지 사업부",
    position: "B2B 영업",
    jd_text: "엔터프라이즈 HDD/SSD 영업 및 기술 지원",
    resume_text: "지원자 010-9999-8888. 평소 도시바 노트북과 레그자 TV를 사랑하여 지원했습니다. Redis 분산 락도 경험했습니다.",
    github_repos: [],
    strictness_level: 5,
  }, {});
  assert.strictEqual(report.verdict_banner.status, "REJECT");
  assert(report.deterministic_findings.company_red_flags.length >= 1);
  assert.strictEqual(report.pii_masking_summary.phone, 1);
  assert.strictEqual(report.zero_retention, true);
  console.log(`[PASS] Test 5: Full deterministic audit (verdict=${report.verdict_banner.status}, score=${report.summary.overall_score})`);

  // 6. Live GitHub REST API Smoke Test (octocat/Hello-World)
  const snap = await collectGitHubSnapshot({
    repos: ["https://github.com/octocat/Hello-World"],
    githubUsername: "octocat",
    maxFilesPerRepo: 4,
  });
  assert(snap.repos.includes("octocat/Hello-World"));
  assert(snap.snippets.length >= 1);
  console.log(`[PASS] Test 6: Live GitHub API collector (${snap.snippets.length} snippets, ${snap.commits.length} commits)`);

  // 7. 6-Axis Radar & Image Sanitization Checks
  assert(report.radar_6axis && typeof report.radar_6axis === "object");
  for (const k of ["jd_fit", "code_consistency", "company_fit", "problem_solving", "evidence_strength", "doc_security"]) {
    const v = report.radar_6axis[k];
    assert(typeof v === "number" && v >= 0 && v <= 100, `Invalid radar score for ${k}: ${v}`);
  }
  assert.strictEqual(sanitizeInlineImage("data:image/svg+xml;base64,AAAA", "image/svg+xml"), null);
  const okImg = sanitizeInlineImage("data:image/png;base64,iVBORw0KGgo=", "image/png");
  assert(okImg && okImg.mimeType === "image/png" && okImg.data === "iVBORw0KGgo=");
  console.log("[PASS] Test 7: 6-Axis Radar & JD image sanitization");

  // 8. Unregistered Company Notice & Track Strategic Positioning
  const customAudit = await runCrossAudit({
    company: "테스트스타트업X",
    department: "AI플랫폼팀",
    position: "백엔드 엔지니어",
    jd_text: "Python FastAPI Docker Redis 경험자 우대",
    resume_text: "Python FastAPI 기반 API 서버를 구축하고 Docker 배포를 진행했습니다.",
    github_repos: [],
    career_track: "junior",
    strictness_level: 3,
  }, {});
  assert.strictEqual(customAudit.dynamic_persona.preset_matched, false);
  assert(customAudit.unregistered_company_notice && customAudit.unregistered_company_notice.includes("7대 프리셋 외 기업"));
  assert(customAudit.strategic_positioning && customAudit.strategic_positioning.track === "junior");
  console.log("[PASS] Test 8: Unregistered company notice & junior strategic positioning");

  // 9. Experienced Strategic Positioning
  const expPos = buildStrategicPositioning(
    "experienced",
    { overall_score: 62, consistency_score: 58, high_risk_count: 1 },
    { stack_matches: [], company_red_flags: [] },
    { official_name: "테스트기업", department: "플랫폼" },
    { weakAxes: ["데이터/인프라"] }
  );
  assert.strictEqual(expPos.track, "experienced");
  assert(expPos.action_bullets.some((b) => b.includes("데이터/인프라")));
  console.log("[PASS] Test 9: Experienced track positioning & weak-axis action");

  // 10. A.C.E.S x RedPen Cross Synthesis (Official vs Self + Gap Insights)
  const highSkillLowEv = computeAcesCrossSynthesis(
    { kind: "official", verifiedExams: 4, scores: [82, 85, 78, 80, 72, 76], topJobName: "GenAI 풀스택 개발자", tier: "TIER_3_ASSOCIATE", tierTitle: "실무 즉시 투입 안정권" },
    { overall_score: 58, consistency_score: 55, verified_count: 0, high_risk_count: 0 },
    { strictness: { cutoff: 70 } }
  );
  assert.strictEqual(highSkillLowEv.verification_badge, "🔒 7대 공인시험 결합");
  assert(highSkillLowEv.gap_insights.some((g) => g.type === "high_skill_low_evidence"));

  const lowSkillOverclaim = computeAcesCrossSynthesis(
    { kind: "self", scores: [40, 45, 38, 42, 48, 44], topJobName: "GenAI 풀스택 개발자" },
    { overall_score: 50, consistency_score: 50, verified_count: 0, high_risk_count: 2 },
    { strictness: { cutoff: 70 } }
  );
  assert.strictEqual(lowSkillOverclaim.verification_badge, "비공인 자가진단 결합");
  assert(lowSkillOverclaim.gap_insights.some((g) => g.type === "low_skill_overclaim"));
  console.log("[PASS] Test 10: A.C.E.S x RedPen Cross Synthesis & Gap Insights");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
