import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import {
  blindReviewCopy,
  normalizePaperNames,
  parseAnonymizeReport,
  parsePaperFrontMatter,
  segmentRef,
} from "@hwp-editor/core";
import type {
  AnonymizeReportV1,
  DocumentHandle,
  PaperAnonymizeFinding,
  PaperMapV1,
  Segment,
} from "@hwp-editor/core";
import { ErrorLine } from "./ErrorLine.js";
import { toEditorError } from "./errors.js";
import { useHwpEditorContext } from "./context.js";
import { paperAnonymizeStatus, paperAnonymizeStatusReason } from "./template-support.js";

export interface PaperAnonymizeControlsProps {
  document: DocumentHandle | null;
  map: PaperMapV1 | null;
  manuscript?: string | null;
  onPaperAnonymize?: (document: DocumentHandle, report: AnonymizeReportV1) => void;
}

interface AnonymizeResult {
  report: AnonymizeReportV1;
  copyAttempted: boolean;
}

function namesFromManuscript(manuscript: string | null | undefined): string[] {
  if (manuscript == null) return [];
  try {
    const authors = parsePaperFrontMatter(manuscript).frontMatter.authors ?? [];
    return normalizePaperNames(authors.flatMap(author => [author.name, author.name_en, author.email, author.orcid]
      .filter((name): name is string => typeof name === "string")));
  } catch {
    return [];
  }
}

function segmentForAddress(envelope: ReturnType<typeof useHwpEditorContext>["envelope"], address: string): Segment | undefined {
  if (envelope === null) return undefined;
  const path = address.split(".").map(value => Number(value));
  if (path.length < 2 || path.some(value => !Number.isSafeInteger(value) || value < 0)) return undefined;
  const section = path[0]!;
  const indices = path.slice(1);
  const samePath = (candidate: readonly number[] | undefined): boolean =>
    candidate !== undefined && candidate.length === indices.length && candidate.every((value, index) => value === indices[index]);
  return envelope.segments.find(segment =>
    segment.kind === "para" && segment.section === section && samePath(segment.indices),
  ) ?? envelope.segments.find(segment =>
    segment.kind === "para" && segment.section === section && segment.para === indices[0] &&
    (segment.indices === undefined || segment.indices.length === 1),
  );
}

function findingText(finding: PaperAnonymizeFinding, names: readonly string[], t: ReturnType<typeof useHwpEditorContext>["t"]): string {
  switch (finding.kind) {
    case "summary": return t("paper.anonymizeFindingSummary", {
      field: t("paper.anonymizeSummaryFieldLabel", { field: finding.field }),
    });
    case "document_history": case "memos": case "track_change_authors":
      return t("paper.anonymizeFindingCount", {
        kind: t("paper.anonymizeFindingKindLabel", { kind: finding.kind }),
        count: finding.count,
      });
    case "role_paragraph": return t("paper.anonymizeFindingRole", {
      role: t("paper.anonymizeRoleLabel", { role: finding.role }),
    });
    case "literal": return t("paper.anonymizeFindingLiteral", {
      kind: t("paper.anonymizeFindingKindLabel", { kind: finding.kind }),
      name: names[finding.needle] ?? "",
      count: finding.occurrences,
    });
    case "file_name": return t("paper.anonymizeFindingNeedle", {
      kind: t("paper.anonymizeFindingKindLabel", { kind: finding.kind }),
      name: names[finding.needle] ?? "",
    });
    case "unsupported_location":
      return t("paper.anonymizeFindingUnsupported", {
        location: t("paper.anonymizeLocationLabel", { location: finding.location }),
        target: "needle" in finding
          ? names[finding.needle] ?? ""
          : t("paper.anonymizeRoleLabel", { role: finding.role }),
      });
    case "preview_text": case "stored_bytes":
      return t("paper.anonymizeFindingNeedle", {
        kind: t("paper.anonymizeFindingKindLabel", { kind: finding.kind }),
        name: names[finding.needle] ?? "",
      });
    case "preview_image": return t("paper.anonymizeFindingPreviewImage");
  }
}

export function PaperAnonymizeControls({
  document,
  map,
  manuscript = null,
  onPaperAnonymize,
}: PaperAnonymizeControlsProps): JSX.Element {
  const { engine, capabilities, store, state, envelope, onError, t } = useHwpEditorContext();
  const status = paperAnonymizeStatus(engine, capabilities);
  const idPrefix = useId();
  const [nameText, setNameText] = useState("");
  const [busy, setBusy] = useState(false);
  const [runningCopy, setRunningCopy] = useState<boolean | null>(null);
  const [result, setResult] = useState<AnonymizeResult | null>(null);
  const [error, setError] = useState<ReturnType<typeof toEditorError> | null>(null);
  const generation = useRef(0);
  const names = useMemo(() => normalizePaperNames(nameText.split(/\r?\n/u)), [nameText]);
  const manuscriptNames = useMemo(() => namesFromManuscript(manuscript), [manuscript]);
  const pendingEdits = state.pendingOps.length > 0 || state.status === "applying";

  useEffect(() => {
    generation.current += 1;
    setResult(null);
    setError(null);
    setBusy(false);
    setRunningCopy(null);
  }, [document, map, nameText]);
  useEffect(() => () => { generation.current += 1; }, []);

  const invalidate = (): void => {
    generation.current += 1;
    setResult(null);
    setError(null);
    setBusy(false);
    setRunningCopy(null);
  };

  const disabledReason = document === null
    ? t("paper.anonymizeOpenDocument")
    : !status.supported
      ? paperAnonymizeStatusReason(t, status)
      : pendingEdits
        ? t("paper.anonymizePendingEdits")
        : "";
  const callbackMissing = onPaperAnonymize === undefined;

  const run = async (copy: boolean): Promise<void> => {
    if (
      disabledReason !== "" || busy || document === null || !status.supported ||
      engine.paperAnonymize === undefined || (copy && callbackMissing)
    ) return;
    const current = ++generation.current;
    setBusy(true);
    setRunningCopy(copy);
    setResult(null);
    setError(null);
    let next: AnonymizeResult;
    let copyDocument: DocumentHandle | null;
    try {
      const response = await engine.paperAnonymize({
        document,
        ...(map === null ? {} : { map }),
        names,
        copy,
      });
      const report = parseAnonymizeReport(response.report);
      if (report.needles !== names.length) throw new Error("Paper anonymize report does not match the normalized names sent; retry with the same names.");
      const expectsCopy = copy && report.clean;
      if ((response.document !== null) !== expectsCopy || (report.scrubbed !== null) !== expectsCopy) {
        throw new Error("Paper anonymize copy result disagrees with the request; inspect the document and retry.");
      }
      copyDocument = response.document === null ? null : blindReviewCopy(response.document.data);
      next = { report, copyAttempted: copy };
    } catch (cause) {
      if (generation.current === current) {
        setError(toEditorError(cause));
        onError?.(cause);
      }
      return;
    } finally {
      if (generation.current === current) {
        setBusy(false);
        setRunningCopy(null);
      }
    }
    if (generation.current !== current || store.getState().document !== document) return;
    setResult(next);
    if (copyDocument !== null) onPaperAnonymize?.(copyDocument, next.report);
  };

  const hints: string[] = [];
  if (map === null) hints.push(t("paper.anonymizeMapNotChecked"));
  if (names.length === 0) hints.push(t("paper.anonymizeNamesNotChecked"));
  const checkBlocked = disabledReason !== "" || busy;
  const saveReason = disabledReason !== "" ? disabledReason : callbackMissing ? t("paper.anonymizeHostMissing") : "";
  const saveBlocked = saveReason !== "" || busy;

  return (
    <section className="hwped-paper-anonymize" aria-label={t("paper.anonymizeSection")} aria-busy={busy}>
      <h3>{t("paper.anonymizeSection")}</h3>
      {disabledReason !== "" && <p className="hwped-hint">{disabledReason}</p>}
      {callbackMissing && <p className="hwped-hint">{t("paper.anonymizeHostMissing")}</p>}
      {hints.map((hint, index) => <p className="hwped-hint" key={`${index}:${hint}`}>{hint}</p>)}
      <div className="hwped-field">
        <label className="hwped-label" htmlFor={`${idPrefix}-names`}>{t("paper.anonymizeNamesLabel")}</label>
        <textarea
          className="hwped-input"
          id={`${idPrefix}-names`}
          rows={5}
          value={nameText}
          onChange={event => {
            const value = event.currentTarget.value;
            invalidate();
            setNameText(value);
          }}
        />
      </div>
      <div className="hwped-row">
        <button type="button" className="hwped-btn" disabled={busy || manuscriptNames.length === 0}
          onClick={() => {
            invalidate();
            setNameText(manuscriptNames.join("\n"));
          }}>
          {t("paper.anonymizeFillNames")}
        </button>
        <button type="button" className="hwped-btn" disabled={checkBlocked} onClick={() => void run(false)}>
          {busy && runningCopy === false ? t("paper.anonymizeChecking") : t("paper.anonymizeCheck")}
        </button>
        <button type="button" className="hwped-btn hwped-btn-primary" disabled={saveBlocked} onClick={() => void run(true)}>
          {busy && runningCopy === true ? t("paper.anonymizeSaving") : t("paper.anonymizeSave")}
        </button>
      </div>
      {result !== null && (
        <section aria-label={t("paper.anonymizeReport")}>
          <h4>{t("paper.anonymizeReport")}</h4>
          {result.report.clean && (
            <p className="hwped-hint">
              {result.copyAttempted
                ? t("paper.anonymizeSaved", { paragraphs: result.report.scrubbed?.deleted_paragraphs ?? 0 })
                : map === null || names.length === 0
                  ? t("paper.anonymizeNoFindings")
                  : t("paper.anonymizeClean")}
            </p>
          )}
          {result.report.unresolved_roles.length > 0 && (
            <section aria-label={t("paper.anonymizeUnresolvedRoles")}>
              <h5>{t("paper.anonymizeUnresolvedRoles")}</h5>
              <ul className="hwped-fields">{result.report.unresolved_roles.map(role => (
                <li className="hwped-field-item" key={role}>{t("paper.anonymizeRoleLabel", { role })}</li>
              ))}</ul>
            </section>
          )}
          <p className="hwped-hint">{t("paper.anonymizeFileNameNotChecked")}</p>
          {result.report.findings.length > 0 && (
            <section aria-label={t("paper.anonymizeFindings", { count: result.report.findings.length })}>
              <h5>{t("paper.anonymizeFindings", { count: result.report.findings.length })}</h5>
              <ul className="hwped-fields">
                {result.report.findings.map((finding, index) => {
                  const label = findingText(finding, names, t);
                  const address = "address" in finding ? finding.address : null;
                  const target = address === null || result.copyAttempted ? undefined : segmentForAddress(envelope, address);
                  return (
                    <li className="hwped-field-item" key={`${finding.kind}:${index}`}>
                      {target === undefined
                        ? <span>{label}</span>
                        : <button type="button" className="hwped-btn" onClick={() => store.dispatch({ type: "select", selection: segmentRef(target) })}>{label}</button>}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {result.report.findings.some(finding => finding.kind === "preview_image") && (
            <p className="hwped-hint" role="status">{t("paper.anonymizePreviewImageNote")}</p>
          )}
          {result.copyAttempted && result.report.scrubbed === null && (
            <section aria-label={t("paper.anonymizeCopyNotWritten")}>
              <p className="hwped-hint">{t("paper.anonymizeCopyNotWritten")}</p>
              <p className="hwped-hint">
                {result.report.findings.some(finding => finding.kind === "document_history")
                  ? t("paper.anonymizeNextHistory")
                  : result.report.unresolved_roles.length > 0
                    ? t("paper.anonymizeNextRoles")
                    : t("paper.anonymizeNextManual")}
              </p>
            </section>
          )}
        </section>
      )}
      {error !== null && <ErrorLine prefix={t("error.prefix.paper")} {...error} />}
    </section>
  );
}
