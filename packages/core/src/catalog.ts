/**
 * The form catalogue: the document kinds this project ships, in one versioned,
 * data-only manifest, plus the pure functions that validate, order and search
 * it and that check a fixed form's field mapping against the slots discovered
 * in its blank.
 *
 * The manifest itself is `catalog/manifest.json`, shipped beside the built
 * files the way `schemas/` is, and it is deliberately NOT imported here: a
 * host loads that file however it likes (a bundler JSON import, `readFile`, a
 * fetch from a CDN) and hands the parsed value to `validateCatalog`. Keeping
 * the JSON out of this module is what keeps `packages/core` free of a
 * 120 KB build-time dependency and lets a host pin or override the catalogue
 * without rebuilding the package.
 *
 * Two kinds of entry, because they carry different promises:
 *
 * - `fixed` — one of the 29 official HWPX forms. The entry carries the
 *   SHA-256 of the two files it points at (a one-page sample and the blank),
 *   and an ordered `fields` list mapping every slot in the blank onto a stable
 *   field id with the section, row and column a host renders. `fill` is among
 *   its actions, so a host may offer to fill it.
 * - `designed` — one of the seven kinds that has no HWPX form, only a
 *   description and a page count. It carries no assets and no field mapping,
 *   and `preview` is its only action: nothing here promises a file or an edit.
 *
 * Asset paths in the manifest are package-relative (`catalog/forms/...`), so
 * `validateCatalog` refuses anything absolute, anything with `..`, and
 * anything with a URL scheme. That check is not decoration: the manifest is
 * data a host resolves into file paths, and a catalogue entry is a value an
 * operator may edit without a code review.
 */

/** The contract name every manifest declares, so a host can reject a stranger. */
export const CATALOG_CONTRACT = "hwp-form-catalog";

/**
 * The only catalogue version this module reads. A manifest declaring another
 * one is refused rather than best-effort parsed: the entries below are a
 * published shape, and a later version may move a field whose absence would
 * silently read as "no slots".
 */
export const CATALOG_VERSION = 1;

/** Whether a kind has a shipped HWPX form (`fixed`) or only a description. */
export type CatalogVariant = "designed" | "fixed";

/** What a host may offer for an entry. */
export type CatalogAction =
  | "preview"
  | "download-sample"
  | "download-blank"
  | "fill";

/**
 * One slot of a fixed form, as a host addresses it.
 *
 * `section` is the Korean heading the field sits under, in the form's own
 * words (`문서 정보` and `결재` for the two unheaded tables); `row` and
 * `column` are 1-based cell coordinates inside that section's table, or
 * `null` for a paragraph field. `slot` is the key the engine reports for that
 * cell through `ahwp slots`, which is the name a fill call uses, and `id` is
 * the stable handle a host stores instead: the engine's keys carry table and
 * cell numbers that a revision may renumber, while `id` is what a UI binds to.
 */
export interface CatalogField {
  /** Stable field handle, unique within the entry (`title`, `body-1`, `t4-r1c1`). */
  id: string;
  /** The Korean heading the field sits under. */
  section: string;
  /** 1-based row inside the section's table, or null for a paragraph field. */
  row: number | null;
  /** 1-based column inside that row, or null for a paragraph field. */
  column: number | null;
  /** The engine's slot key for this cell, exactly as `ahwp slots` reports it. */
  slot: string;
  /**
   * Whether a fill that leaves this slot empty is incomplete. True for the
   * document title and the identity block (`문서 정보`) — a form without them
   * has no subject or no sender — and false for prose, tables and the
   * approval line, which are legitimately left open on a draft.
   */
  required: boolean;
}

/** One shipped HWPX file and the hash a host verifies it against. */
export interface CatalogAsset {
  /** Package-relative path: `catalog/forms/<id>-blank.hwpx`. */
  path: string;
  /** Lowercase hex SHA-256 of the file's bytes. */
  sha256: string;
}

/** The two files a fixed form ships. */
export interface CatalogAssets {
  /** A filled, one-page example of the form. */
  sample: CatalogAsset;
  /** The blank form itself, carrying every slot in `fields`. */
  blank: CatalogAsset;
}

/** One document kind. */
export interface CatalogEntry {
  /** Stable ASCII id, unique across the catalogue (`minutes`, `mouproposal`). */
  id: string;
  /** The group this kind is filed under; must be one of `CatalogGroup.id`. */
  groupId: string;
  /** Position in the catalogue's global order, 1-based and unique. */
  rank: number;
  /** Korean name, as the catalogue shows it. */
  name: string;
  /** A short example title, in the register the shipped samples use. */
  exampleTitle: string;
  /**
   * Extra terms a search may match, beyond `name`: the everyday word for the
   * form (`공문`, `품의`), its abbreviation (`MOU`, `TOR`) and English names.
   */
  aliases: string[];
  /** Page count of the described document. Present on `designed` entries only. */
  pageCount?: number;
  variant: CatalogVariant;
  /** The form's revision number, bumped when its slots change. */
  revision: number;
  /** What a host may offer. Fixed entries carry all four; designed, `preview`. */
  actions: CatalogAction[];
  /** Present on `fixed` entries only. */
  assets?: CatalogAssets;
  /** Present on `fixed` entries only, one per slot in the blank, in order. */
  fields?: CatalogField[];
}

/** A group in the catalogue's left rail. */
export interface CatalogGroup {
  /** Stable ASCII id (`meetings`, `approvals`). */
  id: string;
  /** Korean group name. */
  name: string;
  /** 1-based display position, unique across the groups. */
  order: number;
}

/** A parsed `catalog/manifest.json`, as `validateCatalog` returns it. */
export interface CatalogManifest {
  contract: typeof CATALOG_CONTRACT;
  version: number;
  groups: CatalogGroup[];
  entries: CatalogEntry[];
}

/** Why a catalogue was refused. */
export type CatalogErrorCode =
  /** A shape, type or field-set problem the other codes do not name. */
  | "catalog_invalid"
  /** A contract or version this module does not read. */
  | "catalog_version"
  /** An id, rank, order, field id or slot key that appears twice. */
  | "catalog_duplicate"
  /** Ranks are not a permutation of 1..entries.length. */
  | "catalog_rank"
  /** An unknown group, or a group nothing is filed under. */
  | "catalog_group"
  /** An absolute path, a `..` segment, or a URL where a relative path belongs. */
  | "catalog_path"
  /** A SHA-256 that is not 64 lowercase hex characters. */
  | "catalog_hash"
  /** A blank's discovered slots do not match the entry's mapping. */
  | "catalog_fields";

/**
 * A catalogue refusal, carrying the parts a host localizes. `message` keeps
 * the one-line form a log wants; `reason` is the same text without the
 * `catalog:` prefix, so a localized frame can wrap it.
 */
export class CatalogError extends Error {
  readonly code: CatalogErrorCode;
  /** The entry or group id the failure is about, or `manifest`. */
  readonly source: string;
  /** The failing field path inside that source; empty when the source is it. */
  readonly field: string;
  /** The reason alone, without the source and field prefix. */
  readonly reason: string;
  /** The offending value, when the field path does not already spell it. */
  readonly value: string;

  constructor(
    code: CatalogErrorCode,
    source: string,
    field: string,
    reason: string,
    value = "",
  ) {
    super(`catalog: ${field === "" ? source : `${source}: ${field}`}: ${reason}`);
    this.name = "CatalogError";
    this.code = code;
    this.source = source;
    this.field = field;
    this.reason = reason;
    this.value = value;
  }
}

/** Narrow an untrusted throw to a catalogue refusal. */
export function isCatalogError(value: unknown): value is CatalogError {
  return value instanceof CatalogError;
}

function refuse(
  code: CatalogErrorCode,
  source: string,
  field: string,
  reason: string,
  value = "",
): never {
  throw new CatalogError(code, source, field, reason, value);
}

const ACTIONS: ReadonlySet<string> = new Set<CatalogAction>([
  "preview",
  "download-sample",
  "download-blank",
  "fill",
]);

const FIXED_ACTIONS: readonly CatalogAction[] = [
  "preview",
  "download-sample",
  "download-blank",
  "fill",
];

/**
 * Ids are ASCII and lowercase so a path built from one cannot escape, and a
 * hyphen joins the parts of a field id (`approval-1`, `t4-r1c1`).
 */
const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
/** `http:`, `data:`, `file:` — any scheme means the path is not package-relative. */
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/u;

function asObject(raw: unknown, source: string, field: string): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    refuse("catalog_invalid", source, field, "expected an object", typeof raw);
  }
  return raw as Record<string, unknown>;
}

function asArray(raw: unknown, source: string, field: string): unknown[] {
  if (!Array.isArray(raw)) {
    refuse("catalog_invalid", source, field, "expected an array", typeof raw);
  }
  return raw;
}

function asString(raw: unknown, source: string, field: string): string {
  if (typeof raw !== "string" || raw === "") {
    refuse("catalog_invalid", source, field, "expected a non-empty string", typeof raw);
  }
  return raw;
}

/** A positive integer: what rank, page count, revision, order and coordinates are. */
function asPositiveInt(raw: unknown, source: string, field: string): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    refuse("catalog_invalid", source, field, "expected a positive integer", String(raw));
  }
  return raw;
}

function asIndex(raw: unknown, source: string, field: string): number | null {
  if (raw === null) return null;
  return asPositiveInt(raw, source, field);
}

/**
 * Whether an asset path stays inside the package: relative, no `..`, no
 * backslash, no empty segment, no scheme. A query or fragment would survive
 * resolution as part of the filename, so neither is allowed either.
 */
function isSafePath(path: string): boolean {
  if (path === "" || SCHEME.test(path)) return false;
  if (path.includes("\\") || path.includes("?") || path.includes("#")) return false;
  return path.split("/").every(segment => segment !== "" && segment !== "." && segment !== "..");
}

function readAsset(raw: unknown, entry: string, field: string): CatalogAsset {
  const asset = asObject(raw, entry, field);
  const path = asString(asset["path"], entry, `${field}.path`);
  if (!isSafePath(path)) {
    refuse("catalog_path", entry, `${field}.path`, "expected a package-relative path", path);
  }
  const sha256 = asString(asset["sha256"], entry, `${field}.sha256`);
  if (!SHA256.test(sha256)) {
    refuse("catalog_hash", entry, `${field}.sha256`, "expected 64 lowercase hex characters", sha256);
  }
  return { path, sha256 };
}

function readField(raw: unknown, entry: string, index: number): CatalogField {
  const field = `${"fields"}[${index}]`;
  const item = asObject(raw, entry, field);
  const id = asString(item["id"], entry, `${field}.id`);
  if (!ID.test(id)) {
    refuse("catalog_invalid", entry, `${field}.id`, "expected a lowercase ASCII id", id);
  }
  const section = asString(item["section"], entry, `${field}.section`);
  const slot = asString(item["slot"], entry, `${field}.slot`);
  const row = asIndex(item["row"], entry, `${field}.row`);
  const column = asIndex(item["column"], entry, `${field}.column`);
  if ((row === null) !== (column === null)) {
    // A cell has both coordinates; a paragraph has neither. Half a pair would
    // send a host looking for a table it cannot name.
    refuse("catalog_invalid", entry, field, "row and column must be both set or both null", id);
  }
  const required = item["required"];
  if (typeof required !== "boolean") {
    refuse("catalog_invalid", entry, `${field}.required`, "expected a boolean", typeof required);
  }
  return { id, section, row, column, slot, required };
}

function readActions(raw: unknown, entry: string): CatalogAction[] {
  const list = asArray(raw, entry, "actions");
  if (list.length === 0) {
    refuse("catalog_invalid", entry, "actions", "expected at least one action");
  }
  const seen = new Set<string>();
  const actions: CatalogAction[] = [];
  for (const [index, value] of list.entries()) {
    const action = asString(value, entry, `actions[${index}]`);
    if (!ACTIONS.has(action)) {
      refuse("catalog_invalid", entry, `actions[${index}]`, "unknown action", action);
    }
    if (seen.has(action)) {
      refuse("catalog_duplicate", entry, `actions[${index}]`, "this action is listed twice", action);
    }
    seen.add(action);
    actions.push(action as CatalogAction);
  }
  return actions;
}

function readEntry(raw: unknown, index: number, groupIds: ReadonlySet<string>): CatalogEntry {
  const at = `entries[${index}]`;
  const item = asObject(raw, "manifest", at);
  const id = asString(item["id"], "manifest", `${at}.id`);
  if (!ID.test(id)) {
    refuse("catalog_invalid", id, "id", "expected a lowercase ASCII id", id);
  }
  const groupId = asString(item["groupId"], id, "groupId");
  if (!groupIds.has(groupId)) {
    refuse("catalog_group", id, "groupId", "no such group", groupId);
  }
  const rank = asPositiveInt(item["rank"], id, "rank");
  const name = asString(item["name"], id, "name");
  const exampleTitle = asString(item["exampleTitle"], id, "exampleTitle");
  const aliases = asArray(item["aliases"], id, "aliases").map((value, alias) =>
    asString(value, id, `aliases[${alias}]`),
  );
  const revision = asPositiveInt(item["revision"], id, "revision");
  const variant = item["variant"];
  if (variant !== "fixed" && variant !== "designed") {
    refuse("catalog_invalid", id, "variant", "expected fixed or designed", String(variant));
  }
  const actions = readActions(item["actions"], id);
  if (variant === "fixed") {
    for (const action of FIXED_ACTIONS) {
      if (!actions.includes(action)) {
        refuse("catalog_invalid", id, "actions", "a fixed form must offer every action", action);
      }
    }
  } else if (actions.length !== 1 || actions[0] !== "preview") {
    // A designed kind ships no file, so nothing may promise a download or a fill.
    refuse("catalog_invalid", id, "actions", "a designed kind offers preview only");
  }

  const entry: CatalogEntry = {
    id, groupId, rank, name, exampleTitle, aliases, variant, revision, actions,
  };

  if (variant === "fixed") {
    if (item["pageCount"] !== undefined) {
      // How many pages a blank runs to is a fact about a render and its fonts,
      // not about the file, so the manifest does not claim one.
      refuse("catalog_invalid", id, "pageCount", "a fixed form carries no page count");
    }
    const assets = asObject(item["assets"], id, "assets");
    entry.assets = {
      sample: readAsset(assets["sample"], id, "assets.sample"),
      blank: readAsset(assets["blank"], id, "assets.blank"),
    };
    if (entry.assets.sample.path === entry.assets.blank.path) {
      refuse("catalog_invalid", id, "assets", "sample and blank must be different files");
    }
    const raw = asArray(item["fields"], id, "fields");
    if (raw.length === 0) {
      refuse("catalog_invalid", id, "fields", "a fixed form maps at least one field");
    }
    const fields = raw.map((value, field) => readField(value, id, field));
    const fieldIds = new Set<string>();
    const slots = new Set<string>();
    for (const field of fields) {
      if (fieldIds.has(field.id)) {
        refuse("catalog_duplicate", id, "fields", "this field id appears twice", field.id);
      }
      fieldIds.add(field.id);
      if (slots.has(field.slot)) {
        // Two cells claiming one slot cannot both be filled: the engine keys a
        // fill by slot name, so the second write would land twice in one place.
        refuse("catalog_duplicate", id, "fields", "this slot key appears twice", field.slot);
      }
      slots.add(field.slot);
    }
    entry.fields = fields;
    return entry;
  }

  if (item["assets"] !== undefined || item["fields"] !== undefined) {
    refuse("catalog_invalid", id, "variant", "a designed kind carries no assets or fields");
  }
  entry.pageCount = asPositiveInt(item["pageCount"], id, "pageCount");
  return entry;
}

function readGroups(raw: unknown): CatalogGroup[] {
  const list = asArray(raw, "manifest", "groups");
  if (list.length === 0) {
    refuse("catalog_invalid", "manifest", "groups", "expected at least one group");
  }
  const groups: CatalogGroup[] = [];
  const ids = new Set<string>();
  const orders = new Set<number>();
  for (const [index, value] of list.entries()) {
    const at = `groups[${index}]`;
    const item = asObject(value, "manifest", at);
    const id = asString(item["id"], "manifest", `${at}.id`);
    if (!ID.test(id)) {
      refuse("catalog_invalid", id, "id", "expected a lowercase ASCII id", id);
    }
    if (ids.has(id)) {
      refuse("catalog_duplicate", id, "id", "this group id appears twice", id);
    }
    ids.add(id);
    const name = asString(item["name"], id, "name");
    const order = asPositiveInt(item["order"], id, "order");
    if (orders.has(order)) {
      refuse("catalog_duplicate", id, "order", "this group order appears twice", String(order));
    }
    orders.add(order);
    groups.push({ id, name, order });
  }
  return groups;
}

/**
 * Validate a parsed `catalog/manifest.json` and return it with only the
 * declared fields, in the declared types.
 *
 * The checks are the ones a host's correctness depends on: a unique id per
 * kind and per group, a rank that is a permutation of 1..n (so the rail has no
 * hole and no tie), every entry filed in a group that exists and no group left
 * empty, asset paths that stay inside the package, hashes in SHA-256 form, and
 * — per fixed form — unique field ids and unique slot keys.
 *
 * `raw` is `unknown` on purpose: this is the boundary where JSON becomes a
 * manifest, and the caller is a host that just parsed a file.
 */
export function validateCatalog(raw: unknown): CatalogManifest {
  const manifest = asObject(raw, "manifest", "");
  const contract = manifest["contract"];
  if (contract !== CATALOG_CONTRACT) {
    refuse("catalog_invalid", "manifest", "contract", "not a form catalogue", String(contract));
  }
  const version = manifest["version"];
  if (version !== CATALOG_VERSION) {
    refuse("catalog_version", "manifest", "version",
      `this module reads version ${CATALOG_VERSION}`, String(version));
  }

  const groups = readGroups(manifest["groups"]);
  const groupIds = new Set(groups.map(group => group.id));
  const rows = asArray(manifest["entries"], "manifest", "entries");
  if (rows.length === 0) {
    refuse("catalog_invalid", "manifest", "entries", "expected at least one entry");
  }

  const entries: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (const [index, value] of rows.entries()) {
    const entry = readEntry(value, index, groupIds);
    if (seen.has(entry.id)) {
      refuse("catalog_duplicate", entry.id, "id", "this entry id appears twice", entry.id);
    }
    seen.add(entry.id);
    entries.push(entry);
  }

  const ranks = entries.map(entry => entry.rank).sort((a, b) => a - b);
  for (const [index, rank] of ranks.entries()) {
    if (rank !== index + 1) {
      refuse("catalog_rank", "manifest", "entries",
        `ranks must be 1..${entries.length}; rank ${index + 1} is missing`,
        String(rank));
    }
  }

  const used = new Set(entries.map(entry => entry.groupId));
  for (const group of groups) {
    if (!used.has(group.id)) {
      refuse("catalog_group", group.id, "entries", "no entry is filed under this group");
    }
  }

  return { contract: CATALOG_CONTRACT, version: CATALOG_VERSION, groups, entries };
}

/**
 * The catalogue in global rank order, optionally narrowed to one group.
 *
 * Rank order is the whole order: the left rail lists the groups, and inside
 * one group the kinds keep their global positions. An unknown `groupId` yields
 * an empty list rather than a refusal — it is a query, and the manifest it was
 * read from already had to pass `validateCatalog`.
 */
export function catalogOrder(manifest: CatalogManifest, groupId?: string): CatalogEntry[] {
  const ordered = [...manifest.entries].sort((left, right) => left.rank - right.rank);
  return groupId === undefined ? ordered : ordered.filter(entry => entry.groupId === groupId);
}

/**
 * Fold a search term the way the catalogue compares it: full-width characters
 * to ASCII, case ignored, and every space and punctuation mark removed. Korean
 * is written with and without spaces in equal measure (`업무 노트` and
 * `업무노트` are the same query), and a middle dot or a hyphen must not decide
 * whether a kind is found.
 */
function foldSearchTerm(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * The entries whose name or aliases contain `query`, in global rank order.
 *
 * Filtering only: the order is `catalogOrder`'s, never a score, so a result
 * list never reshuffles between two keystrokes and the rail's positions stay
 * meaningful. An empty query (or one that folds to nothing) is the full order,
 * which is what an empty search box shows.
 *
 * Every group is searched. Narrowing to a group is the caller's own filter:
 * `searchCatalog(manifest, query).filter(entry => entry.groupId === id)`.
 */
export function searchCatalog(manifest: CatalogManifest, query: string): CatalogEntry[] {
  const needle = foldSearchTerm(query);
  const ordered = catalogOrder(manifest);
  if (needle === "") return ordered;
  return ordered.filter(entry =>
    foldSearchTerm(entry.name).includes(needle) ||
    entry.aliases.some(alias => foldSearchTerm(alias).includes(needle)),
  );
}

/**
 * Check a fixed entry's field mapping against the slot names discovered in its
 * blank, and refuse the first way the two disagree.
 *
 * Three refusals, each naming what to fix: a name discovered twice (the engine
 * would fill one cell twice), a manifest field with no slot in the blank (the
 * mapping describes a form that is not this file), and a discovered slot with
 * no manifest field (the file gained a slot the mapping does not address).
 * Comparison is set equality on slot names, so the order the engine reports
 * them in does not matter — the mapping's own order is the host's layout.
 */
export function checkCatalogFields(entry: CatalogEntry, slotNames: readonly string[]): void {
  if (entry.variant !== "fixed" || entry.fields === undefined || entry.fields.length === 0) {
    refuse("catalog_fields", entry.id, "variant", "a designed kind has no field mapping");
  }
  const discovered = new Set<string>();
  for (const name of slotNames) {
    if (name === "") {
      refuse("catalog_fields", entry.id, "fields", "the blank reports a slot with no name");
    }
    if (discovered.has(name)) {
      refuse("catalog_fields", entry.id, "fields",
        `the blank reports this slot name twice: ${name}`, name);
    }
    discovered.add(name);
  }

  const mapped = new Set(entry.fields.map(field => field.slot));
  const missing = entry.fields.map(field => field.slot).filter(slot => !discovered.has(slot));
  if (missing.length > 0) {
    refuse("catalog_fields", entry.id, "fields",
      `the mapping names slots this blank does not carry: ${missing.join(", ")}`, missing.join(", "));
  }
  const extra = [...discovered].filter(slot => !mapped.has(slot));
  if (extra.length > 0) {
    refuse("catalog_fields", entry.id, "fields",
      `the blank carries slots this mapping does not address: ${extra.join(", ")}`, extra.join(", "));
  }
}

/**
 * The lowercase hex SHA-256 of a file's bytes.
 *
 * Web Crypto on purpose: the same call works in a browser (`crypto.subtle`)
 * and in Node 18+, so a host verifies a downloaded asset against the manifest
 * without pulling in `node:crypto` or a bundler shim.
 */
export async function catalogAssetSha256(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  // `digest` takes an `ArrayBuffer`-backed view only, and a caller's
  // `Uint8Array` may sit on a `SharedArrayBuffer`; one copy settles both.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Whether these bytes are the file the manifest promised. A host calls this
 * after downloading an asset and refuses to show a mismatch; the catalogue
 * itself never fetches anything.
 */
export async function verifyCatalogAsset(
  asset: CatalogAsset,
  bytes: ArrayBuffer | Uint8Array,
): Promise<boolean> {
  return (await catalogAssetSha256(bytes)) === asset.sha256;
}
