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

### Matching-font run

The full matching-font run covered 87 files on macOS with released `ahwp`
2.7.0: the 29 samples, the 29 blanks, and a practice copy of each blank.
Each practice copy was made the way the product makes it, with
`ahwp fill --forms` and the practice values. All 485 values were replaced
once. The purchase practice copy again had the SHA-256 above. The run
passed two font folders to `ahwp render --font-dir`: the TrueType folder
shipped inside Hancom Office HWP 12.30.0 and the Malgun Gothic folder
shipped inside Microsoft Word. Every file passed validation and strict
lint and rendered on one page. Each report listed two requested faces,
both matched, with no substitution, missing face, subset fallback or
issue. Every report showed font resolution as complete. The resolved
files were these:

| Face | Files | Font file SHA-256 |
| --- | --- | --- |
| 함초롬돋움 bold | 87 | `5b0b9fa5f3ba2f7b2e3576c6c2e2f2a7a92f68c98f8270e10791ceb363ce1e51` |
| 함초롬바탕 | 75 | `c5d544769d832477d48b7318222b9c3c2eced25455f7ba9acb23060dcecac104` |
| 맑은 고딕 | 12 | `6706a05313c7fafb3fd8fda9538c9ecabac7cede30076b3ea85be7716f356702` |

The 맑은 고딕 rows are the three files of `dispatch`, `notice`, `request` and
`response`. Both folders contain a `malgun.ttf`, and the reports resolved
the copy whose hash is shown, which is the one in the Hancom folder. Two
rendered pages, the purchase practice copy and the notice sample, were
inspected by eye. They showed the title, tables, body text and page
number with no missing glyphs. The font files belong to those
applications and are not part of this repository.

A packaged desktop application and a physical Korean input method remain
unverified; the reasons are listed under the native Hangul limits.
Native Hangul open, cell edit, save and reopen are recorded below for
all 29 blanks and all 29 samples. For further application evidence,
record the version, fonts, original hash, edited cell, saved copy hash,
reopened value and page count separately.

### Native Hangul evidence

The run used Hancom Office HWP for Mac 12.30.0, build 6589, on macOS
27.2.1. Each blank was copied out of the repository, and the copy matched
its manifest hash before the application opened it. Four blanks declare
함초롬돋움 and 맑은 고딕 (`dispatch`, `notice`, `request`, `response`). The
others declare 함초롬돋움 and 함초롬바탕. The application showed the
declared face name at the edited cell. The run did not check which font
file drew the glyphs.

In each copy, one slot cell of the first table received the text
`한글 확인 2026-12-19`. In `minutes` the text was
`2026-12-19 14:00, 3층 회의실`. The application's own save command then
wrote the copy. On readback with released `ahwp` 2.7.0, every saved copy
passed validation with no errors or warnings. Exactly one cell differed
from the original, and it held the entered text. In `payment` the text
wrapped onto two lines inside its narrow cell.

The application process then ended, and a new process opened each saved
copy. A screenshot of every reopened document showed the entered text in
the edited cell. The status bar reported that cell's address and one
page. Reopening left the file hash unchanged.

| Form | Edited cell | Saved copy SHA-256 |
| --- | --- | --- |
| `agenda` | B2 | `1da31803968a3338fe8023bb7eb239fcb4dde97592bea65c289a515343a64168` |
| `agreement` | B2 | `87a349e8c409fb8dc84aeddf04da26eb62873fd9f281e0c3961f56f20d081370` |
| `approval` | B2 | `e81c1c926a22b7d86c6f78074a7386ba7ff5fc5dfb4c89580e275bca59a30709` |
| `change` | B2 | `c58337c4c130fba380abc6aee319739696072fabdb1fe7f6758ebd96f65e9205` |
| `dispatch` | B2 | `c8193fe5e871413ef4b67354b9b5c30811d2f38eafbc58de8c8156838a132634` |
| `evaluation` | B3 | `ca920f04caad0aa8a191d9bef8829aa666662ae1258591fb941c560bfd6a641a` |
| `eventplan` | B3 | `f8eb68421211c7d1dfb0e735ffba3ca3a749b8efbc255cfd7c2e61db2ebc5a9c` |
| `eventreport` | B3 | `328c012e22dde423854796212d05d41736233f205c39f4e3a5c76b5586b7373f` |
| `interim` | B2 | `97fc9e8efaa8dc650d147ea2be2bd2094fbb3b9152bfd89e72cbdf3c79cfa268` |
| `internal` | B2 | `7eee3e3fca0e051ede79b72e51599d73dcced597823f5fea510130a732347a15` |
| `labnote` | B2 | `e7c4b4435e231c95bb8fadae072092df78bc2457118759e27f722e55e2b7585b` |
| `minutes` | B2 | `898bf695f14e2165420ee98cf1190f2d50412d819eaf89023239a715203f6b5a` |
| `monthly` | B2 | `b7165f24e2dc35ecd86de9a2172421d4569a8d75f5a10042c53c75e4c917c3c4` |
| `mouproposal` | B2 | `3d13a70478768f9769b5637986eef4e64f367316675359796655f6eb3fb02198` |
| `notice` | B2 | `c4c0ba6ab0ab22ce7428cf012e81c53b27f889fad5d5ab3eb2fcfb6680fa3fdf` |
| `operation` | B2 | `7f6066a8a04879992e37ef8e516648da104fa40a59ca9cd4d17951508d3bf235` |
| `payment` | B2 | `6842e99cd53da3058d6ef99b2878ccae797a7f931aacadcea203da19ca6b86f3` |
| `press` | B2 | `ff8e5df750c441678075df9905346ff25a2a4b08c891c7199da22ed4965def8c` |
| `proposal` | B2 | `c12d8e6cec25ea806f02ef6e8d9e660c5018cf454b86e35dabaaf6f3c8282946` |
| `purchase` | B2 | `a16c94acda9a6491d7016c68ec270b114c90c2f258a775e8fe329e5fc4b8bf03` |
| `quarterly` | B2 | `2e393a8f993f6e824c3a0d2bb82fc19d401de3d611ac8c3ba62d5debe1c89105` |
| `request` | B2 | `040a6360c00de6277581b30b3843bd1ff620553e2fc70dff7a26bd0ebffe2ca2` |
| `response` | B2 | `0ea7bde8af6691989f64259744317747a346fc1a3c4ad772f36494769af9efd1` |
| `review` | B2 | `e6f0895304090527a3639757c2486c9b613373f2b127396467b858424fa176d1` |
| `specification` | B2 | `331d519b5586f09b8a237ea3fecf4e872b5a53c9ab5ffcff8b3032a157bfab48` |
| `travel` | B2 | `5a33b54f02e0485a61dd5064f1ec8c2077cf59f51fe7e029df6f4c34f3380f95` |
| `tripreport` | B2 | `20967006d3455baae69ee8a8673be077c0f97da20a605699c28015d3cb91007f` |
| `weekly` | B2 | `b7b8bc98b75cf337b7464933396cd494800cb0449d1434260649b35d6df10f72` |
| `worknote` | B2 | `aec7b00905fb0fc9dd7381acc93ea51d787de913826cd556f0bb3addee762511` |

The 29 samples went through the same cycle in the same environment.
Each sample copy matched its manifest hash before the application opened
it. The text `한글 확인 2026-12-19` was typed at the caret in one cell of
the first table. In 26 samples that cell already held text, often a
header label, and the entered text went beside it. In `approval`,
`change` and `travel` the edited cell A2 was empty. An attempt in which
the text landed outside a table was discarded, and the form was repeated
from a fresh copy. On readback with released `ahwp` 2.7.0, every saved
copy passed validation with no errors or warnings. Exactly one cell
differed from the original. It held the entered text once. In the 26
populated cells the earlier text was kept unchanged beside it, and no
other cell or line changed.
A new process opened each saved copy. A screenshot of every reopened
document showed the entered text in that cell, and the status bar
reported the cell address and one page. Reopening left the file hash
unchanged.

| Sample | Edited cell | Saved copy SHA-256 |
| --- | --- | --- |
| `agenda` | A3 | `9b8f109bf9ad27a89ec1adb3f6b02874327d9de3395ab2c9a531efd31837580b` |
| `agreement` | A2 | `b2f08d49d43e8dec6174b3a1e8045f216db9114e37649d60143324700e464dce` |
| `approval` | A2 | `95bca831534f8f26fb9e4d3e6eb6a9a4bc7a5b897dcc2721a51185f02d494ca3` |
| `change` | A2 | `326097238a4c49d107ca57bc29a498cd26fd9114ae733986c12ead00046c6a3a` |
| `dispatch` | A1 | `8b6695a1172c3f2172d18bc6ea2ababe34cc3a85a8e52a76d485101a01ff8c73` |
| `evaluation` | A1 | `edd609eb20ba163d4c98fcc6d3cd7b48b9ca450461a0d60fb693ce54462452a5` |
| `eventplan` | A2 | `637091f15149d3ba098e48134383647a9c76bcc2d1b87bc19b9421d4b711f824` |
| `eventreport` | A1 | `0ca1857a9b970f87199c0272ea4c04d455485a931734051579456bc150bfff36` |
| `interim` | A1 | `ce2f779c714c606e5fd405d5cf2a6661139038f7b718f710b17a1b0b543d6bc0` |
| `internal` | A1 | `adf66cb4ddda263c6bac518762de3188e26253eb18c87f344d2e9ca86a836efb` |
| `labnote` | A1 | `06f9130df1c89633cf442fedf78a6b8e6467725e8ae18d1b1e2b34caa3c3ca78` |
| `minutes` | A3 | `0b8f1889e9f031a4ab98268e067c031793b13876a32d3b1799b1412eb0ebfd2f` |
| `monthly` | A1 | `1b17f97686f7bfda445ef249ee9d10de05783d4172acc42ac8f9b129a53c29f6` |
| `mouproposal` | A2 | `6f9a64651bc621c781ea29254d4f9c95548cc2b93d02eeec4090c8bbe10c0a6a` |
| `notice` | A1 | `df15023e0dfe62c8d41d29bac5a36a0316683a612c12a1ee470cda50720b95d9` |
| `operation` | A2 | `e864f6eb32a7df489157cfd56d3f3934418187f5838e382dc9781d96346db2d6` |
| `payment` | A1 | `f1c4d25467e54f67beeacdb3a122ca6d91f691138eafab630b2ef6d7db2c9ceb` |
| `press` | A1 | `1ff5a51214c993e6d153692668633553b6f752e6b25dc57be1653a2b850efc45` |
| `proposal` | A1 | `9566a9369d814b9db0ca931a0f0d0fd9e037d006b859db7ca03f57d4b273a6c7` |
| `purchase` | A1 | `dfe8ee2ddcf60e08233267e247f3043ece35fce9a97f836fce7d959b9a38791f` |
| `quarterly` | B1 | `3226c3d1c3b5e6e3051fc13de096d21df69b0bdb76179e43c096e94bb65b5dab` |
| `request` | A1 | `0c2048af760353b004f565e62486d9d4f96091621a2f27040bcba766f4b6d38c` |
| `response` | A1 | `98643538296707b372ad312863fb23d307adb43f048915f95280ed5308c572c6` |
| `review` | A2 | `b8003a8e82073f8de3fd80f12073fd93fed5b5193762e8ba06ded172b5f43992` |
| `specification` | A2 | `54a1c1b4d576a84bec9e44a86eac8d4b3fa45cf20af4a7908825f093648f9a62` |
| `travel` | A2 | `0bb13352f977e7a4d0c5cfc28508481a500c269bf37e4b06ad37731a4433e053` |
| `tripreport` | A1 | `8b774fa88696424df4a4195889b971c3934b8784d8e5ba70882f9d53de87682f` |
| `weekly` | A1 | `980d327ad800e731912cf58052e0ba042ee012ca4f9bf716547fad56cd52942a` |
| `worknote` | A2 | `5dbcebac93100cc048cab0f75423c9faddc9599a48fad363dfe0f814e32e9e4d` |

These limits apply:

- **Input**. Keyboard events and one clipboard paste (`minutes` blank)
  went to a background window. No physical Korean input method took
  part. Testing one would mean switching the system input source and
  typing at the keyboard, which needs a person at the machine.
- **Save**. The plain save command overwrote the working copy. The Save
  As dialog was not exercised.
- **Coverage**. The designed entries ship preview pages and no HWPX file,
  so there was no designed file to open. The memo files are covered in
  [the memo document](designed-memo.md).
- **Desktop host**. The packaged desktop application was not run. The
  installed desktop host bundles editor packages 1.5.0, and no released
  editor version contains this catalogue. A local host build could take
  packed editor packages before a release. Editing a catalogue form still
  needs host support that the desktop host lacks today. Its bridge
  registers no slot, fill or lint command. Its capability report carries
  no template methods or render diagnostics, and the catalogue refuses to
  edit without them. A packaged check therefore needs that host support
  and a host build with these packages.
- **Saved copies**. Hangul writes the author's name into each saved file,
  so the saved copies and screenshots stay out of the repository. The
  hashes above identify the copies from this run only, because they
  depend on that metadata and on the save time.
- **Temporary folder**. In the first 25 blanks the application quit
  normally. Each quit coincided with the removal of other programs'
  entries from the user's temporary folder. The cause was not isolated.
  Starting the application with another `TMPDIR` did not move its
  temporary files. For the reopen of the `travel` blank and for the
  `tripreport`, `weekly` and `worknote` blanks, the run ended the
  application process directly once the saved copy was confirmed on
  disk. A marker entry in the
  temporary folder survived each of those eight terminations. The sample
  run ended every process the same way, and the marker survived all 81
  terminations. Do not quit the application normally while another job
  depends on that folder.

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
