# Designed memo verification

Part of #244, P0-d. Checked on 2026-12-18 with the editor at
`85455469285355528929ade30c49254a892965ae` and released `ahwp` 2.7.0.
The synthetic Jeju classroom memo writes two HWPX pages with native text,
plain tables and numbered section strips. Direct HWP stays disabled.
Hangul opened, edited, saved and reopened all four files on 2026-12-19,
and Save As passed once. A packaged desktop host, an OS input method and
visual equivalence remain open.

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

## Hangul application

Checked on 2026-12-19 with Hancom Office HWP 12.30.0 on macOS 27.2.1
arm64, driven through the accessibility interface. Each run opened a
scratch copy of an input file listed above, edited it and saved it with
Command-S. The saved file passed `ahwp validate` with no errors or
warnings. Hangul then closed and reopened the saved file, and its hash
stayed the same. Saved copies carry the application's author metadata,
so only their hashes are kept here.

- In each memo a marker was inserted before 담당 in the first cell of
  the approval table, and a second marker was appended to the closing
  source line. Readback differed from the input only by those two
  insertions. After reopening, Hangul showed two pages, both markers and
  the unchanged quantities 60, 55 and 0.
- In the chart's data editor, 인쇄 changed from 300 to 500.
  `Chart/chart1.xml` then held 500 with the other values unchanged, and
  Hangul added `BinData/ole1.ole`. After reopening, the bar stood at 500
  on one page.

| Input | Saved SHA-256 | Pages |
| --- | --- | ---: |
| Navy, 60 | `bfb4e63ef22705ca7a3df2ee018b977dd54ac4359bd22a14414abf076f889192` | 2 |
| Teal, 55 | `e97becb62a84371742c7c7ae0027cf8de85f1088ce8c3f93926b7452082238f4` | 2 |
| Navy, 0 | `ef673978689a98006b479b0427f6d7380cea9093fade11f4d952caf50110100e` | 2 |
| Separate bar chart | `6b80265e31d949a751ff65d6e54d5e623a14678525ebe629398df9acee388c18` | 1 |

At 96 dpi, using the 함초롬 faces bundled with the application, inputs
and saved copies had the same page counts, no issues and complete font
resolution. The saved memos also requested one more regular face. It
resolved to the application's `malgun.ttf` (SHA-256
`6706a05313c7fafb3fd8fda9538c9ecabac7cede30076b3ea85be7716f356702`).
The renders were not compared pixel by pixel. Wrapping and object
placement were checked by eye on the reopened screens only.

Save As was run once, on an unedited copy of the navy 60 memo, into the
same folder under a new name. The input hash stayed the same. The new
file passed validation and read back the same text as the input.
Hangul reopened it as a two-page document with hash
`f6b59e5a12577793a57e7bc5e241a0f80ec0f18edf91c69c8124289fcba4dcd5`.
At 96 dpi it rendered two pages with no issues.

## Remaining evidence and findings

- **Input method**. The Hangul markers came from synthetic accessibility
  text input, not from an OS input method.
- **Desktop host**. The packaged desktop application was not run. Its
  installed build bundles editor packages 1.5.0.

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
