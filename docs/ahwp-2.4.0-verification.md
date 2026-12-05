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
