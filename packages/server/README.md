# @hwp-editor/server

Node adapter that serves the `@hwp-editor/core` HTTP contract by spawning the
external [agent-hwp](https://github.com/STAIxBWLB/agent-hwp) binary, run as
`ahwp`. All document
work (read/render/edit/compose/validate) is delegated to that binary; this
package contains no HWP parsing, only a hardened subprocess wrapper and a
framework-agnostic `(Request) => Response` handler.

## Install

```sh
pnpm add @hwp-editor/server
```

`@hwp-editor/core` arrives as a peer, deduped to a single copy. This package
also needs the external `ahwp` binary at runtime (the 1.x `hwp` name works as a
fallback) — see **Binary resolution**
below; it is not an npm dependency and nothing installs it for you.

## Usage

Next.js App Router:

```ts
// app/api/hwp-editor/[...action]/route.ts
import { createHwpEditorRoutes } from "@hwp-editor/server/next";

export const runtime = "nodejs"; // the handler spawns a child process
export const { GET, POST } = createHwpEditorRoutes({});
```

Any Fetch-API runtime (Hono, Bun, Deno, a bare `node:http` bridge):

```ts
import { createHwpEditorHandler } from "@hwp-editor/server";

const handler = createHwpEditorHandler({ bin: process.env.HWP_EDITOR_BIN });
// handler(request) -> Response, for POST /read|render|edit|compose|validate
// and GET /capabilities. The action is the last path segment.
```

The client is `createHttpEngine(baseUrl)` from `@hwp-editor/core`; point it at
whatever path you mounted the handler on.

## Options

`createHwpEditorRoutes` and `createHwpEditorHandler` take the same
`RoutesOptions` object. The Next.js factory declares no options interface of
its own and forwards yours whole, so every field below reaches both.

| Option | Type | Notes |
| ------ | ---- | ----- |
| `engine` | `HwpEngine` | Serve a supplied engine instead of the default `CliEngine`. A plain `HwpEngine` receives no per-call options, so its children are not cancellable from here and its caches are not scope-salted. |
| `bin` | `string` | Default engine only: explicit path to the engine binary. First in the resolution order below. |
| `timeoutMs` | `number` | Default engine only: per-invocation timeout, default `60000`. On a host with a hard request budget (a 60s serverless function), set this a few seconds under it so this package's 504 beats the platform's kill. |
| `locale` | `string` | Default engine only: language passed to the child as `HWP_LANG`, default `en`. Accepts `en`/`eng`/`english`/`c`/`posix` and `ko`/`kor`/`korean`. Unrelated to `@hwp-editor/react`'s `locale` prop, which is UI chrome only. |
| `maxRequestBytes` | `number` | Largest request admitted, default `52428800` (50 MiB). Compared against `Content-Length` before any buffering, so the figure covers the whole request envelope (multipart boundaries and part headers included), not the document alone. **Not a memory bound**; see Deployment assumptions. |
| `maxDocumentBytes` | `number` | Default engine only: largest document read back from the engine, default `104857600` (100 MiB). Checked on the file before it is read, for every route that returns a document; above it the request fails and the message states the limit. Rendered pages are not covered. |
| `sessions` | `SessionStore \| false` | In-memory cache of read-pipeline extras (fields/bookmarks/slots/info), keyed by an opaque id with a 30-minute idle TTL. It retains no document bytes and touches no filesystem. Pass `false` to disable. |
| `authorize` | `AuthorizeFn` | `(req, action) => Promise<string \| null>`. The trust boundary; see below. Defaults to allow-all. |

One more field belongs to the engine rather than to the route, so it is not in
the table above: `CliEngineOptions.workRoot` is the directory each call's
private staging directory is created under, default `os.tmpdir()`. `createCliEngine`
is exported for hosts that build the engine themselves; point `workRoot` at a
directory you own when you need to watch cleanup or keep staging off a shared
system temp directory, as this package's lifecycle tests do.

## Trust boundary

**This package owns no authentication and by default admits every request.**
A deny-by-default would break every existing caller and the one-line example
above, so the default is permissive and stated rather than hidden. Mounting
this handler on a route an untrusted client can reach, without supplying
`authorize`, means that client can run the binary on any document they send.

`authorize(req, action)` is the insertion point:

```ts
createHwpEditorRoutes({
  async authorize(req, action) {
    const session = await getSession(req); // your auth, your rules
    if (session === null) return null;     // -> HTTP 403, code `forbidden`
    return session.tenantId;               // -> the cache scope for this request
  },
});
```

Its return value answers two questions in one call, deliberately:

- **Admission.** `null` refuses the request with HTTP 403 and `error.code`
  `forbidden`. The message is a fixed literal: no host-authored reason string
  can ride out to an unauthenticated client. It is awaited **before any body is
  read**, so a refusal costs zero uploaded bytes and zero engine calls.
- **Tenancy.** The string it returns is the scope every server-side cache key is
  salted with: the session map in the handler and the inspection and undo-
  snapshot caches inside the engine. Two callers uploading identical bytes under
  different scopes share no entry of any kind. Because one call decides both,
  admission and isolation cannot disagree.

`GET /capabilities` is gated too; it discloses the resolved engine version.

With no hook supplied every request is allowed and every request uses the same
fixed scope, which is the correct behaviour for a single-tenant host and the
wrong behaviour for a multi-tenant one.

## Request admission

Every refusal below is decided before the corresponding cost is incurred.

Pre-buffer, from the method, URL and headers alone:

1. **Unknown action** → 404 `not_found`.
2. **Wrong method** → 405 `method_not_allowed` (`GET` for `capabilities`, `POST`
   for the rest).
3. **`authorize`** → 403 `forbidden`.
4. **`Content-Length`** → 413 when over `maxRequestBytes`, 400 when the header is
   absent or unparseable.

Post-buffer, before the binary spawns:

5. **Magic-byte sniff**: the upload must be a CFBF/OLE2 container (HWP5) or a
   zip whose first entry is a STORED `mimetype` reading `application/hwp+zip`
   (HWPX). Anything else is 400. About ninety bytes are read and nothing is
   decompressed.
6. **Op path filter**: `seal` is refused 400 `path_traversal`. `insert-image`
   requires matching uploaded PNG/JPEG assets; server-local paths are refused.

Two operational consequences worth knowing before you deploy:

- **A request with no `Content-Length` is refused with 400.** A proxy or ingress
  that re-frames uploads as `Transfer-Encoding: chunked` will therefore break
  every upload. The alternative, counting bytes as they arrive, would have to
  read the body first, which is exactly the cost the gate exists to avoid.
- **HTTP refuses `seal`; `insert-image` requires matching uploaded assets.**
  Image names refer only to staged PNG/JPEG uploads, never server-local files.
  The [uploaded images contract](#uploaded-images) describes names and limits.
  Tauri remains a local application transport with desktop-local paths; its
  client does not support uploaded image bytes.

## Deployment assumptions

Four things this package assumes and does not enforce. Each is enforced by the
container or the host, so each is stated here rather than in code.

**Memory: size the container at 2 GiB or more per concurrent CLI invocation.**
hwp-cli's own default limit profile (`hwp-cli-native-v1`) permits 512 MiB per
archive entry and 2 GiB per package at a compression ratio of up to 1000:1, and
`hwp cat` (which every read performs) materialises image data in memory. A
measured 9.0 MB HWPX upload drove a single invocation to 1.70 GB peak RSS while
staying entirely inside those legal limits. **`maxRequestBytes` (default 50 MiB)
is a buffering bound on the request envelope, not a memory bound**; the two do
not compose, and sizing the container against the upload cap is the specific
mistake this section exists to prevent. The figure is per concurrent
invocation, not a total.

**Temp filesystem: size it for the staged input plus the render output of as
many calls as run concurrently.** Each invocation stages its input document and
any render output in a private temp directory, removed only after the child
exits.

**Concurrency: this package does not bound it; the host does.** There is no
queue, no semaphore and no in-flight cap here. Combined with the memory figure
above, an unbounded concurrent request rate is an unbounded memory bill.

**Archive limits: this handler relies on `hwp-cli-native-v1` and deliberately
implements no second decompression, entry-count or XML-size guard.** A duplicate
guard in TypeScript would be a second thing to keep correct against the same
threat. Bumping the binary therefore means re-checking that the profile still
applies and is still default-on.

## Binary

Resolution order, first match wins:

1. the `bin` option
2. `HWP_EDITOR_BIN`
3. `HWP_CLI`
4. `ahwp` on `PATH`
5. `hwp` on `PATH`, only when `ahwp` is not there

Links 1-3 are used as given. Link 4 is the default; link 5 is the 1.x
compatibility name for the rename (agent-hwp#510), tried only when spawning
`ahwp` failed with ENOENT. A binary that was found and then failed its own
check is reported as that binary: it is never retried under the other name.
Link 5 goes away with 2.0.0, which the ceiling below now admits: agent-hwp#510
scopes that release to removing the `hwp` name, the legacy assets and the
formula shim, and any other 2.x break arrives here as an issue before it ships.

The resolved binary is verified once per engine instance, and must satisfy both
checks:

- **Version range**: at least `0.20.0`, and below `3.0.0`. The floor is hard: a
  binary under it lacks flags this package emits. The ceiling is only a
  major-version gate, because a version string is what a binary calls itself.
  It admits 2.x on the basis above; the flag handshake and the real-binary
  suites are what keep a moved surface from going unnoticed.
- **Flag handshake**: `ahwp edit --help` must list the flags the edit path
  emits — `--ops`, `--verify` and `--allow-partial` — matched on word
  boundaries. A binary that reports an acceptable version but has dropped a flag
  is refused with `error.code` `version`. That is the check that actually
  binds this package to what the binary can do.

Child environment: the child is spawned with a scrubbed environment. `PATH` and
`HOME` are passed through, `HWP_FONT_DIR` is the only `HWP_*` variable copied
from the ambient environment, and `HWP_LANG`, `LANG`, `LC_ALL` and `LC_MESSAGES`
are pinned by this package (the locale three to `C.UTF-8`). Everything else,
including any credential in the parent's environment, is stripped.

## Errors

Every non-2xx response is an `ErrorResponse`:
`{ error: { code, message, refusal?, insertion? } }`. An edit the engine
refuses for a reason the editor recognises carries `refusal`
(`unmatched_replace`, `run_range_conflict` or `range_tag`). A refused
`insert_blocks` carries `insertion`: `{ kind: "layout_overflow", blockMm?,
insertionMm? }`, `{ kind: "unknown_style", style }` or
`{ kind: "invalid_definition" }`. Both are set from core's classifiers, the
same ones the Tauri client uses. Branch on these fields, never on `message`,
which can contain values the user typed.
Codes map to statuses as follows: `bad_request`/`path_traversal`/
`unsupported_format` 400, `forbidden` 403, `not_found`/`session_not_found` 404,
`method_not_allowed` 405, `output_too_large` 413, `failed`/`protected` 422,
`cancelled` 499, `internal`/`version` 500, `unavailable` 503, `timeout` 504.

Messages carry no filesystem path and no raw CLI output. The binary path, the
staged temp file name and the child's stdout/stderr live on non-serialized
fields of the thrown `HwpCliError` (`stderr`, `detail`), which a host can catch
and log itself. This package has no logger and adds none.

## Develop

```sh
pnpm install
pnpm -r build
pnpm -r test        # server integration tests skip without a binary
pnpm -r typecheck
```

Point the suite at a specific binary with `HWP_EDITOR_BIN`.

## Uploaded images

An HTTP host advertising `capabilities().imageAssets === "v1"` accepts PNG/JPEG
bytes with edits. `EditOptions.assets` holds `{ name, data }` entries; an
`insert-image` op's `path` is the exact logical asset name, not a server path:

```ts
await engine.edit(document, [
  { kind: "insert-image", anchor: "Figure", path: "figure.png", width: 30, height: 20 },
], { assets: [{ name: "figure.png", data: pngBytes }] });
```

The HTTP client sends repeated multipart `asset` files using those names. Names
are ASCII basenames (1-128 characters, starting with a letter or digit, then
letters, digits, dot, underscore or hyphen), contain no `..`, and end in `.png`,
`.jpg` or `.jpeg`. Byte signatures must match the extension. The limits are eight
unique uploads, 10 MiB per image and 40 MiB of image data in total; the existing
request limit (50 MiB by default) also includes the document and multipart
headers. Every uploaded name must be referenced; one upload may serve multiple
insertions.

The CLI adapter writes controlled `asset-<index>.png` or `asset-<index>.jpg`
files with mode 0600 inside the same private call directory as the input and ops
file. Only matched image references are rewritten to those staged paths. The
directory is removed after success or failure. Signature checks admit the
supported formats; hwp-cli owns image decoding, validation and embedding. HTTP
never accepts server-local image paths or `seal` operations. The Tauri client
does not support uploaded image bytes; desktop-local image paths remain a
separate host operation.
