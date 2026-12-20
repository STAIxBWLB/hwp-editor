import { useEffect, useInsertionEffect, useMemo, useRef, useState } from "react";
import {
  composeSpecForVersion, renderDiagnosticsFrom, renderDiagnosticsVersionSupported,
  type Capabilities, type ComposeResult, type DocumentHandle, type HwpEngine, type PageImage, type ResolvedRecipe,
} from "@hwp-editor/core";
import { useHwpEditorContext } from "./context.js";
import type { TFunction } from "./messages.js";
import { useMounted } from "./mounted.js";
import { templateMethodStatus } from "./template-support.js";

export function memoSupport(engine: HwpEngine, caps: Capabilities | null, t: TFunction): string {
  if (!caps || !renderDiagnosticsVersionSupported(caps.version) || caps.renderDiagnostics !== "v1" ||
      !engine.renderDiagnostics || !caps.formats.includes("hwpx") || !templateMethodStatus(engine, caps, "lint").supported) {
    return t("memo.requirements");
  }
  return !caps.editable ? t("memo.readOnly") : "";
}

export interface Candidate {
  document: DocumentHandle;
  pages: PageImage[];
  warnings: string[];
  hash: string;
}

async function checksum(data: Uint8Array, t: TFunction) {
  if (!globalThis.crypto?.subtle) throw new Error(t("memo.noDigest"));
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(data));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Shared by fixed forms and the memo. The engine gets independent byte copies so a
// reference retained by a check cannot mutate the document after review.
export async function reviewCandidate(
  engine: HwpEngine, input: DocumentHandle, current: () => boolean, t: TFunction, expectedPages = 2,
): Promise<Candidate | null> {
  if (!engine.lint || !engine.renderDiagnostics) throw new Error(t("memo.requirements"));
  if (!input?.data?.length || !/\.hwpx$/i.test(input.name)) throw new Error(t("memo.invalidOutput"));
  const document = { name: input.name, data: new Uint8Array(input.data) };
  const copy = () => ({ name: document.name, data: document.data.slice() });
  const validation = await engine.validate(copy());
  if (!current()) return null;
  if (!validation.valid || validation.errors.length) {
    throw new Error([t("memo.invalidOutput"), ...validation.errors.map(e => e.message)].join(" "));
  }
  const lint = await engine.lint(copy());
  if (!current()) return null;
  if (lint.findings.some(f => f.severity === "error")) {
    throw new Error([t("memo.lintError"), ...lint.findings.map(f => f.message)].join(" "));
  }
  const rendered = await engine.renderDiagnostics(copy(), { format: "png", pages: "all", dpi: 96 });
  if (!current()) return null;
  const { report, pages } = renderDiagnosticsFrom(rendered.pages, rendered);
  const hash = await checksum(document.data, t);
  if (!current()) return null;
  const ordered = [...pages].sort((a, b) => a.page - b.page);
  if (report.input.format !== "hwpx" || report.input.bytes !== document.data.length || report.input.sha256 !== hash ||
      !report.complete || report.total_pages !== pages.length ||
      ordered.some((p, i) => p.page !== i + 1 || !p.data.length || !(p.width > 0 && p.height > 0)) ||
      report.issues.some(issue => issue.severity === "error")) {
    throw new Error(t("memo.invalidPreview"));
  }
  const warnings = lint.findings.map(f => f.message);
  if (!report.font_coverage.substitution_free || !report.font_resolution_complete) warnings.push(t("memo.fonts"));
  for (const issue of report.issues) {
    if (issue.code !== "font_substituted" || report.font_coverage.substitution_free) {
      warnings.push(t("memo.renderIssue", { issue: issue.code, count: issue.count }));
    }
  }
  if (!report.issue_log_complete) warnings.push(t("memo.logIncomplete"));
  if (pages.length !== expectedPages) warnings.push(t("memo.flow"));
  return { document, pages: ordered, warnings, hash };
}

interface PreviewOptions {
  resolved: ResolvedRecipe | null;
  name: string;
  version: string;
  paused: boolean;
  onComposed: (document: DocumentHandle) => string | void;
}
interface PreviewState {
  attempt: number;
  imageFailed: () => void;
  previous: Candidate | null;
  candidate: Candidate | null;
  failure: string;
  failureStage: "preview" | "create" | null;
  accepting: boolean;
  sent: boolean;
  retry: () => void;
  accept: () => void;
}

export function useMemoPreview({ resolved, name, ...options }: PreviewOptions): PreviewState {
  const { engine } = useHwpEditorContext();
  const produce = useMemo(() => resolved && (() =>
    engine.compose(composeSpecForVersion(resolved.spec, options.version), name)), [engine, resolved, options.version, name]);
  return useDocumentPreview({ ...options, produce, expectedPages: 2, support: memoSupport });
}

interface DocumentPreviewOptions extends Omit<PreviewOptions, "resolved" | "name"> {
  produce: ((active: () => boolean) => Promise<ComposeResult>) | null;
  expectedPages: number;
  support: typeof memoSupport;
}

export function useDocumentPreview({
  produce, expectedPages, support, version, paused, onComposed,
}: DocumentPreviewOptions): PreviewState {
  const { engine, t, store, state, loadEpoch, loadSettled, onError } = useHwpEditorContext();
  const mounted = useMounted();
  const [attempt, setAttempt] = useState(0);
  const epoch = loadEpoch();
  const source = state.document;
  // P0 has no assets and only HWPX. Every change, including undo and leaving the unsupported
  // format, gets a fresh ticket even if the previous document data is again identical.
  const ticket = useMemo(() => ({ produce, engine, source, epoch, version, expectedPages, support, paused, attempt }),
    [produce, engine, source, epoch, version, expectedPages, support, paused, attempt]);
  const live = useRef(ticket);
  useInsertionEffect(() => { live.current = ticket; }, [ticket]);
  const [preview, setPreview] = useState<{ ticket: typeof ticket; value: Candidate } | null>(null);
  const [error, setError] = useState<{ ticket: typeof ticket; message: string; stage: "preview" | "create" } | null>(null);
  const [accepting, setAccepting] = useState(false);
  const [sent, setSent] = useState(false);
  const lock = useRef(false);
  const consumed = useRef<Candidate | null>(null);
  const candidate = preview?.ticket === ticket && error?.ticket !== ticket ? preview.value : null;
  const current = (): boolean => {
    const latest = store.getState();
    return mounted.current === true && live.current === ticket && !paused && loadEpoch() === epoch && loadSettled() &&
      latest.document === source && !latest.pendingOps.length && latest.status !== "applying";
  };
  const verifyHost = async () => {
    const caps = await engine.capabilities();
    if (caps.version !== version || support(engine, caps, t)) throw new Error(t("memo.hostChanged"));
  };
  function fail(cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    setError({ ticket, stage: "preview", message: t("memo.failed", { message }) });
    onError?.(cause);
  }
  // The hand-over runs after a reviewed file exists, so it reports its own stage
  // and the creation sentence rather than the preview one.
  function failHandOver(cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    setError({ ticket, stage: "create", message: t("memo.createFailed", { message }) });
    onError?.(cause);
  }

  useEffect(() => {
    if (!produce || paused) return;
    let cancelled = false;
    const active = () => !cancelled && current();
    const run = async () => {
      if (!active()) return;
      await verifyHost();
      if (!active()) return;
      const { document, report } = await produce(active);
      if (!active()) return;
      const value = await reviewCandidate(engine, document, active, t, expectedPages);
      if (!active() || !value) return;
      if (report && typeof report === "object" && "warnings" in report &&
          Array.isArray(report.warnings) && report.warnings.length) value.warnings.push(t("memo.composeWarning"));
      setPreview({ ticket, value });
    };
    const timer = setTimeout(() => {
      void run().catch(cause => { if (active()) fail(cause); });
    }, 350);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [ticket]);

  async function accept() {
    if (!candidate || !current() || lock.current || consumed.current === candidate) return;
    lock.current = true;
    setAccepting(true);
    try {
      await verifyHost();
      if (!current() || consumed.current === candidate) return;
      consumed.current = candidate;
      const refusal = onComposed(candidate.document);
      if (typeof refusal === "string") throw new Error(refusal);
      if (mounted.current) setSent(true);
    } catch (cause) {
      if (current()) failHandOver(cause);
    } finally {
      lock.current = false;
      if (mounted.current) setAccepting(false);
    }
  }

  return {
    attempt: preview?.ticket.attempt ?? 0,
    imageFailed: () => {
      if (!candidate || !current()) return;
      // Image decoding can fail even while the final capability check is awaiting the host.
      consumed.current = candidate;
      fail(new Error(t("memo.invalidPreview")));
    },
    previous: preview?.value ?? null, candidate, failure: error?.ticket === ticket ? error.message : "",
    failureStage: error?.ticket === ticket ? error.stage : null,
    accepting, sent, retry: () => setAttempt(n => n + 1), accept: () => void accept(),
  };
}
