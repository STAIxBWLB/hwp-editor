#!/usr/bin/env node
/**
 * Seed playground fixtures by composing self-contained specs, written by this
 * script, with the real binary. Nothing outside this repository is read.
 * Writes to fixtures/ (canonical) and public/fixtures/ (served statically so
 * the page can fetch them), plus public/fixtures/manifest.json.
 *
 * Usage: pnpm seed   (HWP_EDITOR_BIN selects the binary; otherwise `ahwp` on
 * PATH, and `hwp` only where the 1.x compatibility name is all that is there)
 */

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The command to compose with: what the caller configured, else `ahwp`, else
 * `hwp` when `ahwp` is not on PATH (#121).
 *
 * Only ENOENT moves on to the second name. A binary that is present and fails
 * its own check is reported as it is: falling back would compose the fixtures
 * with a different install than the engine runs them with.
 */
function resolveBin() {
  const configured = process.env.HWP_EDITOR_BIN?.trim();
  if (configured) return configured;
  for (const name of ["ahwp", "hwp"]) {
    try {
      execFileSync(name, ["--version"], { stdio: "ignore" });
      return name;
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw new Error(
          `cannot run ${name} (${error.code ?? error.message}); install agent-hwp, or set HWP_EDITOR_BIN to its executable`,
        );
      }
    }
  }
  throw new Error(
    "neither `ahwp` nor `hwp` is on PATH; install agent-hwp so `ahwp` is on PATH, or set HWP_EDITOR_BIN to its executable",
  );
}

const BIN = resolveBin();

const fixturesDir = join(appDir, "fixtures");
const publicDir = join(appDir, "public", "fixtures");
rmSync(fixturesDir, { recursive: true, force: true });
rmSync(publicDir, { recursive: true, force: true });
mkdirSync(fixturesDir, { recursive: true });
mkdirSync(publicDir, { recursive: true });

const specs = [];

// Self-contained table demo (gives /edit --set-cell something to chew on).
const tableSpec = {
  version: "2.0",
  document: {
    version: "1.0",
    sections: [
      {
        blocks: [
          {
            type: "paragraph",
            runs: [{ type: "text", text: "표 편집 데모 — 셀을 바꿔 보세요." }],
          },
          {
            type: "table",
            columns: [{ width_mm: 50 }, { width_mm: 50 }, { width_mm: 50 }],
            rows: [
              ["항목", "수량", "비고"],
              ["사과", "3", "[[edit me]]"],
              ["배", "5", ""],
            ].map((row) => ({
              cells: row.map((text) => ({
                blocks: [{ type: "paragraph", runs: [{ type: "text", text }] }],
              })),
            })),
          },
        ],
      },
    ],
  },
};
const tableSpecPath = join(fixturesDir, "_table-demo.spec.json");
writeFileSync(tableSpecPath, JSON.stringify(tableSpec));
specs.push({ spec: tableSpecPath, out: "table-demo.hwpx" });

// Exact-selection fixture: varied text lengths and alignments across page breaks.
const layoutSpec = {
  version: "2.0",
  document: {
    version: "1.0",
    styles: {
      body: { font_size_pt: 11, spacing_after_pt: 12 },
      right: { font_size_pt: 11, align: "right", spacing_after_pt: 12 },
      large: { font_size_pt: 19, spacing_after_pt: 16 },
    },
    sections: [{
      page: { width_mm: 150, height_mm: 180, margin_left_mm: 15, margin_right_mm: 15,
        margin_top_mm: 15, margin_bottom_mm: 15 },
      blocks: Array.from({ length: 12 }, (_, index) => [
        ...(index > 0 && index % 4 === 0 ? [{ type: "break", kind: "page" }] : []),
        { type: "paragraph", style: index % 4 === 0 ? "large" : index % 2 ? "right" : "body",
          runs: [{ type: "text", text: `위치 검증 문단 ${index + 1}. ` +
            (index % 3 === 0 ? "서로 다른 길이의 문장을 실제 배치 좌표로 선택합니다. ".repeat(3) : "짧은 본문입니다.") }] },
      ]).flat(),
    }],
  },
};
const layoutSpecPath = join(fixturesDir, "_layout-demo.spec.json");
writeFileSync(layoutSpecPath, JSON.stringify(layoutSpec));
specs.push({ spec: layoutSpecPath, out: "z-layout-demo.hwpx" });

// T3 selection fixture: five paragraphs plus repeated text in distinct formatting runs.
// The first occurrence sits inside one run LONGER than the three characters
// #46 AC2 selects ("동일문 안내"), so the e2e proves a sub-run address rather
// than a whole-run one that happens to match the selection.
const selectionSpec = {
  version: "2.0",
  document: { version: "1.0", sections: [{ blocks: [
    { type: "paragraph", runs: [
      { type: "text", text: "동일문 안내" }, { type: "text", text: " / ", bold: true },
      { type: "text", text: "동일문", italic: true },
    ] },
    ...["둘째 😀문단", "셋째 문단", "넷째 문단", "다섯째 문단"].map(text => ({ type: "paragraph", runs: [{ type: "text", text }] })),
  ] }] },
};
const selectionSpecPath = join(fixturesDir, "_selection-demo.spec.json");
writeFileSync(selectionSpecPath, JSON.stringify(selectionSpec));
specs.push({ spec: selectionSpecPath, out: "z-selection-demo.hwpx" });

// The same sub-run case in HWP5, because the two formats publish different
// bounds: a `.hwp` paragraph stores its break as the paragraph's last
// character, so the first paragraph's only run ends ONE unit past the six
// characters it shows. That is the piece a partial selection lands in, and the
// second paragraph's `동일문` proves the other occurrence stays untouched.
const hwpSelectionSpec = {
  version: "2.0",
  document: { version: "1.0", sections: [{ blocks: [
    { type: "paragraph", runs: [{ type: "text", text: "동일문 안내" }] },
    { type: "paragraph", runs: [{ type: "text", text: "동일문 다른 문단" }] },
  ] }] },
};
const hwpSelectionSpecPath = join(fixturesDir, "_subrun-hwp-demo.spec.json");
writeFileSync(hwpSelectionSpecPath, JSON.stringify(hwpSelectionSpec));
specs.push({ spec: hwpSelectionSpecPath, out: "z-subrun-demo.hwp" });

// T4 autofill fixture: one named slot plus label/value rows. `hwp slots
// --forms` discovers the table label cells as native form inputs.
const templateSpec = {
  version: "2.0",
  document: {
    version: "1.0",
    sections: [{
      blocks: [
        { type: "paragraph", runs: [{ type: "text", text: "공문서 입력 양식" }] },
        { type: "paragraph", runs: [{ type: "text", text: "문서번호: {{document_no}}" }] },
        { type: "paragraph", runs: [{ type: "text", text: "결재 상태: " }, { type: "field", name: "approval", value: "대기" }] },
        {
          type: "table",
          columns: [{ width_mm: 45 }, { width_mm: 100 }],
          rows: [["부서", ""], ["담당자", ""], ["시행일", ""]].map((row) => ({
            cells: row.map((text) => ({ blocks: [{ type: "paragraph", runs: [{ type: "text", text }] }] })),
          })),
        },
      ],
    }],
  },
};
const templateSpecPath = join(fixturesDir, "_template-demo.spec.json");
writeFileSync(templateSpecPath, JSON.stringify(templateSpec));
specs.push({ spec: templateSpecPath, out: "template-demo.hwpx" });

// WP3 styles fixture: two named paragraph styles whose body row every body
// paragraph inherits, one run formatted directly so AC6's "leaves directly
// formatted text as it was" has something to leave alone, and a 2x2 table so
// the preset has a table it can style. A one-column frame block is skipped by
// the engine, and a document with no eligible table is the case the
// `--style-tables` flag aborts on.
const stylesSpec = {
  version: "2.0",
  document: {
    version: "1.0",
    metadata: { title: "스타일 데모" },
    styles: {
      body: { font_family: "함초롬바탕", font_size_pt: 12, line_height_percent: 160, align: "justify" },
      heading: { font_family: "함초롬바탕", font_size_pt: 15, bold: true, align: "left" },
    },
    sections: [{
      blocks: [
        { type: "paragraph", style: "heading", runs: [{ type: "text", text: "스타일 데모" }] },
        { type: "paragraph", style: "body", runs: [{ type: "text", text: "첫 번째 본문 문단입니다." }] },
        { type: "paragraph", style: "body", runs: [
          { type: "text", text: "두 번째 본문 " },
          { type: "text", text: "직접 서식", font_size_pt: 20, bold: true },
        ] },
        {
          type: "table",
          columns: [{ width_mm: 60 }, { width_mm: 60 }],
          rows: [["항목", "값"], ["사과", "3"]].map((row) => ({
            cells: row.map((text) => ({ blocks: [{ type: "paragraph", runs: [{ type: "text", text }] }] })),
          })),
        },
      ],
    }],
  },
};
const stylesSpecPath = join(fixturesDir, "_styles-demo.spec.json");
writeFileSync(stylesSpecPath, JSON.stringify(stylesSpec));
specs.push({ spec: stylesSpecPath, out: "styles-demo.hwpx" });

// The other half of the preset switch: a document with NO table at all. This
// is the document `hwp edit --style-tables` aborts the whole edit on, and the
// reason the preset travels as an op with `--allow-partial` beside it. Its body
// style is deliberately not the official profile's (11pt, 140%) so the style
// update is visible in the answer while `style_tables` reports nothing to
// style; the CI run reads both.
const stylesPlainSpec = {
  version: "2.0",
  document: {
    version: "1.0",
    metadata: { title: "표 없는 스타일 데모" },
    styles: {
      body: { font_family: "함초롬바탕", font_size_pt: 11, line_height_percent: 140, align: "justify" },
      heading: { font_family: "함초롬바탕", font_size_pt: 15, bold: true, align: "left" },
    },
    sections: [{
      blocks: [
        { type: "paragraph", style: "heading", runs: [{ type: "text", text: "표가 없는 문서" }] },
        { type: "paragraph", style: "body", runs: [{ type: "text", text: "첫 번째 본문 문단입니다." }] },
        { type: "paragraph", style: "body", runs: [{ type: "text", text: "두 번째 본문 문단입니다." }] },
      ],
    }],
  },
};
const stylesPlainSpecPath = join(fixturesDir, "_styles-plain-demo.spec.json");
writeFileSync(stylesPlainSpecPath, JSON.stringify(stylesPlainSpec));
specs.push({ spec: stylesPlainSpecPath, out: "styles-plain-demo.hwpx" });

// #190 T2: an original, owner-authored Korean journal-style template (no
// society's template, logo or name). One named paragraph style per paper role
// and one placeholder paragraph per role, so `ahwp styles` lists every role.
const paperFont = "함초롬바탕";
const paperRoles = [
  ["title_ko", { font_size_pt: 18, bold: true, align: "center" }, "국문 제목을 입력하십시오"],
  ["title_en", { font_size_pt: 14, bold: true, align: "center" }, "English Title of the Paper"],
  ["authors", { font_size_pt: 11, align: "center" }, "홍길동¹, 김철수²"],
  ["affiliation", { font_size_pt: 9, align: "center" }, "¹소속 기관, ²소속 기관"],
  ["abstract_ko", { font_size_pt: 9, line_height_percent: 150, align: "justify" }, "국문 초록을 입력하십시오."],
  ["abstract_en", { font_size_pt: 9, line_height_percent: 150, align: "justify" }, "Write the English abstract here."],
  ["keywords", { font_size_pt: 9, align: "left" }, "주제어: 키워드1, 키워드2, 키워드3"],
  ["heading1", { font_size_pt: 12, bold: true, align: "left" }, "1. 서론"],
  ["heading2", { font_size_pt: 11, bold: true, align: "left" }, "1.1 연구 배경"],
  ["body", { font_size_pt: 10, line_height_percent: 160, align: "justify" }, "본문을 입력하십시오."],
  ["figure_caption", { font_size_pt: 9, align: "center" }, "그림 1. 그림 설명"],
  ["table_caption", { font_size_pt: 9, align: "center" }, "표 1. 표 설명"],
  ["equation", { font_size_pt: 10, align: "center" }, "E = mc² (1)"],
  ["references", { font_size_pt: 9, line_height_percent: 140, align: "justify" }, "[1] 저자, \"논문 제목\", 학술지명, 권(호), 쪽, 연도."],
  ["acknowledgement", { font_size_pt: 9, align: "justify" }, "사사 문구를 입력하십시오."],
];
const paperTemplateSpec = {
  version: "2.0",
  document: {
    version: "1.0",
    metadata: { title: "한국가상학술지 논문 서식 (데모)" },
    styles: Object.fromEntries(paperRoles.map(([name, style]) => [name, { font_family: paperFont, ...style }])),
    sections: [{
      blocks: paperRoles.map(([name, , text]) => ({ type: "paragraph", style: name, runs: [{ type: "text", text }] })),
    }],
  },
};
const paperTemplateSpecPath = join(fixturesDir, "_paper-template-demo.spec.json");
writeFileSync(paperTemplateSpecPath, JSON.stringify(paperTemplateSpec));
specs.push({ spec: paperTemplateSpecPath, out: "paper-template-demo.hwpx" });

for (const { spec, out } of specs) {
  const target = join(fixturesDir, out);
  execFileSync(BIN, ["compose", spec, "-o", target], {
    cwd: dirname(spec),
    stdio: "inherit",
  });
  console.log(`seeded ${out}`);
}
rmSync(tableSpecPath, { force: true });
rmSync(layoutSpecPath, { force: true });
rmSync(templateSpecPath, { force: true });
rmSync(selectionSpecPath, { force: true });
rmSync(hwpSelectionSpecPath, { force: true });
rmSync(stylesSpecPath, { force: true });
rmSync(stylesPlainSpecPath, { force: true });
rmSync(paperTemplateSpecPath, { force: true });

// Use the CLI's canonical official template for a stable no-error lint case.
execFileSync(BIN, ["new", "--template", "gongmun-basic", "-o", join(fixturesDir, "official-demo.hwpx")], {
  cwd: fixturesDir,
  stdio: "inherit",
});

// #183: a numbered list directly before a bulleted list, which makes the
// Markdown projection write `<!-- list-break -->` into the bullet paragraph.
const listBreakMd = join(fixturesDir, "_list-break-demo.md");
writeFileSync(listBreakMd, "# t\n\n1. a\n2. b\n\n- c\n\n끝\n");
execFileSync(BIN, ["new", "--from", listBreakMd, "-o", join(fixturesDir, "list-break-demo.hwpx")], {
  cwd: fixturesDir,
  stdio: "inherit",
});
rmSync(listBreakMd, { force: true });

// #190 T2: an original Markdown manuscript using the template's roles. Plain
// Markdown only (no paper-specific syntax exists yet). It is listed under its
// own manifest key so the document picker keeps offering only HWP documents.
const paperManuscript = `# 가상 데이터셋을 이용한 문서 서식 자동화 연구

## A Study on Document Formatting Automation Using a Synthetic Dataset

홍길동¹, 김철수²

¹가상대학교 정보학과, ²가상연구소

**요약**: 본 연구는 구조화된 원고를 학술지 서식에 자동으로 맞추는 방법을 제안한다. 가상의 데이터셋으로 서식 적용 정확도를 측정하였다.

**Abstract**: This study proposes a method for fitting a structured manuscript to a journal template automatically. We measure formatting accuracy on a synthetic dataset.

**주제어**: 문서 자동화, 서식, 원고

# 1. 서론

학술 원고의 서식 작업은 반복적이며 오류가 생기기 쉽다[1].

## 1.1 연구 목적

본 연구의 목적은 원고 구조를 서식 역할에 대응시키는 것이다.

# 2. 방법

![그림 1. 제안 방법의 처리 흐름](figure-1.png)

정확도는 다음과 같이 정의한다.

$$A = \\frac{N_{correct}}{N_{total}}$$

표 1. 실험 결과

| 조건 | 문단 수 | 정확도 |
| --- | ---: | ---: |
| 기준 방법 | 120 | 0.82 |
| 제안 방법 | 120 | 0.95 |

# 3. 결론

제안 방법은 기준 방법보다 높은 정확도를 보였다[2].

# 사사

이 연구는 가상 연구 과제의 지원을 받았다.

# 참고문헌

1. 홍길동, "문서 서식 자동화의 과제", 가상정보학회지, 1(1), 1-10, 2025.
2. Kim, C., "Template-Driven Formatting", Journal of Synthetic Studies, 2(3), 11-20, 2026.
`;
writeFileSync(join(fixturesDir, "paper-manuscript-demo.md"), paperManuscript);

// Approved Hancom-authored grade-D fixture; no private corpus documents are read.
cpSync(join(appDir, "..", "..", "packages", "server", "test", "fixtures", "form-g5.hwpx"), join(fixturesDir, "form-binding-demo.hwpx"));

const fixtures = readdirSync(fixturesDir).filter((f) => /\.hwpx?$/.test(f)).sort();
for (const f of fixtures) cpSync(join(fixturesDir, f), join(publicDir, f));
const manuscripts = readdirSync(fixturesDir).filter((f) => /\.md$/.test(f) && !f.startsWith("_")).sort();
for (const f of manuscripts) cpSync(join(fixturesDir, f), join(publicDir, f));
writeFileSync(join(publicDir, "manifest.json"), JSON.stringify({ fixtures, manuscripts }, null, 2));
console.log(`fixtures: ${fixtures.join(", ")}`);
