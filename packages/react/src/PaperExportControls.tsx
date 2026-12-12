import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { exportBytesMatch, sniffDocumentFormat } from "@hwp-editor/core";
import type { DocumentHandle, ExportFormat } from "@hwp-editor/core";
import { ErrorLine } from "./ErrorLine.js";
import { toEditorError } from "./errors.js";
import { useHwpEditorContext } from "./context.js";
import { exportStatus, exportStatusReason } from "./template-support.js";

export interface PaperExportControlsProps {
  document: DocumentHandle | null;
  onPaperExport?: (document: DocumentHandle) => void;
}

/** Exports the open document, applied edits included, as another format. */
export function PaperExportControls({ document, onPaperExport }: PaperExportControlsProps): JSX.Element {
  const { engine, capabilities, store, state, onError, t } = useHwpEditorContext();
  const [running, setRunning] = useState<ExportFormat | null>(null);
  const [result, setResult] = useState<{ name: string; warnings: string[] } | null>(null);
  const [error, setError] = useState<ReturnType<typeof toEditorError> | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    setRunning(null);
    setResult(null);
    setError(null);
    // Leaving this document, or the panel, drops the response still in flight.
    return () => { generation.current += 1; };
  }, [document]);

  const pendingEdits = state.pendingOps.length > 0 || state.status === "applying";
  const pdf = exportStatus(engine, capabilities, "pdf");
  const hwp = exportStatus(engine, capabilities, "hwp");
  const commonReason = document === null
    ? t("paper.exportOpenDocument")
    : pendingEdits
      ? t("paper.exportPendingEdits")
      : onPaperExport === undefined
        ? t("paper.exportHostMissing")
        : "";
  const pdfReason = commonReason || exportStatusReason(t, pdf, "pdf");
  const hwpReason = commonReason || exportStatusReason(t, hwp, "hwp")
    || (document !== null && sniffDocumentFormat(document.data) === "hwp" ? t("paper.exportAlreadyHwp") : "");
  const reasons = [...new Set([pdfReason, hwpReason, t("paper.exportDocxUnavailable")].filter(reason => reason !== ""))];

  const run = async (format: ExportFormat): Promise<void> => {
    if (running !== null || document === null || engine.exportDocument === undefined) return;
    const current = ++generation.current;
    const stale = (): boolean => generation.current !== current || store.getState().document !== document;
    setRunning(format);
    setResult(null);
    setError(null);
    try {
      const exported = await engine.exportDocument(document, format);
      if (stale()) return;
      // A host may supply its own engine, so the bytes are checked here too.
      if (!exportBytesMatch(exported.document.data, format)) throw new Error(`Export did not return a ${format.toUpperCase()} file; check the host engine and retry.`);
      setResult({ name: exported.document.name, warnings: exported.warnings });
      onPaperExport?.(exported.document);
    } catch (cause) {
      if (stale()) return;
      setError(toEditorError(cause));
      onError?.(cause);
    } finally {
      if (generation.current === current) setRunning(null);
    }
  };

  const fontSubstituted = result?.warnings.some(warning => warning.includes("font_substituted")) ?? false;

  return (
    <section className="hwped-paper-export" aria-label={t("paper.exportSection")} aria-busy={running !== null}>
      <h3>{t("paper.exportSection")}</h3>
      {reasons.map(reason => <p className="hwped-hint" key={reason}>{reason}</p>)}
      <div className="hwped-row">
        <button type="button" className="hwped-btn hwped-btn-primary" disabled={pdfReason !== "" || running !== null} onClick={() => void run("pdf")}>
          {running === "pdf" ? t("paper.exporting") : t("paper.exportPdf")}
        </button>
        <button type="button" className="hwped-btn" disabled={hwpReason !== "" || running !== null} onClick={() => void run("hwp")}>
          {running === "hwp" ? t("paper.exporting") : t("paper.exportHwp")}
        </button>
        <button type="button" className="hwped-btn" disabled>{t("paper.exportDocx")}</button>
      </div>
      {result !== null && (
        <div role="status">
          <p className="hwped-hint">{t("paper.exported", { name: result.name })}</p>
          {fontSubstituted && <p className="hwped-hint">{t("paper.exportFontSubstituted")}</p>}
          {result.warnings.length > 0 && (
            <ul className="hwped-fields" aria-label={t("paper.exportWarnings")}>
              {result.warnings.map((warning, index) => <li className="hwped-field-item" key={`${index}:${warning}`}>{warning}</li>)}
            </ul>
          )}
        </div>
      )}
      {error !== null && <ErrorLine prefix={t("error.prefix.paper")} {...error} />}
    </section>
  );
}
