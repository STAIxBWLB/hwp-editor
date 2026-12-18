/** New-document authoring only. Recipes are never passed to insert_blocks. */
import type { DocumentSpecV2 } from "./spec.js";
import type { Style, Visual } from "./generated/document-spec-v2.js";
import { deepFreeze } from "./profiles.js";
import { checkContrast, deriveTheme, type DocumentPalette, type ThemeWarning } from "./themes.js";
import { readRecipe, RECIPE_LIMITS, validateRecipe, type Recipe, type UnavailablePart } from "./recipes/contract.js";
import { deriveMemo, type DerivedMemo, type MemoData, type MemoWarning } from "./recipes/data.js";
import { expand } from "./recipes/expand.js";
import { refuse } from "./recipes/guards.js";
import memo from "./recipes/memo.json";

export { RecipeError, type RecipeErrorCode } from "./recipes/guards.js";
export { RECIPE_LIMITS, validateRecipe, type Recipe, type RecipePart, type UnavailablePart } from "./recipes/contract.js";
export {
  deriveMemo, MAX_REPETITIONS, type BudgetItem, type DerivedMemo, type MemoData, type MemoTask, type MemoWarning,
} from "./recipes/data.js";

export const MEMO_RECIPE = deepFreeze(validateRecipe(memo));

export interface ResolvedRecipe {
  spec: DocumentSpecV2;
  derived: DerivedMemo;
  warnings: (MemoWarning | ThemeWarning)[];
  unavailable: UnavailablePart[];
  objectIds: string[];
}

function styleWarnings(
  styles: Record<string, Style | undefined>, fonts?: readonly string[],
): ThemeWarning[] {
  const warnings: ThemeWarning[] = [];
  const available = fonts && new Set(fonts);
  for (const [name, style] of Object.entries(styles)) {
    if (!style) continue;
    // The component resolver has already checked the inheritance graph.
    let color = style.color;
    let background = style.background;
    for (let base = style.based_on; base; base = styles[base]?.based_on) {
      color ??= styles[base]?.color;
      background ??= styles[base]?.background;
    }
    if (color || background) checkContrast(warnings, "styles." + name, color ?? "#000000", background);
    if (available && style.font_family && !available.has(style.font_family)) {
      warnings.push({ code: "missing_font", field: `styles.${name}.font_family`, value: style.font_family });
    }
  }
  return warnings;
}

/** The caller may supply the host's font inventory. Omission means availability is unknown. */
export function resolveRecipe(
  input: Recipe, data: MemoData, palette: DocumentPalette, availableFonts?: readonly string[],
): ResolvedRecipe {
  const theme = deriveTheme(palette);
  const { recipe, declarations } = readRecipe(input, theme);
  const derived = deriveMemo(data, theme);
  const { sections, targets, stripHeadings, objectIds, unavailable } = expand(recipe, data, derived);
  // The engine attaches visuals before it applies strips and then skips every heading that
  // carries a picture, so a visual on a would-be strip suppresses that strip. Only a numbered
  // heading strips at all, so this reads the rendered text that expand() saw.
  const recipeWarnings: MemoWarning[] = recipe.sectionStrips === true
    ? (recipe.visuals ?? []).flatMap((visual, index) => stripHeadings.has(visual.target)
      ? [{ code: "visual_on_strip_heading" as const, field: `visuals[${index}].target` }] : [])
    : [];
  const visuals = recipe.visuals?.map((visual, index): Visual => {
    const location = targets.get(visual.target);
    if (!location) refuse("recipe_reference", `visuals[${index}].target`, "no such expanded body paragraph",
      "Choose a body paragraph id or a partId:itemId pair present after repetition");
    return {
      id: visual.id, location: { ...location }, alt: visual.alt as Visual["alt"],
      width_mm: visual.width_mm, height_mm: visual.height_mm,
      policy: { hwpx: "required_native", hwp: "required_native" },
      content: { type: "image", path: visual.asset },
    };
  });
  const spec: DocumentSpecV2 = {
    version: "2.0",
    document: {
      ...declarations, page: { ...recipe.page },
      sections: sections as DocumentSpecV2["document"]["sections"],
    },
    ...(recipe.sectionStrips && { report_blocks: { section_strips: true } }),
    ...(visuals?.length && { visuals }),
  };
  if (new TextEncoder().encode(JSON.stringify(spec)).length > RECIPE_LIMITS.bytes) {
    refuse("recipe_limit", "bytes", "expanded JSON exceeds the 4 MiB compose limit",
      "Shorten text or remove repeated rows and paragraphs");
  }
  return {
    spec, derived, objectIds, unavailable,
    warnings: [
      ...recipeWarnings, ...derived.warnings, ...theme.warnings,
      ...styleWarnings(declarations.styles ?? {}, availableFonts),
    ],
  };
}
