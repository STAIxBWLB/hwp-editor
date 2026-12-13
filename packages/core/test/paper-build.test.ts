import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PAPER_BUILD_MIN_VERSION,
  paperFigureMarkdown,
  paperImageReferences,
  paperLabelIdValid,
  paperEquationMarkdown,
  paperHasMath,
  paperLabels,
  paperTableMarkdown,
  parsePaperBuildReport,
  parsePaperFrontMatter,
  paperBuildVersionSupported,
  writePaperBody,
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
    expect(PAPER_BUILD_MIN_VERSION).toBe("2.7.0");
  });
});

describe("paper manuscript body", () => {
  it("replaces the body only, with the manuscript's own line ends", () => {
    const source = "\uFEFF---\r\ntitle: \"A\"  # keep\r\n---\r\nOld\r\n";
    expect(writePaperBody(source, "New\n\nText\n")).toBe("\uFEFF---\r\ntitle: \"A\"  # keep\r\n---\r\nNew\r\n\r\nText\r\n");
    expect(writePaperBody(source, "")).toBe("\uFEFF---\r\ntitle: \"A\"  # keep\r\n---\r\n");
    const bare = "---\ntitle: A\n---";
    expect(writePaperBody(bare, "")).toBe(bare);
    expect(parsePaperFrontMatter(writePaperBody(bare, "Body")).body).toBe("Body");
  });
});

describe("paper image references", () => {
  it.each([
    ["![a](flow.png)", ["flow.png"]],
    ["![](flow.png){#fig:a}", ["flow.png"]],
    ["![가 \\[1\\] \\< \\\\](flow.JPEG)", ["flow.JPEG"]],
    ["![a](one.png)![b](two.png) ![c](one.png)", ["one.png", "two.png"]],
    ["No image here [link](/etc/hosts).", []],
    // The engine reads images from the body only.
    ["---\ntitle: \"![a](/private/secret.png)\"\n---\n![b](flow.png)\n", ["flow.png"]],
  ])("accepts %s", (manuscript, names) => {
    expect(paperImageReferences(manuscript)).toEqual({ names, unsupported: false });
  });

  it.each([
    "![a](dir/flow.png)", "![a](../flow.png)", "![a](/private/secret.png)", "![a](https://example.org/a.png)",
    "![a](a..b.png)", "![a](flow.svg)", "![a](flow.png \"title\")", "![a](<flow.png>)", "![a][ref]\n\n[ref]: /private/secret.png",
    "<img src=\"flow.png\">", "<IMG\nsrc=x>", "<x:img src=\"a\"/>", "![a\nb](flow.png)", "![a [b] c](flow.png)",
    // A code span or inline HTML can move the closing bracket to another path.
    "![a `](flow.png) `](</private/secret.png>)", "![a <i x=\"](flow.png) \"> ](</private/secret.png>)",
    "![a \\\\<i x=\"](flow.png) \"> ](</private/secret.png>)",
  ])("marks %s as unsupported", manuscript => {
    expect(paperImageReferences(manuscript).unsupported).toBe(true);
  });
});

describe("paper captions and labels", () => {
  it("writes a figure whose caption stays literal and whose reference passes the check", () => {
    const line = paperFigureMarkdown("flow.png", { caption: "흐름 [1] <b> \\ *x* ![z](q.png)", captionEn: "Flow", id: "arch" });
    expect(line).toBe("![흐름 \\[1\\] \\<b\\> \\\\ \\*x\\* \\!\\[z\\]\\(q\\.png\\)](flow.png){#fig:arch caption_en=\"Flow\"}");
    expect(paperImageReferences(line)).toEqual({ names: ["flow.png"], unsupported: false });
    expect(paperLabels(line)).toEqual(["fig:arch"]);
  });

  it("writes an empty table with its caption and lists every label once", () => {
    const table = paperTableMarkdown({ caption: "결과", id: "result" });
    expect(table).toBe("|  |  |\n| --- | --- |\n|  |  |\n\nTable: 결과 {#tbl:result}");
    expect(paperLabels(`# A {#sec:intro}\n\n${table}\n\n$$x$$ {#eq:e.1}\n{#tbl:result} {#fig:한글}`)).toEqual(["sec:intro", "tbl:result", "eq:e.1"]);
    const code = "```md\n![a](a.png){#fig:demo}\n```\n~~~~\n~~~\n{#fig:tilde}\n~~~~\nUse `{#fig:span}` or ``{#fig:a`b}``.\n```x``` text `two\nlines {#fig:lines}` end\n\nstray ` here\n\n";
    for (const text of [code, code.replace(/\n/g, "\r\n")]) {
      expect(paperLabels(`${text}![a](a.png){#fig:real}\n# B {#sec:b}\n`)).toEqual(["fig:real", "sec:b"]);
    }
    expect(paperLabels("stray `\n# H {#sec:h} `x`\n\n`\n\n{#fig:z} `")).toEqual(["sec:h", "fig:z"]);
    expect(paperLabels("{#fig:a}\n```\n{#fig:open}")).toEqual(["fig:a"]);
  });

  // `@` stands for a labelled figure. ahwp 2.6.0 built each body: it resolves a reference to the figure only where one is listed here.
  it("lists a figure label exactly where the engine reads it", () => {
    const labels = (text: string) => paperLabels(text.replace("@", "![a](a.png){#fig:x}"));
    for (const text of [
      "> @",
      "- @",
      "- a\n\n  @",
      "para\n\n    ```\n\n@",
      "- a\n\n\n    @",
      "- a\n- b\n\n    @",
      "1. a\n\n    @",
      "- ```\n  x\n\n@",
      "> ```\n> x\n\n@",
      "<div>\n\n@\n\n</div>",
      "para\n    @",
      "a \\`b @ c`",
      "a `b\n\n@ c`",
      "``` a`b\n@\n```",
      "- a\n\n\t@",
    ]) expect(labels(text), text).toEqual(["fig:x"]);
    for (const text of [
      "```\n```~~~\n@\n```",
      "```\n    ```\n@\n```",
      "````\n```\n@\n````",
      "- a\n\n      ```\n      @\n      ```",
      "> ```\n> @\n> ```",
      "para\n\n    @",
      "a `two\n@` b",
      "- a\n\n      @",
      "- a\n\n  para\n\n      @",
      "1. a\n\n        @",
      "- a\n\npara\n\n    @",
      "- ```\n  @\n  ```",
      "<!--\n@\n-->",
      "<div>\n@\n</div>",
      "``a ` @ `` b",
      "~~~ `x`\n@\n~~~",
      "\t@",
    ]) expect(labels(text), text).toEqual([]);
    expect(paperLabels("![a](a.png){#fig:_a_.b} `x`")).toEqual(["fig:_a_.b"]);
    expect(paperLabels("> ".repeat(50_000) + "a")).toEqual([]);
  });

  it("finds math outside code and leaves literal dollars alone", () => {
    for (const body of ["식 $x$ 본문", "값$x$은", "US$5-$10, $x$", "$x\ny$", "$$\nx\n$$", "| $a$ |\n| --- |\n", "# $H$", "![$x$](a.png) 뒤 $y$", "\\![$x$](a.png)", "`$a` $b$", "> ".repeat(50_000) + "$a$"]) {
      expect(paperHasMath(body), body.slice(0, 20)).toBe(true);
    }
    for (const body of ["", "비용은 $5이다.", "US$5-$10", "$5-$10", "US$5, CA$10", "통화(US$, CA$)", "\\$5 and 6\\$", "$ x$", "$x $", "$x\\$", "`$x$`", "```\n$$x$$\n```", "$a\n\nb$", "![그림 $x$](a.png){#fig:a}", "앞 ![$x$](a.png) 뒤", "- ![$x$](a.png)", '![그림](a.png){#fig:a caption_en="Fig $x$"}']) {
      expect(paperHasMath(body), body).toBe(false);
    }
  });

  it("writes a labelled equation on one line and refuses LaTeX that would end it early", () => {
    const line = paperEquationMarkdown(" a\n- b \\$ ", "e.1");
    expect(line).toBe("$$a - b \\$$$ {#eq:e.1}");
    expect(paperHasMath(line)).toBe(true);
    expect(paperLabels(line)).toEqual(["eq:e.1"]);
    for (const latex of ["", " \n", "a$b", "$$x$$", "x\\"]) expect(() => paperEquationMarkdown(latex, "a"), latex).toThrow(/Invalid equation/);
    expect(() => paperEquationMarkdown("x", "한글")).toThrow(/label id/);
  });

  it("refuses input the engine would drop or read differently", () => {
    for (const id of ["a", "a.b:c-1", "_x1"]) expect(paperLabelIdValid(id)).toBe(true);
    for (const id of ["", "그림", "a b", "arch_", "arch.", "a}"]) expect(paperLabelIdValid(id)).toBe(false);
    expect(() => paperFigureMarkdown("../a.png", { caption: "a", id: "a" })).toThrow(/image name/);
    expect(() => paperFigureMarkdown("a.png", { caption: "a`b", id: "a" })).toThrow(/backticks/);
    expect(() => paperFigureMarkdown("a.png", { caption: "a", captionEn: 'a"b', id: "a" })).toThrow(/double quotes/);
    expect(() => paperTableMarkdown({ caption: "a\nb", id: "a" })).toThrow(/line breaks/);
    expect(() => paperTableMarkdown({ caption: "a", id: "한글" })).toThrow(/label id/);
  });
});

describe("paper build capability", () => {
  it("requires a stable agent-hwp 2.7.0 release", () => {
    expect(paperBuildVersionSupported("2.6.9")).toBe(false);
    expect(paperBuildVersionSupported("2.7.0-rc.1")).toBe(false);
    expect(paperBuildVersionSupported("2.7.0")).toBe(true);
    expect(paperBuildVersionSupported("v2.7.0")).toBe(false);
  });
});
