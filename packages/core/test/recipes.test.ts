import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  deriveMemo, MAX_REPETITIONS, MEMO_RECIPE, RECIPE_LIMITS, RecipeError, resolveRecipe, validateRecipe,
  type MemoData, type Recipe, type RecipeErrorCode,
} from "../src/recipes.js";
import { deriveTheme, DOCUMENT_PALETTES } from "../src/themes.js";
import { readRecipe } from "../src/recipes/contract.js";
import { STARTER_COMPONENTS, validateComponent } from "../src/components.js";
import { OFFICIAL_PROFILE } from "../src/profiles.js";

const { navy, teal } = DOCUMENT_PALETTES;
const theme = deriveTheme(navy);

function sample() {
  return {
    title: "STAIx / Jeju field learning",
    metadata: "Pilot request | January to December",
    summary: "Students document local habitats in teams.",
    indicators: "6 schools, 120 students, 60 devices, 1,200 photos",
    comparison: { before: 90, after: 120, beforePercent: 65, afterPercent: 80 },
    targets: "Share a field guide with each school.",
    risks: "Move fieldwork indoors during severe weather.",
    request: "Confirm a classroom and a contact at each school.",
    source: "Synthetic planning example",
    budget: [
      { id: "kits", category: "devices", label: "Devices", quantity: 60, unitPrice: 80, unit: "set" },
      { id: "lab", category: "training", label: "Training", quantity: 6, unitPrice: 200, unit: "class" },
      { id: "trip", category: "travel", label: "Travel", quantity: 3, unitPrice: 100, unit: "visit" },
    ],
    tasks: [
      { id: "prep", category: "training", label: "Preparation", startMonth: 1, endMonth: 2 },
      { id: "setup", category: "devices", label: "Setup", startMonth: 3, endMonth: 3 },
      { id: "visits", category: "travel", label: "Fieldwork", startMonth: 4, endMonth: 10 },
      { id: "report", category: "training", label: "Report", startMonth: 11, endMonth: 12 },
    ],
  } satisfies MemoData;
}

function minimal(): Recipe {
  return {
    version: 1, id: "test", page: {}, styles: [],
    sections: [{ id: "body", parts: [{ id: "p", type: "paragraph", content: { field: "title" } }] }],
  };
}

function refuses(fn: () => unknown, code: RecipeErrorCode, field?: string) {
  expect(fn).toThrow(expect.objectContaining({
    name: "RecipeError", code, ...(field && { field }), reason: expect.stringMatching(/then retry$/),
  }));
}

describe("actionable recipe errors", () => {
  it.each([
    ["data.title", (data: MemoData) => { data.title = "Title\rline"; }],
    ["data.summary", (data: MemoData) => { data.summary = "Pasted\vbreak"; }],
    ["budget[1].label", (data: MemoData) => { data.budget[1]!.label = "Onetwo"; }],
    ["budget[0].unit", (data: MemoData) => { data.budget[0]!.unit = "Class\vroom"; }],
    ["tasks[2].label", (data: MemoData) => { data.tasks[2]!.label = "Field\rwork"; }],
  ] as const)("reports the original control character at %s before expansion", (field, edit) => {
    const data = sample();
    edit(data);
    for (const run of [() => deriveMemo(data, theme), () => resolveRecipe(MEMO_RECIPE, data, navy)]) {
      refuses(run, "recipe_data", field);
      expect(run).toThrow(/control character U\+[0-9A-F]{4}.*Remove/);
    }
  });

  it("keeps tabs and translates CRLF and LF to breaks without rescanning the text", () => {
    const data = { ...sample(), title: "First\t{{total}}\r\nSecond\nThird" };
    expect(resolveRecipe(minimal(), data, navy).spec.document.sections[0].blocks[0]).toMatchObject({
      runs: [{ text: "First\t{{total}}" }, { type: "line_break" }, { text: "Second" },
        { type: "line_break" }, { text: "Third" }],
    });
  });

  it("points to the same input whether prose or comparison data is absent or invalid", () => {
    const data: MemoData = sample();
    for (const metadata of ["", undefined]) {
      if (metadata === undefined) delete data.metadata;
      else data.metadata = metadata;
      refuses(() => resolveRecipe(MEMO_RECIPE, data, navy), "recipe_data", "data.metadata");
    }
    data.metadata = "Restored";
    data.comparison!.before = NaN;
    refuses(() => resolveRecipe(MEMO_RECIPE, data, navy), "recipe_data", "comparison.before");
    delete data.comparison;
    const run = () => resolveRecipe(MEMO_RECIPE, data, navy);
    refuses(run, "recipe_data", "comparison.before");
    expect(run).toThrow(/missing comparison/i);
  });

  it("names the offending image and column by index and explains the remedy", () => {
    const recipe = minimal();
    recipe.assets = ["valid.png", "../other.png"];
    refuses(() => validateRecipe(recipe), "recipe_reference", "assets[1]");
    expect(() => validateRecipe(recipe)).toThrow(/PNG or JPEG/);
    recipe.assets[1] = "valid.png";
    refuses(() => validateRecipe(recipe), "recipe_duplicate", "assets[1]");
    recipe.assets.pop();
    refuses(() => validateRecipe(recipe), "recipe_reference", "assets[0]");
    expect(() => validateRecipe(recipe)).toThrow(/Remove.*visual/);
    delete recipe.assets;
    recipe.sections[0]!.parts = [{ type: "table", id: "grid", columns: [10, -1], rows: [{ id: "r", cells: ["a", "b"] }] }];
    refuses(() => validateRecipe(recipe), "recipe_invalid", "sections[0].parts[0].columns[1]");
    expect(() => validateRecipe(recipe)).toThrow(/Enter.*0.01.*2000/);
  });

  it("locates invalid template text without exposing generated parameters", () => {
    const recipe = minimal();
    recipe.sections[0]!.parts = [{ id: "x", type: "paragraph", content: { field: "title", prefix: "A\vB" } }];
    refuses(() => validateRecipe(recipe), "recipe_invalid", "sections[0].parts[0].content.prefix");
  });

  it("maps component reference errors back to the original recipe part", () => {
    const recipe = minimal();
    const parts = recipe.sections[0]!.parts;
    parts.push({ id: "x", type: "paragraph", content: { field: "title", style: "Unknown" } });
    refuses(() => validateRecipe(recipe), "recipe_component", "sections[0].parts[1].content.style");
    parts[1] = { id: "x", type: "paragraph", content: "Text", list: "Unknown" };
    refuses(() => validateRecipe(recipe), "recipe_component", "sections[0].parts[1].list");
  });

  it.each(["font_size_pt", "color"])("reports the recipe index for style property %s even with dotted names", key => {
    const styles = [{ name: "note" }, { name: "note.body", [key]: key === "color" ? "red" : 0 }];
    refuses(() => validateRecipe({ ...minimal(), styles }), "recipe_component", "styles[1]." + key);
  });

  it.each(["budget", "tasks"] as const)("routes invalid %s ids to the data form", collection => {
    const data = sample();
    data[collection][1]!.id = collection === "budget" ? "" : "1bad";
    refuses(() => deriveMemo(data, theme), "recipe_data", collection + "[1].id");
    refuses(() => resolveRecipe(MEMO_RECIPE, data, navy), "recipe_data", collection + "[1].id");
  });

  it("keeps malformed recipe ids separate from data errors", () => {
    refuses(() => validateRecipe({ ...minimal(), id: "1bad" }), "recipe_invalid", "id");
  });

  it("names the part and row when a table row has no cells", () => {
    const recipe = minimal();
    recipe.sections[0]!.parts.push({
      id: "grid", type: "table", columns: [15],
      rows: [{ id: "head", cells: ["Header"] }, { id: "empty", cells: [] }],
    });
    refuses(() => resolveRecipe(recipe, sample(), navy), "recipe_invalid", "sections[0].parts[1].rows[1].cells");
  });

  it("reports the table position when an empty repetition shares its id with a data field", () => {
    const recipe = minimal();
    recipe.sections[0]!.parts.push({
      id: "budget", type: "table", columns: [15], rows: [{ id: "row", repeat: "budget", cells: [{ field: "label" }] }],
    });
    refuses(() => resolveRecipe(recipe, { ...sample(), budget: [] }, navy), "recipe_data", "sections[0].parts[1]");
  });

  it.each(["￾", "￿"])("rejects a schema-forbidden noncharacter in visual alt text %#", bad => {
    const recipe = minimal();
    recipe.assets = ["image.png"];
    recipe.visuals = [{ id: "image", target: "p", asset: "image.png", alt: "View" + bad, width_mm: 5, height_mm: 5 }];
    refuses(() => validateRecipe(recipe), "recipe_invalid", "visuals[0].alt");
    refuses(() => resolveRecipe(recipe, sample(), navy), "recipe_invalid", "visuals[0].alt");
    recipe.visuals[0]!.alt = "View\nfrom the window";
    expect(matchesSpec(resolveRecipe(recipe, sample(), navy).spec)).toBe(true);
  });

  // U+FEFF is part of the text under the engine's Unicode White_Space rule.
  const bom = "﻿";
  it.each([
    ["1. Overview", true],
    [" 1. Overview", true],
    ["1.\tOverview", false],
    ["1. ", false],
    [bom + "1. Overview", false],
    ["1. " + bom, true],
  ] as const)("checks a literal strip target before and after expansion (case %#)", (text, strips) => {
    const recipe = minimal();
    recipe.sectionStrips = true;
    recipe.sections[0]!.parts = [{ id: "strip", type: "paragraph", content: { text, style: "개요 3" } }];
    recipe.assets = ["photo.png"];
    recipe.visuals = [{ id: "photo", target: "strip", asset: "photo.png", alt: "Team", width_mm: 12, height_mm: 9 }];
    const expected = strips ? [{ code: "visual_on_strip_heading", field: "visuals[0].target" }] : [];
    expect(resolveRecipe(recipe, sample(), navy).warnings).toEqual(expected);
    expect(readRecipe(recipe, theme).warnings).toEqual(expected);
  });

  it("checks the strip option, style and rendered text of the targeted item", () => {
    const recipe = minimal();
    recipe.sections[0]!.parts = [{ id: "strip", type: "paragraph", content: { text: "1. Overview", style: "개요 3" } }];
    recipe.assets = ["photo.png"];
    recipe.visuals = [{ id: "photo", target: "strip", asset: "photo.png", alt: "Team", width_mm: 12, height_mm: 9 }];
    const warned = { code: "visual_on_strip_heading", field: "visuals[0].target" };
    expect(readRecipe(recipe, theme).warnings).toEqual([]);
    expect(resolveRecipe(recipe, sample(), navy).warnings).not.toContainEqual(warned);
    // A heading style alone strips nothing: the text has to carry the numbering too.
    recipe.sectionStrips = true;
    recipe.styles = [{ name: "Heading" }];
    recipe.sections[0]!.parts = [{ id: "strip", type: "paragraph", content: { text: "1. Overview", style: "Heading" } }];
    expect(readRecipe(recipe, theme).warnings).toEqual([]);
    expect(resolveRecipe(recipe, sample(), navy).warnings).not.toContainEqual(warned);
    // A repeated heading is addressed as partId:itemId, and each instance is judged by its own text.
    recipe.sections[0]!.parts = [{ id: "strip", type: "paragraph", repeat: "tasks", content: { field: "label", style: "개요 3" } }];
    recipe.visuals[0]!.target = "strip:setup";
    expect(readRecipe(recipe, theme).warnings).toEqual([]);
    expect(resolveRecipe(recipe, sample(), navy).warnings).not.toContainEqual(warned);
    recipe.sections[0]!.parts = [{
      id: "strip", type: "paragraph", repeat: "tasks", content: { field: "label", prefix: "1. ", style: "개요 3" },
    }];
    expect(readRecipe(recipe, theme).warnings).toEqual([]);
    expect(resolveRecipe(recipe, sample(), navy).warnings).toEqual([warned]);
    // A literal target is known early, but both warnings follow visual order at resolution.
    recipe.sections[0]!.parts.unshift({
      id: "intro", type: "paragraph", content: { text: "1. Introduction", style: "개요 3" },
    });
    recipe.visuals.push({ ...recipe.visuals[0]!, id: "cover", target: "intro" });
    const intro = { code: "visual_on_strip_heading", field: "visuals[1].target" };
    expect(readRecipe(recipe, theme).warnings).toEqual([intro]);
    expect(resolveRecipe(recipe, sample(), navy).warnings).toEqual([warned, intro]);
  });

  it("normalises a negative zero read from JSON before any formatter prints it", () => {
    const data: MemoData = JSON.parse(JSON.stringify(sample()));
    data.budget[0]!.quantity = JSON.parse("-0");
    data.budget[0]!.unitPrice = JSON.parse("-0");
    const derived = deriveMemo(data, theme);
    // `toBe` compares with Object.is, so a surviving -0 fails here.
    expect(derived.budget[0]!.quantity).toBe(0);
    expect(derived.budget[0]!.unitPrice).toBe(0);
    expect(derived.budget[0]!.amount).toBe(0);
    expect(JSON.stringify(resolveRecipe(MEMO_RECIPE, data, navy).spec)).not.toContain("-0");
  });

  it("ignores rounding noise but flags a difference visible in the memo", () => {
    const data = sample();
    for (const item of data.budget) {
      item.quantity = 1;
      item.unitPrice = 0.1;
    }
    expect(deriveMemo({ ...data, suppliedTotal: 0.3 }, theme).warnings).toEqual([]);
    expect(deriveMemo({ ...data, suppliedTotal: 0.300000000001 }, theme).warnings)
      .toMatchObject([{ code: "total_mismatch" }]);
  });
});

describe("typed memo data", () => {
  it.each([[60, 4800, 6300], [55, 4400, 5900], [0, 0, 1500]])(
    "computes both linked totals and the series for quantity %i", (quantity, amount, total) => {
      const data = sample();
      data.budget[0]!.quantity = quantity;
      const result = resolveRecipe(MEMO_RECIPE, data, navy);
      expect(result.derived.total).toBe(total);
      expect(result.derived.budget[0]).toMatchObject({ amount, share: amount / total });
      expect(result.derived.series[0]).toMatchObject({ value: amount, label: "Devices", color: result.derived.budget[0]!.color });
      const blocks = result.spec.document.sections[0].blocks;
      const split = blocks.findIndex(b => b.type === "break" && b.kind === "page");
      expect(split).toBeGreaterThan(0);
      for (const page of [blocks.slice(0, split), blocks.slice(split + 1)]) {
        expect(JSON.stringify(page)).toContain(total.toLocaleString("en-US"));
      }
      expect(JSON.stringify(blocks.slice(0, split))).toContain("60 devices");
      if (quantity === 60) expect(JSON.stringify(blocks.slice(split))).toContain('"76.19%"');
    },
  );

  it.each([undefined, null, "", NaN, Infinity, -1])("refuses missing or invalid quantity %s", quantity => {
    const data = sample();
    Object.assign(data.budget[0]!, { quantity });
    refuses(() => deriveMemo(data, theme), "recipe_data", "budget[0].quantity");
  });

  it("refuses overflow in a derived value", () => {
    const data = sample();
    data.budget[0]!.unitPrice = Number.MAX_VALUE;
    refuses(() => deriveMemo(data, theme), "recipe_data", "budget[0].amount");
  });

  it("suspends shares at zero and keeps a supplied total separate", () => {
    const data = sample();
    for (const item of data.budget) item.quantity = 0;
    const result = resolveRecipe(MEMO_RECIPE, { ...data, suppliedTotal: 1 }, navy);
    expect(result.derived.total).toBe(0);
    expect(result.derived.budget.map(item => item.share)).toEqual([null, null, null]);
    expect(result.derived.warnings).toEqual([
      { code: "zero_total", field: "budget" },
      { code: "total_mismatch", field: "suppliedTotal", supplied: 1, computed: 0 },
    ]);
    expect(JSON.stringify(result.spec)).toContain("N/A");
    expect(deriveMemo({ ...sample(), suppliedTotal: 6300 }, theme).warnings).toEqual([]);
  });

  it("separates change in units from percentage points", () => {
    expect(deriveMemo(sample(), theme).comparison).toMatchObject({ absoluteChange: 30, percentagePointChange: 15 });
    const data = sample();
    data.comparison.afterPercent = Infinity;
    refuses(() => deriveMemo(data, theme), "recipe_data", "comparison.afterPercent");
  });

  it("includes both month boundaries and keeps labelled colours when tasks move", () => {
    const data = sample();
    const { tasks, budget } = deriveMemo(data, theme);
    expect(tasks[1]!.cells).toHaveLength(12);
    expect(tasks[1]!.cells.filter(c => c.active)).toEqual([
      { month: 3, active: true, label: "Setup", color: budget[0]!.color },
    ]);
    expect(tasks[3]!.cells.filter(c => c.active).map(c => c.month)).toEqual([11, 12]);
    expect(deriveMemo({ ...data, tasks: data.tasks.toReversed() }, theme).tasks).toEqual(tasks.toReversed());
  });

  it.each([[0, 2], [4, 3], [1, 13], [1.5, 2], [1, NaN]])("refuses months %s to %s", (startMonth, endMonth) => {
    const data = sample();
    Object.assign(data.tasks[0]!, { startMonth, endMonth });
    refuses(() => deriveMemo(data, theme), "recipe_data");
  });
});

describe("declarative recipe validation", () => {
  it("keeps the seven starter definitions and their string params intact", () => {
    expect(STARTER_COMPONENTS).toHaveLength(7);
    for (const starter of STARTER_COMPONENTS) expect(validateComponent(starter, starter.name)).toEqual(starter);
  });

  it("rejects a version it cannot read with a typed refusal", () => {
    const run = () => validateRecipe({ ...minimal(), version: 2 });
    expect(run).toThrow(RecipeError);
    refuses(run, "recipe_version", "version");
  });

  it("rejects code, unknown fields and invalid page sizes", () => {
    refuses(() => validateRecipe({ ...minimal(), render: () => [] }), "recipe_invalid", "recipe.render");
    refuses(() => validateRecipe({ ...minimal(), page: { width_mm: Infinity } }), "recipe_invalid", "page.width_mm");
  });

  it("reserves lists for numbering and respects the component guard for unsupported styles", () => {
    refuses(() => validateRecipe({ ...minimal(), lists: { tasks: sample().tasks } }), "recipe_component");
    refuses(() => validateRecipe({ ...minimal(), styles: [{ name: "a", keep_with_next: true }] }),
      "recipe_component", "styles[0].keep_with_next");
  });

  it("checks repeat bindings even when the eventual item array is empty", () => {
    const recipe = minimal();
    recipe.sections[0]!.parts = [{ id: "x", type: "paragraph", repeat: "tasks", content: { field: "amount" } }];
    refuses(() => validateRecipe(recipe), "recipe_reference");
  });

  it("rejects duplicate object ids and unequal definitions, independent of key order", () => {
    const recipe = minimal();
    recipe.sections[0]!.parts.push({ id: "body", type: "pageBreak" });
    refuses(() => validateRecipe(recipe), "recipe_duplicate");
    const style = { name: "Highlight", bold: true, color: "$accent" };
    expect(validateRecipe({ ...minimal(), styles: [style, { color: "$accent", bold: true, name: "Highlight" }] }).styles).toHaveLength(2);
    refuses(() => validateRecipe({ ...minimal(), styles: [style, { ...style, bold: false }] }), "recipe_duplicate");
  });

  it("routes a duplicated data id to the data form, across both item arrays", () => {
    const budget = sample();
    budget.budget[1]!.id = budget.budget[0]!.id;
    refuses(() => deriveMemo(budget, theme), "recipe_data", "budget[1].id");
    // One id set spans both arrays, and either collision is the caller's data.
    const tasks = sample();
    tasks.tasks[0]!.id = tasks.budget[0]!.id;
    refuses(() => deriveMemo(tasks, theme), "recipe_data", "tasks[0].id");
    refuses(() => resolveRecipe(MEMO_RECIPE, tasks, navy), "recipe_data", "tasks[0].id");
  });

  it("refuses unknown colour tokens, inherited properties and dangling style references", () => {
    for (const color of ["$bogus", "$constructor", "$__proto__"]) {
      refuses(() => validateRecipe({ ...minimal(), styles: [{ name: "s", color }] }), "recipe_theme");
    }
    refuses(() => validateRecipe({ ...minimal(), styles: [{ name: "s", based_on: "missing" }] }),
      "recipe_component", "styles[0].based_on");
  });

  it("uses only declared colour positions, never user text, font names or numbers", () => {
    const data = { ...sample(), title: "{{total}} $main {{v1}}", summary: "Line one\n{{literal}}" };
    const recipe = structuredClone(MEMO_RECIPE);
    recipe.styles.push({ name: "Test", font_family: "$accent", color: "$text", background: "$paleMain" });
    const { spec, warnings } = resolveRecipe(recipe, data, teal, []);
    const colors = deriveTheme(teal).colors;
    expect(spec.document.styles?.Heading).toMatchObject({ color: teal.main, font_size_pt: 17 });
    expect(spec.document.styles?.Test).toEqual({ color: colors.text, background: colors.paleMain, font_family: "$accent" });
    expect(warnings).toContainEqual({ code: "missing_font", field: "styles.Test.font_family", value: "$accent" });
    expect(JSON.stringify(spec)).toContain(data.title);
    expect(JSON.stringify(spec)).toContain("{{literal}}");
    expect(spec.document.page?.width_mm).toBe(210);
    expect(recipe.styles[1]!.color).toBe("$main");
  });
});

describe("expanded document", () => {
  it("targets the final body paragraph, counting the section anchor but no header or cell", () => {
    const recipe = minimal();
    recipe.sections.push({
      id: "next",
      header: [{ id: "head", type: "paragraph", content: "Header" }],
      footer: [{ id: "foot", type: "paragraph", content: "Footer" }],
      parts: [
        { id: "grid", type: "table", columns: [15], rows: [{ id: "row", repeat: "tasks", cells: [{ field: "label" }] }] },
        { id: "task", type: "paragraph", repeat: "tasks", content: { field: "label" } },
        { id: "end", type: "paragraph", content: "End" },
      ],
    });
    recipe.assets = ["photo.png"];
    recipe.visuals = [
      { id: "photo", asset: "photo.png", alt: "An empty classroom", width_mm: 12, height_mm: 9, target: "task:setup" },
      { id: "last", asset: "photo.png", alt: "Classroom plan", width_mm: 12, height_mm: 9, target: "end" },
    ];
    const data = sample();
    const { spec, objectIds } = resolveRecipe(recipe, data, navy);
    expect(new Set(objectIds).size).toBe(objectIds.length);
    expect(spec.document.sections[1]?.header?.default).toHaveLength(1);
    expect(spec.document.sections[1]?.footer?.default).toHaveLength(1);
    expect(spec.visuals?.[0]).toMatchObject({
      location: { section: 1, paragraph: 3 }, content: { type: "image", path: "photo.png" },
      policy: { hwpx: "required_native", hwp: "required_native" },
    });
    expect(spec.visuals?.[1]?.location.paragraph).toBe(6);
    data.tasks.reverse();
    expect(resolveRecipe(recipe, data, navy).spec.visuals?.[0]?.location.paragraph).toBe(4);
    data.tasks = [];
    refuses(() => resolveRecipe(recipe, data, navy), "recipe_data", "sections[1].parts[0]");
    data.tasks = sample().tasks.slice(2);
    refuses(() => resolveRecipe(recipe, data, navy), "recipe_reference", "visuals[0].target");
  });

  it("refuses unsafe, dangling and unused assets", () => {
    for (const name of ["../photo.png", "https://example.invalid/image.jpg", "photo.jpg"]) {
      refuses(() => validateRecipe({ ...minimal(), assets: [name] }), "recipe_reference");
    }
    refuses(() => validateRecipe({ ...minimal(), visuals: [
      { id: "image", target: "p", alt: "Tree", asset: "x.png", width_mm: 10, height_mm: 10 },
    ] }), "recipe_reference", "visuals[0].asset");
  });

  it("bounds repetition, declarations and uploaded image count", () => {
    const data = sample();
    data.tasks = Array(MAX_REPETITIONS + 1).fill(data.tasks[0]);
    // A memo that runs past the repetition bound is a data mistake, not a recipe one.
    refuses(() => deriveMemo(data, theme), "recipe_data", "tasks");
    refuses(() => validateRecipe({ ...minimal(), styles: Array(RECIPE_LIMITS.styles + 1).fill({}) }), "recipe_limit", "styles");
    refuses(() => validateRecipe({ ...minimal(), assets: Array(RECIPE_LIMITS.assets + 1).fill("a.png") }), "recipe_limit", "assets");
  });

  it("separates a malformed array from one that is merely too long", () => {
    // A definition that is not an array, or carries a hole, is a recipe mistake.
    refuses(() => validateRecipe({ ...minimal(), styles: {} as never }), "recipe_invalid", "styles");
    refuses(() => validateRecipe({ ...minimal(), assets: [, "a.png"] }), "recipe_invalid", "assets[0]");
    // A data array is the caller's mistake in both branches.
    refuses(() => deriveMemo({ ...sample(), tasks: {} as never }, theme), "recipe_data", "tasks");
    refuses(() => deriveMemo({ ...sample(), budget: [, sample().budget[0]!] as MemoData["budget"] }, theme),
      "recipe_data", "budget[0]");
  });

  it("charges repeated text rather than the placeholder length", () => {
    const recipe = minimal();
    recipe.sections[0]!.parts = [{ id: "task", type: "paragraph", repeat: "tasks", content: { field: "title" } }];
    const data = sample();
    data.title = "a".repeat(32000);
    data.tasks = Array.from({ length: 63 }, (_, i) => ({ ...sample().tasks[0]!, id: "id" + i }));
    refuses(() => resolveRecipe(recipe, data, navy), "recipe_limit", "text");
  });

  it("charges line breaks and the encoded size of repeated text", () => {
    const recipe = minimal();
    recipe.sections[0]!.parts = [{ id: "task", type: "paragraph", repeat: "tasks", content: { field: "title" } }];
    const data = sample();
    data.title = "X\n".repeat(13000);
    refuses(() => resolveRecipe(recipe, data, navy), "recipe_limit", "runs");
    data.title = "한".repeat(30000);
    data.tasks = Array.from({ length: 48 }, (_, i) => ({ ...sample().tasks[0]!, id: "task" + i }));
    refuses(() => resolveRecipe(recipe, data, navy), "recipe_limit", "bytes");
  });

  it("does not change the memo or the supplied facts on a palette switch", () => {
    const data = sample();
    const original = structuredClone(data);
    const first = resolveRecipe(MEMO_RECIPE, data, navy);
    const second = resolveRecipe(MEMO_RECIPE, data, teal);
    expect(data).toEqual(original);
    expect(first.spec.document.sections).toEqual(second.spec.document.sections);
    expect(first.spec.document.styles?.Heading?.color).toBe(navy.main);
    expect(second.spec.document.styles?.Heading?.color).toBe(teal.main);
    expect(first.objectIds).toEqual(second.objectIds);
  });

  it("charges cell paragraphs toward the document block budget across sections", () => {
    const recipe = minimal();
    const data = sample();
    data.tasks = Array.from({ length: 250 }, (_, i) => ({ ...sample().tasks[0]!, id: "t" + i }));
    const table = {
      type: "table" as const, id: "grid", columns: Array(41).fill(2),
      rows: [{ id: "row", repeat: "tasks" as const, cells: Array(41).fill("X") }],
    };
    recipe.sections[0]!.parts = [table];
    refuses(() => resolveRecipe(recipe, data, navy), "recipe_limit", "cells");
    table.columns.pop();
    table.rows[0]!.cells.pop();
    recipe.sections.push({ id: "more", parts: Array.from({ length: 8 }, (_, i) => ({
      id: "p" + i, type: "paragraph", repeat: "tasks", content: "Y",
    })) });
    refuses(() => resolveRecipe(recipe, data, navy), "recipe_limit", "blocks");
  });

  it("retains reasons and dependencies outside the plain editable memo", () => {
    const { spec, unavailable, objectIds } = resolveRecipe(MEMO_RECIPE, sample(), navy);
    expect(spec.report_blocks).toEqual({ section_strips: true });
    expect(unavailable).toHaveLength(6);
    expect(new Set(unavailable.map(part => part.issue))).toEqual(new Set([
      "agent-hwp#878", "agent-hwp#882", "agent-hwp#884", "agent-hwp#879", "agent-hwp#883",
    ]));
    for (const part of unavailable) {
      expect(part.reason).toBeTruthy();
      expect(objectIds).not.toContain(part.id);
      expect(JSON.stringify(spec)).not.toContain(part.issue);
    }
    const blocks = spec.document.sections[0].blocks;
    expect(blocks.filter(b => b.type === "table").map(b => b.id)).toEqual(["approval", "measures", "calendar", "budget"]);
    expect(blocks.filter(b => b.type === "break")).toEqual([{ type: "break", kind: "page" }]);
    expect(blocks.some(b => b.type === "paragraph" && b.style === "개요 3")).toBe(true);
    expect(blocks.some(b => b.type === "paragraph" && b.list?.name === "Points")).toBe(true);
  });
});

describe("2.8 recipe formatting", () => {
  const grid = {
    type: "table", id: "grid", columns: [50, 40], placement: "inline", keepWithNext: true,
    align: "center", outerMarginMm: [1, 2, 3, 4],
    cellDefaults: { paddingMm: 1, verticalAlign: "middle", borders: {
      left: { style: "solid", widthMm: 0.12, color: "$rule" },
    } },
    rows: [
      { id: "head", header: true, heightMm: 9, cellDefaults: { fill: "$tableHead" }, cells: ["Item", "Total"] },
      { id: "line", repeat: "budget", cells: [{ field: "label" }, { field: "amount", fill: "$paleMain" }] },
    ],
  };
  const bars = {
    type: "bars", id: "chart", columns: [35, 10, 10, 10, 10], repeat: "budget",
    valueField: "amount", labelField: "label", scale: 4800, cellCount: 4, fill: "$accent",
  };
  const style = {
    name: "Compact", charWidthPercent: 94, letterSpacingPercent: -4, indentFirstLineMm: -2,
    tabStops: [{ positionMm: 12, align: "decimal", leader: "dot" }],
  };
  function recipe(part: unknown) {
    const base = minimal();
    return { ...base, sections: [{ id: "body", parts: [...base.sections[0]!.parts, part] }] };
  }
  const path = "sections[0].parts[1]";
  const current = (part: unknown, data: MemoData = sample()) =>
    resolveRecipe(validateRecipe(recipe(part)), data, navy, undefined, "2.8.0");

  it("leaves the original unformatted specification byte-identical", () => {
    const input = validateRecipe(recipe({
      id: "grid", type: "table", columns: [35], rows: [{ id: "items", repeat: "budget", cells: [{ field: "amount" }] }],
    }));
    for (const version of [undefined, "2.7.0", "2.8.0"]) {
      const bytes = JSON.stringify(resolveRecipe(input, sample(), navy, undefined, version).spec);
      // Captured on the 2.8.0 pin before the formatting additions.
      expect(createHash("sha256").update(bytes).digest("hex")).toBe("1fd617e03ea0339d0b5801dfe300543918ef739ae2d1027e7a8ce491d78b1aed");
    }
  });

  it("emits the table, row and cell fields in their own scopes with resolved colours", () => {
    const { spec } = current(grid);
    expect(spec.document.sections[0].blocks[1]).toMatchObject({
      placement: "inline", keep_with_next: true, align: "center", outer_margin_mm: [1, 2, 3, 4],
      cell_defaults: { padding_mm: 1, vertical_align: "middle",
        borders: { left: { style: "solid", width_mm: 0.12, color: theme.colors.rule } } },
    });
    const table = spec.document.sections[0].blocks[1]!;
    if (table.type !== "table") throw new Error("Expected a grid");
    expect(table.rows[0]).toMatchObject({ header: true, height_mm: 9, cell_defaults: { fill: theme.colors.tableHead } });
    expect(table.rows.slice(1).map(row => row.cells[1]?.fill)).toEqual(Array(3).fill(theme.colors.paleMain));
    expect(matchesSpec(spec)).toBe(true);
    expect(grid.cellDefaults.borders.left.color).toBe("$rule");
  });

  it("maps tab stops and paragraph keeps without admitting undeclared component keys", () => {
    const input = { ...recipe({ id: "heading", type: "paragraph", keepWithNext: true, keepLines: false,
      content: { text: "Heading", style: "Compact" } }), styles: [style, structuredClone(style)] };
    const { spec } = resolveRecipe(validateRecipe(input), sample(), teal, undefined, "2.8.0+release");
    expect(spec.document.styles?.Compact).toEqual({
      char_width_percent: 94, letter_spacing_percent: -4, indent_first_line_mm: -2,
      tab_stops: [{ position_mm: 12, align: "decimal", leader: "dot" }],
    });
    expect(spec.document.sections[0].blocks[1]).toMatchObject({ keep_with_next: true, keep_lines: false });
    expect(matchesSpec(spec)).toBe(true);
  });

  it.each([
    ["charWidthPercent", 49], ["charWidthPercent", 201], ["charWidthPercent", 50.5],
    ["letterSpacingPercent", -51], ["letterSpacingPercent", 51], ["letterSpacingPercent", 0.1],
    ["indentFirstLineMm", -1001], ["indentFirstLineMm", 1001],
  ])("names the style property %s outside its range at %s", (key, value) => {
    refuses(() => validateRecipe({ ...minimal(), styles: [{ name: "S", [key]: value }] }),
      "recipe_invalid", "styles[0]." + key);
  });
  it.each([["align", "justify"], ["leader", "dotted"], ["positionMm", 0], ["positionMm", 1001]])(
    "identifies the invalid tab stop %s at %s", (key, value) => {
      const tabStops = [{ positionMm: 1, [key]: value }];
      refuses(() => validateRecipe({ ...minimal(), styles: [{ name: "S", tabStops }] }),
        "recipe_invalid", "styles[0].tabStops[0]." + key);
    },
  );
  it.each([
    [{ align: "justify" }, ".align"], [{ placement: "absolute" }, ".placement"],
    [{ keepWithNext: 1 }, ".keepWithNext"], [{ outerMarginMm: -1 }, ".outerMarginMm"],
    [{ outerMarginMm: [1, 1, 232, 1] }, ".outerMarginMm[2]"],
    [{ cellDefaults: { paddingMm: [1, 2] } }, ".cellDefaults.paddingMm"],
    [{ cellDefaults: { verticalAlign: "center" } }, ".cellDefaults.verticalAlign"],
    [{ cellDefaults: { borders: { top: { style: "solid", widthMm: 0.11 } } } }, ".cellDefaults.borders.top.widthMm"],
    [{ rows: [{ id: "r", cells: ["a", "b"], heightMm: 0 }] }, ".rows[0].heightMm"],
    [{ rows: [{ id: "r", cells: ["a", "b"], header: 1 }] }, ".rows[0].header"],
    [{ rows: [{ id: "r", cells: ["a", { text: "", colSpan: 0 }] }] }, ".rows[0].cells[1].colSpan"],
  ] as const)("refuses an invalid table setting at %o %s", (edit, suffix) => {
    refuses(() => validateRecipe(recipe({ ...grid, ...edit })), "recipe_invalid", path + suffix);
  });
  it.each(["#334455", "$unknown", "$constructor"])("refuses non-token or undeclared colour %s", fill => {
    refuses(() => validateRecipe(recipe({ ...grid, cellDefaults: { fill } })), "recipe_theme", path + ".cellDefaults.fill");
    const borders = { right: { style: "solid", color: fill } };
    const rows = [{ id: "r", cells: ["x", { text: "y", borders }] }];
    refuses(() => validateRecipe(recipe({ ...grid, rows })), "recipe_theme", path + ".rows[0].cells[1].borders.right.color");
    refuses(() => validateRecipe({ ...minimal(), styles: [{ name: "S", color: fill }] }), "recipe_theme", "styles[0].color");
  });

  it("checks the leading header group after empty repetitions disappear", () => {
    const rows = [
      { id: "first", repeat: "tasks", cells: ["A", "B"] },
      { id: "head", repeat: "budget", header: true, cells: ["C", "D"] },
      { id: "bodyRow", cells: ["E", "F"] },
    ];
    const run = () => current({ ...grid, rows });
    refuses(run, "recipe_invalid", path + ".rows[1].header");
    expect(run).toThrow(/grid.*row 4.*leading/i);
    expect(matchesSpec(current({ ...grid, rows }, { ...sample(), tasks: [] }).spec)).toBe(true);
    expect(matchesSpec(current({ ...grid, rows }, { ...sample(), budget: [] }).spec)).toBe(true);
  });

  it("keeps spans on one side of the expanded header boundary", () => {
    const rows = [
      { id: "top", header: true, cells: [{ text: "A", rowSpan: 2 }, "B"] },
      { id: "next", header: false, cells: ["C"] },
      { id: "rest", cells: ["D", "E"] },
    ];
    const run = () => current({ ...grid, rows });
    refuses(run, "recipe_invalid", path + ".rows[0].cells[0].rowSpan");
    expect(run).toThrow(/grid.*row 0.*header/i);
    expect(matchesSpec(current({ ...grid, rows: [rows[0], { ...rows[1], header: true }, rows[2]] }).spec)).toBe(true);
  });

  it.each([
    [{ cells: [{ text: "X", paddingMm: 6 }] }, ".rows[0].cells[0].paddingMm"],
    [{ cells: [{ text: "X", paddingMm: [4, 7, 0, 0] }] }, ".rows[0].cells[0].paddingMm"],
    [{ cellDefaults: { paddingMm: 6 }, cells: [{ text: "X", fill: "$accent" }] }, ".rows[0].cellDefaults.paddingMm"],
    [{ cellDefaults: { verticalAlign: "top" }, cells: ["X"] }, ".cellDefaults.paddingMm"],
  ] as const)("reports the source of excessive horizontal padding for %o", (row, suffix) => {
    const run = () => current({
      ...grid, columns: [10], cellDefaults: { paddingMm: 7 }, rows: [{ id: "r", repeat: "budget", ...row }],
    });
    refuses(run, "recipe_invalid", path + suffix);
    expect(run).toThrow(/padding.*width/i);
  });

  it("honours zero overrides and rounds columns and horizontal sides independently", () => {
    const rows = [
      { id: "zero", cells: [{ text: "A", paddingMm: 0 }] },
      { id: "override", cellDefaults: { paddingMm: [5, 5, 20, 20] }, cells: ["B"] },
    ];
    // A single 10 mm column leaves one unit after 5 mm on each side.
    expect(matchesSpec(current({ ...grid, columns: [10], cellDefaults: { paddingMm: 7 }, rows }).spec)).toBe(true);
    // The first column is occupied from above. Two 5 mm columns leave no unit.
    const merged = (paddingMm: number) => current({ ...grid, columns: [30, 5, 5], rows: [
      { id: "top", cells: [{ text: "A", rowSpan: 2 }, "B", "C"] },
      { id: "next", cells: [{ text: "D", colSpan: 2, paddingMm }] },
    ] });
    refuses(() => merged(5), "recipe_invalid", path + ".rows[1].cells[0].paddingMm");
    expect(matchesSpec(merged(4).spec)).toBe(true);
  });

  it("applies native default padding only when the expanded table has formatting", () => {
    const plain = { type: "table", id: "small", columns: [3.6], rows: [{ id: "first", cells: ["A"] }] };
    const last = { id: "last", repeat: "tasks", cells: [{ text: "B", fill: "$main" }] };
    const input = { ...plain, rows: [...plain.rows, last] };
    refuses(() => current(input), "recipe_invalid", path + ".rows[0].cells[0]");
    expect(matchesSpec(current(input, { ...sample(), tasks: [] }).spec)).toBe(true);
    const narrow = { ...bars, columns: [35, 3.6, 3.6, 3.6, 3.6] };
    refuses(() => current(narrow), "recipe_invalid", path + ".columns[1]");
    const data = sample();
    for (const item of data.budget) item.quantity = 0;
    expect(matchesSpec(current(narrow, data).spec)).toBe(true);
  });

  it("rejects a fully covered row after repetition with its part and expanded index", () => {
    const rows = [{ id: "line", repeat: "budget", cells: [{ text: "Span", colSpan: 2, rowSpan: 2 }] }];
    const run = () => current({ ...grid, rows });
    refuses(run, "recipe_invalid", path + ".rows[0].cells");
    expect(run).toThrow(/grid.*row 1.*covered/i);
    const good = [{ id: "a", cells: [{ text: "A", rowSpan: 2 }, "B"] }, { id: "b", cells: ["C"] }];
    expect(matchesSpec(current({ ...grid, rows: good }).spec)).toBe(true);
  });

  it("uses one scale and preserves a label for zero without drawing a bar", () => {
    const data = sample();
    data.budget[2]!.quantity = 0;
    const { spec } = current(bars, data);
    const table = spec.document.sections[0].blocks[1]!;
    if (table.type !== "table") throw new Error("Expected editable table bars");
    expect(table.rows.map(row => row.cells.length)).toEqual([5, 5, 5]);
    expect(table.rows.map(row => row.cells.filter(cell => cell.fill === navy.accent).length)).toEqual([4, 1, 0]);
    expect(table.rows[2]?.cells[0].blocks).toMatchObject([{ runs: [{ text: "Travel" }] }]);
    expect(matchesSpec(spec)).toBe(true);
  });

  it("refuses absent or negative inputs and invalid bar bindings", () => {
    for (const quantity of [undefined, -1]) {
      const data = sample();
      Object.assign(data.budget[0]!, { quantity });
      refuses(() => current(bars, data), "recipe_data", "budget[0].quantity");
    }
    for (const [key, value] of [["cellCount", 0], ["scale", 0], ["cellCount", 64]] as const) {
      refuses(() => current({ ...bars, [key]: value }), "recipe_invalid", path + "." + key);
    }
    refuses(() => current({ ...bars, valueField: "label" }), "recipe_reference", path + ".valueField");
    refuses(() => current({ ...bars, labelField: "quantity" }), "recipe_reference", path + ".labelField");
  });

  it("preserves all supported tab leaders and endpoints and emits per-cell overrides", () => {
    const tabStops = ["left", "center", "right", "decimal"].map((align, i) => ({
      align, leader: ["none", "dot", "dash", "solid"][i], positionMm: [0.01, 25, 50, 1000][i],
    }));
    const styles = [
      { name: "Small", charWidthPercent: 50, letterSpacingPercent: -50, indentFirstLineMm: -1000, tabStops },
      { name: "Large", charWidthPercent: 200, letterSpacingPercent: 50, indentFirstLineMm: 1000 },
    ];
    const cell = {
      text: "A", style: "Small", fill: "$accent", paddingMm: [2, 3, 4, 5], verticalAlign: "bottom",
      borders: { bottom: { style: "double", color: "$main", widthMm: 0.5 } },
    };
    const input = validateRecipe({
      ...recipe({ ...grid, rows: [{ id: "row", cells: [cell, "B"] }], placement: "floating", keepWithNext: false }),
      styles,
    });
    const { spec } = resolveRecipe(input, sample(), teal, undefined, "2.10.0");
    expect(spec.document.styles?.Small?.tab_stops).toEqual(tabStops.map(tab => ({
      align: tab.align, leader: tab.leader, position_mm: tab.positionMm,
    })));
    expect(spec.document.styles?.Large).toMatchObject({ char_width_percent: 200, letter_spacing_percent: 50, indent_first_line_mm: 1000 });
    const table = spec.document.sections[0].blocks[1]!;
    if (table.type !== "table") throw new Error("Expected a table");
    expect(table.placement).toBe("floating");
    expect(table.rows[0].cells[0]).toMatchObject({
      fill: teal.accent, padding_mm: [2, 3, 4, 5], vertical_align: "bottom",
      borders: { bottom: { style: "double", width_mm: 0.5, color: teal.main } },
    });
    expect(matchesSpec(spec)).toBe(true);
    table.rows[0].cells[0].fill = "bogus";
    expect(matchesSpec(spec)).toBe(false);
  });

  it("checks keep flags and table-only limits before expansion", () => {
    for (const key of ["keepLines", "keepWithNext"]) {
      refuses(() => validateRecipe(recipe({ type: "paragraph", id: "x", content: "", [key]: 1 })),
        "recipe_invalid", path + "." + key);
    }
    refuses(() => current({ ...grid, placement: "floating" }), "recipe_invalid", path + ".keepWithNext");
    refuses(() => current({ ...grid, cellDefaults: { paddingMm: 231.2 } }), "recipe_invalid", path + ".cellDefaults.paddingMm");
    refuses(() => current({ ...grid, rows: [{ id: "x", heightMm: 2001, cells: ["", ""] }] }),
      "recipe_invalid", path + ".rows[0].heightMm");
    refuses(() => current({ ...grid, rows: [{ id: "x", cells: [{ text: "", rowSpan: 2 }, ""] }] }),
      "recipe_invalid", path + ".rows[0].cells[0].rowSpan");
  });

  it("rejects bars with unequal columns, oversized values or missing shares", () => {
    refuses(() => current({ ...bars, columns: [35, 10, 9, 10, 10] }), "recipe_invalid", path + ".columns");
    refuses(() => current({ ...bars, scale: 1 }), "recipe_data", "budget[0].amount");
    refuses(() => current({ ...bars, fill: "#123456" }), "recipe_theme", path + ".fill");
    const data = sample();
    for (const item of data.budget) item.quantity = 0;
    refuses(() => current({ ...bars, valueField: "share", scale: 1 }, data), "recipe_data", "budget[0].share");
  });

  it("checks the declared engine table and does not leak visuals from disabled paragraphs", () => {
    const check = (id: string, version: string) => () => validateRecipe({
      ...recipe(grid), minimumEngine: { [id]: { version, feature: "grid" } },
    });
    refuses(check("lost", "2.8.0"), "recipe_reference", "minimumEngine.lost");
    for (const version of ["2.7.0", "2.8.0-beta", "new"]) {
      refuses(check("grid", version), "recipe_version", "minimumEngine.grid.version");
    }
    const input = validateRecipe({
      ...recipe({ type: "paragraph", id: "caption", content: "Photo", keepLines: true }),
      assets: ["photo.png"], visuals: [{ id: "photo", target: "caption", alt: "Photo", asset: "photo.png", width_mm: 10, height_mm: 10 }],
    });
    const blocked = resolveRecipe(input, sample(), navy, undefined, "2.7.0");
    expect(blocked.unavailable[0]?.reason).toMatch(/caption.*paragraph.*2[.]8[.]0/);
    expect(blocked.spec.visuals).toBeUndefined();
    expect(blocked.objectIds).not.toContain("photo");
    const supported = resolveRecipe(input, sample(), navy, undefined, "2.8.0");
    expect(supported.spec.visuals?.[0]?.id).toBe("photo");
    expect(supported.objectIds).toContain("photo");
  });

  it.each(["Compact", "Child"])("gates level-zero list typography through %s", name => {
    const input = validateRecipe({
      ...recipe({ id: "item", type: "paragraph", list: "Points", content: "First" }),
      styles: [style, { name: "Child", based_on: "Compact" }],
      lists: { Points: { kind: "bullet", levels: [{ marker: "-", style: name }] } },
    });
    const old = resolveRecipe(input, sample(), navy, undefined, "2.7.0");
    expect(old.unavailable).toMatchObject([{ id: "item", reason: expect.stringMatching(/item.*typography.*2[.]8[.]0/) }]);
    expect(old.spec.document.sections[0].blocks).toHaveLength(1);
    const supported = resolveRecipe(input, sample(), navy, undefined, "2.8.0");
    expect(supported.unavailable).toEqual([]);
    expect(supported.spec.document.sections[0].blocks[1]).toMatchObject({ list: { name: "Points" } });
    expect(supported.spec.document.styles?.Compact?.char_width_percent).toBe(94);
  });

  it("uses the explicit paragraph style before the level-zero fallback", () => {
    const input = validateRecipe({
      ...recipe({ id: "item", type: "paragraph", list: "Points", content: { text: "First", style: "Plain" } }),
      styles: [style, { name: "Plain", bold: true }],
      lists: { Points: { kind: "bullet", levels: [{ marker: "-", style: "Compact" }] } },
    });
    const result = resolveRecipe(input, sample(), navy, undefined, "2.7.0");
    expect(result.unavailable).toEqual([]);
    expect(result.spec.document.sections[0].blocks[1]).toMatchObject({ style: "Plain", list: { name: "Points" } });
  });

  it("does not gate a plain list item for typography on an unused level", () => {
    const input = validateRecipe({
      ...recipe({ id: "item", type: "paragraph", list: "Points", content: "First" }),
      styles: [style],
      lists: { Points: { kind: "bullet", levels: [{ marker: "-" }, { marker: "*", style: "Compact" }] } },
    });
    const old = resolveRecipe(input, sample(), navy, undefined, "2.7.0");
    expect(old.unavailable).toEqual([]);
    expect(old.spec.document.sections[0].blocks[1]).toMatchObject({ list: { name: "Points" } });
  });

  it("checks typography against official profiles before filtering for the host", () => {
    const body = { name: "바탕글", ...OFFICIAL_PROFILE["바탕글"] };
    const input = { ...minimal(), styles: [body] };
    expect(validateRecipe(input).styles).toEqual([body]);
    for (const change of [{ charWidthPercent: 90 }, { tabStops: [{ positionMm: 10 }] }]) {
      const redefined = { ...input, styles: [{ ...body, ...change }] };
      refuses(() => validateRecipe(redefined), "recipe_component", "styles[0]");
      for (const version of ["2.7.0", "2.8.0"]) {
        expect(() => readRecipe(redefined, theme, version)).toThrow(/redefines.*바탕글.*based_on 바탕글/);
      }
    }
    const derived = validateRecipe({ ...input, styles: [{ name: "Custom", based_on: "바탕글", charWidthPercent: 90 }] });
    const { spec } = resolveRecipe(derived, sample(), navy, undefined, "2.8.0");
    expect(spec.document.styles?.Custom?.char_width_percent).toBe(90);
    expect(spec.document.styles?.["바탕글"]).toEqual(OFFICIAL_PROFILE["바탕글"]);
  });

  it("asks for data when an available repetition is empty beside a gated part", () => {
    const repeated = { id: "line", type: "paragraph", repeat: "tasks", content: { field: "label" } };
    for (const parts of [[bars, repeated], [repeated, bars]]) {
      const input = validateRecipe({ ...minimal(), sections: [{ id: "body", parts }] });
      const run = () => resolveRecipe(input, { ...sample(), tasks: [] }, navy, undefined, "2.7.0");
      refuses(run, "recipe_data", "sections[0].parts");
      expect(run).toThrow(/supply items for repetition/);
      const result = resolveRecipe(input, sample(), navy, undefined, "2.7.0");
      expect(result.spec.document.sections[0].blocks).toHaveLength(sample().tasks.length);
      expect(result.unavailable.map(part => part.id)).toEqual(["chart"]);
    }
  });

  it("gates a single formatted part and never returns an empty region", () => {
    const input = validateRecipe({ ...minimal(), sections: [{ id: "body", parts: [bars] }] });
    const run = () => resolveRecipe(input, sample(), navy, undefined, "2.7.0");
    refuses(run, "recipe_version", "sections[0].parts");
    expect(run).toThrow(/chart.*table bars.*2[.]8[.]0/);
  });

  it("gates declared and inferred features by part without sending unformatted substitutes", () => {
    const input = validateRecipe({ ...recipe(grid), minimumEngine: { grid: { version: "2.9.0", feature: "custom grid" } } });
    for (const version of [undefined, "2.7.0", "2.8.0", "2.9.0-rc.1", "unknown"]) {
      const result = resolveRecipe(input, sample(), navy, undefined, version);
      expect(result.unavailable).toMatchObject([{ id: "grid", reason: expect.stringMatching(/grid.*custom grid.*2[.]9[.]0/) }]);
      expect(result.spec.document.sections[0].blocks).toHaveLength(1);
    }
    expect(resolveRecipe(input, sample(), navy, undefined, "2.9.0").unavailable).toEqual([]);
    const base = recipe({ type: "paragraph", id: "p2", content: { text: "Styled", style: "Child" } });
    const styled = validateRecipe({ ...base, styles: [style, { name: "Child", based_on: "Compact" }] });
    const result = resolveRecipe(styled, sample(), navy, undefined, "2.7.0");
    expect(result.unavailable[0]?.reason).toMatch(/p2.*typography.*2[.]8[.]0/);
    expect(JSON.stringify(result.spec)).not.toContain("char_width_percent");
    expect(result.spec.document.sections[0].blocks).toHaveLength(1);
  });
});

// Walk the keywords used by the two pinned documents. Keep the test offline and
// reject an unhandled keyword rather than silently ignoring a changed contract.
interface Schema {
  $ref?: string;
  $defs?: Record<string, Schema>;
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  propertyNames?: Schema;
  items?: Schema;
  oneOf?: Schema[];
  anyOf?: Schema[];
  allOf?: Schema[];
  const?: unknown;
  enum?: unknown[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  maxProperties?: number;
  minItems?: number;
  maxItems?: number;
}

function matchesSpec(value: unknown): boolean {
  function load(version: string): Schema {
    return JSON.parse(readFileSync(new URL(`../schemas/document-spec-${version}.schema.json`, import.meta.url), "utf8"));
  }
  const v1 = load("v1");
  const v2 = load("v2");
  const keywords = new Set(("$id $schema $defs $ref title description default type properties required " +
    "additionalProperties propertyNames items oneOf anyOf allOf const enum pattern minimum maximum " +
    "exclusiveMinimum minLength maxLength maxProperties minItems maxItems").split(" "));
  function check(x: unknown, s: Schema, root: Schema): boolean {
    for (const key of Object.keys(s)) if (!keywords.has(key)) throw new Error("Unhandled schema keyword " + key);
    if (s.$ref === "document-spec-v1.schema.json") return check(x, v1, v1);
    if (s.$ref) {
      const [definition, property] = s.$ref.replace(/^#\/\$defs\//, "").split("/properties/");
      const base = root.$defs?.[definition!];
      const target = property ? base?.properties?.[property] : base;
      if (!target || !check(x, target, root)) return false;
    }
    if (s.oneOf && s.oneOf.filter(branch => check(x, branch, root)).length !== 1) return false;
    if (s.anyOf && !s.anyOf.some(branch => check(x, branch, root))) return false;
    if (s.allOf && !s.allOf.every(branch => check(x, branch, root))) return false;
    if ("const" in s && x !== s.const) return false;
    if (s.enum && !s.enum.includes(x)) return false;
    const kind = x === null ? "null" : Array.isArray(x) ? "array" : typeof x;
    if (s.type && ![s.type].flat().some(t => t === kind || (t === "integer" && Number.isInteger(x)))) return false;
    if (typeof x === "number") return Number.isFinite(x) && x >= (s.minimum ?? -Infinity)
      && x <= (s.maximum ?? Infinity) && x > (s.exclusiveMinimum ?? -Infinity);
    if (typeof x === "string") return [...x].length >= (s.minLength ?? 0)
      && [...x].length <= (s.maxLength ?? Infinity) && (!s.pattern || new RegExp(s.pattern, "u").test(x));
    if (Array.isArray(x)) return x.length >= (s.minItems ?? 0) && x.length <= (s.maxItems ?? Infinity)
      && x.every(item => !s.items || check(item, s.items, root));
    if (x && typeof x === "object") {
      if (s.required?.some(key => !Object.hasOwn(x, key))) return false;
      if (Object.keys(x).length > (s.maxProperties ?? Infinity)) return false;
      return Object.entries(x).every(([key, item]) => {
        if (s.propertyNames && !check(key, s.propertyNames, root)) return false;
        const rule = s.properties && Object.hasOwn(s.properties, key) ? s.properties[key] : s.additionalProperties;
        return typeof rule === "object" ? check(item, rule, root) : rule !== false;
      });
    }
    return true;
  }
  return check(value, v2, v2);
}

it("matches both pinned schemas and rejects extra v2 keys and an invalid nested v1 block", () => {
  const { spec } = resolveRecipe(MEMO_RECIPE, sample(), navy);
  expect(matchesSpec(spec)).toBe(true);
  expect(matchesSpec({ ...spec, unsupported: true })).toBe(false);
  const grid = spec.document.sections[0].blocks.find(b => b.type === "table");
  expect(grid).toBeDefined();
  grid!.columns[0].width_mm = -1;
  expect(matchesSpec(spec)).toBe(false);
});
