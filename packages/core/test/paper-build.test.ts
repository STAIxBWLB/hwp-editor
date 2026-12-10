import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PAPER_BUILD_MIN_VERSION,
  parsePaperBuildReport,
  parsePaperFrontMatter,
  paperBuildVersionSupported,
  writePaperFrontMatter,
} from "../src/paper-build.js";

const seededManuscript = readFileSync(
  new URL("../../../apps/playground/manuscripts/paper-manuscript-demo.md", import.meta.url),
  "utf8",
);

describe("paper-build-report-v1", () => {
  const report = {
    contract: "paper-build-report-v1",
    variant: "final",
    roles_used: { title: 1, body: 5, heading1: 3 },
    roles_missing: ["abstract_en"],
    omitted_blocks: [],
    page_count: 4,
  };

  it("accepts a paper-build-report-v1 result", () => {
    expect(parsePaperBuildReport(report)).toEqual(report);
  });

  it("accepts and drops an additive v1 field from a later 2.x engine", () => {
    expect(parsePaperBuildReport({ ...report, math_conversions: [] })).toEqual(report);
  });

  it.each([
    { ...report, contract: "paper-build-report-v2" },
    (() => { const value = { ...report } as Record<string, unknown>; delete value.page_count; return value; })(),
    { ...report, roles_missing: ["unknown_role"] },
  ])("refuses invalid report contracts, required fields and roles", value => {
    expect(() => parsePaperBuildReport(value)).toThrow(/Invalid paper build report:/);
  });
});

describe("paper manuscript front matter", () => {
  it("reads every seeded field and starts the body at the first section heading", () => {
    const manuscript = parsePaperFrontMatter(seededManuscript);
    expect(manuscript.frontMatter).toMatchObject({
      title: "가상 데이터셋을 이용한 문서 서식 자동화 연구",
      title_en: "A Study on Document Formatting Automation Using a Synthetic Dataset",
      authors: [
        {
          name: "홍길동", name_en: "Gil-dong Hong", affiliation: "가상대학교 정보학과",
          affiliation_en: "Department of Informatics, Synthetic University", email: "gil-dong@example.org",
          orcid: "0000-0002-1825-0097", corresponding: true,
        },
        {
          name: "김철수", name_en: "Cheol-su Kim", affiliation: "가상연구소",
          affiliation_en: "Synthetic Research Institute", email: "cheol-su@example.org",
          corresponding: false,
        },
      ],
      abstract: "본 연구는 구조화된 원고를 학술지 서식에 자동으로 맞추는 방법을 제안한다. 가상의 데이터셋으로 서식 적용 정확도를 측정하였다.",
      abstract_en: "This study proposes a method for fitting a structured manuscript to a journal template automatically. We measure formatting accuracy on a synthetic dataset.",
      keywords: ["문서 자동화", "서식", "원고"],
      keywords_en: ["document automation", "formatting", "manuscript"],
      acknowledgement: "이 연구는 가상 연구 과제의 지원을 받았다.",
      bio: {
        홍길동: "가상대학교 인공지능학과 부교수이며 문서 자동화 연구를 수행한다.",
        김철수: "가상연구소 연구원이며 학술 출판 도구를 연구한다.",
      },
      header: { volume: "12", number: "3", pages: "45-62", doi: "10.0000/synthetic.2026.003" },
    });
    expect(manuscript.body.startsWith("# 1. 서론\n")).toBe(true);
  });

  it("edits a known field, keeps an unknown key, and preserves the body bytes", () => {
    const source = seededManuscript.replace("title_en:", "journal_note: Keep this metadata\ntitle_en:");
    const parsed = parsePaperFrontMatter(source);
    const changed = writePaperFrontMatter(source, { ...parsed.frontMatter, title: "수정한 제목" });
    const roundTrip = parsePaperFrontMatter(changed);

    expect(roundTrip.frontMatter.title).toBe("수정한 제목");
    expect(roundTrip.frontMatter.journal_note).toBe("Keep this metadata");
    expect(Buffer.from(roundTrip.body, "utf8")).toEqual(Buffer.from(parsed.body, "utf8"));
  });

  it("preserves CRLF body bytes when rewriting the front matter", () => {
    const source = seededManuscript.replace(/\n/g, "\r\n");
    const parsed = parsePaperFrontMatter(source);
    const changed = writePaperFrontMatter(source, { ...parsed.frontMatter, title: "제목 변경" });
    expect(Buffer.from(parsePaperFrontMatter(changed).body, "utf8")).toEqual(Buffer.from(parsed.body, "utf8"));
    expect(PAPER_BUILD_MIN_VERSION).toBe("2.6.0");
  });
});

describe("paper build capability", () => {
  it("requires a stable agent-hwp 2.6.0 release", () => {
    expect(paperBuildVersionSupported("2.5.9")).toBe(false);
    expect(paperBuildVersionSupported("2.6.0-rc.1")).toBe(false);
    expect(paperBuildVersionSupported("2.6.0")).toBe(true);
    expect(paperBuildVersionSupported("2.7.0")).toBe(true);
    expect(paperBuildVersionSupported("v2.6.0")).toBe(false);
  });
});
