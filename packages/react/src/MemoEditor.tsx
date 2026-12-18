import {
  useId, useLayoutEffect, useMemo, useRef, useState,
  type JSX, type KeyboardEvent, type ReactNode,
} from "react";
import { DOCUMENT_PALETTES, RecipeError, type Capabilities, type DocumentHandle, type PageImage } from "@hwp-editor/core";
import { useHwpEditorContext } from "./context.js";
import { pageData } from "./TemplatePanel.js";
import { MemoFields, decimal } from "./MemoFields.js";
import { fieldSelection, memoDraft, memoTarget, partPage, parts, resolveDraft,
  type MemoDraft, type Part, type Selection } from "./memo-draft.js";
import { memoSupport, useMemoPreview, type Candidate } from "./memo-preview.js";

interface MemoEditorProps {
  capabilities: Capabilities | null;
  canCreate: boolean;
  onClose: () => void;
  onBack: () => void;
  onComposed: (document: DocumentHandle) => string | void;
  onStart?: (example: boolean) => void;
  onChoose?: () => void;
  directMemo?: boolean;
  example?: boolean;
  paused?: boolean;
}

export function trap(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab") return;
  const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex='0']",
  )).filter(el => el.tabIndex >= 0 && el.getClientRects().length);
  if (!controls.length) return;
  const first = controls[0]!, last = controls[controls.length - 1]!;
  if (event.shiftKey && event.target === first || !event.shiftKey && event.target === last) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

export function MemoEditor(props: MemoEditorProps): JSX.Element {
  const { t } = useHwpEditorContext();
  const { example, onStart } = props;
  const blank = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (example === undefined) blank.current?.focus(); }, [example]);
  if (example !== undefined) return <Workspace {...props} example={example} />;
  return (
    <div className="hwped-overlay">
      <section role="dialog" aria-modal="true" aria-label={t("memo.entry")} className="hwped-dialog hwped-memo-start"
        onKeyDown={event => {
          event.stopPropagation();
          trap(event);
          if (event.key === "Escape" && !event.nativeEvent.isComposing) props.onBack();
        }}>
        <div className="hwped-memo-line">
          <h2 className="hwped-dialog-title">{t("memo.entry")}</h2>
          <button type="button" className="hwped-btn" onClick={props.onBack} aria-label={t("memo.back")}>×</button>
        </div>
        <div className="hwped-memo-intro">
          <svg viewBox="0 0 80 94" width="80" height="94" fill="none" stroke="currentColor" aria-hidden="true">
            <rect x="15" y="2" width="60" height="78" rx="3" />
            <rect x="5" y="12" width="60" height="78" rx="3" fill="var(--hwped-bg)" />
            <path strokeWidth="4" d="M14 26h33" /><path d="M14 36h42M14 42h42M14 48h26M14 58h42v22H14zM14 65h42M14 72h42M30 58v22" />
          </svg>
          <div><strong>{t("memo.kind")}</strong><p>{t("memo.intro")}</p><small>A4 · HWPX · agent-hwp 2.7.0+</small></div>
        </div>
        <button type="button" className="hwped-btn hwped-btn-primary" ref={blank} onClick={() => onStart?.(false)}>{t("memo.blank")}</button>
        <section className="hwped-memo-practice">
          <strong>{t("memo.plan")} · {t("memo.example")}</strong>
          <p>{t("memo.exampleHint")}</p>
          <button type="button" className="hwped-btn" onClick={() => onStart?.(true)}>{t("memo.practice")}</button>
        </section>
      </section>
    </div>
  );
}

function navigate(event: KeyboardEvent<HTMLElement>, enter?: () => void) {
  if (event.nativeEvent.isComposing) return;
  if (event.key === "Enter" && enter) { event.preventDefault(); enter(); return; }
  const step = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  const items = Array.from(event.currentTarget.querySelectorAll("button"));
  const next = items[(items.indexOf(event.target as HTMLButtonElement) + step + items.length) % items.length]!;
  next.focus();
  next.click();
}

type TabKey = "pages" | "structure" | "content" | "theme" | "formatting";
function Tabs<K extends TabKey>({ options, value, label, select, children }: {
  options: readonly K[]; value: K; label: string; select: (next: K) => void; children: ReactNode;
}) {
  const id = useId();
  const { t } = useHwpEditorContext();
  const caption = (key: TabKey) => t(`memo.${key}`);
  return <>
    <div role="tablist" className="hwped-memo-tabs" aria-label={label} onKeyDown={event => navigate(event)}>
      {options.map(key => <button type="button" role="tab" key={key} id={id + key} aria-selected={key === value}
        aria-controls={id} tabIndex={key === value ? 0 : -1} onClick={() => select(key)}>{caption(key)}</button>)}
    </div>
    <div id={id} role="tabpanel" aria-labelledby={id + value} className="hwped-memo-panel">{children}</div>
  </>;
}

interface Frame { draft: MemoDraft; rowId: string }
interface History { past: Frame[]; active: Frame; future: Frame[] }
type Caret = { field: string; start: number; end: number };

function Workspace(props: MemoEditorProps & { example: boolean }) {
  const { t, state, engine, loadEpoch, loadSettled, loadInFlight } = useHwpEditorContext();
  const [origin] = useState(() => ({ source: state.document, engine, epoch: loadEpoch() }));
  const [history, setHistory] = useState<History>(() => ({
    active: { draft: memoDraft(props.example), rowId: "" }, past: [], future: [],
  }));
  const { draft, rowId } = history.active;
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [part, setPart] = useState<Part>("title");
  const [tools, setTools] = useState<"content" | "formatting" | "theme">("content");
  const [rail, setRail] = useState<"pages" | "structure">("pages");
  const [mobile, setMobile] = useState<"input" | "preview">("input");
  const [format, setFormat] = useState("hwpx");
  const [ime, setIme] = useState(false);
  const [confirmed, setConfirmed] = useState<Candidate | null>(null);
  const [toolOpen, setToolOpen] = useState(true);
  const fields = useRef<HTMLDivElement>(null);
  const entry = useRef<HTMLSelectElement>(null);
  const switcher = useRef<HTMLButtonElement>(null);
  const lastControl = useRef<HTMLElement | null>(null);
  const resuming = useRef(false);
  const group = useRef<string | undefined>(undefined);
  const restore = useRef<Caret | null>(null);
  const caret = useRef<Caret | null>(null);
  const [restoring, setRestoring] = useState(0);
  const [focus, setFocus] = useState<Selection | Caret>({ part: "title" });
  const saved = useRef<Caret | null>(null);
  const linked = useRef<{ caret: Caret | null; rowId: string } | null>(null);
  const [focusedField, setFocusedField] = useState<{ label: string; key: string } | null>(null);
  const checked = useMemo(() => {
    try { return { resolved: resolveDraft(draft), error: null }; }
    catch (error) {
      if (!(error instanceof RecipeError)) throw error;
      return { resolved: null, error };
    }
  }, [draft]);
  const { resolved, error } = checked;
  const problem = error && { field: error.field, message:
    error.field.endsWith("Month") ? t("memo.badMonth") :
    error.field.startsWith("approval[") ? t("memo.badRole") :
    error.field.startsWith("comparison.") ? t("memo.badComparison") :
    /\.(quantity|unitPrice|amount|total)$/.test(error.field) ? t("memo.badValue") : t("memo.missing") };
  const blocked = loadInFlight || !loadSettled() ? t("error.loadingReplacement") :
    origin.source !== state.document || engine !== origin.engine || origin.epoch !== loadEpoch() ? t("memo.sourceChanged") :
    state.pendingOps.length || state.status === "applying" ? t("error.pendingReplacement") :
    !props.canCreate ? t("memo.readOnly") : memoSupport(engine, props.capabilities, t);
  const preview = useMemoPreview({
    resolved, version: props.capabilities?.version ?? "", name: "memo.hwpx",
    paused: !!props.paused || !!blocked || format !== "hwpx" || ime, onComposed: props.onComposed,
  });
  const { candidate, previous, sent, accepting, failure, failureStage } = preview;
  const warnings = candidate ? [...candidate.warnings, ...(resolved?.warnings ?? []).map(w =>
    w.code === "zero_total" ? t("memo.zero") : w.code)] : [];
  const initial = !props.example && !history.past.length;
  const status = sent ? "sent" : accepting ? "accepting" : failure ? (failureStage === "create" ? "failure" : "previewFailed") :
    blocked || format !== "hwpx" ? "fix" :
    initial ? "first" : error ? "fix" : !candidate ? "waiting" : warnings.length ? "check" : "ready";
  const pages = previous?.pages ?? [];
  const pageCount = pages.length || 2;
  const shown = Math.min(page, pageCount);
  const images = useMemo(() => previous?.pages.map(pageData) ?? [], [previous]);
  const current = pages[shown - 1];
  const budget = resolved?.derived.total;
  const row = (part === "tasks" || part === "budget") ?
    draft[part].find(item => item.id === rowId) ?? draft[part][0] : undefined;

  function change(next: MemoDraft, field?: string, nextId = rowId) {
    const coalesce = !!field && group.current === field;
    group.current = field;
    setHistory(h => ({ past: coalesce ? h.past : [...h.past.slice(-99), h.active],
      active: { draft: next, rowId: nextId }, future: [] }));
  }
  // The restored frame keys its row container by row id and its inputs by indexed field
  // name, so an undo that changes the index remounts the focused control. The field names
  // its row by position, so the row is identified by the id the active frame holds there
  // and found again in the restored one; a frame without that row hands focus to the picker.
  function fieldCaret(el: Element | null = document.activeElement): Caret | null {
    if (!(el instanceof HTMLElement) || !fields.current?.contains(el)) return null;
    const field = el.dataset.field;
    if (!field) return null;
    const control = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
    return { field, start: control?.selectionStart ?? 0, end: control?.selectionEnd ?? 0 };
  }
  function restoredField(frame: Frame, from: Caret | null): Caret | null {
    if (!from) return null;
    const { field, start, end } = from;
    // A caret taken in another part reads its index against the rows shown here, which
    // can name a different row; only the part it came from remaps.
    if (part !== "tasks" && part !== "budget") return from;
    if (!field.startsWith(part + "[")) return from;
    const id = draft[part][Number(field.slice(part.length + 1, field.indexOf("]")))]?.id;
    const index = id ? frame.draft[part].findIndex(item => item.id === id) : -1;
    return index < 0 ? null : { field: `${part}[${index}].${field.split(".").at(-1)}`, start, end };
  }
  function travel(redo: boolean) {
    group.current = undefined;
    const to = redo ? history.future[0] : history.past.at(-1);
    // The caret is read from the focused field, or else from the one focus left behind:
    // the toolbar button takes focus before its click, and a keyboard activation moves
    // focus to it with no pointer event at all.
    const from = fieldCaret() ?? caret.current;
    caret.current = null;
    if (!to) return;
    restore.current = restoredField(to, from);
    setRestoring(n => n + 1);
    setHistory(redo ? { past: [...history.past, history.active], active: to, future: history.future.slice(1) } :
      { past: history.past.slice(0, -1), active: to, future: [history.active, ...history.future] });
  }
  function chooseRow(id: string) {
    group.current = undefined;
    setHistory(h => ({ ...h, active: { ...h.active, rowId: id } }));
    setFocusedField(null);
    saved.current = null;
  }
  function select(target: Selection, enter = true, onPage?: number) {
    if (part === "budget" && target.part === "total") linked.current = { caret: saved.current, rowId: row!.id };
    const { part: next, index } = target;
    setPart(next);
    setFocusedField(null);
    if ((next === "budget" || next === "tasks") && index !== undefined) chooseRow(draft[next][index]!.id);
    const mapped = candidate?.pages.find(p => !p.layout?.truncated &&
      p.layout?.rows.some(r => {
        const hit = memoTarget(r, draft);
        return hit?.part === next && (index === undefined || hit.index === index);
      }));
    setPage(onPage ?? mapped?.page ?? partPage(next));
    setTools("content");
    setToolOpen(true);
    setMobile("input");
    if (enter) setFocus(target);
  }
  function link() {
    if (part === "budget") {
      select({ part: "total" });
    } else {
      const back = linked.current;
      select({ part: "budget", key: "quantity" });
      if (back) {
        chooseRow(back.rowId);
        if (back.caret) setFocus(back.caret);
      }
      linked.current = null;
    }
  }
  useLayoutEffect(() => {
    if (props.paused) { resuming.current = true; return; }
    if (resuming.current) {
      resuming.current = false;
      // The last manual selection may differ from the programmatic jump in
      // focus. Preserve its native selection, also when returning from a form.
      const control = lastControl.current;
      if (control?.isConnected) control.focus();
      if (!control || document.activeElement !== control) switcher.current?.focus();
      return;
    }
    const target = focus;
    if (!fields.current) return;
    const inputs = Array.from(fields.current.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-field]"));
    const key = "field" in target ? target.field.split(".").at(-1) : target.key;
    const control = "part" in target && target.part === "approval" ? inputs[target.index ?? 0] :
      key ? inputs.find(el => el.dataset.field?.endsWith("." + key)) : inputs[0];
    if (control) {
      control.focus();
      if ("field" in target) control.setSelectionRange(target.start, target.end);
    } else fields.current.querySelector("button")?.focus();
  }, [focus, props.paused]);
  useLayoutEffect(() => {
    if (!restoring || props.paused) return;
    // A control the restore removed may report its caret as focus falls to the body,
    // and that caret indexes the frame that no longer exists.
    caret.current = null;
    const target = restore.current;
    const control = target && Array.from(fields.current?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-field]") ?? [])
      .find(el => el.dataset.field === target.field);
    if (control) {
      control.focus();
      control.setSelectionRange(target.start, target.end);
    } else entry.current?.focus();
  }, [restoring]);
  function keyDown(event: KeyboardEvent<HTMLElement>) {
    event.stopPropagation();
    if (ime || event.nativeEvent.isComposing || event.keyCode === 229) return;
    trap(event);
    if (event.key === "Escape") {
      event.preventDefault();
      if (toolOpen) {
        setToolOpen(false);
        setMobile("input");
        entry.current?.focus();
      } else if (props.onChoose && !props.directMemo) props.onChoose();
      else props.onClose();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      travel(event.shiftKey);
    }
  }
  const problemTarget = problem && fieldSelection(problem.field);
  const active = part === "tasks" || part === "budget";
  const partPicker = <select ref={entry} className="hwped-input" aria-label={t("memo.part")} value={part}
    onKeyDown={e => { if (e.key === "Enter" && !ime && !e.nativeEvent.isComposing) { e.preventDefault(); select({ part }); } }}
    onChange={e => select({ part: e.target.value as Part })}>
    {parts.map(key => <option key={key} value={key}>{t(`memo.${key}`)}</option>)}
  </select>;
  const notification = blocked || (format !== "hwpx" && t("memo.hwp")) || failure || (error && !problemTarget && error.reason);
  return (
    <section role="dialog" aria-label={t("memo.edit")} aria-modal="true" className="hwped-memo"
      onFocusCapture={event => { if (event.target !== switcher.current) lastControl.current = event.target; }}
      onKeyDown={keyDown} onCompositionStart={() => setIme(true)} onCompositionEnd={() => setIme(false)}>
      <div className="hwped-memo-bar">
        <button type="button" className="hwped-btn" onClick={props.onClose}>{t("compose.cancel")}</button>
        <button type="button" className="hwped-btn hwped-catalog-title" aria-label={t("catalog.choose")}
          ref={switcher} onClick={props.onChoose} disabled={accepting || ime}>{draft.data.title || t("memo.kind")} ▾</button>
        {props.example && <span className="hwped-memo-tag">{t("memo.example")}</span>}
        <div className="hwped-memo-pair-buttons">
          <button type="button" className="hwped-btn" aria-label={t("memo.undo")} disabled={!history.past.length || ime}
            onClick={() => travel(false)}>↶</button>
          <button type="button" className="hwped-btn" aria-label={t("memo.redo")} disabled={!history.future.length || ime}
            onClick={() => travel(true)}>↷</button>
        </div>
        <span className="hwped-memo-mode">{t("memo.edit")}</span>
        <span role="status" className="hwped-memo-status" data-status={status}>{t(`memo.${status}`)}</span>
        <select className="hwped-input" aria-label={t("memo.format")} value={format} onChange={e => setFormat(e.target.value)}>
          <option value="hwpx">HWPX</option><option value="hwp">HWP</option>
        </select>
        <button type="button" className="hwped-btn hwped-btn-primary" onClick={preview.accept}
          disabled={!candidate || !!notification || accepting || sent || !!warnings.length && confirmed !== candidate}>
          {t(props.example ? "memo.createExample" : "memo.create")}
        </button>
      </div>
      <div className="hwped-memo-mobile" role="group" aria-label={t("memo.view")}>
        {(["input", "preview"] as const).map(view => <button type="button" className="hwped-btn" key={view}
          aria-pressed={view === mobile} onClick={() => setMobile(view)}>{t(`memo.${view}`)}</button>)}
      </div>
      {(notification || problemTarget && !initial || warnings.length > 0) && (
        <div className="hwped-memo-notice" role="region" aria-label={t("memo.check")}>
          {notification ? <span role="alert">{notification}</span> : problemTarget && problem ?
            <button type="button" className="hwped-btn" onClick={() => select(problemTarget)}>
              {t(`memo.${problemTarget.part}`)} · {problem.message} {t("memo.problem")}
            </button> :
            <><span>{warnings.join(" ")}</span>
              <label><input type="checkbox" disabled={accepting} checked={confirmed === candidate}
                onChange={event => setConfirmed(event.target.checked ? candidate : null)} /> {t("memo.ack")}</label></>}
          {failure && <button type="button" className="hwped-btn" onClick={preview.retry}>{t("memo.retry")}</button>}
        </div>
      )}
      <div className="hwped-memo-body" data-view={mobile}>
        <nav className="hwped-memo-rail" aria-label={t("memo.nav")}>
          <Tabs options={["pages", "structure"] as const} value={rail} label={t("memo.nav")} select={setRail}>
            {rail === "pages" ?
              <div className="hwped-memo-list" onKeyDown={e => navigate(e)}>
                {Array.from({ length: pageCount }, (_, i) =>
                  <button type="button" key={i} aria-current={shown === i + 1 ? "page" : undefined}
                    tabIndex={shown === i + 1 ? 0 : -1} onClick={() => setPage(i + 1)}>
                    {images[i] && <img key={preview.attempt} src={images[i]} alt="" onError={preview.imageFailed} />}
                    <span>{i + 1} · {pageCount === 2 ? t(i === 0 ? "memo.sections1" : "memo.sections2") : t("page.label", { page: i + 1 })}</span>
                  </button>)}
              </div> :
              <div className="hwped-memo-list" onKeyDown={e => navigate(e, () => select({ part }))}>
                {parts.map(key => <button type="button" key={key} tabIndex={key === part ? 0 : -1} aria-current={key === part}
                  onClick={() => select({ part: key }, false)}>{t(`memo.${key}`)}</button>)}
              </div>}
          </Tabs>
        </nav>
        <div className="hwped-memo-desk" role="region" aria-label={t("memo.preview")} aria-busy={status === "waiting"}>
          {current ? <>
            {!candidate && <span className="hwped-memo-stale">{t("memo.previous")}</span>}
            <Paper key={preview.attempt} page={current} image={images[shown - 1]!} zoom={zoom} draft={draft} part={part}
              rowId={row?.id} field={focusedField?.key} onError={preview.imageFailed}
              ready={!!candidate && !failure} choose={target => select(target, true, shown)} />
          </> : <div className="hwped-memo-placeholder"><strong>{t("memo.kind")}</strong>
            <p>{t(`memo.${status}`)}</p>
            {problemTarget && <button type="button" className="hwped-btn" onClick={() => select(problemTarget)}>
              {t("memo.problem")} · {t(`memo.${problemTarget.part}`)}
            </button>}
          </div>}
        </div>
        <aside className="hwped-memo-tools" aria-label={t("memo.tools")}>
          <Tabs options={["content", "formatting", "theme"] as const} value={tools} label={t("memo.tools")}
            select={next => { setTools(next); setToolOpen(true); }}>
            {partPicker}
            {!toolOpen ? <button type="button" className="hwped-btn" onClick={() => select({ part })}>{t("memo.input")}</button>
              : tools === "content" ? <div ref={fields} className="hwped-memo-fields"
                onFocus={event => {
                  const el = event.target;
                  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                    setFocusedField({ label: el.getAttribute("aria-label") ?? "", key: el.dataset.field?.split(".").at(-1) ?? "" });
                  }
                }}
                onBlur={event => {
                  group.current = undefined;
                  const el = event.target;
                  if (!(el instanceof HTMLElement) || !el.isConnected) return;
                  const next = event.relatedTarget;
                  if (!(next instanceof Node && fields.current?.contains(next)))
                    caret.current = fieldCaret(el) ?? caret.current;
                  if (part === "budget" && el instanceof HTMLInputElement && el.dataset.field) {
                    saved.current = { field: el.dataset.field, start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 };
                  }
                }}>
                <div className="hwped-memo-crumb">{[t(`memo.${part}`), row?.label, active && focusedField?.label].filter(Boolean).join(" / ")}</div>
                <MemoFields draft={draft} part={part} problem={problem} rowId={rowId} derived={resolved?.derived}
                  change={change} chooseRow={chooseRow} link={link} />
              </div> : tools === "theme" ? <div className="hwped-memo-fields">
                <strong>{t("memo.theme")}</strong><p>{t("memo.themeInfo")}</p>
                {(["navy", "teal"] as const).map(key =>
                  <button type="button" className="hwped-btn hwped-memo-swatch" key={key} aria-pressed={draft.palette === key}
                    onClick={() => { if (draft.palette !== key) change({ ...draft, palette: key }); }}>
                    {Object.values(DOCUMENT_PALETTES[key]).map(color => <span aria-hidden="true" key={color} style={{ background: color }} />)}
                    {t(`memo.${key}`)} {draft.palette === key && <b aria-hidden="true">✓</b>}
                  </button>)}
              </div> : <div className="hwped-memo-fields">
                <strong>{t("memo.native")}</strong><p>{t("memo.unavailable")}</p>
                <span>A4 · 210 × 297 mm · HWPX</span>
              </div>}
          </Tabs>
        </aside>
      </div>
      <div className="hwped-memo-footer">
        <button type="button" className="hwped-btn" aria-label={t("memo.previousPage")} disabled={shown === 1}
          onClick={() => { setPage(shown - 1); setMobile("preview"); }}>‹</button>
        <span>{shown} / {pageCount}</span>
        <button type="button" className="hwped-btn" aria-label={t("memo.nextPage")} disabled={shown >= pageCount}
          onClick={() => { setPage(shown + 1); setMobile("preview"); }}>›</button>
        {budget !== undefined && <button type="button" className="hwped-btn hwped-memo-total"
          onClick={() => select({ part: "total" })}>{t("memo.budget")} {decimal.format(budget)}</button>}
        <span className="hwped-memo-note">{t("memo.previewHint")}</span>
        <div className="hwped-memo-pair-buttons">
          <button type="button" className="hwped-btn" aria-label={t("memo.zoomOut")} disabled={zoom <= 60} onClick={() => setZoom(zoom - 10)}>−</button>
          <button type="button" className="hwped-btn" aria-label={t("memo.fit")} onClick={() => setZoom(100)}>{zoom}%</button>
          <button type="button" className="hwped-btn" aria-label={t("memo.zoomIn")} disabled={zoom >= 200} onClick={() => setZoom(zoom + 10)}>+</button>
        </div>
      </div>
    </section>
  );
}

function Paper({ page, image, zoom, draft, part, ready, choose, field, rowId, onError }: {
  page: PageImage; image: string; zoom: number; draft: MemoDraft; part: Part;
  field: string | undefined; rowId: string | undefined; onError: () => void;
  ready: boolean; choose: (target: Selection) => void;
}) {
  const { t } = useHwpEditorContext();
  const layout = page.layout;
  return <div className="hwped-memo-paper" style={{ width: `calc(min(100cqw, 100cqh * ${page.width / page.height}) * ${zoom / 100})` }}>
    <img src={image} width={page.width} height={page.height} alt={t("page.label", { page: page.page })} onError={onError} />
    {ready && layout && !layout.truncated && layout.rows.map((row, i) => {
      const target = memoTarget(row, draft);
      if (!target || !row.box) return null;
      const { x0, y0, x1, y1 } = row.box;
      const selected = target.part === part && (!target.key || !field || target.key === field) &&
        (part !== "budget" && part !== "tasks" || draft[part][target.index!]?.id === rowId);
      return <button type="button" key={i} className="hwped-memo-hit" tabIndex={-1}
        aria-label={t(`memo.${target.part}`)} data-selected={selected}
        style={{ left: x0 / layout.width_pt * 100 + "%", top: y0 / layout.height_pt * 100 + "%",
          width: (x1 - x0) / layout.width_pt * 100 + "%", height: (y1 - y0) / layout.height_pt * 100 + "%" }}
        onClick={() => choose(target)} />;
    })}
  </div>;
}
