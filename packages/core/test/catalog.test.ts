import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CATALOG_CONTRACT,
  CATALOG_VERSION,
  type CatalogEntry,
  type CatalogManifest,
  CatalogError,
  catalogOrder,
  checkCatalogFields,
  isCatalogError,
  searchCatalog,
  validateCatalog,
} from "../src/catalog.js";

/** The manifest as it ships, parsed fresh on every read so a case cannot leak a mutation. */
const shipped = (): any => JSON.parse(readFileSync(new URL("../catalog/manifest.json", import.meta.url), "utf8"));
const manifest = (): CatalogManifest => validateCatalog(shipped());
/** The entry with this id, out of the validated manifest. */
const entry = (id: string): CatalogEntry => {
  const found = manifest().entries.find(candidate => candidate.id === id);
  if (found === undefined) throw new Error(`no entry ${id}`);
  return found;
};
/** The same entry, out of a mutable copy of the shipped JSON. */
const at = (raw: any, id: string): any => {
  const found = raw.entries.find((item: any) => item.id === id);
  if (found === undefined) throw new Error(`no entry ${id}`);
  return found;
};

/** The global order the catalogue publishes, verbatim. */
const ORDER = [
  "minutes", "operation", "memo", "worknote", "plan", "review", "proposal", "eventplan",
  "request", "research", "specification", "agreement", "notice", "report", "agenda",
  "response", "tripreport", "travel", "approval", "eventreport", "labnote", "press",
  "evaluation", "guide", "interim", "dispatch", "quarterly", "purchase", "mouproposal",
  "weekly", "monthly", "change", "payment", "letter", "news", "internal",
];

/** Refuse a mutation of the shipped manifest with `code`, and say `says` in the message. */
function refusal(mutate: (raw: any) => void, code: string, says?: string): CatalogError {
  const raw = shipped();
  mutate(raw);
  try {
    validateCatalog(raw);
  } catch (error) {
    expect(isCatalogError(error)).toBe(true);
    const refused = error as CatalogError;
    expect(refused.code).toBe(code);
    if (says !== undefined) expect(refused.message).toContain(says);
    return refused;
  }
  throw new Error(`the catalogue accepted a manifest that should be ${code}`);
}

describe("form catalogue", () => {
  it("declares the one contract and version this module reads", () => {
    const raw = shipped();
    expect(raw.contract).toBe(CATALOG_CONTRACT);
    expect(raw.version).toBe(CATALOG_VERSION);
    expect(manifest().contract).toBe(CATALOG_CONTRACT);
    expect(manifest().version).toBe(CATALOG_VERSION);
  });

  it("ships 36 kinds in seven groups sized 4/8/9/3/5/2/5", () => {
    const catalogue = manifest();
    expect(catalogue.entries).toHaveLength(36);
    expect(new Set(catalogue.entries.map(item => item.id)).size).toBe(36);
    expect(catalogue.groups.map(group => group.id)).toEqual([
      "meetings", "planning", "reports", "official", "notices", "travel", "approvals",
    ]);
    expect(catalogue.groups.map(group => group.name)).toEqual([
      "회의·노트", "기획·제안", "보고·평가", "공문·회신", "안내·홍보", "출장", "결재·품의",
    ]);
    expect(catalogue.groups.map(group => group.order)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(catalogue.groups.map(group => catalogue.entries.filter(item => item.groupId === group.id).length))
      .toEqual([4, 8, 9, 3, 5, 2, 5]);
  });

  it("orders every kind by its global rank", () => {
    expect(catalogOrder(manifest()).map(item => item.id)).toEqual(ORDER);
    expect(manifest().entries.map(item => item.rank).sort((left, right) => left - right))
      .toEqual(Array.from({ length: 36 }, (_, index) => index + 1));
  });

  it("keeps each group's kinds in their global positions", () => {
    const catalogue = manifest();
    const members = (groupId: string): string[] => catalogOrder(catalogue, groupId).map(item => item.id);
    expect(members("meetings")).toEqual(["minutes", "worknote", "agenda", "labnote"]);
    expect(members("planning")).toEqual([
      "operation", "plan", "proposal", "eventplan", "research", "specification", "agreement", "mouproposal",
    ]);
    expect(members("reports")).toEqual([
      "memo", "review", "report", "eventreport", "evaluation", "interim", "quarterly", "weekly", "monthly",
    ]);
    expect(members("official")).toEqual(["request", "response", "dispatch"]);
    expect(members("notices")).toEqual(["notice", "press", "guide", "letter", "news"]);
    expect(members("travel")).toEqual(["tripreport", "travel"]);
    expect(members("approvals")).toEqual(["approval", "purchase", "change", "payment", "internal"]);
    expect(members("archive")).toEqual([]);
  });

  it("describes seven designed kinds with the issue's page counts and nothing else", () => {
    const designed = manifest().entries.filter(item => item.variant === "designed");
    expect(designed.map(item => item.id)).toEqual([
      "memo", "plan", "research", "report", "guide", "letter", "news",
    ]);
    expect(Object.fromEntries(designed.map(item => [item.id, item.pageCount]))).toEqual({
      memo: 2, plan: 7, research: 2, report: 2, guide: 3, letter: 1, news: 2,
    });
    // Each title is the one its own form shows, spelled the way the form spells
    // it: a rail that previews a title the preview does not carry is a mismatch
    // a reader sees, and the seven share enough words for a looser check to
    // pass a title filed under the wrong kind.
    expect(Object.fromEntries(designed.map(item => [item.id, item.exampleTitle]))).toEqual({
      memo: "STAIx 제주 AI 교실 운영안",
      plan: "STAIx 제주 해양 AI 교육 계획",
      research: "STAIx 제주 해양 쓰레기 분류 연구",
      report: "STAIx 제주 해양 AI 시범 수업 결과",
      guide: "STAIx 제주 바다 AI 교실",
      letter: "STAIx 제주 해변 관찰 수업 안내",
      news: "STAIx 제주 바다 소식",
    });
    for (const item of designed) {
      expect(item.actions).toEqual(["preview"]);
      expect(item.assets).toBeUndefined();
      expect(item.fields).toBeUndefined();
    }
  });

  it("gives the 29 fixed forms both files, every action and a field mapping", () => {
    const fixed = manifest().entries.filter(item => item.variant === "fixed");
    expect(fixed).toHaveLength(29);
    let fields = 0;
    for (const item of fixed) {
      expect(item.actions).toEqual(["preview", "download-sample", "download-blank", "fill"]);
      expect(item.assets?.sample.path).toBe(`catalog/forms/${item.id}-sample.hwpx`);
      expect(item.assets?.blank.path).toBe(`catalog/forms/${item.id}-blank.hwpx`);
      expect(item.revision).toBeGreaterThanOrEqual(1);
      // A form's page count depends on the fonts a render has, so it is no claim here.
      expect(item.pageCount).toBeUndefined();
      expect(item.fields?.length ?? 0).toBeGreaterThan(0);
      fields += item.fields?.length ?? 0;
    }
    // 485 slots over the 29 blanks, each addressed exactly once.
    expect(fields).toBe(485);
  });

  it("refuses a stranger's contract and a version it does not read", () => {
    refusal(raw => { raw.contract = "some-other-catalog"; }, "catalog_invalid", "contract");
    refusal(raw => { raw.version = 2; }, "catalog_version", "version");
  });

  it("names an unknown action and lists the ones the catalogue reads", () => {
    refusal(raw => {
      at(raw, "minutes").actions = ["preview", "download-sample", "download-blank", "zap"];
    }, "catalog_invalid", "unknown action; use one of: preview, download-sample, download-blank, fill");
  });

  it("describes an object or an array it rejected by its type, never by echoing it", () => {
    // A refusal quotes the value it rejected in `value`, and that value is
    // whatever the operator's JSON parsed to: `String(...)` on a
    // null-prototype object has no `toString` to call, and an object echoed
    // whole floods the message. Every mutation below throws a TypeError under
    // the plain coercion.
    const bare = (): object => Object.create(null);
    const shown = (mutate: (raw: any) => void, code: string): string => refusal(mutate, code).value;
    expect(shown(raw => { raw.version = bare(); }, "catalog_version")).toBe("object");
    expect(shown(raw => { raw.contract = [CATALOG_CONTRACT]; }, "catalog_invalid")).toBe("array");
    expect(shown(raw => { at(raw, "minutes").variant = bare(); }, "catalog_invalid")).toBe("object");
    for (const field of ["rank", "revision"] as const) {
      expect(shown(raw => { at(raw, "minutes")[field] = bare(); }, "catalog_invalid")).toBe("object");
    }
    expect(shown(raw => { at(raw, "memo").pageCount = [2]; }, "catalog_invalid")).toBe("array");
    expect(shown(raw => { at(raw, "minutes").fields[0].row = bare(); }, "catalog_invalid")).toBe("object");
    expect(shown(raw => { raw.groups[0].order = bare(); }, "catalog_invalid")).toBe("object");
  });

  it("refuses a duplicate kind id", () => {
    // Renaming a designed kind reaches the duplicate check without touching a
    // file: a fixed one would be refused at `catalog_path` first, because its
    // asset path still names the id it carried before the rename.
    refusal(raw => { at(raw, "memo").id = "plan"; }, "catalog_duplicate", "this entry id appears twice");
  });

  it("refuses a rank that disagrees with the entry's position in the array", () => {
    refusal(raw => { at(raw, "minutes").rank = 37; }, "catalog_rank", "position 1 declares rank 37");
    // Both ranks stay and only the positions move, so a sort by rank is still
    // 1..36: this swap is exactly the case where a group filter and
    // `catalogOrder` would disagree, and only the positional check sees it.
    refusal(raw => {
      const [first, , , fourth] = raw.entries;
      raw.entries[0] = fourth;
      raw.entries[3] = first;
    }, "catalog_rank", "position 1 declares rank 4");
  });

  it("refuses an unknown group and a group left empty", () => {
    refusal(raw => { at(raw, "minutes").groupId = "archive"; }, "catalog_group",
      "no such group; use one of: meetings, planning, reports, official, notices, travel, approvals");
    // Renumbered so the rank check passes and the empty group is what fails.
    refusal(raw => {
      raw.entries = raw.entries.filter((item: any) => item.groupId !== "travel");
      raw.entries.forEach((item: any, index: number) => { item.rank = index + 1; });
    }, "catalog_group", "travel");
  });

  it("refuses a group order with a gap, or one another group already holds", () => {
    refusal(raw => { raw.groups[6].order = 9; }, "catalog_group", "order 7 is missing");
    refusal(raw => { raw.groups[1].order = 1; }, "catalog_duplicate", "order appears twice");
  });

  it("refuses asset paths that leave the package", () => {
    const paths = [
      "/etc/hosts.hwpx",
      "catalog/../manifest.json",
      "https://example.test/a.hwpx",
      "file:///a.hwpx",
      "catalog//forms/a.hwpx",
      "catalog\\forms\\a.hwpx",
      "catalog/forms/a.hwpx?v=1",
      // A URL parser splices a tab out and then resolves, so this path leaves
      // the package even though no `..` segment is spelled contiguously.
      "catalog/forms/.\t./../../peer/example.hwpx",
      // A leading space puts the scheme past an anchored `^[a-z]+:` test.
      " https:example.invalid/a.hwpx",
      "catalog/forms/%2e%2e/%2e%2e/peer/example.hwpx",
    ];
    for (const path of paths) {
      refusal(raw => { at(raw, "minutes").assets.sample.path = path; }, "catalog_path", "package-relative");
    }
  });

  it("refuses a path that names another entry's file, the other role, or a longer id", () => {
    const says = "catalog/forms/minutes-sample.hwpx";
    refusal(raw => { at(raw, "minutes").assets.sample.path = "catalog/forms/operation-sample.hwpx"; },
      "catalog_path", says);
    refusal(raw => { at(raw, "minutes").assets.sample.path = "catalog/forms/minutes-blank.hwpx"; },
      "catalog_path", says);
    // The entry's own id is a prefix of this one, so a prefix test would pass.
    refusal(raw => { at(raw, "minutes").assets.blank.path = "catalog/forms/minutes-extra-blank.hwpx"; },
      "catalog_path", "catalog/forms/minutes-blank.hwpx");
    refusal(raw => { at(raw, "minutes").assets.sample.path = "catalog/forms/MINUTES-sample.hwpx"; },
      "catalog_path", says);
  });

  it("refuses a SHA-256 that is not 64 lowercase hex characters", () => {
    const hashes = ["abc", "A".repeat(64), "g".repeat(64), "a".repeat(63), `${"a".repeat(64)}0`];
    for (const sha256 of hashes) {
      refusal(raw => { at(raw, "minutes").assets.blank.sha256 = sha256; }, "catalog_hash", "64 lowercase hex");
    }
  });

  it("refuses two fields claiming one slot key, one field id, or one cell", () => {
    refusal(raw => {
      const minutes = at(raw, "minutes");
      minutes.fields[1].slot = minutes.fields[0].slot;
    }, "catalog_duplicate", "slot key");
    refusal(raw => {
      const minutes = at(raw, "minutes");
      minutes.fields[1].id = minutes.fields[0].id;
    }, "catalog_duplicate", "field id");
    // The two fields keep their own, distinct slots: what collides is the cell,
    // which is the case the slot and id checks cannot see. A host would render
    // two inputs onto one cell and the second fill would overwrite the first.
    let moved = "";
    let first = "";
    const cell = refusal(raw => {
      const cells = at(raw, "minutes").fields.filter((field: any) => field.row !== null);
      first = cells[0].id;
      moved = cells[1].id;
      cells[1].section = cells[0].section;
      cells[1].row = cells[0].row;
      cells[1].column = cells[0].column;
    }, "catalog_duplicate", "already mapped");
    // The refusal names the field that already holds the cell, and puts the one
    // that would land on top of it in `value`, so an operator knows which of
    // the two to move.
    expect(cell.message).toContain(`mapped as ${first}`);
    expect(cell.value).toBe(moved);
  });

  it("refuses a fixed form that hides an action, or a designed kind that promises one", () => {
    refusal(raw => {
      at(raw, "minutes").actions = ["preview", "download-sample", "download-blank"];
    }, "catalog_invalid", "every action");
    refusal(raw => {
      at(raw, "memo").actions = ["preview", "fill"];
    }, "catalog_invalid", "preview only");
    refusal(raw => {
      raw.entries.find((item: any) => item.id === "memo").assets = at(raw, "minutes").assets;
    }, "catalog_invalid", "no assets or fields");
  });

  it("refuses a designed kind with no page count, or a fixed form that claims one", () => {
    refusal(raw => { delete at(raw, "memo").pageCount; }, "catalog_invalid", "expected a positive integer");
    refusal(raw => { at(raw, "minutes").pageCount = 1; }, "catalog_invalid", "no page count");
  });

  it("refuses an integer JSON cannot carry, on a count, a revision or a coordinate", () => {
    // From 2^53 up two distinct literals parse to one double, and `1e25` is an
    // integer to `Number.isInteger`, so neither says which number was written.
    for (const pageCount of [2 ** 53, 1e25]) {
      refusal(raw => { at(raw, "memo").pageCount = pageCount; }, "catalog_invalid",
        "expected a positive integer");
    }
    refusal(raw => { at(raw, "memo").revision = 2 ** 53; }, "catalog_invalid",
      "expected a positive integer");
    // The literal below is 9007199254740992 once parsed, which is exactly the
    // collision: a coordinate cannot be read back from a number that large.
    refusal(raw => {
      const field = at(raw, "minutes").fields.find((item: any) => item.row !== null);
      field.row = 2 ** 53 + 1;
    }, "catalog_invalid", "expected a positive integer");
  });

  it("refuses half a cell coordinate, and a required flag that is not a boolean", () => {
    refusal(raw => {
      const cell = at(raw, "minutes").fields.find((field: any) => field.row !== null);
      cell.column = null;
    }, "catalog_invalid", "both set or both null");
    refusal(raw => { at(raw, "minutes").fields[0].required = "yes"; }, "catalog_invalid", "expected a boolean");
  });

  it("bounds a cell address by the table an HWPX package can hold", () => {
    // `components.ts` caps each table axis at 65535 and counts a table's rows
    // physically, header row included, so the last data row is 65534 while the
    // last column is 65535 itself. Both are still addresses; the next number up
    // is one the engine cannot write.
    const cell = (raw: any) => at(raw, "minutes").fields.find((field: any) => field.row !== null);
    for (const reach of [(field: any) => { field.row = 65534; }, (field: any) => { field.column = 65535; }]) {
      const raw = shipped();
      reach(cell(raw));
      expect(() => validateCatalog(raw)).not.toThrow();
    }
    refusal(raw => { cell(raw).row = 65535; }, "catalog_invalid", "of at most 65534");
    refusal(raw => { cell(raw).column = 65536; }, "catalog_invalid", "of at most 65535");
  });

  it("refuses a sample and a blank that carry the same bytes", () => {
    // The two roles are a filled example and the empty form a host fills, so one
    // file cannot stand in for both however well its path matches.
    const identical = refusal(raw => {
      const item = at(raw, "minutes");
      item.assets.blank.sha256 = item.assets.sample.sha256;
    }, "catalog_invalid", "sample and blank must carry different bytes");
    expect(identical.value).toBe(at(shipped(), "minutes").assets.sample.sha256);
  });

  it("marks each field with a stable id, a section, a slot key and a required flag", () => {
    for (const item of manifest().entries.filter(candidate => candidate.variant === "fixed")) {
      expect(new Set(item.fields!.map(field => field.id)).size).toBe(item.fields!.length);
      expect(new Set(item.fields!.map(field => field.slot)).size).toBe(item.fields!.length);
      for (const field of item.fields!) {
        expect(field.id).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u);
        expect(field.section).not.toBe("");
        expect(field.slot).not.toBe("");
        expect(typeof field.required).toBe("boolean");
        expect((field.row === null) === (field.column === null)).toBe(true);
      }
    }
  });
});

describe("catalogue search", () => {
  const found = (query: string): string[] => searchCatalog(manifest(), query).map(item => item.id);

  it("finds every kind by each of its aliases", () => {
    for (const item of manifest().entries) {
      expect(item.aliases.length).toBeGreaterThan(0);
      for (const alias of item.aliases) {
        expect(found(alias)).toContain(item.id);
      }
    }
  });

  it("finds each kind by its own name", () => {
    for (const item of manifest().entries) {
      expect(found(item.name)).toContain(item.id);
    }
  });

  it("matches compound Korean aliases within a single kind, regardless of spacing", () => {
    expect(found("용역 발주")).toEqual(["specification"]);
    expect(found("예산·집행")).toEqual(["purchase"]);
    expect(found("지출 정산")).toEqual(["payment"]);
    expect(found("지출정산")).toEqual(["payment"]);
    expect(found("용역 정산")).toEqual([]);
  });

  it("ignores Korean spacing, punctuation and case", () => {
    expect(found("업무노트")).toEqual(found("업무 노트"));
    expect(found("업무·노트")).toEqual(found("업무 노트"));
    expect(found("업무-노트")).toEqual(found("업무 노트"));
    expect(found("업무노트")).toEqual(["worknote"]);
    expect(found("MOU")).toEqual(found("mou"));
    expect(found("TOR")).toEqual(found("tor"));
    expect(found("ｍｅｍｏ")).toEqual(["memo"]);
  });

  it("searches every group, keeping the global order", () => {
    expect(found("공문")).toEqual(["request", "response", "dispatch"]);
    // `노트` and `보고` also name a group (`회의·노트`, `보고·평가`), so each
    // returns that whole group in rank order rather than only the kinds whose
    // own name or alias happens to carry the word.
    expect(found("노트")).toEqual(["minutes", "worknote", "agenda", "labnote"]);
    // The nine of the 보고·평가 group plus the trip report, which is named
    // 출장보고서 and so carries the word without belonging to that group.
    expect(found("보고")).toEqual([
      "memo", "review", "report", "tripreport", "eventreport", "evaluation", "interim", "quarterly",
      "weekly", "monthly",
    ]);
  });

  /**
   * The expected ids are written out here rather than read from the manifest,
   * so a manifest that loses the vocabulary a kind is asked for by is caught by
   * this case and not by a case that agrees with whatever it finds. The words
   * are the ones #246 names (공문, 내부문서, 기안문서, 품의, 인수인계, 노트,
   * MOU) plus the rest of the v3 picker's own synonym list, and the order is
   * the manifest's rank order in every row.
   */
  it("answers each search word the picker offers with the kinds it asks for", () => {
    const expected: ReadonlyArray<readonly [string, readonly string[]]> = [
      ["공문", ["request", "response", "dispatch"]],
      // Eight kinds are an internal document: the four reports and notes, the
      // two approval forms, the change request and the internal notice.
      ["내부문서", ["memo", "worknote", "review", "approval", "purchase", "change", "payment", "internal"]],
      // Three are a 기안문서: the internal approval, the dispatch and the change
      // request. A user asking for one wants the other two beside it.
      ["기안문서", ["approval", "dispatch", "change"]],
      ["품의", ["approval", "purchase", "change", "payment", "internal"]],
      ["인수인계", ["worknote"]],
      ["MOU", ["agreement", "mouproposal"]],
      ["실험일지", ["labnote"]],
      ["출장보고서", ["tripreport"]],
      ["협조문", ["request"]],
      ["대외공문", ["request"]],
      ["회의자료", ["agenda"]],
      ["과업내용서", ["specification"]],
      ["정산", ["payment"]],
      ["발송", ["request", "dispatch"]],
      ["공지", ["notice", "internal"]],
      ["메모", ["minutes", "worknote"]],
      ["예산", ["purchase", "change"]],
      ["출장", ["tripreport", "travel"]],
      ["보고·평가", ["memo", "review", "report", "eventreport", "evaluation", "interim",
        "quarterly", "weekly", "monthly"]],
      // A word only the example documents carry: the globe and the result
      // report it describes. Searching titles is what finds a kind by the
      // document a user remembers rather than by the form's own name.
      ["낭독회", ["eventplan", "eventreport"]],
      // The review's own example of a word the picker offers and the manifest
      // answered with nothing: the place every example document is about, so
      // it reaches most of the catalogue, in rank order.
      ["제주", [
        "minutes", "operation", "memo", "plan", "proposal", "eventplan", "request", "research",
        "specification", "agreement", "notice", "report", "agenda", "tripreport", "travel", "labnote",
        "press", "evaluation", "guide", "interim", "mouproposal", "letter", "news",
      ]],
    ];
    for (const [query, ids] of expected) {
      expect(found(query), query).toEqual([...ids]);
    }
  });

  it("returns nothing for a term no kind carries", () => {
    expect(found("경매")).toEqual([]);
    expect(found("zzz")).toEqual([]);
  });

  it("shows the whole order for an empty or contentless query", () => {
    const order = catalogOrder(manifest()).map(item => item.id);
    expect(found("")).toEqual(order);
    expect(found("   ")).toEqual(order);
    expect(found(" · ")).toEqual(order);
  });
});

describe("blank field mapping check", () => {
  const slots = (item: CatalogEntry): string[] => item.fields!.map(field => field.slot);

  it("accepts a blank that carries exactly the mapped slots, in any order", () => {
    const minutes = entry("minutes");
    expect(() => checkCatalogFields(minutes, slots(minutes))).not.toThrow();
    expect(() => checkCatalogFields(minutes, [...slots(minutes)].reverse())).not.toThrow();
  });

  it("refuses a mapping slot the blank does not carry, and names it", () => {
    const minutes = entry("minutes");
    const mapped = slots(minutes);
    const dropped = mapped[mapped.length - 1]!;
    expect(() => checkCatalogFields(minutes, mapped.slice(0, -1)))
      .toThrow(new RegExp(`does not carry.*${dropped}`, "u"));
  });

  it("refuses a blank slot the mapping does not address, and names it", () => {
    const minutes = entry("minutes");
    expect(() => checkCatalogFields(minutes, [...slots(minutes), "본문99"]))
      .toThrow(/does not address.*본문99/u);
  });

  it("refuses a blank that reports one slot name twice", () => {
    const minutes = entry("minutes");
    const first = slots(minutes)[0]!;
    expect(() => checkCatalogFields(minutes, [...slots(minutes), first]))
      .toThrow(new RegExp(`twice.*${first}`, "u"));
  });

  it("refuses a discovered slot with no name, and a designed kind", () => {
    const minutes = entry("minutes");
    expect(() => checkCatalogFields(minutes, [...slots(minutes), ""])).toThrow(/no name/u);
    expect(() => checkCatalogFields(entry("memo"), [])).toThrow(/designed/u);
  });

  it("tells the reader which revision to reload when the two sides disagree", () => {
    const minutes = entry("minutes");
    const mapped = slots(minutes);
    const reload = `reload minutes revision ${minutes.revision}`;
    expect(() => checkCatalogFields(minutes, mapped.slice(0, -1)))
      .toThrow(new RegExp(`does not carry.*${reload}`, "u"));
    expect(() => checkCatalogFields(minutes, [...mapped, "본문98"]))
      .toThrow(new RegExp(`does not address.*${reload}`, "u"));
    expect(() => checkCatalogFields(minutes, [...mapped, mapped[0]!]))
      .toThrow(new RegExp(`twice.*${reload}`, "u"));
    // An unnamed slot is not a revision problem: the cell itself has no marker.
    expect(() => checkCatalogFields(minutes, [...mapped, ""]))
      .toThrow(/no name; give that cell a slot marker/u);
  });

  it("reports the entry it refused", () => {
    try {
      checkCatalogFields(entry("minutes"), []);
      throw new Error("expected a refusal");
    } catch (error) {
      expect(isCatalogError(error)).toBe(true);
      expect((error as CatalogError).code).toBe("catalog_fields");
      expect((error as CatalogError).source).toBe("minutes");
      expect((error as CatalogError).message.startsWith("catalog: minutes: fields: ")).toBe(true);
    }
  });
});
