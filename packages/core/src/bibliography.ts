import { HwpEngineError } from "./errors.js";
import type { DocumentHandle } from "./engine.js";
import { paperBuildVersionSupported } from "./paper-build.js";

/** Optional paper inputs a host can advertise in `Capabilities.paperFeatures`. */
export const PAPER_FEATURES = ["bibliography", "math", "venue-lint"] as const;
export type PaperFeature = (typeof PAPER_FEATURES)[number];

/** The known features a host may offer: none below the paper-build floor or without an advertisement. */
export function supportedPaperFeatures(raw: unknown, version: string): PaperFeature[] {
  if (!Array.isArray(raw) || !paperBuildVersionSupported(version)) return [];
  return PAPER_FEATURES.filter(feature => raw.includes(feature));
}

export const MAX_BIBLIOGRAPHY_BYTES = 4 * 1024 * 1024;
export const BIBLIOGRAPHY_EXTENSIONS = [".bib", ".json", ".csljson"] as const;

/** The extension that tells the engine the format, or null for a name it would refuse. */
export function bibliographyExtension(name: string): (typeof BIBLIOGRAPHY_EXTENSIONS)[number] | null {
  return BIBLIOGRAPHY_EXTENSIONS.find(extension => name.toLowerCase().endsWith(extension)) ?? null;
}

function invalid(message: string): never {
  throw new HwpEngineError("bad_request", `${message}; select a BibTeX (.bib) or CSL-JSON (.json, .csljson) file and retry.`);
}

/** Check the name and size. The engine judges the contents. */
export function validateBibliography(file: DocumentHandle): void {
  if (file === null || typeof file !== "object" || typeof file.name !== "string" || !(file.data instanceof Uint8Array)) invalid("a bibliography requires a name and Uint8Array data");
  if (bibliographyExtension(file.name) === null) invalid("the bibliography extension must be .bib, .json or .csljson");
  if (file.data.length === 0) invalid("the bibliography file is empty");
  if (file.data.length > MAX_BIBLIOGRAPHY_BYTES) invalid(`the bibliography exceeds ${MAX_BIBLIOGRAPHY_BYTES} bytes`);
}

/** The engine reads these prefixes as labels of the paper, never as citations. */
const RESERVED_LABEL = /^(?:fig|tbl|eq|sec):/;

export interface BibliographyEntry {
  key: string;
  /** From CSL-JSON only. */
  title?: string;
}

/**
 * Whether agent-hwp 2.7.0 accepts the key. It refuses the whole file for one key it cannot cite.
 * Only a hint: the engine owns this grammar, and a later release can accept more.
 */
export function citationKeySupported(key: string): boolean {
  return key !== "" && !/(?![-\w:./#%+?&~])\p{ASCII}|\p{White_Space}|[-_:./#%+?&~]$/u.test(key);
}

/** Index after the brace that closes the entry, so that text inside a field is never read as an entry. */
function bibtexEntryEnd(text: string, from: number): number {
  const token = /\\[^]|[{}"%]/g;
  token.lastIndex = from;
  let depth = 1, quoted = false;
  for (let match = token.exec(text); match !== null; match = token.exec(text)) {
    // Between fields a percent sign starts a comment; inside a value it is text.
    if (match[0] === "%") { if (depth === 1 && !quoted) token.lastIndex = text.indexOf("\n", match.index) + 1 || text.length; }
    else if (match[0] === '"') quoted = depth === 1 && !quoted;
    else if (!quoted && match[0] === "{") depth += 1;
    else if (!quoted && match[0] === "}" && --depth === 0) return token.lastIndex;
  }
  return text.length;
}

/** `unreadable` marks an id that the engine cannot read: a number that is not whole or over 64 bits, or a BibTeX key with white space or a control character in it. */
type FileEntry = BibliographyEntry & { unreadable?: true };

/** Whether a JSON number is spelled as an integer that fits an i64. */
const isInt64 = (token: string): boolean =>
  /^(?:0|-?[1-9]\d{0,18})$/.test(token) && BigInt.asIntN(64, BigInt(token)) === BigInt(token);

/** Every entry of the file in order, those no picker offers included. A CSL-JSON item without an id has the key "". */
function readEntries(file: DocumentHandle): FileEntry[] {
  validateBibliography(file);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(file.data); } catch { invalid("the bibliography is not UTF-8 text"); }
  const entries: FileEntry[] = [];
  if (bibliographyExtension(file.name) === ".bib") {
    // ponytail: keys only; parse the fields if titles are needed.
    // `|)`, not `)?`: an optional group never matches the empty key of `@misc{,`.
    // A directive has no key, so its body is skipped from its opening brace.
    // Any other type has the characters the engine's parser allows, such as the underscore of `@web_page`.
    // `\p{White_Space}`, not `\s`: the engine's parser ends a key at U+0085 and keeps U+FEFF in it.
    // The engine refuses white space inside a key, so such a key is read whole and named.
    const opening = /%[^\n]*|@(comment|string|preamble)\p{White_Space}*\{|@[^\p{White_Space}\p{Cc}@{}"#'(),=%\\~]+\p{White_Space}*\{\p{White_Space}*(?:([^\p{White_Space},}]*(?:\p{White_Space}+[^\p{White_Space},}]+)*)\p{White_Space}*(?=[,}])|)/giu;
    for (let match = opening.exec(text); match !== null; match = opening.exec(text)) {
      const [all, directive, key] = match;
      if (all.startsWith("%")) continue;
      if (key !== undefined) entries.push({ key, ...(/[\p{Cc}\p{White_Space}]/u.test(key) ? { unreadable: true } : {}) });
      // The engine's parser ends a comment at its first closing brace, whatever was opened in it.
      opening.lastIndex = directive?.toLowerCase() === "comment"
        ? text.indexOf("}", opening.lastIndex) + 1 || text.length
        : bibtexEntryEnd(text, opening.lastIndex);
    }
    return entries;
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { invalid("the bibliography is not valid JSON"); }
  // `JSON.parse` turns 1.0 into 1 and rounds above 2^53, so the file is read again with each number as text, spelled as it is.
  // The pattern takes the strings of the valid file one by one, so it never matches a number inside one.
  const spelled: unknown = JSON.parse(text.replace(/"[^"\\]*(?:\\.[^"\\]*)*"|(-?\d[\d.eE+-]*)/g, (all, number?: string) => number === undefined ? all : `"${number}"`));
  for (const [at, item] of (Array.isArray(raw) ? raw : [raw]).entries()) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) invalid("the bibliography is not CSL-JSON");
    const { id, title } = item as { id?: unknown; title?: unknown };
    const number = typeof id === "number" ? ((Array.isArray(spelled) ? spelled[at] : spelled) as { id: string }).id : null;
    entries.push({
      key: number ?? (typeof id === "string" ? id : ""),
      ...(number !== null && !isInt64(number) ? { unreadable: true } : {}),
      ...(typeof title === "string" && title !== "" ? { title } : {}),
    });
  }
  return entries;
}

/**
 * The entries a citation picker can offer, in file order. Nothing is formatted
 * here, and an entry the engine cannot read is reported by the build.
 */
export function bibliographyEntries(file: DocumentHandle): BibliographyEntry[] {
  const entries = new Map<string, BibliographyEntry>();
  for (const entry of readEntries(file)) {
    if (entry.unreadable || entry.key === "" || RESERVED_LABEL.test(entry.key) || entries.has(entry.key)) continue;
    entries.set(entry.key, entry);
  }
  return [...entries.values()];
}

/** The keys no citation can name, because the engine reads them as labels of the paper. */
export function reservedCitationKeys(file: DocumentHandle): string[] {
  return [...new Set(readEntries(file).map(entry => entry.key).filter(key => RESERVED_LABEL.test(key)))];
}

/** The keys of the file that `citationKeySupported` refuses and those the engine cannot read, those the picker leaves out included. */
export function unsupportedCitationKeys(file: DocumentHandle): string[] {
  return [...new Set(readEntries(file).filter(entry => entry.unreadable || !citationKeySupported(entry.key)).map(entry => entry.key))];
}
