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

export function refuse(code: RecipeErrorCode, field: string, reason: string): never {
  throw new RecipeError(code, field, reason);
}

export function record(
  value: unknown, field: string, keys?: readonly string[], code: RecipeErrorCode = "recipe_invalid",
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    refuse(code, field, "expected a JSON object");
  }
  if (keys) for (const key of Object.keys(value)) {
    if (!keys.includes(key)) refuse(code, `${field}.${key}`, "unknown field");
  }
}

export function array(
  value: unknown, field: string, max: number, code: RecipeErrorCode = "recipe_invalid",
): asserts value is unknown[] {
  if (!Array.isArray(value)) refuse(code, field, "expected an array");
  if (value.length > max) refuse("recipe_limit", field, `at most ${max} entries`);
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) refuse(code, `${field}[${i}]`, "missing array element");
  }
}

export function label(
  value: unknown, field: string, code: RecipeErrorCode = "recipe_invalid",
): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > 32768) {
    refuse(code, field, "expected nonblank text up to 32768 characters");
  }
}

export function identifier(
  value: unknown, field: string, seen?: Set<string>,
): asserts value is string {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value)) {
    refuse("recipe_invalid", field, "expected an ASCII identifier of 1 to 64 characters");
  }
  if (seen?.has(value)) refuse("recipe_duplicate", field, `duplicate id ${value}`);
  seen?.add(value);
}

export function bounded(
  value: unknown, field: string, min: number, max: number, code: RecipeErrorCode = "recipe_invalid",
): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    refuse(code, field, `expected a finite number in [${min}, ${max}]`);
  }
}
