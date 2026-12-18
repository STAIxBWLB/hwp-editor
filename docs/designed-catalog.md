# Document picker and fixed forms

Part of #246. The picker uses the [version 1 catalogue](../packages/core/catalog/manifest.json).
The 36 ranks are fixed. The seven group counts (4, 8, 9, 3, 5, 2 and 5) count
document kinds. Search stays local and preserves rank. If a query finds no
direct match, the picker tries two words from the same entry's aliases, as
in 용역 발주, 예산 집행 and 지출 정산.

## Using the picker

Open **New document → Designed document**. The first preview is 회의록.
Arrow keys move through results. Select a group to clear a search, or type
to search across groups. In a memo opened from the picker, Escape first
closes the input tools and then returns to the picker. Other drafts stay open.

- **Example HWPX** and **Blank HWPX** download the two original files for a
  fixed form. Their names end in `-sample.hwpx` and `-blank.hwpx`. The
  editor checks SHA-256 before use. Read-only mode offers **Browse forms**.
- **Start with a blank form** opens empty fields. **Practice with an example**
  loads fictional values and keeps the example label through edits and creation. Each field writes
  literal text, including line breaks and zero. An untouched optional field
  and a cleared field have different draft states. Both clear their slot
  on output. Required fields must contain text. Fixed forms do no arithmetic.
  Check quantities, amounts and totals before creating a document.
- Use the title menu to switch forms. **Continue editing** resumes the
  selected kind and revision, including its undo history. Closing the
  whole new-document flow discards its drafts. Only explicit creation
  hands the reviewed `-edited.hwpx` to the editor.
- The seven designed kinds stay in the list. Five have 11 preview pages
  in total. The institutional memo opens the [two-page memo editor](designed-memo.md)
  with plain native tables. The other six designs have editing disabled.

## Preview coverage

Eight pages were excluded because the illustrations lacked documented
redistribution rights. The manifest's `pageCount` retains the length of
each source document. The picker keeps the original page numbers and
steps only through the pages available in the package.

| Design | Source pages | Preview pages |
| --- | ---: | --- |
| plan | 7 | 2 through 6 |
| research | 2 | 1, 2 |
| memo | 2 | 1, 2 |
| report | 2 | None |
| guide | 3 | 2 |
| letter | 1 | 1 |
| news | 2 | None |

Selecting `news` or `report` shows a no-preview notice. Neither offers
page navigation or a full-page view.

## Assets and host requirements

The 29 PNG previews came from the fictional sample HWPX files rendered at
96 dpi with Noto CJK substitutions. The 11 JPEG pages show the synthetic
designed examples from the v2 preview. These images serve only the picker.
The [practice values](../packages/react/src/catalog/practice.json) pair a
field label and sample text with each stable field ID. The package loads
the selected page and original files on demand. Keep the distribution
chunks beside the entry module. Allow local image data and blob downloads
in the host, and provide Web Crypto for integrity checks.

A writable HWPX host needs released agent-hwp 2.7.0 or later, `slots`,
`fill`, validation, `lint` and version 1 render diagnostics. For example,
a host with `templateMethods: ["slots", "fill", "lint"]` and
`renderDiagnostics: "v1"` must also implement those methods. Older hosts
can offer original downloads even without diagnostics.

Each review starts from a fresh, verified blank. Its raw slots must match
the field map exactly. Discovered form labels cannot replace slots. The
fill report must count one replacement per key. Validation, lint and the
render report apply to the resulting bytes. A different hash, a stale
draft or a replacement source prevents handover. Font substitution and
page count changes require acknowledgement for that specific preview.

## Verification on 2026-12-18 and 2026-12-19

| Chromium viewport | Comparison with the v3 picker |
| --- | --- |
| 1440 by 1024 | A 975 px dialog with a group rail, ranked results and a sample page. All 11 retained pages loaded. News and report showed the no-preview notice. |
| 800 by 844 | Groups moved into one horizontal strip above results and preview. |
| 390 by 844 and 320 by 640 | Stacked results and actions with a full-page toggle. The primary action stayed in view without horizontal scrolling inside the dialog. |

The measurements cover the embedded editor. The playground's separate file
controls can extend past a narrow viewport. Fixed forms pair a page with
labelled fields and a pager. They omit the reference editor's thumbnail
rail. The [browser scenarios](../apps/playground/e2e/designed-catalog.spec.ts)
changed a minutes deadline to 8월 19일 and a purchase amount to 215,900.
Undo restored only the deadline. The reviewed purchase read back with
the new amount. All 58 downloads still matched their original hashes.

The [core checks](../packages/core/test/catalog-assets.test.ts) locate 366
native table cells and 119 paragraph slots across the 29 blanks. The
[React checks](../packages/react/test/catalog.test.tsx) cover read-only
browsing, Korean composition events, reversal of render completion,
cancellation, queued changes, document replacement and repeated creation.
[Mapping tests](../packages/react/test/catalog-draft.test.ts) exercise all
485 keys, wrong files, ambiguous discovery and invalid replacement counts.

In a clean installation of all three packed packages, ESM and CommonJS
loaded the same 58 originals as core. With released `ahwp` 2.7.0, the HTTP
handler and the Tauri client each filled 29 blanks with unique markers
per file. All 485 markers occurred once on readback through each adapter.
Each output passed validation and strict lint, rendered on one page and
matched its diagnostic hash. Both adapters withheld diagnostics on 2.6.0.
The Tauri check used an in-process command bridge to the real CLI.

An offline check of the filled copies found the expected practice values
at all 366 original table addresses. Readback preserved the multiline
submission list, with Markdown hard breaks. The 58 originals and the 29
practice outputs all passed validation and strict lint and rendered as
single pages with two substituted faces each on Linux. With matching fonts
on macOS, the purchase practice copy rendered on one page with two matched
faces and no issues. Its SHA-256 was
`15945b87c895c263af8c6bbe39da85a57c13a427375b10454a881e4b9d125967`.
The full matching-font run remains outstanding.

Native Hangul open, cell edit, save and reopen remain unverified, as do
a packaged desktop application and a physical Korean input method. For
application evidence, record the version, fonts, original hash, edited
cell, saved copy hash, reopened value and page count separately.

## Repeat the checks

Use the released `ahwp` 2.7.0 binary on PATH, installed workspace
dependencies and Playwright Chromium. Run from the repository root.
The shell stops at the first failed command.

```sh
sh -eu <<'CHECK'
ahwp --version
pnpm build
pnpm typecheck
HWP_EDITOR_REQUIRE_BIN=1 pnpm --filter @hwp-editor/core exec vitest run test/catalog.test.ts test/catalog-assets.test.ts --maxWorkers=2
pnpm --filter @hwp-editor/react exec vitest run test/catalog.test.tsx test/catalog-draft.test.ts --maxWorkers=2
pnpm --filter playground seed
pnpm --filter playground test:e2e designed-catalog.spec.ts designed-memo.spec.ts --workers=1
node scripts/smoke-consumer.mjs
CHECK
```
