export type RecipeErrorCode =
  | "recipe_invalid"
  | "recipe_version"
  | "recipe_data"
  | "recipe_reference"
  | "recipe_duplicate"
  | "recipe_theme"
  | "recipe_limit"
  | "recipe_component";

export class RecipeError extends Error {
  constructor(
    readonly code: RecipeErrorCode,
    readonly field: string,
    readonly reason: string,
  ) {
    super(`recipes: ${field}: ${reason}`);
    this.name = "RecipeError";
  }
}

export function refuse(code: RecipeErrorCode, field: string, cause: string, remedy: string): never {
  throw new RecipeError(code, field, `${cause}. ${remedy}, then retry`);
}

export function record(
  value: unknown, field: string, keys?: readonly string[], code: RecipeErrorCode = "recipe_invalid",
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    refuse(code, field, "expected a JSON object", "Supply the named fields in an object");
  }
  if (keys) for (const key of Object.keys(value)) {
    if (!keys.includes(key)) refuse(code, `${field}.${key}`, "unknown field", "Remove this key or use a declared field name");
  }
}

/**
 * An array of at most `max` entries, refused with the caller's `code`.
 *
 * Shape failures keep the caller's `code`: a malformed recipe definition stays
 * `recipe_invalid`, as it was before the data split. The limit branch is the one
 * that split, because a memo whose item array runs past its allowance is a data
 * mistake and has to route to the data form, while a definition over its own
 * allowance stays `recipe_limit`.
 */
export function array(
  value: unknown, field: string, max: number, code: RecipeErrorCode = "recipe_invalid",
): asserts value is unknown[] {
  if (!Array.isArray(value)) refuse(code, field, "expected an array", "Supply an ordered JSON array");
  if (value.length > max) {
    refuse(code === "recipe_data" ? "recipe_data" : "recipe_limit", field,
      `${value.length} entries exceed the limit of ${max}`, "Remove excess entries");
  }
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) refuse(code, `${field}[${i}]`, "missing array element", "Fill the gap or remove the empty slot");
  }
}

/** Match component parameter rules before expansion loses the source field. */
export function inputText(
  value: unknown, field: string, code: RecipeErrorCode = "recipe_invalid",
): asserts value is string {
  if (typeof value !== "string") refuse(code, field, "expected text", "Supply a string");
  // Tabs and line breaks survive substitution. A lone CR is not a line break.
  const invalid = /(?!\t|\n|\r\n)\p{Cc}/u.exec(value);
  if (invalid) {
    const point = invalid[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
    refuse(code, field, "unsupported control character U+" + point, "Remove it or replace it with a line break");
  }
}

export function label(
  value: unknown, field: string, code: RecipeErrorCode = "recipe_invalid",
): asserts value is string {
  if (code === "recipe_data") inputText(value, field, code);
  if (typeof value !== "string" || !value.trim() || value.length > 32768) {
    refuse(code, field, "missing, blank or oversized text", "Enter 1 to 32768 characters including non-whitespace text");
  }
}

export function identifier(
  value: unknown, field: string, seen?: Set<string>, code: RecipeErrorCode = "recipe_invalid",
): asserts value is string {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)) {
    refuse(code, field, "invalid identifier",
      "Use 1 to 64 ASCII letters, digits, underscores or hyphens, starting with a letter");
  }
  if (seen?.has(value)) {
    // A collision between ids the memo carries is a data mistake; one between
    // ids the definition itself declares keeps `recipe_duplicate`.
    refuse(code === "recipe_data" ? "recipe_data" : "recipe_duplicate", field,
      `duplicate id ${value}`, "Choose an unused id");
  }
  seen?.add(value);
}

export function bounded(
  value: unknown, field: string, min: number, max: number, code: RecipeErrorCode = "recipe_invalid",
): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    const range = max !== Number.MAX_VALUE ? ` between ${min} and ${max}` : min === 0 ? " of zero or more" : "";
    refuse(code, field, "missing, non-finite or out-of-range number", "Enter a finite number" + range);
  }
}
