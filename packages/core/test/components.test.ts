/**
 * Component library tests. The shipped starter set is the format's first real
 * user, so it is validated here: a typo in one of the seven JSON files has to
 * fail in this package rather than in a host's palette.
 *
 * The compose suite runs the real `ahwp` binary and skips when none is
 * runnable, exactly like `packages/server/test/helpers.ts` — hosted CI
 * provisions no engine (D-04), so a missing binary must read as "skipped", never
 * as a green compose.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it, afterAll, beforeAll } from "vitest";

import {
  COMPONENT_LISTS_MIN_VERSION,
  componentListMap,
  componentListsSupported,
  componentStyleMap,
  documentSpecFromComponents,
  isComponentError,
  loadComponents,
  STARTER_COMPONENTS,
  substituteParams,
  validateComponent,
} from "../src/components.js";
import type {
  Component,
  ComponentFetch,
  ComponentFetchResponse,
  ComponentIndex,
} from "../src/components.js";
import { opsToJson } from "../src/ops.js";
import {
  composeSpecForVersion,
  DOCUMENT_PROFILE_NAMES,
  DOCUMENT_PROFILES,
  OFFICIAL_BODY_PROFILE,
  OFFICIAL_PROFILE,
} from "../src/profiles.js";
import type { Blocks, DocumentSpecV2, List } from "../src/generated/document-spec-v2.js";

/** Which binary the real-binary suite runs against (mirrors the server's helper). */
const BIN = resolveTestBin();

/**
 * The rule `packages/server/test/helpers.ts` uses, restated because a package
 * cannot import another package's test helpers: `HWP_EDITOR_BIN` then `HWP_CLI`,
 * each as given when non-empty, otherwise `ahwp` on PATH and `hwp` only when
 * spawning `ahwp` failed with ENOENT (the 1.x compatibility name, #121). A
 * found-but-broken `ahwp` stays `ahwp`, so this suite fails against it visibly
 * instead of quietly running under the name the engine would not have chosen.
 */
function resolveTestBin(): string {
  const configured = process.env.HWP_EDITOR_BIN?.trim() || process.env.HWP_CLI?.trim();
  // Truthiness, not `!== undefined`: an empty pair yields "", not a binary.
  if (configured) return configured;
  const primary = probe("ahwp");
  if (primary.runs || !primary.absent) return "ahwp";
  return "hwp";
}

/**
 * The probe `HAS_BIN` uses, keeping which way it failed: `absent` is the spawn
 * itself failing with ENOENT, the only way a name means "not installed" rather
 * than "installed and broken".
 */
function probe(bin: string): { runs: boolean; absent: boolean } {
  try {
    execFileSync(bin, ["--version"], { stdio: "ignore" });
    return { runs: true, absent: false };
  } catch (error) {
    return { runs: false, absent: (error as NodeJS.ErrnoException).code === "ENOENT" };
  }
}

function runnable(bin: string): boolean {
  return probe(bin).runs;
}

const HAS_BIN = BIN.includes(sep) ? existsSync(BIN) : runnable(BIN);

if (!HAS_BIN) {
  console.warn(
    `[hwp-editor/core tests] no runnable engine binary at ${BIN} — the compose ` +
      "suite is skipped. Install agent-hwp so `ahwp` is on PATH, or set " +
      "HWP_EDITOR_BIN / HWP_CLI.",
  );
}

/**
 * #203: HWP_EDITOR_REQUIRE_BIN=1 (set only in the e2e real-binary step) fails
 * the compose suite instead of skipping it. A local copy of the server test
 * helper, which core cannot import. Unset, nothing changes.
 */
const REQUIRE_BIN = process.env.HWP_EDITOR_REQUIRE_BIN === "1";

const describeBin = HAS_BIN
  ? describe
  : REQUIRE_BIN
    ? (name: string, _fn: () => void) =>
        describe(name, () => {
          it("requires the engine binary (HWP_EDITOR_REQUIRE_BIN=1)", () => {
            throw new Error(
              `HWP_EDITOR_REQUIRE_BIN=1 but no runnable engine binary at ${BIN}. Install agent-hwp so \`ahwp\` is on PATH, ` +
                "or point HWP_EDITOR_BIN at a released 2.x executable, then rerun.",
            );
          });
        })
    : (name: string, fn: () => void) =>
        describe.skip(`${name} [skipped: no runnable engine binary at ${BIN}]`, fn);

/**
 * The helper above runs once at import, so these cases call it directly with a
 * PATH of their own. They pin the three properties #121 fixed here: an empty
 * selection variable counts as unset, the default is `ahwp`, and the 1.x `hwp`
 * name is reached only when spawning `ahwp` failed with ENOENT.
 */
describe("binary resolution (#121)", () => {
  const saved = {
    PATH: process.env.PATH,
    HWP_EDITOR_BIN: process.env.HWP_EDITOR_BIN,
    HWP_CLI: process.env.HWP_CLI,
  };

  function withEnv<T>(env: Record<string, string>, fn: () => T): T {
    delete process.env.HWP_EDITOR_BIN;
    delete process.env.HWP_CLI;
    for (const [key, value] of Object.entries(env)) process.env[key] = value;
    try {
      return fn();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  /** A stand-in binary named `name` that answers `--version` with `exit`. */
  function fake(dir: string, name: string, exit: number): void {
    const bin = join(dir, name);
    writeFileSync(bin, `#!/bin/sh\nexit ${exit}\n`);
    chmodSync(bin, 0o700);
  }

  it("resolves ahwp on PATH, the case that used to skip this suite", () => {
    const dir = mkdtempSync(join(tmpdir(), "hwp-core-bin-"));
    try {
      fake(dir, "ahwp", 0);
      // PATH carries the fixture alone, so an engine installed on the machine
      // running the suite cannot answer for it.
      expect(withEnv({ PATH: dir }, resolveTestBin)).toBe("ahwp");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to hwp only when ahwp is absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "hwp-core-bin-"));
    try {
      fake(dir, "hwp", 0);
      expect(withEnv({ PATH: dir }, resolveTestBin)).toBe("hwp");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a found-but-broken ahwp as ahwp", () => {
    const dir = mkdtempSync(join(tmpdir(), "hwp-core-bin-"));
    try {
      fake(dir, "ahwp", 3);
      fake(dir, "hwp", 0);
      // Exit 3 is a broken install, not an absent command: retrying it under
      // the compatibility name would hide the failure.
      expect(withEnv({ PATH: dir }, resolveTestBin)).toBe("ahwp");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("treats an empty selection variable as unset", () => {
    const dir = mkdtempSync(join(tmpdir(), "hwp-core-bin-"));
    try {
      fake(dir, "ahwp", 0);
      expect(withEnv({ PATH: dir, HWP_EDITOR_BIN: "", HWP_CLI: "" }, resolveTestBin)).toBe("ahwp");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const PROFILE_NAMES = ["바탕글", "개요 1", "개요 2", "개요 3", "개요 4", "개요 5", "개요 6"];

function textsOf(blocks: Blocks): string[] {
  const texts: string[] = [];
  for (const block of blocks) {
    if (block.type === "paragraph") {
      for (const run of block.runs) {
        if (run.type === "text") texts.push(run.text);
        if (run.type === "field" && run.value !== undefined) texts.push(run.value);
      }
    }
    if (block.type === "field" && block.value !== undefined) texts.push(block.value);
    if (block.type === "table") {
      for (const row of block.rows) {
        for (const cell of row.cells) {
          if (cell.blocks !== undefined) texts.push(...textsOf(cell.blocks));
        }
      }
    }
  }
  return texts;
}

function styleRefsOf(blocks: Blocks): string[] {
  const refs: string[] = [];
  for (const block of blocks) {
    if (block.type === "paragraph") {
      if (block.style !== undefined) refs.push(block.style);
      for (const run of block.runs) {
        if ("style" in run && run.style !== undefined) refs.push(run.style);
      }
    }
    if (block.type === "field" && block.style !== undefined) refs.push(block.style);
    if (block.type === "table") {
      for (const row of block.rows) {
        for (const cell of row.cells) {
          if (cell.blocks !== undefined) refs.push(...styleRefsOf(cell.blocks));
        }
      }
    }
  }
  return refs;
}

function placeholdersIn(value: string): string[] {
  return Array.from(value.matchAll(/\{\{([^{}]*)\}\}/g), (match) => (match[1] ?? "").trim());
}

const starter = (name: string): Component => {
  const found = STARTER_COMPONENTS.find((component) => component.name === name);
  if (found === undefined) throw new Error(`no starter named ${name}`);
  return found;
};

const BASE_COMPONENT: Record<string, unknown> = {
  name: "시험",
  description: "시험용 구성요소",
  params: { 항목: "기본값" },
  blocks: [{ type: "paragraph", runs: [{ type: "text", text: "{{항목}}" }] }],
};

const REFUSAL_SOURCE = "src/components/broken.json";

describe("starter components", () => {
  it("ships the seven starters #54 names, in one stable order", () => {
    expect(STARTER_COMPONENTS.map((component) => component.name)).toEqual([
      "결재란",
      "붙임",
      "두문",
      "개조식",
      "결문",
      "일정표",
      "요약표",
    ]);
  });

  it("survives a validate round trip unchanged", () => {
    for (const component of STARTER_COMPONENTS) {
      expect(validateComponent(component, component.name)).toEqual(component);
    }
  });

  it("declares every placeholder it uses, and uses every param it declares", () => {
    for (const component of STARTER_COMPONENTS) {
      const used = new Set(
        textsOf(component.blocks).flatMap((value) => placeholdersIn(value)),
      );
      expect([...used].sort()).toEqual(Object.keys(component.params).sort());
      for (const value of Object.values(component.params)) expect(typeof value).toBe("string");
    }
  });

  it("names only official profile styles, and defines only what the profile lacks", () => {
    for (const component of STARTER_COMPONENTS) {
      for (const [name, style] of Object.entries(component.styles ?? {})) {
        expect({ name, defined: PROFILE_NAMES.includes(name) }).toEqual({
          name,
          defined: false,
        });
        expect(PROFILE_NAMES).toContain(style.based_on);
      }
      for (const ref of styleRefsOf(component.blocks)) {
        const own = Object.hasOwn(component.styles ?? {}, ref);
        expect({ ref, resolved: own || PROFILE_NAMES.includes(ref) }).toEqual({
          ref,
          resolved: true,
        });
      }
    }
  });

  it("keeps the starters on markers in the text rather than component-local lists", () => {
    // 개조식 writes its □/○/-/· markers into the runs, which both native
    // writers carry and which never touch the target's numbering. A component
    // that wants real numbering carries its own `lists` instead (#176); the
    // starter set stays on the fallback so its output does not change.
    for (const component of STARTER_COMPONENTS) {
      expect(component.lists).toBeUndefined();
      expect(JSON.stringify(component.blocks)).not.toContain('"list":');
    }
  });

  it("opens the 결문 with the 발신명의 line, as the engine's own frame does", () => {
    // hwp-convert `frames.rs` writes 발신명의 first, centred and bold at 22pt,
    // then the 결재/협조/시행·접수/주소/연락처 rows.
    const gyeolmun = starter("결문");
    expect(gyeolmun.blocks[0]).toMatchObject({ type: "paragraph", style: "결문 발신명의" });
    expect(gyeolmun.blocks[1]).toMatchObject({ type: "table" });
    expect(gyeolmun.styles?.["결문 발신명의"]).toEqual({
      based_on: "바탕글",
      align: "center",
      bold: true,
      font_size_pt: 22,
    });
  });

  it("writes the 두문 rows the way the engine's own frame does", () => {
    // hwp-convert `frames.rs` DOC_HEAD is 기관명 / 수신 / 경유, written as
    // "수신  {v}" and "(경유)  {v}"; 문서번호 is not a 두문 row there.
    expect(textsOf(starter("두문").blocks)).toEqual([
      "{{기관명}}",
      "수신  {{수신}}",
      "(경유)  {{경유}}",
    ]);
  });

  it("gives 결재란 one date per approver, not one date shared by the row", () => {
    const approval = starter("결재란");
    expect(Object.keys(approval.params)).toEqual([
      "기안자",
      "검토자",
      "결재자",
      "기안일자",
      "검토일자",
      "결재일자",
    ]);
    expect(textsOf(approval.blocks)).toEqual([
      "기안",
      "검토",
      "결재",
      "{{기안자}}",
      "{{검토자}}",
      "{{결재자}}",
      "{{기안일자}}",
      "{{검토일자}}",
      "{{결재일자}}",
    ]);
  });
});

describe("substituteParams", () => {
  it("fills the defaults and leaves no placeholder behind", () => {
    for (const component of STARTER_COMPONENTS) {
      const filled = substituteParams(component);
      expect(filled.params).toEqual(component.params);
      expect(textsOf(filled.blocks).join("\n")).not.toContain("{{");
    }
  });

  it("applies an override over the default and reports the merged params", () => {
    const filled = substituteParams(starter("개조식"), {
      "표제": "추진 경과",
      "항목2": "세부 내용",
    });
    expect(textsOf(filled.blocks)).toEqual([
      "추진 경과",
      "□ 추진 배경",
      "○ 세부 내용",
      "- 기대 효과",
      "· 향후 계획",
    ]);
    expect(filled.params["표제"]).toBe("추진 경과");
    expect(filled.params["항목1"]).toBe("추진 배경");
  });

  it("leaves the component itself untouched", () => {
    const component = starter("붙임");
    const before = JSON.stringify(component);
    substituteParams(component, { "표제": "붙임 자료" });
    expect(JSON.stringify(component)).toBe(before);
  });

  it("inserts a value literally, never re-scanning it", () => {
    const filled = substituteParams(starter("개조식"), { "항목1": "{{항목2}}" });
    expect(textsOf(filled.blocks)[1]).toBe("□ {{항목2}}");
  });

  it("turns a line break in a value into line_break runs, keeping the run's format", () => {
    const component = validateComponent(
      {
        name: "줄바꿈",
        description: "줄바꿈 시험",
        params: { 값: "가" },
        blocks: [{ type: "paragraph", runs: [{ type: "text", text: "{{값}}", bold: true }] }],
      },
      "줄바꿈.json",
    );
    // A pasted `\r\n` from a palette textarea is one line break, and the
    // engine wants the run it asks for (`use line_break runs`), not a
    // control character inside the text.
    const filled = substituteParams(component, { "값": "첫 줄\r\n둘째 줄" });
    expect(filled.blocks[0]).toEqual({
      type: "paragraph",
      runs: [
        { type: "text", text: "첫 줄", bold: true },
        { type: "line_break" },
        { type: "text", text: "둘째 줄", bold: true },
      ],
    });
  });

  it("refuses a control character in a value, naming the component and the param", () => {
    expect(() => substituteParams(starter("결문"), { "주소": "제주시\u0007한라대학로" })).toThrow(
      "components: 결문: params.주소: holds the control character U+0007; " +
        "a param may hold a tab or a line break (which becomes a line_break run) and no other " +
        "control character; remove it, then retry",
    );
  });

  it("refuses a line break a field value would have to carry", () => {
    const component = validateComponent(
      {
        name: "필드",
        description: "필드 시험",
        params: { "제목": "기본" },
        blocks: [
          { type: "paragraph", runs: [{ type: "field", name: "머리말", value: "{{제목}}" }] },
        ],
      },
      "필드.json",
    );
    expect(() => substituteParams(component, { "제목": "가\n나" })).toThrow(
      "components: 필드: blocks[0].runs[0].value: substitutes {{제목}}, whose value holds a " +
        "line break, and document-spec-v1 allows no control character in a field value; " +
        "keep that param on one line, then retry",
    );
  });

  it("refuses a value for a param the component does not declare", () => {
    expect(() => substituteParams(starter("개조식"), { "없는항목": "값" })).toThrow(
      /components: 개조식: params\.없는항목: is not a param of this component/,
    );
  });

  it("substitutes inside table cells as well as paragraphs", () => {
    const filled = substituteParams(starter("요약표"), { "내용2": "2026. 3. ~ 2026. 6." });
    expect(textsOf(filled.blocks)).toContain("2026. 3. ~ 2026. 6.");
  });

  it("keeps an override named __proto__, which a plain assignment would drop", () => {
    // `filled["__proto__"] = value` sets the prototype instead of a property,
    // so the merged params are built with `Object.fromEntries`, not spread.
    const component = validateComponent(
      {
        name: "프로토",
        description: "프로토타입 시험",
        params: JSON.parse('{"__proto__":"기본"}') as Record<string, string>,
        blocks: [{ type: "paragraph", runs: [{ type: "text", text: "{{__proto__}}" }] }],
      },
      "프로토.json",
    );
    const filled = substituteParams(component, JSON.parse('{"__proto__":"값"}'));
    expect(filled.params["__proto__"]).toBe("값");
    expect(textsOf(filled.blocks)).toEqual(["값"]);
  });

  it("refuses a second pass over an already substituted component", () => {
    const filled = substituteParams(starter("개조식"), { "항목1": "직접 값" });
    expect(() => substituteParams(filled)).toThrow(
      "components: 개조식: is already substituted, and a second pass would re-scan text a value " +
        "was inserted into; fill the unfilled component, or compose this one as it is, then retry",
    );
  });
});

describe("validateComponent refusals", () => {
  const refusalFor = (patch: (value: Record<string, unknown>) => void): string => {
    const value = JSON.parse(JSON.stringify(BASE_COMPONENT)) as Record<string, unknown>;
    patch(value);
    try {
      validateComponent(value, REFUSAL_SOURCE);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    throw new Error("expected a refusal");
  };

  it("refuses an unknown key, naming the field and the file", () => {
    expect(refusalFor((value) => (value["layout"] = {}))).toBe(
      "components: src/components/broken.json: layout: is not a field of this object",
    );
  });

  it("refuses a missing description", () => {
    expect(refusalFor((value) => delete value["description"])).toBe(
      "components: src/components/broken.json: description: must be a non-empty string",
    );
  });

  it("refuses a placeholder no param declares, naming the text field", () => {
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          { type: "paragraph", runs: [{ type: "text", text: "{{모름}}" }] },
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].runs[0].text: " +
        "uses {{모름}}, which is not a declared param; add it to the component's params with a " +
        "default, or take it out of the text, then retry",
    );
  });

  it("refuses an empty placeholder", () => {
    expect(
      refusalFor((value) => {
        value["blocks"] = [{ type: "paragraph", runs: [{ type: "text", text: "{{}}" }] }];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].runs[0].text: " +
        "has an empty {{}} placeholder; name the param it meant, or remove the braces, then retry",
    );
  });

  it("refuses a param name carrying braces", () => {
    expect(refusalFor((value) => (value["params"] = { "{{항목}}": "값" }))).toBe(
      "components: src/components/broken.json: params.{{항목}}: " +
        "must be a param name without braces or surrounding spaces",
    );
  });

  it("refuses a non-string default", () => {
    expect(refusalFor((value) => (value["params"] = { 항목: 1 }))).toBe(
      "components: src/components/broken.json: params.항목: must be a string",
    );
  });

  it("refuses a colour outside #RRGGBB", () => {
    expect(
      refusalFor((value) => {
        value["styles"] = { 강조: { based_on: "바탕글", color: "#12345" } };
      }),
    ).toBe(
      "components: src/components/broken.json: styles.강조.color: must be a #RRGGBB colour",
    );
  });

  it("refuses a line height outside the schema range", () => {
    expect(
      refusalFor((value) => {
        value["styles"] = { 강조: { line_height_percent: 49 } };
      }),
    ).toBe(
      "components: src/components/broken.json: styles.강조.line_height_percent: " +
        "must be an integer between 50 and 1000",
    );
  });

  it("refuses a table with no columns", () => {
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          {
            type: "table",
            columns: [],
            rows: [{ cells: [{ blocks: [{ type: "paragraph", runs: [{ type: "text", text: "값" }] }] }] }],
          },
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].columns: " +
        "must be an array of at least 1 column",
    );
  });

  it("refuses a block type outside the v1 set", () => {
    expect(refusalFor((value) => (value["blocks"] = [{ type: "heading" }]))).toBe(
      "components: src/components/broken.json: blocks[0].type: " +
        "must be one of paragraph, table, image, equation, field, break",
    );
  });

  it("refuses an empty block list", () => {
    expect(refusalFor((value) => (value["blocks"] = []))).toBe(
      "components: src/components/broken.json: blocks: must be an array of at least 1 block",
    );
  });

  it("accepts a 128-character style name and refuses 129", () => {
    const name = "가".repeat(128);
    expect(
      validateComponent(
        {
          ...BASE_COMPONENT,
          styles: { [name]: { based_on: "바탕글" } },
          blocks: [{ type: "paragraph", style: name, runs: [{ type: "text", text: "값" }] }],
        },
        REFUSAL_SOURCE,
      ).styles,
    ).toEqual({ [name]: { based_on: "바탕글" } });
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          {
            type: "paragraph",
            style: "가".repeat(129),
            runs: [{ type: "text", text: "값" }],
          },
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].style: " +
        "must be at most 128 characters, as document-spec-v1 allows",
    );
  });

  it("refuses a font family, field value and image path past their bounds", () => {
    expect(
      refusalFor((value) => {
        value["styles"] = { 강조: { font_family: "가".repeat(257) } };
      }),
    ).toBe(
      "components: src/components/broken.json: styles.강조.font_family: " +
        "must be at most 256 characters, as document-spec-v1 allows",
    );
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          {
            type: "paragraph",
            runs: [{ type: "field", name: "제목", value: "가".repeat(4097) }],
          },
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].runs[0].value: " +
        "must be at most 4096 characters, as document-spec-v1 allows",
    );
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          { type: "image", path: `사진/${"가".repeat(4096)}.png`, width_mm: 10 },
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].path: " +
        "must be at most 4096 characters, as document-spec-v1 allows",
    );
  });

  it("accepts a 2,000,000-character run and refuses one character more", () => {
    const text = "가".repeat(2_000_000);
    expect(
      textsOf(
        validateComponent(
          {
            ...BASE_COMPONENT,
            blocks: [{ type: "paragraph", runs: [{ type: "text", text }] }],
          },
          REFUSAL_SOURCE,
        ).blocks,
      ),
    ).toEqual([text]);
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          { type: "paragraph", runs: [{ type: "text", text: `${text}가` }] },
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].runs[0].text: " +
        "must be at most 2000000 characters, as document-spec-v1 allows",
    );
  });

  it("refuses a table with more rows than the schema allows", () => {
    const cell = {
      cells: [{ blocks: [{ type: "paragraph", runs: [{ type: "text", text: "값" }] }] }],
    };
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          {
            type: "table",
            columns: [{ width_mm: 10 }],
            rows: Array.from({ length: 65_536 }, () => cell),
          },
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].rows: " +
        "must be at most 65535 rows, as document-spec-v1 allows",
    );
  });

  /**
   * List fixtures for the #176 rules, in the shape both native writers carry:
   * HWP 5.0 keeps `{n}.` at levels 0-1 and `{n})` at 2-3 with a start of 1
   * (`document_spec.rs`), and the bullet definition uses the engine's own `-`.
   */
  const ORDERED = {
    kind: "ordered",
    levels: [{ marker: "{n}.", start: 1 }, { marker: "{n}.", start: 1 }],
  };
  const THREE_LEVELS = {
    kind: "ordered",
    levels: [
      { marker: "{n}.", start: 1 },
      { marker: "{n}.", start: 1 },
      { marker: "{n})", start: 1 },
    ],
  };
  const BULLET = { kind: "bullet", levels: [{ marker: "-", start: 1 }] };

  /** A paragraph carrying `list`, so a fixture only spells what it varies. */
  const listed = (...refs: Record<string, unknown>[]): Record<string, unknown>[] =>
    refs.map((ref) => ({
      type: "paragraph",
      list: ref,
      runs: [{ type: "text", text: "항목" }],
    }));

  it("accepts a component's own list definition and the level a paragraph names", () => {
    const component = validateComponent(
      {
        ...BASE_COMPONENT,
        lists: { 개요: THREE_LEVELS, 불릿: BULLET },
        blocks: [
          ...listed({ name: "개요", level: 2 }, { name: "개요" }, { name: "불릿", level: 0 }),
        ],
      },
      REFUSAL_SOURCE,
    );
    expect(component.lists).toEqual({ 개요: THREE_LEVELS, 불릿: BULLET });
    // A reference with no level is level 0, which is the engine's default.
    expect(component.blocks.map((block) => (block as { list?: unknown }).list)).toEqual([
      { name: "개요", level: 2 },
      { name: "개요" },
      { name: "불릿", level: 0 },
    ]);
  });

  it("refuses a list reference the component does not define, naming the field", () => {
    // The target document's lists are never consulted: a component inserted
    // into a document cannot know them, so a name it does not define is its
    // own mistake (#176).
    expect(
      refusalFor((value) => {
        value["lists"] = { 개요: ORDERED };
        value["blocks"] = listed({ name: "개요 2", level: 0 });
      }),
    ).toBe(
      'components: src/components/broken.json: blocks[0].list.name: references list "개요 2", ' +
        "which this component does not define; add it to the component's own lists (the target " +
        "document's lists are never used), or fix the reference, then retry",
    );
  });

  it("refuses a level the list definition does not have, naming the field", () => {
    expect(
      refusalFor((value) => {
        value["lists"] = { 개요: ORDERED };
        value["blocks"] = listed({ name: "개요", level: 2 });
      }),
    ).toBe(
      'components: src/components/broken.json: blocks[0].list.level: names level 2 of list ' +
        '"개요", which defines 2 levels; use a level from 0 to 1, or add that level to the list ' +
        "definition, then retry",
    );
  });

  it("refuses a level past the schema's own bound", () => {
    expect(
      refusalFor((value) => {
        value["lists"] = { 개요: THREE_LEVELS };
        value["blocks"] = listed({ name: "개요", level: 7 });
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].list.level: must be an integer between 0 and 6",
    );
  });

  it("refuses a list reference that names a key the schema does not carry", () => {
    expect(
      refusalFor((value) => {
        value["lists"] = { 개요: ORDERED };
        value["blocks"] = listed({ name: "개요", level: 0, start: 1 });
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].list.start: is not a field of this object",
    );
  });

  it("refuses an ordered marker with no {n}, as the engine does", () => {
    expect(
      refusalFor((value) => {
        value["lists"] = { 개요: { kind: "ordered", levels: [{ marker: "1." }] } };
        value["blocks"] = listed({ name: "개요", level: 0 });
      }),
    ).toBe(
      "components: src/components/broken.json: lists.개요.levels[0].marker: must contain {n}, " +
        "the number an ordered level places (document_spec.rs:769); add it to the marker, then retry",
    );
  });

  it("refuses a bullet marker that is not exactly one character", () => {
    expect(
      refusalFor((value) => {
        value["lists"] = { 불릿: { kind: "bullet", levels: [{ marker: "--" }] } };
        value["blocks"] = listed({ name: "불릿", level: 0 });
      }),
    ).toBe(
      "components: src/components/broken.json: lists.불릿.levels[0].marker: must be exactly one " +
        "character for a bullet level (document_spec.rs:774); bullets do not count, so use the " +
        "single marker character, then retry",
    );
  });

  it("refuses a bullet start other than 1, because bullets do not count", () => {
    expect(
      refusalFor((value) => {
        value["lists"] = { 불릿: { kind: "bullet", levels: [{ marker: "-", start: 2 }] } };
        value["blocks"] = listed({ name: "불릿", level: 0 });
      }),
    ).toBe(
      "components: src/components/broken.json: lists.불릿.levels[0].start: must be 1 for a " +
        "bullet level, because bullets do not count (document_spec.rs:751); take the key out or " +
        "set it to 1, then retry",
    );
  });

  it("refuses a list kind, a start and a level count past their schema bounds", () => {
    expect(
      refusalFor((value) => {
        value["lists"] = { 개요: { kind: "georgian", levels: [{ marker: "{n}." }] } };
      }),
    ).toBe(
      "components: src/components/broken.json: lists.개요.kind: must be one of ordered, bullet",
    );
    expect(
      refusalFor((value) => {
        value["lists"] = { 개요: { kind: "ordered", levels: [{ marker: "{n}.", start: 0 }] } };
      }),
    ).toBe(
      "components: src/components/broken.json: lists.개요.levels[0].start: must be an integer " +
        "between 1 and 4294967295",
    );
    expect(
      refusalFor((value) => {
        value["lists"] = {
          개요: {
            kind: "ordered",
            levels: Array.from({ length: 8 }, () => ({ marker: "{n}.", start: 1 })),
          },
        };
      }),
    ).toBe(
      "components: src/components/broken.json: lists.개요.levels: must be at most 7 levels, " +
        "as document-spec-v1 allows",
    );
  });

  it("accepts a 128-character list name and refuses 129 or a padded one", () => {
    const name = "가".repeat(128);
    expect(
      validateComponent(
        {
          ...BASE_COMPONENT,
          lists: { [name]: ORDERED },
          blocks: listed({ name, level: 0 }),
        },
        REFUSAL_SOURCE,
      ).lists,
    ).toEqual({ [name]: ORDERED });
    expect(
      refusalFor((value) => {
        value["lists"] = { ["가".repeat(129)]: ORDERED };
      }),
    ).toBe(
      "components: src/components/broken.json: lists." +
        `${"가".repeat(129)}: must be at most 128 characters, as document-spec-v1 allows a list name`,
    );
    expect(refusalFor((value) => (value["lists"] = { " 개요": ORDERED }))).toBe(
      "components: src/components/broken.json: lists. 개요: must be a list name without surrounding spaces",
    );
  });

  it("refuses a lists key that is not an object", () => {
    expect(refusalFor((value) => (value["lists"] = []))).toBe(
      "components: src/components/broken.json: lists: must be an object",
    );
  });

  it("refuses a control character in a component's own text", () => {
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          { type: "paragraph", runs: [{ type: "text", text: "가\u0001나" }] },
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].runs[0].text: holds the control " +
        "character U+0001; document-spec-v1 allows a tab and no other control character here; " +
        "split the text into separate runs with a line_break run between them, then retry",
    );
    // A newline is the same refusal: text is one line, a break is a run.
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          { type: "paragraph", runs: [{ type: "text", text: "가\n나" }] },
        ];
      }),
    ).toContain("blocks[0].runs[0].text: holds the control character U+000A");
  });

  it("refuses a placeholder substitution would not fill", () => {
    expect(
      refusalFor((value) => {
        value["blocks"] = [{ type: "image", path: "사진/{{항목}}.png", width_mm: 10 }];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].path: is not substituted, so " +
        "{{항목}} would reach the engine as literal braces; move the placeholder into a text " +
        "run or a field value, then retry",
    );
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          { type: "paragraph", runs: [{ type: "field", name: "{{항목}}" }] },
        ];
      }),
    ).toContain("blocks[0].runs[0].name: is not substituted");
    expect(
      refusalFor((value) => {
        value["blocks"] = [{ type: "equation", script: "{{항목}}" }];
      }),
    ).toContain("blocks[0].script: is not substituted");
  });

  it("accepts 256 styles and refuses 257", () => {
    const styles = (count: number): Record<string, unknown> =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`강조 ${index}`, { based_on: "바탕글" }]),
      );
    expect(
      Object.keys(
        validateComponent({ ...BASE_COMPONENT, styles: styles(256) }, REFUSAL_SOURCE).styles ?? {},
      ),
    ).toHaveLength(256);
    expect(refusalFor((value) => (value["styles"] = styles(257)))).toBe(
      "components: src/components/broken.json: styles: must hold at most 256 styles, " +
        "as document-spec-v1 allows",
    );
  });

  const paragraphOf = (text: string): Record<string, unknown> => ({
    type: "paragraph",
    runs: [{ type: "text", text }],
  });
  const cellOf = (text: string, span: Record<string, number> = {}): Record<string, unknown> => ({
    ...span,
    blocks: [paragraphOf(text)],
  });
  const gridOf = (rows: Record<string, unknown>[][]): Record<string, unknown> => ({
    type: "table",
    width_mm: 90,
    columns: [{ width_mm: 30 }, { width_mm: 30 }, { width_mm: 30 }],
    rows: rows.map((cells) => ({ cells })),
  });

  it("accepts a table whose spans tile the grid", () => {
    const blocks = [
      gridOf([
        [cellOf("가", { col_span: 2 }), cellOf("나")],
        [cellOf("다"), cellOf("라"), cellOf("마")],
      ]),
      gridOf([
        [cellOf("가", { row_span: 2 }), cellOf("나"), cellOf("다")],
        [cellOf("라"), cellOf("마")],
      ]),
    ];
    expect(validateComponent({ ...BASE_COMPONENT, blocks }, REFUSAL_SOURCE).blocks).toHaveLength(2);
  });

  it("refuses an empty row even when the preceding span covers it", () => {
    const table = gridOf([[cellOf("Top", { col_span: 3, row_span: 2 })], []]);
    expect(refusalFor(value => { value.blocks = [table]; })).toContain(
      `${REFUSAL_SOURCE}: blocks[0].rows[1].cells: `,
    );
  });

  it("refuses a table row that leaves a column empty", () => {
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          gridOf([[cellOf("가"), cellOf("나"), cellOf("다")], [cellOf("라")]]),
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].rows[1]: leaves column 2 of the " +
        "3-column grid empty; every row has to cover every column (a col_span may be wider), " +
        "then retry",
    );
  });

  it("refuses a span that leaves the table grid", () => {
    expect(
      refusalFor((value) => {
        value["blocks"] = [gridOf([[cellOf("가", { col_span: 4 })]])];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].rows[0].cells[0]: spans 4 column(s) " +
        "from column 1 and 1 row(s) from row 1, past the table's 3 column(s) and 1 row(s); " +
        "shrink the span so the cells tile the grid, then retry",
    );
  });

  it("refuses a cell that overlaps the row span above it", () => {
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          gridOf([
            [cellOf("가"), cellOf("나", { row_span: 2 }), cellOf("다")],
            [cellOf("라", { col_span: 2 }), cellOf("마")],
          ]),
        ];
      }),
    ).toBe(
      "components: src/components/broken.json: blocks[0].rows[1].cells[0]: overlaps a cell an " +
        "earlier row span already covers (row 2, column 2); give the overlapping cell its own " +
        "slot, then retry",
    );
  });

  it("refuses a table grid past the cell count hwp compose allows", () => {
    // 65535 by 65535 passes both schema axis bounds and would ask the engine
    // for 4.3 billion slots (`document_spec.rs` MAX_TABLE_CELLS), so the
    // refusal has to come from the product, before any grid is allocated.
    const grid = (rows: number, columns: number): Record<string, unknown> => ({
      type: "table",
      columns: Array.from({ length: columns }, () => ({ width_mm: 10 })),
      rows: Array.from({ length: rows }, () => ({
        cells: Array.from({ length: columns }, () => ({ blocks: [] })),
      })),
    });
    expect(refusalFor((value) => (value["blocks"] = [grid(1001, 101)]))).toBe(
      "components: src/components/broken.json: blocks[0]: is a 1001-row by 101-column table, " +
        "101101 cells; ahwp compose allows 100000 cells in one table grid; split the table into " +
        "several, or shrink it, then retry",
    );
    // One row under the cap still validates, so the refusal is the product and
    // not a blanket table size limit.
    expect(
      validateComponent({ ...BASE_COMPONENT, blocks: [grid(990, 101)] }, REFUSAL_SOURCE).blocks,
    ).toHaveLength(1);
  });

  it("keeps a param named like an Object.prototype member", () => {
    const component = validateComponent(
      {
        name: "시험",
        description: "시험용 구성요소",
        params: { constructor: "기본값", toString: "다른 값" },
        blocks: [
          { type: "paragraph", runs: [{ type: "text", text: "{{constructor}}" }] },
          { type: "paragraph", runs: [{ type: "text", text: "{{toString}}" }] },
        ],
      },
      REFUSAL_SOURCE,
    );
    expect(Object.keys(component.params)).toEqual(["constructor", "toString"]);
    expect(textsOf(substituteParams(component).blocks)).toEqual(["기본값", "다른 값"]);
  });
});

/**
 * What the pinned engine refuses on its own, refused here first so the message
 * names the component's file and field instead of a document path.
 *
 * Every rule was read from hwp-cli v1.4.0 at the cited line; none is a guess
 * about a limit. Each rule carries one refusal and one acceptance, because a
 * mirror that also refuses what the engine accepts costs a user a component
 * that would have composed.
 */
describe("engine-refusal mirrors", () => {
  const refusalFor = (patch: (value: Record<string, unknown>) => void): string => {
    const value = JSON.parse(JSON.stringify(BASE_COMPONENT)) as Record<string, unknown>;
    patch(value);
    try {
      validateComponent(value, REFUSAL_SOURCE);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    throw new Error("expected a refusal");
  };

  const paragraph = (style?: string): Record<string, unknown> => ({
    type: "paragraph",
    ...(style === undefined ? {} : { style }),
    runs: [{ type: "text", text: "가" }],
  });

  /** `levels` nested 1x1 tables, each cell holding the next, a paragraph inside. */
  const nestedTables = (levels: number): Record<string, unknown> => {
    let inner: Record<string, unknown> = paragraph();
    for (let level = 0; level < levels; level += 1) {
      inner = {
        type: "table",
        width_mm: 100,
        columns: [{ width_mm: 100 }],
        rows: [{ cells: [{ blocks: [inner] }] }],
      };
    }
    return inner;
  };

  /** The same chain, with the innermost cell carrying no `blocks` key at all. */
  const nestedTablesWithoutCentre = (levels: number): Record<string, unknown> => {
    let inner: Record<string, unknown> = {
      type: "table",
      width_mm: 100,
      columns: [{ width_mm: 100 }],
      rows: [{ cells: [{}] }],
    };
    for (let level = 1; level < levels; level += 1) {
      inner = {
        type: "table",
        width_mm: 100,
        columns: [{ width_mm: 100 }],
        rows: [{ cells: [{ blocks: [inner] }] }],
      };
    }
    return inner;
  };

  const stylesNamed = (prefix: string, count: number): Record<string, unknown> =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`${prefix}${index}`, { based_on: "바탕글" }]),
    );

  it("refuses keep_with_next: true on a style and on a paragraph (document_spec.rs:893)", () => {
    const reason =
      "keep_with_next is not representable by both native writers in v1 (document_spec.rs:893 " +
      "and :1080), so ahwp compose refuses it; take the key out, then retry";
    expect(
      refusalFor((value) => {
        value["styles"] = { 강조: { based_on: "바탕글", keep_with_next: true } };
      }),
    ).toBe(`components: ${REFUSAL_SOURCE}: styles.강조.keep_with_next: ${reason}`);
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          { type: "paragraph", keep_with_next: true, runs: [{ type: "text", text: "가" }] },
        ];
      }),
    ).toBe(`components: ${REFUSAL_SOURCE}: blocks[0].keep_with_next: ${reason}`);
    // `false` is a value both writers can say, so it stays accepted.
    expect(
      validateComponent(
        {
          ...BASE_COMPONENT,
          styles: { 강조: { based_on: "바탕글", keep_with_next: false } },
          blocks: [
            { type: "paragraph", keep_with_next: false, runs: [{ type: "text", text: "가" }] },
          ],
        },
        REFUSAL_SOURCE,
      ).blocks,
    ).toHaveLength(1);
  });

  it("refuses a non-empty image alt at both positions (document_spec.rs:1180)", () => {
    const reason =
      "image alt text is not representable by both native writers in v1 (document_spec.rs:1180 " +
      "and :1394), so ahwp compose refuses a non-empty alt; empty it or take the key out, then " +
      "retry";
    expect(
      refusalFor((value) => {
        value["blocks"] = [{ type: "image", path: "그림.png", width_mm: 10, alt: "도해" }];
      }),
    ).toBe(`components: ${REFUSAL_SOURCE}: blocks[0].alt: ${reason}`);
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          {
            type: "paragraph",
            runs: [{ type: "image", path: "그림.png", width_mm: 10, alt: "도해" }],
          },
        ];
      }),
    ).toBe(`components: ${REFUSAL_SOURCE}: blocks[0].runs[0].alt: ${reason}`);
    // The empty string is what the engine accepts, so the key stays allowed.
    expect(
      validateComponent(
        {
          ...BASE_COMPONENT,
          blocks: [
            { type: "image", path: "그림.png", width_mm: 10, alt: "" },
            {
              type: "paragraph",
              runs: [{ type: "image", path: "그림.png", width_mm: 10, alt: "" }],
            },
          ],
        },
        REFUSAL_SOURCE,
      ).blocks,
    ).toHaveLength(2);
  });

  it("refuses a table 17 cells deep and accepts 16 (document_spec.rs:22, MAX_NESTING)", () => {
    // A section's own blocks are depth 0 and each table cell adds one, so the
    // seventeenth table's cell blocks are the first list the engine refuses.
    const path = `blocks${"[0].rows[0].cells[0].blocks".repeat(17)}`;
    expect(refusalFor((value) => (value["blocks"] = [nestedTables(17)]))).toBe(
      `components: ${REFUSAL_SOURCE}: ${path}: sits 17 table cells deep; ahwp compose allows 16 ` +
        "levels of block nesting (document_spec.rs:22), so lift the inner table into its own " +
        "component, or flatten the nesting, then retry",
    );
    expect(
      validateComponent({ ...BASE_COMPONENT, blocks: [nestedTables(16)] }, REFUSAL_SOURCE).blocks,
    ).toEqual([nestedTables(16)]);
    // A cell's `blocks` is `#[serde(default)]` and the engine descends into it
    // anyway, so the level is refused whether or not the innermost cell has
    // content.
    expect(
      refusalFor((value) => (value["blocks"] = [nestedTablesWithoutCentre(17)])),
    ).toMatch(/sits 17 table cells deep/);
    // ...and accepted at 16 the same way: the absent key is the empty list
    // one level down, which is the deepest level the engine allows.
    expect(
      validateComponent(
        { ...BASE_COMPONENT, blocks: [nestedTablesWithoutCentre(16)] },
        REFUSAL_SOURCE,
      ).blocks,
    ).toEqual([nestedTablesWithoutCentre(16)]);
    // Serde defaults a missing key only, so `null` is a type error to the
    // engine - and the insertion preflight walks a cell's list whenever the key
    // is present, which throws on null. Refused as the array it is not, never
    // defaulted to one.
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          {
            type: "table",
            width_mm: 100,
            columns: [{ width_mm: 100 }],
            rows: [{ cells: [{ blocks: null }] }],
          },
        ];
      }),
    ).toBe(`components: ${REFUSAL_SOURCE}: blocks[0].rows[0].cells[0].blocks: must be an array`);
  });

  it("refuses a based_on cycle between two styles (document_spec.rs:959)", () => {
    const cycle = validateComponent(
      {
        ...BASE_COMPONENT,
        styles: { 강조: { based_on: "본문" }, 본문: { based_on: "강조" } },
      },
      REFUSAL_SOURCE,
    );
    expect(() => documentSpecFromComponents([cycle])).toThrow(
      "components: 시험: styles.강조.based_on: is part of a style inheritance cycle through " +
        "강조; ahwp compose refuses a cycle between styles (document_spec.rs:959), so point one " +
        "based_on in the cycle at a style that does not lead back to it, then retry",
    );
    // One link changed, the same two styles resolve, with the profile row they
    // now reach.
    const acyclic = validateComponent(
      {
        ...BASE_COMPONENT,
        styles: { 강조: { based_on: "본문" }, 본문: { based_on: "바탕글" } },
      },
      REFUSAL_SOURCE,
    );
    expect(Object.keys(documentSpecFromComponents([acyclic]).document.styles ?? {})).toEqual([
      "바탕글",
      "강조",
      "본문",
    ]);
    // A style that only points into a cycle is not where the cycle can be
    // broken, so the walk reports the member it came back to.
    const entry = validateComponent(
      {
        ...BASE_COMPONENT,
        styles: {
          들머리: { based_on: "강조" },
          강조: { based_on: "본문" },
          본문: { based_on: "강조" },
        },
      },
      REFUSAL_SOURCE,
    );
    expect(() => documentSpecFromComponents([entry])).toThrow(
      /components: 시험: styles\.강조\.based_on: is part of a style inheritance cycle through 강조/,
    );
  });

  it("refuses a table width that differs from its column sum (document_spec.rs:1508)", () => {
    const columns = [{ width_mm: 40 }, { width_mm: 50 }];
    const cells = [{ blocks: [paragraph()] }, { blocks: [paragraph()] }];
    expect(
      refusalFor((value) => {
        value["blocks"] = [{ type: "table", width_mm: 100, columns, rows: [{ cells }] }];
      }),
    ).toBe(
      `components: ${REFUSAL_SOURCE}: blocks[0].width_mm: is 100.00 mm, but the columns total ` +
        "90.00 mm; ahwp compose refuses a table whose width and column sum differ by more than " +
        "0.01 mm (document_spec.rs:1508), so set width_mm to the column sum, or change a column " +
        "width, then retry",
    );
    // Up to 0.01 mm the engine accepts the difference, so the mirror does too.
    for (const width of [90, 90.005]) {
      expect(
        validateComponent(
          {
            ...BASE_COMPONENT,
            blocks: [{ type: "table", width_mm: width, columns, rows: [{ cells }] }],
          },
          REFUSAL_SOURCE,
        ).blocks,
      ).toHaveLength(1);
    }
    // The engine computes both sides in f32, so at the 0.01 mm edge the two
    // arithmetics disagree in both directions. Measured against the same
    // expressions (`f32` sum, `(width - sum).abs() > 0.01`):
    // f32(1.01) - 1.0 is just under the bound, f32(10.01) - 10.0 just over it.
    const oneColumn = (width: number, column: number): Record<string, unknown> => ({
      type: "table",
      width_mm: width,
      columns: [{ width_mm: column }],
      rows: [{ cells: [{ blocks: [paragraph()] }] }],
    });
    expect(
      validateComponent(
        { ...BASE_COMPONENT, blocks: [oneColumn(1.01, 1)] },
        REFUSAL_SOURCE,
      ).blocks,
    ).toHaveLength(1);
    expect(
      refusalFor((value) => (value["blocks"] = [oneColumn(10.01, 10)])),
    ).toBe(
      `components: ${REFUSAL_SOURCE}: blocks[0].width_mm: is 10.01 mm, but the columns total ` +
        "10.00 mm; ahwp compose refuses a table whose width and column sum differ by more than " +
        "0.01 mm (document_spec.rs:1508), so set width_mm to the column sum, or change a column " +
        "width, then retry",
    );
    // One column cannot tell the engine's accumulator from a sum rounded once
    // at the end; six can. Per-addend the six 1.01 mm columns total
    // 6.0600004, so 6.07 mm is 0.00999975 away and inside the bound, while the
    // once-rounded 6.0599999 puts the same width 0.0100002 away - and 6.05 mm
    // flips the pair the other way.
    const sixColumns = (width: number): Record<string, unknown> => ({
      type: "table",
      width_mm: width,
      columns: Array.from({ length: 6 }, () => ({ width_mm: 1.01 })),
      rows: [{ cells: Array.from({ length: 6 }, () => ({ blocks: [paragraph()] })) }],
    });
    expect(
      validateComponent(
        { ...BASE_COMPONENT, blocks: [sixColumns(6.07)] },
        REFUSAL_SOURCE,
      ).blocks,
    ).toHaveLength(1);
    expect(refusalFor((value) => (value["blocks"] = [sixColumns(6.05)]))).toBe(
      `components: ${REFUSAL_SOURCE}: blocks[0].width_mm: is 6.05 mm, but the columns total ` +
        "6.06 mm; ahwp compose refuses a table whose width and column sum differ by more than " +
        "0.01 mm (document_spec.rs:1508), so set width_mm to the column sum, or change a column " +
        "width, then retry",
    );
  });

  it("refuses a merged style table past 256 styles (document_spec.rs:668)", () => {
    const pair = [
      validateComponent({ ...BASE_COMPONENT, name: "가", styles: stylesNamed("가", 129) }, "가"),
      validateComponent({ ...BASE_COMPONENT, name: "나", styles: stylesNamed("나", 128) }, "나"),
    ];
    expect(() => documentSpecFromComponents(pair)).toThrow(
      "components: 나: styles.나127: takes the merged style table to 257 styles; ahwp compose " +
        "allows 256 styles in one document (document_spec.rs:668), so share a style between the " +
        "components, or drop one no block references, then retry",
    );
    // The profile rows a block names join the same table, so they cross too.
    const profiled = validateComponent(
      {
        ...BASE_COMPONENT,
        styles: stylesNamed("다", 256),
        blocks: [paragraph("바탕글")],
      },
      REFUSAL_SOURCE,
    );
    expect(() => documentSpecFromComponents([profiled])).toThrow(
      "components: 시험: blocks[0].style: pulls in the profile style 바탕글, taking the merged " +
        "style table to 257 styles; ahwp compose allows 256 styles in one document " +
        "(document_spec.rs:668), so reference fewer profile styles, or drop a style no block " +
        "uses, then retry",
    );
  });

  it("accepts exactly 256 merged styles, the profile row included", () => {
    const component = validateComponent(
      {
        ...BASE_COMPONENT,
        styles: stylesNamed("다", 255),
        blocks: [paragraph("바탕글")],
      },
      REFUSAL_SOURCE,
    );
    const styles = documentSpecFromComponents([component]).document.styles ?? {};
    expect(Object.keys(styles)).toHaveLength(256);
    expect(Object.keys(styles)).toContain("바탕글");
  });

  it("refuses an image path the engine cannot read (asset_snapshot.rs:80)", () => {
    const absoluteReason =
      "must be a relative path: ahwp compose reads an image only from relative normal components " +
      "(asset_snapshot.rs:80), so an absolute path is refused; write the path relative to the " +
      "base directory the engine is given (the spec's for compose, the ops file's for an " +
      "insert), then retry";
    const leavingReason =
      "holds a leading `.` or a `..` segment: ahwp compose reads an image only from relative " +
      "normal components (asset_snapshot.rs:80), so a path that leaves the base directory is " +
      "refused; name a file inside the base directory the engine is given (the spec's or the ops " +
      "file's), then retry";
    expect(
      refusalFor((value) => {
        value["blocks"] = [{ type: "image", path: "/tmp/그림.png", width_mm: 10 }];
      }),
    ).toBe(`components: ${REFUSAL_SOURCE}: blocks[0].path: ${absoluteReason}`);
    expect(
      refusalFor((value) => {
        value["blocks"] = [{ type: "image", path: "../그림.png", width_mm: 10 }];
      }),
    ).toBe(`components: ${REFUSAL_SOURCE}: blocks[0].path: ${leavingReason}`);
    expect(
      refusalFor((value) => {
        value["blocks"] = [{ type: "image", path: "./그림.png", width_mm: 10 }];
      }),
    ).toBe(`components: ${REFUSAL_SOURCE}: blocks[0].path: ${leavingReason}`);
    // The same rule guards the run position, which has a field path of its own.
    expect(
      refusalFor((value) => {
        value["blocks"] = [
          { type: "paragraph", runs: [{ type: "image", path: "/tmp/그림.png", width_mm: 10 }] },
        ];
      }),
    ).toContain(
      `components: ${REFUSAL_SOURCE}: blocks[0].runs[0].path: must be a relative path:`,
    );
    // A file inside the base directory is what the engine reads, at either
    // position - and Rust normalizes an interior `.` away, so `img/./a.png` is
    // a normal path the engine takes.
    expect(
      validateComponent(
        {
          ...BASE_COMPONENT,
          blocks: [
            { type: "image", path: "img/그림.png", width_mm: 10 },
            { type: "paragraph", runs: [{ type: "image", path: "img/./그림.png", width_mm: 10 }] },
          ],
        },
        REFUSAL_SOURCE,
      ).blocks,
    ).toHaveLength(2);
  });
});

describe("documentSpecFromComponents", () => {
  it("checks a filled component again if a caller removes its last row cell", () => {
    const filled = substituteParams(starter("결재란"));
    const table = filled.blocks[0]!;
    if (table.type !== "table") throw new Error("Expected an approval grid");
    table.rows[0].cells.splice(0);
    expect(() => documentSpecFromComponents([filled])).toThrow("blocks[0].rows[0].cells");
  });

  it("wraps the filled blocks in the v2 envelope, in list order", () => {
    const spec = documentSpecFromComponents(STARTER_COMPONENTS, { title: "시험 문서" });
    expect(spec.version).toBe("2.0");
    expect(spec.document.version).toBe("1.0");
    expect(spec.document.metadata).toEqual({ title: "시험 문서" });
    expect(spec.document.sections).toHaveLength(1);
    const blocks = spec.document.sections[0].blocks;
    // Composition owns substitution, so the blocks are the starters' own
    // defaults filled, not the `{{param}}` templates they ship with.
    const filled = STARTER_COMPONENTS.map((component) => substituteParams(component));
    expect(blocks).toEqual(filled.flatMap((component) => component.blocks));
    expect(blocks).toHaveLength(
      STARTER_COMPONENTS.reduce((count, component) => count + component.blocks.length, 0),
    );
    expect(JSON.stringify(blocks)).not.toContain("{{");
  });

  it("carries the profile styles the components name, and nothing else", () => {
    const spec = documentSpecFromComponents([starter("개조식")]);
    expect(Object.keys(spec.document.styles ?? {})).toEqual(["바탕글", "개요 2"]);
    expect(spec.document.styles?.["개요 2"]).toEqual(OFFICIAL_PROFILE["개요 2"]);
  });

  it("adds a component's own style next to the profile one it derives from", () => {
    const spec = documentSpecFromComponents([starter("두문")]);
    const styles = spec.document.styles ?? {};
    expect(Object.keys(styles)).toEqual(["바탕글", "개요 3", "두문 기관명"]);
    expect(styles["두문 기관명"]).toEqual(starter("두문").styles?.["두문 기관명"]);
  });

  /** A component carrying one ordered list, its paragraph naming level 0. */
  const numbered = (name = "첫째", marker = "{n}."): Component =>
    validateComponent(
      {
        ...BASE_COMPONENT,
        name,
        lists: { 항목: { kind: "ordered", levels: [{ marker, start: 1 }] } },
        blocks: [
          { type: "paragraph", list: { name: "항목", level: 0 }, runs: [{ type: "text", text: "가" }] },
        ],
      },
      name,
    );

  it("carries the component's own list definition into the document spec", () => {
    const component = numbered();
    const spec = documentSpecFromComponents([component]);
    expect(spec.document.lists).toEqual({ 항목: { kind: "ordered", levels: [{ marker: "{n}.", start: 1 }] } });
    // A copy, not the component's own object: a host editing the spec it gets
    // back cannot reach the component it composed.
    expect(spec.document.lists?.["항목"]).not.toBe(component.lists?.["항목"]);
  });

  it("returns list definitions that share no state with the component's file", () => {
    const component = numbered();
    const spec = documentSpecFromComponents([component]);
    const level = spec.document.lists?.["항목"]?.levels[0];
    if (level === undefined) throw new Error("항목 is missing from the spec");
    level.marker = "바뀜";
    expect(component.lists?.["항목"]?.levels[0]?.marker).toBe("{n}.");
  });

  it("refuses one list name two components define differently", () => {
    expect(() =>
      documentSpecFromComponents([numbered("첫째", "{n}."), numbered("둘째", "{n})")]),
    ).toThrow(
      "components: 둘째: lists.항목: is defined differently by 첫째 and this component; make the " +
        "two definitions agree, or rename one of them, then retry",
    );
  });

  it("shares one list definition between two components that agree on it", () => {
    // `start: 1` and no `start` describe the same numbering, so the two
    // components share one definition instead of being refused.
    const spelled = validateComponent(
      {
        ...BASE_COMPONENT,
        name: "둘째",
        lists: { 항목: { kind: "ordered", levels: [{ marker: "{n}." }] } },
        blocks: [
          { type: "paragraph", list: { name: "항목", level: 0 }, runs: [{ type: "text", text: "나" }] },
        ],
      },
      "둘째",
    );
    expect(Object.keys(documentSpecFromComponents([numbered(), spelled]).document.lists ?? {})).toEqual([
      "항목",
    ]);
  });

  it("refuses two components whose merged list table passes the engine's cap", () => {
    // One document carries one list table, so the cap is on the merge
    // (`document_spec.rs`: `self.spec.lists.len() > 256`).
    const many = (name: string, count: number): Component => {
      const lists: Record<string, List> = Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `${name} ${index}`,
          { kind: "ordered", levels: [{ marker: "{n}.", start: 1 }] },
        ]),
      );
      return {
        name,
        description: "목록 상한 시험",
        params: {},
        lists,
        blocks: [{ type: "paragraph", runs: [{ type: "text", text: "가" }] }],
      };
    };
    expect(() => documentSpecFromComponents([many("첫째", 200), many("둘째", 57)])).toThrow(
      /components: 둘째: lists\.둘째 56: takes the merged list table to 257 lists; ahwp compose allows 256 lists in one document/,
    );
    expect(Object.keys(documentSpecFromComponents([many("첫째", 200), many("둘째", 56)]).document.lists ?? {})).toHaveLength(256);
  });

  it("refuses a list reference from a component a host assembled without validating it", () => {
    // Validation is where the component's file is still known; this is the
    // backstop for a `Component` built in memory, so the refusals name the
    // component itself.
    expect(() =>
      documentSpecFromComponents([
        {
          name: "시험",
          description: "시험용 구성요소",
          params: {},
          lists: { 항목: { kind: "ordered", levels: [{ marker: "{n}.", start: 1 }] } },
          blocks: [{ type: "paragraph", list: { name: "없음", level: 0 }, runs: [{ type: "text", text: "가" }] }],
        },
      ]),
    ).toThrow(
      'components: 시험: blocks[0].list.name: references list "없음", which this component does ' +
        "not define; add it to the component's own lists (the target document's lists are never " +
        "used), or fix the reference, then retry",
    );
  });

  it("resolves a list level's style, and refuses one nothing defines", () => {
    const styled = validateComponent(
      {
        ...BASE_COMPONENT,
        styles: { 강조: { based_on: "바탕글", bold: true } },
        lists: {
          항목: { kind: "ordered", levels: [{ marker: "{n}.", start: 1, style: "강조" }] },
        },
        blocks: [
          { type: "paragraph", list: { name: "항목", level: 0 }, runs: [{ type: "text", text: "가" }] },
        ],
      },
      "시험",
    );
    expect(documentSpecFromComponents([styled]).document.styles?.["강조"]).toEqual({
      based_on: "바탕글",
      bold: true,
    });
    expect(() =>
      documentSpecFromComponents([
        {
          ...styled,
          lists: {
            항목: { kind: "ordered", levels: [{ marker: "{n}.", start: 1, style: "없음" }] },
          },
        },
      ]),
    ).toThrow(
      /components: 시험: lists\.항목\.levels\[0\]\.style: references style 없음, which no component defines/,
    );
  });

  it("refuses an empty component list", () => {
    expect(() => documentSpecFromComponents([])).toThrow(
      /components: at least one component is needed to compose a document/,
    );
  });

  it("fills each entry once, from its own values, its defaults, or as it stands", () => {
    const spec = documentSpecFromComponents([
      { component: starter("개조식"), values: { "표제": "추진 경과" } },
      substituteParams(starter("붙임"), { "표제": "붙임 자료" }),
    ]);
    const texts = textsOf(spec.document.sections[0].blocks);
    expect(texts[0]).toBe("추진 경과");
    expect(texts).toContain("붙임 자료");
    // A second pass would re-scan text a value was inserted into, so `substituteParams`
    // refuses one and composition has to accept an already filled component.
    expect(texts.join("\n")).not.toContain("{{");
  });

  it("refuses to redefine an official profile style, and accepts the same values", () => {
    // Refused at validation, so the message carries the component's own file
    // rather than its `name`; `componentStyleMap` never sees such a component.
    expect(() => validateComponent(
      { ...BASE_COMPONENT, styles: { "바탕글": { bold: true } } },
      REFUSAL_SOURCE,
    )).toThrow(
      "components: src/components/broken.json: styles.바탕글: redefines the official profile's 바탕글, " +
        "and a component takes profile values from the table rather than replacing them (#54 " +
        "Decision 2026-11-10); define your style under its own name with based_on 바탕글, then retry",
    );
    const restating = validateComponent(
      { ...BASE_COMPONENT, styles: { "바탕글": { ...OFFICIAL_PROFILE["바탕글"] } } },
      REFUSAL_SOURCE,
    );
    expect(documentSpecFromComponents([restating]).document.styles?.["바탕글"]).toEqual(
      OFFICIAL_PROFILE["바탕글"],
    );
  });

  it("returns blocks and styles that share no state with the starters or the profile", () => {
    // A host that edits the spec it gets back must not reach module state (the
    // profile table, the starter set) or another caller's file.
    const spec = documentSpecFromComponents([starter("개조식")]);
    const blocks = spec.document.sections[0]?.blocks as unknown as Record<string, unknown>[];
    blocks[0]!["style"] = "바뀜";
    expect((starter("개조식").blocks[0] as { style?: string }).style).toBe("개요 2");
    const style = spec.document.styles?.["개요 2"];
    if (style === undefined) throw new Error("개요 2 is missing from the spec");
    style.font_size_pt = 99;
    expect(OFFICIAL_PROFILE["개요 2"]?.font_size_pt).toBe(14);
  });

  it("validates a component into copies, not into the caller's objects", () => {
    const raw: Record<string, unknown> = {
      ...BASE_COMPONENT,
      styles: { 강조: { based_on: "바탕글" } },
    };
    const component = validateComponent(raw, "시험");
    (component.blocks[0] as unknown as Record<string, unknown[]>)["runs"] = [];
    expect((raw["blocks"] as Record<string, unknown>[])[0]).toEqual({
      type: "paragraph",
      runs: [{ type: "text", text: "{{항목}}" }],
    });
    const style = component.styles?.["강조"];
    if (style === undefined) throw new Error("강조 is missing");
    style.bold = true;
    expect((raw["styles"] as Record<string, unknown>)["강조"]).toEqual({ based_on: "바탕글" });
  });

  it("refuses one style name defined two different ways", () => {
    const first = validateComponent(
      {
        ...BASE_COMPONENT,
        name: "첫째",
        styles: { 같은: { based_on: "바탕글", bold: true } },
        blocks: [{ type: "paragraph", style: "같은", runs: [{ type: "text", text: "가" }] }],
      },
      "첫째",
    );
    const second = validateComponent(
      {
        ...BASE_COMPONENT,
        name: "둘째",
        styles: { 같은: { based_on: "바탕글", bold: false } },
        blocks: [{ type: "paragraph", style: "같은", runs: [{ type: "text", text: "나" }] }],
      },
      "둘째",
    );
    expect(() => documentSpecFromComponents([first, second])).toThrow(
      "components: 둘째: styles.같은: is defined differently by 첫째 and this component; " +
        "make the two definitions agree, or rename one of them, then retry",
    );
  });

  it("accepts one style name whose properties are spelled in a different order", () => {
    const first = validateComponent(
      {
        ...BASE_COMPONENT,
        name: "첫째",
        styles: { 같은: { based_on: "바탕글", bold: true, italic: true } },
        blocks: [{ type: "paragraph", style: "같은", runs: [{ type: "text", text: "가" }] }],
      },
      "첫째",
    );
    const second = validateComponent(
      {
        ...BASE_COMPONENT,
        name: "둘째",
        styles: { 같은: { italic: true, bold: true, based_on: "바탕글" } },
        blocks: [{ type: "paragraph", style: "같은", runs: [{ type: "text", text: "나" }] }],
      },
      "둘째",
    );
    const spec = documentSpecFromComponents([first, second]);
    expect(spec.document.styles?.["같은"]).toEqual({
      based_on: "바탕글",
      bold: true,
      italic: true,
    });
  });

  it("keeps a style named like an Object.prototype member", () => {
    const component = validateComponent(
      {
        ...BASE_COMPONENT,
        styles: { constructor: { based_on: "바탕글", bold: true } },
        blocks: [
          { type: "paragraph", style: "constructor", runs: [{ type: "text", text: "가" }] },
        ],
      },
      "시험",
    );
    const styles = documentSpecFromComponents([component]).document.styles ?? {};
    expect(Object.keys(styles)).toEqual(["바탕글", "constructor"]);
    expect(styles["constructor"]).toEqual({ based_on: "바탕글", bold: true });
  });

  it("refuses a style reference named like an Object.prototype member", () => {
    const component = validateComponent(
      {
        ...BASE_COMPONENT,
        styles: { 정의됨: { based_on: "바탕글" } },
        blocks: [{ type: "paragraph", style: "toString", runs: [{ type: "text", text: "가" }] }],
      },
      "시험",
    );
    expect(() => documentSpecFromComponents([component])).toThrow(
      /components: 시험: blocks\[0\]\.style: references style toString, which no component defines/,
    );
  });

  it("refuses a style reference neither a component nor the profile supplies", () => {
    const component = validateComponent(
      {
        ...BASE_COMPONENT,
        styles: { 없음: { based_on: "없는 바탕" } },
        blocks: [{ type: "paragraph", style: "없음", runs: [{ type: "text", text: "가" }] }],
      },
      "시험",
    );
    expect(() => documentSpecFromComponents([component])).toThrow(
      /components: 시험: styles\.없음\.based_on: references style 없는 바탕, which no component defines/,
    );
  });

  it("carries the missing style's name beside the block path that named it", () => {
    // The field is the block path, which does not spell the name it failed on,
    // so the name travels as `value` and a localized sentence can print it
    // without parsing the reason.
    const component = validateComponent(
      {
        ...BASE_COMPONENT,
        blocks: [{ type: "paragraph", style: "결재란 셀", runs: [{ type: "text", text: "가" }] }],
      },
      "시험",
    );
    let refusal: unknown;
    try {
      documentSpecFromComponents([component]);
    } catch (error) {
      refusal = error;
    }
    expect(isComponentError(refusal)).toBe(true);
    if (!isComponentError(refusal)) throw refusal;
    expect(refusal.code).toBe("component_style");
    expect(refusal.field).toBe("blocks[0].style");
    expect(refusal.value).toBe("결재란 셀");
  });
});

describe("loadComponents", () => {
  const respond = (body: string, status = 200): ComponentFetchResponse => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  });

  const shipped = (file: string): string =>
    readFileSync(join(import.meta.dirname, "..", "src", "components", file), "utf8");

  it("loads a folder index over an injected transport, resolving entries against it", async () => {
    const requested: string[] = [];
    const transport: ComponentFetch = async (url) => {
      requested.push(url);
      if (url === "https://example.test/lib/index.json") {
        return respond(
          JSON.stringify({
            version: "1.0",
            components: ["dumo.json", { path: "gaejosik.json" }],
          }),
        );
      }
      return respond(shipped(url.slice(url.lastIndexOf("/") + 1)));
    };
    const loaded = await loadComponents("https://example.test/lib/index.json", {
      fetch: transport,
    });
    expect(loaded.map((component) => component.name)).toEqual(["두문", "개조식"]);
    expect(requested).toEqual([
      "https://example.test/lib/index.json",
      "https://example.test/lib/dumo.json",
      "https://example.test/lib/gaejosik.json",
    ]);
  });

  it("loads an index object whose entries are the components themselves", async () => {
    const loaded = await loadComponents({
      version: "1.0",
      components: [starter("붙임"), starter("결재란")],
    });
    expect(loaded.map((component) => component.name)).toEqual(["붙임", "결재란"]);
  });

  it("accepts component objects passed straight in", async () => {
    const loaded = await loadComponents([...STARTER_COMPONENTS]);
    expect(loaded).toEqual([...STARTER_COMPONENTS]);
  });

  it("refuses two entries that carry one name", async () => {
    await expect(
      loadComponents({ version: "1.0", components: [starter("붙임"), starter("붙임")] }),
    ).rejects.toThrow(
      "components: component index: components[1]: loads a second component named 붙임, " +
        "which was already loaded from component index components[0]; " +
        "rename one of the two, then retry",
    );
  });

  it("refuses an inline entry that is not a component, naming the entry and the field", async () => {
    await expect(
      loadComponents({ version: "1.0", components: [{} as unknown as Component] }),
    ).rejects.toThrow(
      /components: component index components\[0\]: name: must be a non-empty string/,
    );
    await expect(
      loadComponents(
        {
          version: "1.0",
          components: [{ path: "dumo.json", name: "두문" } as unknown as { path: string }],
        },
        { baseUrl: "https://example.test/lib/" },
      ),
    ).rejects.toThrow(
      /components: component index: components\[0\]\.name: is not a field of this object/,
    );
  });

  it("refuses an index that is not version 1.0", async () => {
    await expect(
      loadComponents({ version: "2.0", components: [] } as unknown as ComponentIndex),
    ).rejects.toThrow(/components: component index: version: must be "1.0"/);
  });

  it("refuses a relative entry with no baseUrl, naming the entry", async () => {
    await expect(
      loadComponents({ version: "1.0", components: ["dumo.json"] }),
    ).rejects.toThrow(
      /components: component index: components\[0\]: is a relative path, and no baseUrl was given to resolve it/,
    );
  });

  it("resolves a relative entry against a baseUrl", async () => {
    const requested: string[] = [];
    const loaded = await loadComponents(
      { version: "1.0", components: ["dumo.json"] },
      {
        baseUrl: "https://example.test/lib/",
        fetch: async (url) => {
          requested.push(url);
          return respond(shipped("dumo.json"));
        },
      },
    );
    expect(requested).toEqual(["https://example.test/lib/dumo.json"]);
    expect(loaded[0]?.name).toBe("두문");
  });

  it("resolves a relative index URL against the baseUrl, then its entries against it", async () => {
    const requested: string[] = [];
    const loaded = await loadComponents("/lib/index.json", {
      baseUrl: "https://example.test/docs/page.html",
      fetch: async (url) => {
        requested.push(url);
        if (url === "https://example.test/lib/index.json") {
          return respond(JSON.stringify({ version: "1.0", components: ["dumo.json"] }));
        }
        return respond(shipped(url.slice(url.lastIndexOf("/") + 1)));
      },
    });
    expect(requested).toEqual([
      "https://example.test/lib/index.json",
      "https://example.test/lib/dumo.json",
    ]);
    expect(loaded[0]?.name).toBe("두문");
  });

  it("resolves a relative index URL against the document URL in a browser", async () => {
    const requested: string[] = [];
    const browser = globalThis as { location?: { href: string } };
    browser.location = { href: "https://example.test/app/index.html" };
    try {
      const loaded = await loadComponents("/lib/index.json", {
        fetch: async (url) => {
          requested.push(url);
          if (url === "https://example.test/lib/index.json") {
            return respond(JSON.stringify({ version: "1.0", components: ["dumo.json"] }));
          }
          return respond(shipped("dumo.json"));
        },
      });
      expect(loaded[0]?.name).toBe("두문");
    } finally {
      delete browser.location;
    }
    expect(requested).toEqual([
      "https://example.test/lib/index.json",
      "https://example.test/lib/dumo.json",
    ]);
  });

  it("makes a relative baseUrl absolute against the document URL before using it", async () => {
    // `new URL(entry, "/lib/")` throws, so a browser passing the folder as
    // "/lib/" would lose every entry: the base is resolved first.
    const requested: string[] = [];
    const browser = globalThis as { location?: { href: string } };
    browser.location = { href: "https://example.test/app/index.html" };
    try {
      const loaded = await loadComponents(
        { version: "1.0", components: ["dumo.json"] },
        {
          baseUrl: "/lib/",
          fetch: async (url) => {
            requested.push(url);
            return respond(shipped("dumo.json"));
          },
        },
      );
      expect(loaded[0]?.name).toBe("두문");
    } finally {
      delete browser.location;
    }
    expect(requested).toEqual(["https://example.test/lib/dumo.json"]);
  });

  it("refuses a transport that rejects, naming the URL and the failure", async () => {
    await expect(
      loadComponents("https://example.test/lib/index.json", {
        fetch: async () => {
          throw new Error("ECONNREFUSED 127.0.0.1:1");
        },
      }),
    ).rejects.toThrow(
      /components: https:\/\/example\.test\/lib\/index\.json: could not be loaded \(ECONNREFUSED/,
    );
  });

  it("keeps a cancelled load a cancellation, not a failed library", async () => {
    const cancelled = Object.assign(new Error("The operation was aborted."), {
      name: "AbortError",
    });
    const transport: ComponentFetch = async () => {
      throw cancelled;
    };
    await expect(
      loadComponents("https://example.test/lib/index.json", { fetch: transport }),
    ).rejects.toBe(cancelled);
  });

  it("refuses an entry it cannot resolve against the baseUrl, naming the base", async () => {
    await expect(
      loadComponents({ version: "1.0", components: ["dumo.json"] }, { baseUrl: "not a url" }),
    ).rejects.toThrow(
      /components: component index: components\[0\]: cannot be resolved against not a url; pass LoadComponentsOptions\.baseUrl/,
    );
  });

  it("refuses a failed fetch, naming the URL and the status", async () => {
    await expect(
      loadComponents("https://example.test/missing.json", {
        fetch: async () => respond("", 404),
      }),
    ).rejects.toThrow(
      /components: https:\/\/example\.test\/missing\.json: could not be loaded \(HTTP 404\)/,
    );
  });

  it("refuses a body that is not JSON, naming the URL", async () => {
    await expect(
      loadComponents("https://example.test/bad.json", {
        fetch: async () => respond("{"),
      }),
    ).rejects.toThrow(/components: https:\/\/example\.test\/bad\.json: is not valid JSON/);
  });

  it("names the component URL when a fetched component fails validation", async () => {
    const transport: ComponentFetch = async (url) => {
      if (url === "https://example.test/lib/index.json") {
        return respond(JSON.stringify({ version: "1.0", components: ["bad.json"] }));
      }
      return respond(
        JSON.stringify({
          ...BASE_COMPONENT,
          blocks: [{ type: "paragraph", runs: [{ type: "text", text: "{{모름}}" }] }],
        }),
      );
    };
    await expect(
      loadComponents("https://example.test/lib/index.json", { fetch: transport }),
    ).rejects.toThrow(
      /components: https:\/\/example\.test\/lib\/bad\.json: blocks\[0\]\.runs\[0\]\.text: /,
    );
  });
});

describe("package surface", () => {
  it("re-exports the component library and the profile table from the index", async () => {
    const index = await import("../src/index.js");
    expect(index.STARTER_COMPONENTS).toBe(STARTER_COMPONENTS);
    expect(index.OFFICIAL_PROFILE).toBe(OFFICIAL_PROFILE);
    expect(index.OFFICIAL_BODY_PROFILE).toBe(OFFICIAL_BODY_PROFILE);
    expect(index.DOCUMENT_PROFILES).toBe(DOCUMENT_PROFILES);
    expect(index.DOCUMENT_PROFILE_NAMES).toBe(DOCUMENT_PROFILE_NAMES);
    expect(typeof index.validateComponent).toBe("function");
    expect(typeof index.substituteParams).toBe("function");
    expect(typeof index.documentSpecFromComponents).toBe("function");
    expect(typeof index.loadComponents).toBe("function");
  });
});

describe("profile table", () => {
  it("gives 바탕글 no paragraph spacing and the outlines 6pt before and 3pt after", () => {
    // Compose starts a style from its own default paragraph shape, which
    // carries 6pt after, so the official values have to be written out.
    expect(OFFICIAL_PROFILE["바탕글"]).toMatchObject({
      spacing_before_pt: 0,
      spacing_after_pt: 0,
    });
    for (const name of PROFILE_NAMES.slice(1)) {
      expect({
        name,
        spacing: [OFFICIAL_PROFILE[name]?.spacing_before_pt, OFFICIAL_PROFILE[name]?.spacing_after_pt],
      }).toEqual({ name, spacing: [6, 3] });
    }
  });

  it("offers a row per preset, with the official row derived from one body profile", () => {
    expect(DOCUMENT_PROFILE_NAMES).toHaveLength(7);
    expect(Object.keys(DOCUMENT_PROFILES).sort()).toEqual([...DOCUMENT_PROFILE_NAMES].sort());
    expect(DOCUMENT_PROFILES.official).toEqual({
      fontFamily: OFFICIAL_BODY_PROFILE.fontFamily,
      bodySizePt: OFFICIAL_BODY_PROFILE.fontSizePt,
      lineHeightPercent: OFFICIAL_BODY_PROFILE.lineHeightPercent,
      pageNumber: false,
    });
  });

  it("freezes the tables and the starter set a host shares, so an edit throws", () => {
    // Module state every caller shares: an edit has to throw here rather than
    // reach the next document a host composes.
    for (const value of [
      OFFICIAL_PROFILE,
      OFFICIAL_PROFILE["바탕글"],
      OFFICIAL_BODY_PROFILE,
      DOCUMENT_PROFILES,
      DOCUMENT_PROFILES.report,
      DOCUMENT_PROFILE_NAMES,
      STARTER_COMPONENTS,
      STARTER_COMPONENTS[0],
      STARTER_COMPONENTS[0]?.blocks,
      STARTER_COMPONENTS[0]?.styles,
    ]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
    expect(() => {
      (OFFICIAL_PROFILE["바탕글"] as unknown as Record<string, unknown>)["font_size_pt"] = 99;
    }).toThrow(TypeError);
    expect(() => {
      (STARTER_COMPONENTS[0] as unknown as Record<string, unknown>)["name"] = "다른 이름";
    }).toThrow(TypeError);
    expect(OFFICIAL_PROFILE["바탕글"]?.font_size_pt).toBe(12);
    expect(STARTER_COMPONENTS[0]?.name).toBe("결재란");
  });
});

describeBin("compose with the real hwp", () => {
  const dir = mkdtempSync(join(tmpdir(), "hwp-components-"));
  const out = (name: string) => join(dir, name);

  let version: string;
  beforeAll(() => {
    version = execFileSync(BIN, ["--version"], { encoding: "utf8", timeout: 10_000 })
      .trim().replace(/^(?:ahwp|hwp) /, "");
  });
  const compose = (spec: DocumentSpecV2, name: string): Record<string, unknown> => {
    const specPath = out(`${name}.spec.json`);
    const docPath = out(`${name}.hwpx`);
    writeFileSync(specPath, JSON.stringify(composeSpecForVersion(spec, version)), "utf8");
    const stdout = execFileSync(BIN, ["compose", specPath, "-o", docPath, "--report"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    // The binary prints a one-line human summary before the JSON report.
    return JSON.parse(stdout.slice(stdout.indexOf("{"))) as Record<string, unknown>;
  };

  const markdown = (name: string): string =>
    execFileSync(BIN, ["cat", out(`${name}.hwpx`), "--format", "markdown"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });

  it("reproduces the official profile from OFFICIAL_PROFILE", () => {
    const preset = out("preset.hwpx");
    execFileSync(BIN, ["new", "-o", preset, "--preset", "official"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    // `hwp styles` resolves each named style to the attributes the document
    // holds; english_name and face_ids are per-file bookkeeping (a composed
    // file names and registers its own faces), so the comparison keeps the
    // attributes the profile is actually made of.
    const profileOf = (file: string): Record<string, Record<string, unknown>> => {
      const stdout = execFileSync(BIN, ["styles", file, "--format", "json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const parsed = JSON.parse(stdout) as {
        styles: {
          name: string;
          attrs: {
            char: { bold: boolean; color: string; faces: string[]; italic: boolean; size_pt: number };
            para: { alignment: string; line_spacing: number; indent: number };
          };
        }[];
      };
      return Object.fromEntries(
        parsed.styles.map((style) => [
          style.name,
          {
            face: style.attrs.char.faces[0],
            size_pt: style.attrs.char.size_pt,
            bold: style.attrs.char.bold,
            italic: style.attrs.char.italic,
            color: style.attrs.char.color,
            align: style.attrs.para.alignment,
            line_spacing: style.attrs.para.line_spacing,
            indent: style.attrs.para.indent,
          },
        ]),
      );
    };
    // Paragraph spacing is the one profile attribute `hwp styles` does not
    // publish, so it is read where both documents keep it: the `paraPr`
    // margins in the package's own header, reached through `hwp dump`. Both
    // files go through the same writer, so the units compare directly.
    const spacingOf = (file: string): Record<string, Record<string, number>> => {
      const xml = execFileSync(BIN, ["dump", file, "--stream", "Contents/header.xml"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const shapes = new Map<string, Record<string, number>>();
      for (const match of xml.matchAll(/<hh:paraPr id="(\d+)"[\s\S]*?<\/hh:paraPr>/g)) {
        shapes.set(
          match[1] as string,
          Object.fromEntries(
            Array.from(match[0].matchAll(/<hc:(\w+) value="(-?\d+)"/g), (margin) => [
              margin[1] as string,
              Number(margin[2]),
            ]),
          ),
        );
      }
      const byStyle: Record<string, Record<string, number>> = {};
      for (const match of xml.matchAll(
        /<hh:style id="\d+"[^>]*name="([^"]+)"[^>]*paraPrIDRef="(\d+)"/g,
      )) {
        const shape = shapes.get(match[2] as string);
        if (shape !== undefined) byStyle[match[1] as string] = shape;
      }
      return byStyle;
    };
    compose(
      documentSpecFromComponents([
        validateComponent(
          {
            name: "프로필",
            description: "프로필 대조용",
            params: {},
            styles: OFFICIAL_PROFILE,
            blocks: PROFILE_NAMES.map((name) => ({
              type: "paragraph",
              style: name,
              runs: [{ type: "text", text: name }],
            })),
          },
          "profile",
        ),
      ]),
      "profile",
    );
    expect(profileOf(out("profile.hwpx"))).toEqual(profileOf(preset));
    expect(spacingOf(out("profile.hwpx"))).toEqual(spacingOf(preset));
  });

  it("matches the body row of every preset the engine publishes", () => {
    // `gaejosik` is this repo's own preset: the engine has no such profile, so
    // there is nothing to compare it with.
    for (const name of DOCUMENT_PROFILE_NAMES) {
      if (name === "gaejosik") continue;
      const row = out(`row-${name}.hwpx`);
      execFileSync(BIN, ["new", "-o", row, "--preset", name], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const stdout = execFileSync(BIN, ["styles", row, "--format", "json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const parsed = JSON.parse(stdout) as {
        styles: {
          name: string;
          attrs: {
            char: { faces: string[]; size_pt: number };
            para: { line_spacing: number };
          };
        }[];
      };
      const body = parsed.styles.find((style) => style.name === "바탕글");
      if (body === undefined) throw new Error(`${name} has no 바탕글 style`);
      const section = execFileSync(BIN, ["dump", row, "--stream", "Contents/section0.xml"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      expect({ name, row: DOCUMENT_PROFILES[name] }).toEqual({
        name,
        row: {
          fontFamily: body.attrs.char.faces[0],
          bodySizePt: body.attrs.char.size_pt,
          lineHeightPercent: body.attrs.para.line_spacing,
          pageNumber: section.includes("<hp:pageNum "),
        },
      });
    }
  });

  it("composes each starter on its own, with no warning", () => {
    STARTER_COMPONENTS.forEach((component, index) => {
      const report = compose(
        documentSpecFromComponents([component], { title: component.name }),
        `starter-${index}`,
      );
      expect({ name: component.name, warnings: report["warnings"] }).toEqual({
        name: component.name,
        warnings: [],
      });
      expect(readFileSync(out(`starter-${index}.hwpx`)).subarray(0, 2).toString("latin1")).toBe(
        "PK",
      );
    });
  });

  const runAttrs = (name: string): { face: string | undefined; size: number | undefined }[] => {
    const stdout = execFileSync(
      BIN,
      ["cat", out(`${name}.hwpx`), "--with-segments", "--segments", "v2", "--format", "json"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const parsed = JSON.parse(stdout) as {
      segments: { kind: string; style: { char: { faces: string[]; size_pt: number } } }[];
    };
    return parsed.segments
      .filter((segment) => segment.kind === "run")
      .map((segment) => ({
        face: segment.style.char.faces[0],
        size: segment.style.char.size_pt,
      }));
  };

  it("resolves every starter's text to the official body font, not the app default", () => {
    STARTER_COMPONENTS.forEach((component, index) => {
      compose(
        documentSpecFromComponents([component], { title: component.name }),
        `font-${index}`,
      );
      const runs = runAttrs(`font-${index}`);
      expect({ name: component.name, runs: runs.length > 0 }).toEqual({
        name: component.name,
        runs: true,
      });
      for (const run of runs) {
        // 함초롬바탕 10pt is what a paragraph with no style resolves to; the
        // profile's 맑은 고딕 is the only face a starter may land on.
        expect({ name: component.name, face: run.face }).toEqual({
          name: component.name,
          face: "맑은 고딕",
        });
        // 22pt is the engine's own 발신명의 size (hwp-convert frames.rs).
        expect([12, 13, 14, 15, 22]).toContain(run.size);
      }
    });
  });

  it("composes the 결문's 발신명의 line first, at 22pt", () => {
    const index = STARTER_COMPONENTS.findIndex((component) => component.name === "결문");
    compose(documentSpecFromComponents([STARTER_COMPONENTS[index]!]), "font-gyeolmun");
    expect(runAttrs("font-gyeolmun")[0]).toEqual({ face: "맑은 고딕", size: 22 });
  });

  it("gives the 붙임 body the profile's 12pt on every line that carries text", () => {
    const index = STARTER_COMPONENTS.findIndex((component) => component.name === "붙임");
    compose(documentSpecFromComponents([STARTER_COMPONENTS[index]!]), "font-attachment");
    // 붙임's third 항목 defaults to "", so substitution leaves an empty run and
    // the engine reports no run segment for that line: three lines of text.
    expect(runAttrs("font-attachment")).toEqual([
      { face: "맑은 고딕", size: 12 },
      { face: "맑은 고딕", size: 12 },
      { face: "맑은 고딕", size: 12 },
    ]);
  });

  it("composes all seven in list order, with the params visible in the output", () => {
    const gaejosik = STARTER_COMPONENTS.findIndex((component) => component.name === "개조식");
    const report = compose(
      documentSpecFromComponents(
        STARTER_COMPONENTS.map((component, index) =>
          index === gaejosik ? { component, values: { "표제": "추진 경과" } } : component,
        ),
        { title: "구성요소 조립" },
      ),
      "assembly",
    );
    expect(report["warnings"]).toEqual([]);
    expect(report["tables"]).toBe(4);
    const body = markdown("assembly");
    expect(body).toContain("추진 경과");
    expect(body).toContain("□ 추진 배경");
    expect(body).toContain("○ 추진 내용");
    expect(body).toContain("· 향후 계획");
  });

  it("inserts an ordered and a bullet list that start their own numbering (#176)", () => {
    // A target that already numbers 1..3 with a list of its own: the inserted
    // component's list has to start at 1, and the target's own list has to
    // keep counting where it was rather than shift by what went in above it.
    // Both native writers are checked, because HWP 5.0 keeps only its own
    // numbering record and that is the case agent-hwp#472 fixed.
    const target = {
      version: "2.0",
      document: {
        version: "1.0",
        metadata: { title: "번호가 있는 대상" },
        lists: { 대상목록: { kind: "ordered", levels: [{ marker: "{n}.", start: 1 }] } },
        sections: [
          {
            blocks: [1, 2, 3].map((number) => ({
              type: "paragraph",
              list: { name: "대상목록", level: 0 },
              runs: [{ type: "text", text: `대상 ${number}` }],
            })),
          },
        ],
      },
    };
    const component = validateComponent(
      {
        name: "목록 구성요소",
        description: "자체 목록을 가진 구성요소",
        params: {},
        lists: {
          "구성 목록": { kind: "ordered", levels: [{ marker: "{n}.", start: 1 }] },
          "구성 불릿": { kind: "bullet", levels: [{ marker: "-", start: 1 }] },
        },
        blocks: [
          {
            type: "paragraph",
            list: { name: "구성 목록", level: 0 },
            runs: [{ type: "text", text: "삽입 하나" }],
          },
          {
            type: "paragraph",
            list: { name: "구성 목록", level: 0 },
            runs: [{ type: "text", text: "삽입 둘" }],
          },
          {
            type: "paragraph",
            list: { name: "구성 불릿", level: 0 },
            runs: [{ type: "text", text: "불릿 하나" }],
          },
          {
            type: "paragraph",
            list: { name: "구성 불릿", level: 0 },
            runs: [{ type: "text", text: "불릿 둘" }],
          },
        ],
      },
      "list-component.json",
    );
    // The op goes through the package's own serializer, so this covers the
    // `lists` half of edit-ops-v1 as well as the engine's writing of it.
    const opsPath = out("list-ops.json");
    writeFileSync(
      opsPath,
      opsToJson([
        {
          kind: "insert-blocks",
          address: { at: { section: 0, paragraph: 0 } },
          position: "after",
          blocks: component.blocks,
          lists: componentListMap([component]),
        },
      ]),
      "utf8",
    );
    const specPath = out("numbered-target.spec.json");
    writeFileSync(specPath, JSON.stringify(target), "utf8");
    // What the engine's own markdown projection prints, which is where
    // numbering appears: 1./2. for the inserted list, `-` for the bullets,
    // and the target's own list restarting at 1 after a list break.
    const expected = [
      "1. 삽입 하나",
      "2. 삽입 둘",
      "",
      "<!-- list-break -->",
      "",
      "- 불릿 하나",
      "- 불릿 둘",
      "",
      "<!-- list-break -->",
      "",
      "1. 대상 1",
      "2. 대상 2",
      "3. 대상 3",
      "",
    ].join("\n");
    for (const extension of ["hwpx", "hwp"] as const) {
      const targetPath = out(`numbered-target.${extension}`);
      execFileSync(BIN, ["compose", specPath, "-o", targetPath], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const insertedPath = out(`numbered-inserted.${extension}`);
      execFileSync(BIN, ["edit", targetPath, "-o", insertedPath, "--ops", opsPath], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const read = JSON.parse(
        execFileSync(
          BIN,
          ["cat", insertedPath, "--with-segments", "--segments", "v2", "--format", "json"],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        ),
      ) as { markdown: string; segments: { kind: string }[] };
      expect({ extension, markdown: read.markdown }).toEqual({ extension, markdown: expected });
      // The four inserted paragraphs and the target's three, each its own
      // paragraph: the insertion did not merge into a neighbouring list item.
      expect(read.segments.filter((segment) => segment.kind === "para")).toHaveLength(7);
    }
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
});

/**
 * The insertion side of the same resolver: `insert_blocks` takes a `styles`
 * map and refuses a block whose style neither it nor the target defines, so a
 * palette has to send every profile style its component references.
 */
describe("componentStyleMap", () => {
  it("adds the profile styles a component references, through its based_on chain", () => {
    const styles = componentStyleMap([substituteParams(starter("결재란"))]);
    // Its own style, the profile style that style is based on, and nothing else:
    // the map is what a bare target needs, not the whole profile table.
    expect(Object.keys(styles).sort()).toEqual(["바탕글", "결재란 셀"].sort());
    expect(styles["결재란 셀"]?.["based_on"]).toBe("바탕글");
  });

  it("takes profile values from the table rather than a component's copy", () => {
    const styles = componentStyleMap([substituteParams(starter("붙임"))]);
    expect(styles["바탕글"]).toEqual(OFFICIAL_PROFILE["바탕글"]);
    // A copy, not the module's row: editing what a host gets back cannot reach
    // the profile table.
    const official = { ...OFFICIAL_PROFILE["바탕글"] };
    const row = styles["바탕글"] as Record<string, unknown>;
    row["font_size_pt"] = 999;
    expect(row["font_size_pt"]).toBe(999);
    expect(OFFICIAL_PROFILE["바탕글"]).toEqual(official);
  });

  it("refuses a profile redefinition where the component's own file is the source", () => {
    // The refusal names what the user can open — the file or URL the component
    // came from — rather than the component's `name`, which is one field inside
    // that file (AC3). Validation is where the source is still known.
    let refusal: unknown;
    try {
      validateComponent({
        name: "시험",
        description: "시험용 구성요소",
        params: {},
        styles: { "바탕글": { font_size_pt: 30 } },
        blocks: [{ type: "paragraph", style: "바탕글", runs: [{ type: "text", text: "본문" }] }],
      }, REFUSAL_SOURCE);
    } catch (error) {
      refusal = error;
    }
    expect(isComponentError(refusal)).toBe(true);
    if (!isComponentError(refusal)) throw refusal;
    expect(refusal.code).toBe("component_style");
    expect(refusal.source).toBe(REFUSAL_SOURCE);
    expect(refusal.field).toBe("styles.바탕글");
    expect(refusal.reason).toContain("redefines the official profile's 바탕글");
  });

  it("refuses a profile redefinition from a component a host assembled in memory", () => {
    // `componentStyleMap` takes a `Component` a host built itself, which never
    // passed through `validatedStyle`; the merge applies the same rule, so one
    // component's copy of a shared profile row cannot reach the engine.
    let refusal: unknown;
    try {
      componentStyleMap([{
        name: "시험",
        description: "시험용 구성요소",
        params: {},
        styles: { "바탕글": { font_size_pt: 30 } },
        blocks: [{ type: "paragraph", style: "바탕글", runs: [{ type: "text", text: "본문" }] }],
      }]);
    } catch (error) {
      refusal = error;
    }
    expect(isComponentError(refusal)).toBe(true);
    if (!isComponentError(refusal)) throw refusal;
    expect(refusal.code).toBe("component_style");
    expect(refusal.source).toBe("시험");
    expect(refusal.field).toBe("styles.바탕글");
    expect(refusal.reason).toContain("redefines the official profile's 바탕글");
  });

  it("codes a param refusal apart from a shape refusal, so a host can localize it", () => {
    try {
      substituteParams(starter("결재란"), { "없는 값": "x" });
    } catch (error) {
      expect(isComponentError(error)).toBe(true);
      if (!isComponentError(error)) throw error;
      expect(error.code).toBe("component_param");
      expect(error.field).toBe("params.없는 값");
      // The one-line form every existing caller logs is unchanged.
      expect(error.message).toBe(
        "components: 결재란: params.없는 값: is not a param of this component; use one of its " +
          "declared params, or add the param to the component, then retry",
      );
    }
  });
});

/**
 * The list half of the insertion resolver (#176): `insert_blocks` takes a
 * `lists` map beside its `styles`, and the engine compiles each definition
 * into its own numbering record, so the map is what makes an inserted list
 * start its own numbering instead of continuing the target's.
 */
describe("componentListMap", () => {
  const listed = (name: string, marker = "{n}."): Component => ({
    name,
    description: "목록 정의",
    params: {},
    lists: { 항목: { kind: "ordered", levels: [{ marker, start: 1 }] } },
    blocks: [
      { type: "paragraph", list: { name: "항목", level: 0 }, runs: [{ type: "text", text: "가" }] },
    ],
  });

  it("returns the component's own lists, as a copy", () => {
    const component = substituteParams(listed("시험"));
    const lists = componentListMap([component]);
    expect(lists).toEqual({ 항목: { kind: "ordered", levels: [{ marker: "{n}.", start: 1 }] } });
    expect(lists["항목"]).not.toBe(component.lists?.["항목"]);
  });

  it("returns an empty map for a component that defines no list", () => {
    expect(componentListMap([starter("개조식")])).toEqual({});
    expect(componentListMap([])).toEqual({});
  });

  it("refuses two components that define one list name differently", () => {
    // A host assembled both in memory, so the refusal names the components
    // rather than a file: the merged table would number one of them wrong.
    let refusal: unknown;
    try {
      componentListMap([listed("첫째", "{n}."), listed("둘째", "{n})")]);
    } catch (error) {
      refusal = error;
    }
    expect(isComponentError(refusal)).toBe(true);
    if (!isComponentError(refusal)) throw refusal;
    expect(refusal.code).toBe("component_invalid");
    expect(refusal.source).toBe("둘째");
    expect(refusal.field).toBe("lists.항목");
    expect(refusal.reason).toContain("is defined differently by 첫째 and this component");
  });

  it("refuses a reference to a list the component does not define", () => {
    let refusal: unknown;
    try {
      componentListMap([{
        ...listed("시험"),
        blocks: [
          { type: "paragraph", list: { name: "없음", level: 0 }, runs: [{ type: "text", text: "가" }] },
        ],
      }]);
    } catch (error) {
      refusal = error;
    }
    expect(isComponentError(refusal)).toBe(true);
    if (!isComponentError(refusal)) throw refusal;
    expect(refusal.source).toBe("시험");
    expect(refusal.field).toBe("blocks[0].list.name");
    expect(refusal.reason).toContain('references list "없음", which this component does not define');
  });
});

/**
 * The version gate the palettes use: the own-numbering rule rests on the HWP
 * 5.0 list fix agent-hwp#472 shipped in 1.5.0, and an older engine cannot
 * write the numbering a definition asks for.
 */
describe("componentListsSupported", () => {
  it("pins 1.5.0 as the version that writes component-local lists", () => {
    expect(COMPONENT_LISTS_MIN_VERSION).toBe("1.5.0");
    expect(componentListsSupported("1.5.0")).toBe(true);
    expect(componentListsSupported("1.5.0-rc.1")).toBe(true);
    expect(componentListsSupported("1.6.1")).toBe(true);
    expect(componentListsSupported("2.0.0")).toBe(true);
    expect(componentListsSupported("1.4.2")).toBe(false);
    expect(componentListsSupported("0.16.0-test")).toBe(false);
    // A version this cannot read is not a yes: the caller keeps the engine's
    // own answer rather than claiming support.
    expect(componentListsSupported("")).toBe(false);
    expect(componentListsSupported("1.5")).toBe(false);
    expect(componentListsSupported("main")).toBe(false);
  });
});
