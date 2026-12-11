# ahwp 2.4.0 compatibility verification

Issue #192 pins e2e and font-less-render to agent-hwp v2.4.0. Both workflows
compose their playground fixtures at runtime with the pinned executable. The
server still accepts v2.0.0 and retains its existing version range.

## Release assets

The archives and their sidecars came from the
[v2.4.0 release](https://github.com/STAIxBWLB/agent-hwp/releases/tag/v2.4.0).
The SHA-256 checks passed against the published sidecars.

| Archive | Sidecar | SHA-256 |
| --- | --- | --- |
| `ahwp-v2.4.0-x86_64-unknown-linux-gnu.tar.gz` | `ahwp-v2.4.0-x86_64-unknown-linux-gnu.sha256` | `f6970daa842abc8b475a681a51a4defdd31ec2304ed5bcf8fbce7cd2c920c1a1` |
| `ahwp-v2.4.0-aarch64-apple-darwin.tar.gz` | `ahwp-v2.4.0-aarch64-apple-darwin.sha256` | `9ba6e2c9835f373bca3fa7dd16a2ef67bfc5b3921ba4f3d9e26082cb23ad7e1f` |

On macOS, `shasum -a 256 -c` verified both sidecars before extraction.
The extracted Apple Silicon executable reported `ahwp 2.4.0`.
On Linux, `sha256sum -c` verified the Linux sidecar before extraction, and the
executable on PATH reported `ahwp 2.4.0`. With that executable,
`pnpm --filter playground seed` completed and listed all ten fixtures.

## Editor checks

A synthetic schema 1.6 report checks that the editor retains the
`raw_backed_edit` code and its control counts. The regression first failed
because the previous parser returned `unclassified`. React tests exercise the
localized `.hwpx` remedy on Apply and immediate insertion in English and Korean.
The workspace type check and test run passed, with 2,047 tests passing and
50 real-binary tests skipped under the standard CI unit-test configuration.

The pull request's e2e and font-less-render checks provide the hosted evidence
for browser behavior and headless rendering on the Linux asset.

## Real-binary suites (#195)

On 2026-12-05 the core and server suites ran locally (macOS, Apple Silicon)
with the released `ahwp-v2.4.0-aarch64-apple-darwin` executable first on
PATH. The archive passed `shasum -a 256 -c` against its sidecar, and the
executable reported `ahwp 2.4.0`. `HWP_EDITOR_BIN` and `HWP_CLI` were unset.

| Suite | Run | Skipped | Failed |
| --- | ---: | ---: | ---: |
| `@hwp-editor/core` | 817 | 0 | 0 |
| `@hwp-editor/server` | 564 | 0 | 0 |

The form-binding suite now gates on the supported 2.x window (>= 2.0.0, below
the engine's exclusive maximum) through `inReleased2xWindow`, so its three
real-binary cases ran on 2.4.0 instead of skipping. No expectation needed
changing on 2.4.0, the only 2.x release run here.

The non-gating e2e job runs the same two suites with the pinned Linux asset
(`ahwp 2.4.0`, x86_64-unknown-linux-gnu) after Playwright.

| Suite (Linux, e2e run 47492753419) | Run | Skipped | Failed |
| --- | ---: | ---: | ---: |
| `@hwp-editor/core` | 817 | 0 | 0 |
| `@hwp-editor/server` | 564 | 0 | 0 |

The first Linux run (47492472422) failed 2 server tests that passed on macOS:
render page ranges (`[2]` instead of `[2, 3]`) and the styles AC6 render
change. The runner has no CJK fonts, so text has no glyph metrics, which
changes pagination and leaves the before and after SVGs identical. The job now
fetches the same pinned Noto Sans and Serif CJK KR faces as
font-less-render.yml and sets `HWP_FONT_DIR`. No assertion changed, and the
cause is the environment, not a 2.4.0 engine change.
