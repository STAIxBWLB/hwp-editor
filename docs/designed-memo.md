# Designed memo verification

Part of #244, P0-d. Checked on 2026-12-18 with the editor at
`85455469285355528929ade30c49254a892965ae` and released `ahwp` 2.7.0.
The synthetic Jeju classroom memo writes two HWPX pages with native text,
plain tables and numbered section strips. Direct HWP stays disabled.
Hangul application checks and visual equivalence remain open.

## File evidence

Amounts are in units of 10,000 won. The tablet row costs 80 per device.
The other rows contribute 1,200 and 300. The summary on page one and
the total on page two agree in all three files.

| Input | Tablet amount | Total | Bytes | SHA-256 of HWPX |
| --- | ---: | ---: | ---: | --- |
| Navy, 60 | 4,800 | 6,300 | 11210 | `849c71179cc5af05cd765b6ee22f1576709d226442d67034ae520d4384580a16` |
| Teal, 55 | 4,400 | 5,900 | 11204 | `e922b4bc6ff14a2df47cf64087fb962efe14f073a9c9a64178adece28c61b584` |
| Navy, 0 | 0 | 1,500 | 11180 | `0ebbc567f486ec5698049abd7f745c0ad55c4e1ac6d9fe40b9c5d51043bf36c0` |
| Separate bar chart | | | 6848 | `4e5c817e4fe40856867cae08d1f4abad39b4990066b022d3726123ee9e60a860` |

All four writes, validation, strict lint, JSON readback and renders passed
on macOS 27.2.1 arm64. Linux x86-64 reproduced all three memo hashes.
The memo specs passed the pinned DocumentSpec v2 schema with the v1
reference registered. A negative first column width failed validation.

- Each memo compose report counted four tables and zero images. Readback
  also contained four section strips. The approval roles have empty signature
  cells. The independent indicator still says 태블릿 60대. The comparison
  shows 30 students and 15 percentage points. Four tasks occupy a 12-month
  grid with X marks. The teal tablet share is 74.58%.
- Each memo layout contained 60 rows on page one and 174 on page two,
  including 26 and 101 cell boxes respectively. The totals mapped to
  paragraph IDs on their respective pages. Risk, request and source text
  fit below the second grid. The lower page areas remain largely blank.
  The strips stay blue even with a teal title. Filled schedules, labelled
  bars, styled badges and reference page flow remain outside P0.
- The one-page chart read back as a chart control at `Chart/chart1.xml`
  with categories 기기, 실습, 인쇄 and one 만원 series of 4,400, 1,200 and
  300. It is a separate sample. Switching the memo format never tests
  preservation of an embedded chart.

The 96 dpi PNGs measured 794 by 1123 pixels. All render reports and
font resolution were complete, with no issues, substitutions, missing
faces, subset fallback or truncated layouts. The fixed 함초롬바탕 font
set matched regular and bold in each memo and regular in the chart.

| Face | SHA-256 |
| --- | --- |
| HANBatang.ttf | `c5d544769d832477d48b7318222b9c3c2eced25455f7ba9acb23060dcecac104` |
| HANBatangB.ttf | `0d355f9766ffd1c7ec7648260611ddea9e12ea3c610423e552d52b921fc0f29f` |

## Host and interaction checks

The [server tests](../packages/server/test/designed-memo.test.ts) use a
shorter synthetic memo and the same chart. Both the HTTP route and the
Tauri client exercised real CLI writes, readback, validation, lint and
render diagnostics. The Tauri command bridge ran in process. A packaged
desktop host remains unverified. Four cases passed on 2.7.0 with the CI
Noto CJK fonts. On released 2.6.0 both adapters withheld diagnostics.
The browser also exercised a simulated legacy capability response and
kept quick compose available.

The [browser tests](../apps/playground/e2e/designed-memo.spec.ts) ran in
Chromium against the playground HTTP host. The browser run reported two
font substitutions and required confirmation. In the reversed-render case,
the navy 60 response arrived after navy 55. Only the latter reached the
editor. Its render report and the single file posted for readback shared
SHA-256 `eae2bf6a6c9939dee0c6f90c4c00dce1ed7225d71bd960a9b18f49adc78d111c`.
The accepted file contained 4,400 and two occurrences of 5,900.

Compared with the v2 page editor and v3 narrow layout references, P0
keeps one editable page in view and omits manuscript and spread modes.

| View | Observed behavior |
| --- | --- |
| 1440 by 1024 | Thumbnails, centred paper and input tools fit side by side. Selecting the page-two quantity cell focused its field. Undo restored 60 and 6,300 in one step. |
| 1040 by 1024 embed | The left rail collapsed. Paper and inputs stayed visible. Refresh and a round trip to the linked summary preserved the quantity and caret at offset one. |
| 390 by 844 | Input and preview alternated. Synthetic Korean composition events held off creation and Escape. Text survived the view switch. Escape then returned to the part selector and the opener. An OS input method remains unverified. |

Clearing the quantity blocked creation. Keyboard entry of zero showed
1,500. Reordering tasks, selecting HWP and returning to HWPX kept the
edited values through a theme change. With a real source file, keyboard
cancellation left a queued edit in place. Clearing that queue and undoing
the earlier applied edit restored the source hash. The [React tests](../packages/react/test/memo.test.tsx)
also cover a pending host check, replacement during a read, same-name
file replacement and rejection of a mismatched report.

## Remaining evidence and findings

- **Hangul application**. Open, edit, save and reopen are unverified for
  all four files. Record the application version, OS, fonts and input
  hash for each. Edit text and a table cell in each memo and a data
  value in the chart. Save a copy, reopen it and record the output hash,
  editability, page count and any changes to wrapping or object placement.
- **Focus after row undo**. Duplicate the first budget row, change its
  label and undo twice. The original row returns but focus moves to the
  document body. This differs from undoing a quantity edit in place.
- **Failure wording**. Changing host capabilities during handover shows
  "Preview failed". A compose error during preview shows "Creation failed"
  in the status bar. Both observations came from separate browser probes.

## Reproduce

After `pnpm build`, use Node 24 from the repository root in a disposable
checkout. Point `HWP_FONT_DIR` at the matching licensed fonts for the
file checks. Put released 2.7.0 on PATH.

The following block stops at the first failed command and returns a nonzero exit status.

```sh
sh -eu <<'CHECK'
node --input-type=module <<EOF
import { writeFileSync } from "node:fs";
import { memoDraft, resolveDraft } from "./packages/react/src/memo-draft.ts";
for (const [quantity, palette] of [["60", "navy"], ["55", "teal"], ["0", "navy"]]) {
  const draft = memoDraft(true);
  draft.budget[0].quantity = quantity;
  draft.palette = palette;
  writeFileSync("spec-" + quantity + ".json", JSON.stringify(resolveDraft(draft).spec));
}
EOF
cat >spec-chart.json <<EOF
{"version":"2.0","document":{"version":"1.0","sections":[{"blocks":[{"type":"chart","width_mm":120,"height_mm":65,"data":{"kind":"bar","categories":["기기","실습","인쇄"],"series":[{"name":"만원","values":[4400,1200,300]}]}}]}]}}
EOF
for sample in 60 55 0 chart; do
  file="memo-$sample.hwpx"
  ahwp compose "spec-$sample.json" -o "$file" --report
  ahwp validate "$file"
  ahwp lint --strict "$file"
  ahwp cat "$file" --format json > "readback-$sample.json"
  ahwp render "$file" --dpi 96 -o "page-$sample.png" --report "report-$sample.json" --layout-json "layout-$sample.json"
done
CHECK
```

Run the host and browser tests separately, with Chromium installed.
For the legacy checks, rerun the server test with `HWP_EDITOR_BIN` set
to the released 2.6.0 executable and `HWP_EDITOR_REQUIRE_BIN` unset.
Each release skips the other release's cases.

```sh
HWP_EDITOR_REQUIRE_BIN=1 pnpm --filter @hwp-editor/server exec vitest run test/designed-memo.test.ts --maxWorkers=2
pnpm --filter playground seed
pnpm --filter playground test:e2e designed-memo.spec.ts --workers=1
```
