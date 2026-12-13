import { describe, expect, it } from "vitest";
import { bibliographyEntries, reservedCitationKeys, citationKeySupported, MAX_BIBLIOGRAPHY_BYTES, supportedPaperFeatures, unsupportedCitationKeys, validateBibliography } from "../src/bibliography.js";

const file = (name: string, text: string) => ({ name, data: new TextEncoder().encode(text) });

describe("paper bibliography", () => {
  it("accepts the engine's formats within the size limit only", () => {
    for (const name of ["refs.bib", "REFS.BIB", "refs.json", "refs.csljson"]) expect(() => validateBibliography(file(name, "x"))).not.toThrow();
    expect(() => validateBibliography(file("refs.ris", "x"))).toThrow(/extension must be .* select a BibTeX/);
    expect(() => validateBibliography(file("refs.bib", ""))).toThrow(/empty/);
    expect(() => validateBibliography({ name: "refs.bib", data: new Uint8Array(MAX_BIBLIOGRAPHY_BYTES) })).not.toThrow();
    expect(() => validateBibliography({ name: "refs.bib", data: new Uint8Array(MAX_BIBLIOGRAPHY_BYTES + 1) })).toThrow(/exceeds 4194304 bytes/);
  });

  it("lists BibTeX keys in file order without the non-entry commands", () => {
    const text = `@comment{skip, x}
@string{jss = "Journal"}
@article{kim2026,
  title = {Contact @home, or @work{x, y}},
  note = {Example:
@misc{inner, title = {X}} and \\} 5" tape},
  abstract = "One {
@misc{quoted, x} more",
}
% @misc{off, title = {O}}
@comment{ a " mark and
@misc{commented, title = {C}}
}
text @Book { hong:2025 , title = {B} } @misc{같은키,
  note = {x}
} @misc{last,}
@article{kim2026, title = {again}}
@misc{fig:label, title = {a label}}
`;
    expect(bibliographyEntries(file("refs.bib", text))).toEqual([
      { key: "kim2026" }, { key: "hong:2025" }, { key: "같은키" }, { key: "last" },
    ]);
  });

  it("lists CSL-JSON ids with their titles, from a list or one item", () => {
    expect(bibliographyEntries(file("refs.json", JSON.stringify([
      { id: "kim2026", title: "Formatting" }, { id: 7 }, { title: "no id" }, { id: "kim2026", title: "again" },
    ])))).toEqual([{ key: "kim2026", title: "Formatting" }, { key: "7" }]);
    expect(bibliographyEntries(file("refs.csljson", '{"id":"one","title":"T"}'))).toEqual([{ key: "one", title: "T" }]);
    expect(() => bibliographyEntries(file("refs.json", "{"))).toThrow(/not valid JSON/);
    expect(() => bibliographyEntries(file("refs.json", "[1]"))).toThrow(/not CSL-JSON/);
    expect(() => bibliographyEntries({ name: "refs.bib", data: new Uint8Array([0xff, 0xfe]) })).toThrow(/not UTF-8/);
  });

  it("tells the keys agent-hwp 2.7.0 refuses from the ones it cites", () => {
    for (const key of ["a b", "a;b", "a]b", "a.", "a~", "", "price$2026", "tag<1", "a,b", "a\u0085b"]) expect(citationKeySupported(key), key).toBe(false);
    for (const key of ["12", "http://x.org/1", "홍길동2026", "key.~2024~.rev", "_a-b:c#d%e+f?g&h"]) expect(citationKeySupported(key), key).toBe(true);
    // The engine checks every item, so those the picker leaves out are named too.
    const mixed = file("refs.json", JSON.stringify([{ id: "ok" }, { id: "fig:a b" }, { id: "fig:a" }, { title: "no id" }, { id: "a." }, { id: "a." }]));
    expect(bibliographyEntries(mixed).map(entry => entry.key)).toEqual(["ok", "a."]);
    expect(unsupportedCitationKeys(mixed)).toEqual(["fig:a b", "", "a."]);
  });

  it("names BibTeX keys with parentheses and numeric ids that cannot be read as written", () => {
    expect(unsupportedCitationKeys(file("refs.bib", "@misc{a(b), title = {A}}\n@misc{ok, title = {B}}"))).toEqual(["a(b)"]);
    // A quotation mark in a comment opens no value, and a percent sign in a value opens no comment.
    expect(unsupportedCitationKeys(file("refs.bib", '@misc{a, % 12" display }\n title = {50% "x}, note = "5% {y}"}\n@misc{b., title = {B}}'))).toEqual(["b."]);
    expect(unsupportedCitationKeys(file("refs.bib", "@web_page{bad., title={A}}\n@book_section{ok, title={B}}"))).toEqual(["bad."]);
    // A comment ends at its first closing brace.
    expect(unsupportedCitationKeys(file("refs.bib", "@comment{an opening brace: { }\n@misc{real, title={T}}\n@misc{bad., title={B}}"))).toEqual(["bad."]);
    // A percent comment ends at a line feed only, as in the engine's parser.
    expect(bibliographyEntries(file("refs.bib", "% a\r@misc{b, title={B}}\u2028@misc{c, title={C}}\n@misc{real, title={T}}"))).toEqual([{ key: "real" }]);
    // The value of a directive is never read as a key.
    expect(unsupportedCitationKeys(file("refs.bib", '@string{pub="ACM(UK), Ltd."}\n@Preamble{"a(b), c"}\n@misc{real, title={T}}\n@misc{bad., title={T}}'))).toEqual(["bad."]);
    expect(unsupportedCitationKeys(file("refs.bib", "@misc{, title = {A}}\n@misc{ok, title = {B}}"))).toEqual([""]);
    const ids = file("refs.json", '[{"id":1.5},{"id" : 1.0},{"id":1e0},{"id":9223372036854775808},{"id":{"id":8}},{"id":7},{"id":9007199254740993,"title":"a \\"id\\":5"},{"id":"1.0"}]');
    expect(unsupportedCitationKeys(ids)).toEqual(["1.5", "1.0", "1e0", "9223372036854775808", ""]);
    expect(bibliographyEntries(ids)).toEqual([{ key: "7" }, { key: "9007199254740993", title: 'a "id":5' }, { key: "1.0" }]);
    // The engine's parser ends a key at U+0085 and U+00A0, keeps U+FEFF in it and refuses a control character in it.
    const spaced = file("refs.bib", "@misc\u0085{a\u0085, title={A}}\n@misc{\u0085b\u00a0, title={B}}\n@misc{c\ufeff, title={C}}\n@misc{d\u0080, title={D}}");
    expect(bibliographyEntries(spaced)).toEqual([{ key: "a" }, { key: "b" }, { key: "c\ufeff" }]);
    expect(unsupportedCitationKeys(spaced)).toEqual(["d\u0080"]);
    const inside = file("refs.bib", "@misc{fig:a, title={A}}\n@misc{a\u0085bc, title={B}}\n@misc{ d  e , title={C}}\n@misc{f\n, title={D}}");
    expect(unsupportedCitationKeys(inside)).toEqual(["a\u0085bc", "d  e"]);
    expect(bibliographyEntries(inside)).toEqual([{ key: "f" }]);
    const labels = file("refs.bib", "@misc{fig:a, title={A}}\n@misc{sec:b, title={B}}\n@misc{figure, title={C}}");
    expect(reservedCitationKeys(labels)).toEqual(["fig:a", "sec:b"]);
    expect(bibliographyEntries(labels)).toEqual([{ key: "figure" }]);
    // An escaped member name is still `id`, and a string that looks like a number is a string.
    expect(bibliographyEntries(file("refs.json", '{"\\u0069d":42,"id2":1.0}'))).toEqual([{ key: "42" }]);
    expect(unsupportedCitationKeys(file("refs.json", '[{"id":"{number} 42"},{"id":42}]'))).toEqual(["{number} 42"]);
    expect(() => unsupportedCitationKeys(file("refs.json", "[[]]"))).toThrow(/not CSL-JSON/);
  });

  it("offers only known, advertised features on a stable 2.7.0 engine", () => {
    expect(supportedPaperFeatures(["bibliography", "other"], "2.7.0")).toEqual(["bibliography"]);
    expect(supportedPaperFeatures(["bibliography"], "2.6.0")).toEqual([]);
    expect(supportedPaperFeatures(["bibliography"], "2.7.0-rc.1")).toEqual([]);
    expect(supportedPaperFeatures("bibliography", "2.7.0")).toEqual([]);
  });
});
