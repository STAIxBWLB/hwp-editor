import { useLayoutEffect, useMemo, useRef, useState, type JSX } from "react";
import type { CatalogEntry } from "@hwp-editor/core";
import type { CatalogProps } from "./CatalogPicker.js";
import { trap } from "./MemoEditor.js";
import { pageData } from "./TemplatePanel.js";
import { useHwpEditorContext } from "./context.js";
import { fieldInfo, fillDraft, formSupport, missingField, startDraft, type CatalogDraft } from "./catalog-draft.js";
import { useDocumentPreview, type Candidate } from "./memo-preview.js";

interface CatalogEditorProps extends CatalogProps {
  entry: CatalogEntry;
  example: boolean;
  paused: boolean;
  onChoose: () => void;
}
interface History {
  past: CatalogDraft[];
  draft: CatalogDraft;
  future: CatalogDraft[];
}

export function CatalogEditor(props: CatalogEditorProps): JSX.Element {
  const { entry, example, capabilities, paused } = props;
  const { t, engine, state, loadEpoch, loadSettled, loadInFlight } = useHwpEditorContext();
  const [origin] = useState(() => ({ engine, source: state.document, epoch: loadEpoch() }));
  const [history, setHistory] = useState<History>(() => ({ past: [], draft: startDraft(entry, example), future: [] }));
  const { past, draft, future } = history;
  const [page, setPage] = useState(1);
  const [view, setView] = useState<"input" | "preview">("input");
  const [ime, setIme] = useState(false);
  const [confirmed, confirm] = useState<Candidate | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const group = useRef<string | null>(null);
  const desk = useRef<HTMLButtonElement>(null);
  const blocked = loadInFlight || !loadSettled() ? t("error.loadingReplacement") :
    origin.source !== state.document || origin.engine !== engine || origin.epoch !== loadEpoch() ? t("memo.sourceChanged") :
    state.status === "applying" ? t("catalog.applying") :
    !props.canCreate ? t("catalog.readOnly") :
    state.pendingOps.length ? t("error.pendingReplacement") : formSupport(engine, capabilities, t);
  const missing = missingField(entry, draft);
  const produce = useMemo(() => missing ? null : async (active: () => boolean) => ({
    document: await fillDraft(engine, entry, draft, t, active),
  }), [engine, entry, draft, missing, t]);
  const preview = useDocumentPreview({
    produce, expectedPages: 1, support: formSupport, version: capabilities?.version ?? "",
    paused: paused || ime || !!blocked, onComposed: props.onComposed,
  });
  const { candidate, previous, failure, failureStage, sent, accepting } = preview;
  const pages = previous?.pages ?? [];
  const shown = Math.min(page, pages.length);
  const image = useMemo(() => shown ? pageData(pages[shown - 1]!) : "", [pages, shown]);
  const needsReview = !!candidate?.warnings.length && confirmed !== candidate;
  const status = sent ? "sent" : accepting ? "accepting" : blocked || missing ? "fix" :
    failure ? (failureStage === "create" ? "failure" : "previewFailed") :
    !candidate ? "waiting" : needsReview ? "check" : "ready";
  const fields = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (paused) return;
    const target = field.current ?? fields.current?.querySelector("textarea");
    if (target?.getClientRects().length || view === "input") target?.focus();
    else desk.current?.focus();
  }, [paused, view]);

  function edit(id: string, value: string) {
    const join = group.current === id;
    group.current = id;
    setHistory(h => ({
      past: join ? h.past : [...h.past.slice(-99), h.draft],
      draft: { ...h.draft, values: { ...h.draft.values, [id]: value } },
      future: [],
    }));
  }
  function travel(redo: boolean) {
    group.current = null;
    setHistory(h => {
      const next = redo ? h.future[0] : h.past.at(-1);
      if (!next) return h;
      return redo ? { past: [...h.past, h.draft], draft: next, future: h.future.slice(1) } :
        { past: h.past.slice(0, -1), draft: next, future: [h.draft, ...h.future] };
    });
  }
  return <section role="dialog" aria-modal="true" aria-label={entry.name} className="hwped-memo hwped-catalog-edit"
    onCompositionStart={() => setIme(true)} onCompositionEnd={() => setIme(false)}
    onKeyDown={event => {
      event.stopPropagation();
      if (ime || event.nativeEvent.isComposing || event.keyCode === 229) return;
      trap(event);
      if (event.key === "Escape") { event.preventDefault(); props.onChoose(); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        travel(event.shiftKey);
      }
    }}>
    <header className="hwped-memo-bar">
      <button type="button" className="hwped-btn" onClick={props.onClose}>{t("compose.cancel")}</button>
      <button type="button" className="hwped-btn hwped-catalog-title" aria-label={t("catalog.choose")}
        ref={desk} disabled={accepting || ime} onClick={props.onChoose}>{draft.values.title || entry.name} ▾</button>
      {example && <span className="hwped-memo-tag">{t("memo.example")}</span>}
      <div className="hwped-memo-pair-buttons">
        <button type="button" className="hwped-btn" aria-label={t("catalog.undo")} disabled={!past.length || ime} onClick={() => travel(false)}>↶</button>
        <button type="button" className="hwped-btn" aria-label={t("catalog.redo")} disabled={!future.length || ime} onClick={() => travel(true)}>↷</button>
      </div>
      <span role="status" className="hwped-memo-status" data-status={status}>{t(`memo.${status}`)}</span>
      <button type="button" className="hwped-btn hwped-btn-primary" onClick={preview.accept} disabled={status !== "ready"}>
        {t(example ? "memo.createExample" : "memo.create")}
      </button>
    </header>
    <div className="hwped-memo-mobile">
      {(["input", "preview"] as const).map(key => <button className="hwped-btn" type="button" key={key}
        aria-pressed={view === key} onClick={() => setView(key)}>{t(`memo.${key}`)}</button>)}
    </div>
    {(blocked || failure || missing || !!candidate?.warnings.length) && <div className="hwped-memo-notice">
      {blocked || failure ? <span role="alert">{blocked || failure}</span> : missing ?
        <span>{t("catalog.incomplete")} {fieldInfo(entry, missing.id).label}</span> :
        <><span>{candidate?.warnings.join(" ")}</span><label><input type="checkbox" checked={confirmed === candidate}
          disabled={accepting} onChange={e => confirm(e.target.checked ? candidate : null)} /> {t("memo.ack")}</label></>}
      {failure && <button type="button" className="hwped-btn" onClick={preview.retry}>{t("memo.retry")}</button>}
    </div>}
    <div className="hwped-memo-body" data-view={view}>
      <div className="hwped-memo-desk" role="region" aria-label={t("memo.preview")} aria-busy={status === "waiting"}>
        {!candidate && previous && <span className="hwped-memo-stale">{t("memo.previous")}</span>}
        {image ? <div className="hwped-memo-paper"><img key={preview.attempt} src={image}
          alt={t("page.label", { page: shown })} onError={preview.imageFailed} /></div> :
          <div className="hwped-memo-placeholder">{t(`memo.${status}`)}</div>}
      </div>
      <aside className="hwped-memo-tools" aria-label={t("catalog.fields")}>
        <div className="hwped-memo-panel" ref={fields}>
          <strong>{entry.name}</strong>
          {example && <p>{t("catalog.exampleNotice")}</p>}
          <div className="hwped-memo-fields">
            {entry.fields!.map((f, i, all) => {
              const label = fieldInfo(entry, f.id).label;
              const caption = f.row !== null && f.id.startsWith("t") ? t("catalog.row", { row: f.row }) + " · " + label : label;
              const invalid = f.required && !draft.values[f.id]?.trim();
              return <div key={f.id}>
                {f.section !== all[i - 1]?.section && f.section !== label && <h3>{f.section}</h3>}
                <label className="hwped-memo-field">
                  <span>{caption}{f.required && <small> · {t("catalog.required")}</small>}</span>
                  <textarea className="hwped-textarea" data-field={f.id} rows={f.id.startsWith("body-") ? 4 : 2}
                    aria-label={caption} required={f.required} aria-invalid={invalid} value={draft.values[f.id] ?? ""}
                    onFocus={event => { field.current = event.currentTarget; }} onBlur={() => { group.current = null; }}
                    onChange={event => edit(f.id, event.target.value)} />
                </label>
              </div>;
            })}
          </div>
        </div>
      </aside>
    </div>
    {shown > 0 && <footer className="hwped-memo-footer">
      <button type="button" className="hwped-btn" aria-label={t("memo.previousPage")} disabled={shown <= 1} onClick={() => setPage(shown - 1)}>‹</button>
      {shown} / {pages.length}
      <button type="button" className="hwped-btn" aria-label={t("memo.nextPage")} disabled={shown === pages.length} onClick={() => setPage(shown + 1)}>›</button>
    </footer>}
  </section>;
}
