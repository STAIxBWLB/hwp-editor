# Review instructions

Read by the required pre-merge reviewer (Claude Code, Codex or Kimi Code), additional
`/codex:review` or `/code-review` passes, and human reviewers alike.

## Passes

Run these passes and tag every finding with its pass:

- **Bugs**: logic errors, broken edge cases, regressions in reading, rendering, selection or editing.
  Error messages: a new or changed error, refusal or failure message a person or agent sees names the
  cause (what failed and why) and the next step (the command, setting or target that fixes it). A
  message missing either is a finding; Important when it is the only signal of a blocked action (a
  refused edit, a failed render), otherwise a nit.
- **Security**: path traversal or unchecked sizes on uploaded documents and assets, argv injection into
  the `ahwp` binary, secrets in workflows or logs.
- **Compliance**: the change matches the issue spec and the approved plan, and respects the invariants
  below. Workflow changes are also checked for a timeout on every job and PR-only cancellation.
- **Instruction prose** (changes to REVIEW.md, agent instructions, skill files or prompts): each
  directive says what to do, when and where, and names the failure it prevents; rationale and history
  stay out of the agent-read text. Nits unless runtime behavior changes.

## Repo focus

- **Legacy argv separators**: inspect `packages/core/src/ops.ts:opValue` and its guard
  list `argvSeparatorFields`, and require structural separators in joined fields to be refused with a
  cause and next step before CLI serialization; tail values preserved by hwp-cli's `split_once`
  parsing remain allowed. The guard list is a `switch` that is exhaustive by typecheck, so a new op
  kind has to say what its value joins on: a `default` that returns no fields would let it join on a
  structural separator unchecked, and the engine would then split the value somewhere else. A value
  the argv form decides by shape rather than by a separator is refused the same way (`delete-table`'s
  numeric anchor).
- **Failure wrappers keep the engine cause.** When rewriting engine `failed` errors,
  retain the original cause or name only the specific command known to have failed
  (`packages/server/src/cli-engine.ts`, `rethrowUploadedImageFailure`); a mixed edit
  batch must not receive an image-only remedy just because it contains uploads.
- **Structured edit refusals take precedence.** Validate `edit-report-v1` 1.x and classify a
  present `refusal` from its `code` and typed `values` in `packages/core/src/edit-report.ts`
  and `refusals.ts`. Never select a class or width from that report's message, issue prose,
  user-valued path segments or a Caused-by list. Unknown nonempty codes in supported 1.x
  reports project to `unclassified` with empty values and retained message; malformed consumed
  fields still fail closed.
  When no structured refusal is available, preserve the host/server's existing semantic fields
  or fixed-head/tail stderr classification, regardless of engine version, then fall back to
  generic diagnostics. The existing `layout_overflow` issue-list reader in `insertion-refusals.ts`
  remains a no-report compatibility exception; add no other text reader. A valid structured
  refusal, including `unclassified`, must not fall through to that exception or conflicting fields.
  Map `document_protected` (1.2) from typed `protection` through the existing protection
  reasons and step in `errors.ts`; password stays `failed` with a password-specific remedy.
  Map `verify_mismatch` (1.3) to `output_validation`, naming only validated count invariant
  names, or canonical digest mismatch for empty counts, plus a next step. These structured
  outcomes take precedence over diagnostic protection classification. Keep the existing
  no-report and schema 1.1 protection backstops, where those codes were absent; never use
  them to override a valid newer structured refusal or rescue a malformed report.
  For `apply_form_bindings` on released ahwp 2.0.0, do not require a separate `--report`;
  use the mandatory receipt and optional preview in `packages/server/src/form-engine.ts`.
  Keep native failures without a structured refusal as `engine_refused` with rediscover,
  review-plan/values and preview-again steps; never infer a cause from diagnostic prose.
  Keep typed discovery/plan/value preflight refusals separate, including growth without
  reflow and its two remedies: allow reflow, or stay within the original length.
  For the release limitation's background, see `docs/integration-maru.md` (Source-bound forms).

- **hwp-cli is the only document engine.** The server drives the released `ahwp` binary (`hwp` is
  its 1.x compatibility name) and gates its version (`packages/server/src/cli-engine.ts:72` minimum,
  `:114` exclusive maximum). Wire shapes come from hwp-cli contracts (`segment-envelope-v2`,
  `render-layout-v1`, `edit-ops-v1`, `edit-report-v1`); a field the engine does not publish is a
  finding, not a client-side guess.
- **Envelope projection is validated.** The kind vocabulary is enforced where a wire envelope is
  projected (`packages/core/src/segments.ts:175`) and where a decoded one is validated on the way in
  (`:419`). New engine artifacts the client relies on are validated the same way before they drive
  behavior.
- **Check that each selection action maps to exactly the selected content.** A canvas or
  paragraph-list click goes through `selectionAction` and `resolveSelection`
  (`packages/core/src/selection.ts`): a multi-selection holds paragraphs, a cell enters as all of
  its own paragraphs, a run-level selection stays at run level (Ctrl toggles the runs of the unit
  it hits, Shift extends in run order, and a selection never mixes runs and paragraphs; #71), and
  a table, image, field, bookmark or a paragraph with no runs adds nothing and reports its reason
  instead. A resolver that walks up to the parent paragraph hands the host's text or table to a
  delete, and a cell narrowed to its first paragraph edits half a cell silently. The other path is a
  set the editor derives itself rather than a click on a unit: that one dispatches a single
  `selectMany` and never goes through `selectionAction`, because there is no clicked unit to toggle
  — select-similar (`SegmentInspector.tsx`, `selectSimilar`), a style row (`StylesPanel.tsx:343`)
  and the paragraphs an insertion adds (the inserted-paragraph effect in `HwpEditor.tsx`) all take
  it.
  The state stores the primary first and keeps the caller's order for the rest
  (`packages/core/src/state.ts:156`), so a reader that needs document order sorts with
  `compareSegments` instead of trusting the ref list.
- **Engine report schema versions.** When reviewing report parsers, require supported-major
  matching (`1.x`), never exact minor equality, and reject malformed consumed fields
  (`packages/core/src/templates.ts:reportSchemaVersion`,
  `packages/server/src/template-engine.ts:lint`).
- **A component-local list always starts its own numbering.** A component may carry `lists`
  and a paragraph's `list: {name, level}` (`packages/core/src/components.ts`); the definition
  travels to `insert_blocks` as its `lists` map (`packages/core/src/ops.ts`), which the engine
  compiles into its own numbering record, so an inserted list starts at the definition's `start`
  and never continues a list in the target, whose own numbering stays as it was (#176). A
  reference the component does not define, a level its definition lacks, and a component-local
  list on an engine below agent-hwp 1.5.0 (the release that writes one, agent-hwp#472) are each
  refused with a cause and a next step before the op is sent; markers written into the text runs
  remain the fallback. Numbering an inserted list from the target's record, or letting the engine
  be the one to refuse a definition the client could have checked, is a finding.
- **Both locales ship together.** `ko` is declared `const ko: MessageTable`, and `MessageTable` is
  `typeof en` (`packages/react/src/messages.ts`), so a missing Korean key fails typecheck. A new
  control without strings in both tables is a finding.
- **No stored credential on the release path.** REL-02 (`packages/server/test/repo-guards.test.ts`,
  `describe("REL-02: the release path carries no stored credential")`, via `storedCredentialViolations`
  and `registryInputViolations`) rejects any `secrets.` reference in any workflow.
- **e2e never gates a publishing job.** PKG-10 (`packages/server/test/repo-guards.test.ts`,
  `describe("PKG-10: the e2e job never gates a publishing job")`, via `e2eGatingViolations`) keeps
  the e2e job in its own workflow.
- **Transports stay in step.** A field added to `PageImage`, `RenderPageWire` or an engine method is
  carried by the HTTP client (`packages/core/src/http-engine.ts`), the Tauri client
  (`packages/core/src/tauri.ts`) and the server routes (`packages/server/src/routes.ts`) in the same
  change, with a fallback for hosts that do not send it.

## Findings

Each finding carries its pass, severity, evidence (`file:line` or a reproduction), and provenance:
introduced by this change, pre-existing, or indeterminate. Pre-existing findings go to a follow-up issue
instead of widening the change. Report what was reviewed and what was not reached.

## Re-review

Hand the reviewer the diff, the spec and this file, and let it read the rest of the repo. Do not hand it
fix-status claims, earlier dispositions or do-not-reflag notes. Judge recurrence by the violated
invariant, not by wording.

## What Important means here

Reserve Important for findings that break behavior, corrupt or lose document content, leak data, or
violate an invariant above. Style and naming are nits.

## Cap the nits

Report at most 5 nits per review; summarize the rest as a count.

## Do not report

- Generated paths: `pnpm-lock.yaml` (style only; a lockfile change without a matching manifest change
  stays in the Security pass), `packages/*/dist/`, `apps/playground/public/fixtures/` seeded files.
- Anything CI already enforces: `pnpm -r build`, `pnpm -r typecheck`, `pnpm -r test` on Node 22 and 24,
  the package tarball smoke test (`scripts/smoke-consumer.mjs`).

## Feedback into AGENTS.md

When the same finding appears twice, the correction goes into the repo's agent instructions in the same
PR.

---

Findings need an evidence-based disposition. Merges follow the owner's instruction or delegation.

## Form binding transport parity (#177)

- Keep `discoverForms` / `applyFormBindings`, `formBindings: "v1"`, HTTP routes and
  Tauri command arguments aligned. A host without the explicit capability or an
  engine below 2.0.0 must not expose the Form panel.
- Check version-1 discovery/plan/receipt/preview validators, exact value keys,
  Unicode budgets, explicit reflow, duplicate ownership, same-format refusal and
  host-owned artifact paths. `apply_form_bindings` stays exclusive and atomic.
- Check that dry run returns no native bytes and cannot change the editor, apply
  uses the reviewed plan, and source/input changes retire the preview. Existing
  fill/slots behavior stays unchanged.
- `packages/server/test/form-binding.test.ts` exercises any released binary in the supported 2.x window
  (`inReleased2xWindow`: >= 2.0.0, below the engine maximum)
  and the approved small Hancom-authored grade-D fixture. Playground seed includes
  `form-binding-demo.hwpx`. Grade-C corpus checks are local only; never add source
  names, bytes, hashes or text to reports or commits. Semantic checks do not
  supply render/font/native-open acceptance.
