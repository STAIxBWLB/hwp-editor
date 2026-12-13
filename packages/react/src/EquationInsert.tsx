import { useEffect, useId, useRef, useState } from "react";
import type { JSX } from "react";
import { paperEquationLatexValid, paperEquationMarkdown, paperLabelIdValid, sniffDocumentFormat } from "@hwp-editor/core";
import type { DocumentHandle, PageImage, PaperMapV1 } from "@hwp-editor/core";
import { ErrorLine } from "./ErrorLine.js";
import { toEditorError } from "./errors.js";
import { useHwpEditorContext } from "./context.js";
import { pageData } from "./TemplatePanel.js";

/** LaTeX and label id fields. The preview is a real build of one equation in the open template. */
export function EquationInsert({ labels, supported, template, map, onInsert }: {
  labels: string[];
  supported: boolean;
  template: DocumentHandle | null;
  map: PaperMapV1 | null;
  onInsert: (markdown: string) => void;
}): JSX.Element {
  const { engine, onError, t } = useHwpEditorContext();
  const idPrefix = useId();
  const [latex, setLatex] = useState("");
  const [id, setId] = useState("");
  const [refusal, setRefusal] = useState("");
  const [busy, setBusy] = useState(false);
  const [pages, setPages] = useState<PageImage[]>([]);
  const [error, setError] = useState<ReturnType<typeof toEditorError> | null>(null);
  const request = useRef(0);

  /** Drop the preview and any preview still on its way. */
  const reset = (): void => {
    request.current += 1;
    setBusy(false); setPages([]); setError(null);
  };
  useEffect(() => {
    reset();
    return () => { request.current += 1; };
  }, [template, map]);

  const insert = (): void => {
    const reason = !paperEquationLatexValid(latex) ? t("paper.equationInvalid")
      : !paperLabelIdValid(id) ? t("paper.labelInvalid")
        : labels.includes(`eq:${id}`) ? t("paper.labelInUse", { label: `eq:${id}` }) : "";
    setRefusal(reason);
    if (reason !== "") return;
    onInsert(paperEquationMarkdown(latex, id));
    setLatex(""); setId(""); reset();
  };

  const preview = async (): Promise<void> => {
    if (template === null || map === null || engine.paperBuild === undefined) return;
    reset();
    if (!paperEquationLatexValid(latex)) { setRefusal(t("paper.equationInvalid")); return; }
    setRefusal("");
    const current = request.current;
    setBusy(true);
    try {
      const manuscript = `---\ntitle: "-"\n---\n\n${paperEquationMarkdown(latex, "preview")}\n`;
      const { document } = await engine.paperBuild({ template, map, manuscript, variant: "final", math: "latex" });
      // All pages: a template with a cover has the body on a later page.
      const rendered = await engine.render({ name: `equation.${sniffDocumentFormat(document) ?? "hwpx"}`, data: document }, { format: "svg" });
      if (request.current === current) setPages(rendered);
    } catch (failure) {
      if (request.current === current) { setError(toEditorError(failure)); onError?.(failure); }
    } finally {
      if (request.current === current) setBusy(false);
    }
  };

  return (
    <fieldset className="hwped-field-item" disabled={!supported} aria-busy={busy}>
      <legend>{t("paper.insertEquation")}</legend>
      <div className="hwped-field">
        <label className="hwped-label" htmlFor={`${idPrefix}-latex`}>{t("paper.equationLabel")}</label>
        <textarea className="hwped-textarea" id={`${idPrefix}-latex`} rows={3} spellCheck={false} value={latex}
          onChange={event => { setLatex(event.currentTarget.value); setRefusal(""); reset(); }} />
      </div>
      <div className="hwped-field">
        <label className="hwped-label" htmlFor={`${idPrefix}-id`}>{t("paper.labelIdLabel")}</label>
        <input className="hwped-input" id={`${idPrefix}-id`} value={id}
          onChange={event => { setId(event.currentTarget.value); setRefusal(""); }} />
      </div>
      <p className="hwped-hint">{t("paper.labelIdHint")}</p>
      {refusal !== "" && <p className="hwped-hint" role="alert">{refusal}</p>}
      <button type="button" className="hwped-btn" disabled={busy || template === null || map === null}
        onClick={() => void preview()}>{t(busy ? "paper.equationPreviewing" : "paper.equationPreview")}</button>
      <button type="button" className="hwped-btn" onClick={insert}>{t("paper.insertEquation")}</button>
      {error !== null && <ErrorLine prefix={t("error.prefix.equation")} {...error} />}
      {pages.map(page => <img key={page.page} src={pageData(page)} alt={t("paper.equationPreviewAlt", { page: page.page })} style={{ width: "100%", border: "1px solid var(--_hwped-hairline)" }} />)}
    </fieldset>
  );
}
