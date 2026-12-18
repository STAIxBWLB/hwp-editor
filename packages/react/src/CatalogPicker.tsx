import { useEffect, useLayoutEffect, useRef, useState, type JSX, type KeyboardEvent } from "react";
import {
  catalogOrder, searchCatalog, type Capabilities, type CatalogEntry, type DocumentHandle,
} from "@hwp-editor/core";
import { catalog, catalogAsset, downloadOriginal, previewPage, previewPages } from "./catalog-assets.js";
import { formSupport, sessionKey } from "./catalog-draft.js";
import { useHwpEditorContext } from "./context.js";
import { memoSupport } from "./memo-preview.js";
import { MemoEditor, trap } from "./MemoEditor.js";
import { CatalogEditor } from "./CatalogEditor.js";

export interface CatalogProps {
  capabilities: Capabilities | null;
  canCreate: boolean;
  onClose: () => void;
  onComposed: (document: DocumentHandle) => string | void;
}

interface Session {
  entry: CatalogEntry;
  example: boolean;
}

interface CatalogPickerProps extends CatalogProps {
  directMemo: boolean;
  onBack: () => void;
}

// A session stays mounted only for the lifetime of this new-document dialog.
// Pause hidden sessions, including handover, before showing another kind.
export function CatalogPicker(props: CatalogPickerProps): JSX.Element {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState<CatalogEntry | null>(null);
  const [browsing, browse] = useState(!props.directMemo);
  const choose = () => browse(true);
  const open = (entry: CatalogEntry, example: boolean) => {
    if (!sessions.some(s => sessionKey(s.entry) === sessionKey(entry))) {
      setSessions(old => [...old, { entry, example }]);
    }
    setActive(entry);
    browse(false);
  };
  const memo = catalog.entries.find(e => e.id === "memo")!;
  return <>
    {props.directMemo && !active && !browsing &&
      <MemoEditor {...props} onStart={example => open(memo, example)} />}
    {sessions.map(({ entry, example }) => {
      const paused = browsing || entry !== active;
      const shared = { ...props, paused, example, onChoose: choose };
      return <div key={sessionKey(entry)} hidden={paused} className="hwped-catalog-session">
        {entry.id === "memo" ? <MemoEditor {...shared} directMemo={props.directMemo && sessions.length === 1} /> :
          <CatalogEditor {...shared} entry={entry} />}
      </div>;
    })}
    {browsing && <Picker capabilities={props.capabilities} canCreate={props.canCreate} sessions={sessions} active={active}
      onSelect={open} close={() => active ? browse(false) : props.onBack()} />}
  </>;
}

interface PickerProps {
  canCreate: boolean;
  active: CatalogEntry | null;
  capabilities: Capabilities | null;
  sessions: Session[];
  close: () => void;
  onSelect: (entry: CatalogEntry, example: boolean) => void;
}

function Picker({ active, capabilities, canCreate, sessions, close, onSelect }: PickerProps) {
  const { engine, state, t } = useHwpEditorContext();
  const [group, setGroup] = useState<string>();
  const [query, setQuery] = useState("");
  const [id, setId] = useState(active?.id);
  const [large, enlarge] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const ime = useRef(false);
  const entries = group ? catalogOrder(catalog, group) : searchCatalog(catalog, query);
  const selected = entries.find(e => e.id === id) ?? entries[0];
  const groups = new Map(catalog.groups.map(g => [g.id, g.name]));
  const resume = sessions.find(s => selected && sessionKey(s.entry) === sessionKey(selected));
  const canVerify = !!globalThis.crypto?.subtle;
  const reason = !selected ? "" : !canVerify ? t("memo.noDigest") :
    state.status === "applying" ? t("catalog.applying") : !canCreate ? t("catalog.readOnly") :
    selected.id === "memo" ? memoSupport(engine, capabilities, t) :
    selected.variant === "designed" ? t("catalog.unavailable") : formSupport(engine, capabilities, t);

  useLayoutEffect(() => { search.current?.focus(); }, []);
  useLayoutEffect(() => { enlarge(false); }, [selected?.id]);
  useLayoutEffect(() => {
    list.current?.querySelector("[aria-pressed=true]")?.scrollIntoView?.({ block: "nearest" });
  }, [selected?.id, group, query]);
  const reset = (next?: string) => { setGroup(next); setQuery(""); setId(undefined); };
  const navigate = (event: KeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (ime.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    trap(event);
    if (event.key === "Escape") {
      event.preventDefault();
      if (large) enlarge(false);
      else close();
    }
    if (large || !selected || (event.target !== search.current && !list.current?.contains(event.target as Node))) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.target === search.current ? entries.indexOf(selected) :
        (entries.indexOf(selected) + (event.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length;
      setId(entries[next]!.id);
      list.current?.querySelectorAll("button")[next]?.focus();
    }
  };
  return <div className="hwped-overlay hwped-catalog">
    <section role="dialog" aria-modal="true" aria-label={t("catalog.picker")} className="hwped-dialog hwped-picker"
      onKeyDown={navigate} onCompositionStart={() => { ime.current = true; }} onCompositionEnd={() => { ime.current = false; }}>
      <header className="hwped-memo-line">
        <h2 className="hwped-dialog-title">{t("catalog.picker")}</h2>
        <button className="hwped-btn" type="button" onClick={close} aria-label={t("catalog.close")}>×</button>
      </header>
      <div className="hwped-picker-body" data-large={large}>
        <nav aria-label={t("catalog.group")} className="hwped-picker-groups">
          <button type="button" aria-pressed={!group} onClick={() => reset()}>
            {t("catalog.all")}<span>{catalog.entries.length}</span>
          </button>
          {catalog.groups.map(g => <button type="button" key={g.id} aria-pressed={group === g.id} onClick={() => reset(g.id)}>
            {g.name}<span>{catalogOrder(catalog, g.id).length}</span>
          </button>)}
        </nav>
        <div className="hwped-picker-middle">
          <input type="search" className="hwped-input" ref={search} aria-label={t("catalog.search")}
            placeholder={t("catalog.placeholder")} value={query}
            onChange={event => { setGroup(undefined); setId(undefined); setQuery(event.target.value); }} />
          <strong role="status">{t("catalog.results", { count: entries.length })}</strong>
          <div className="hwped-picker-list" ref={list}>
            {entries.map(entry => <button key={entry.id} type="button" tabIndex={entry === selected ? 0 : -1}
              aria-pressed={entry === selected} onClick={() => setId(entry.id)}>
              <span>{String(entry.rank).padStart(2, "0")}</span>
              <span><strong>{entry.name}</strong><small>{groups.get(entry.groupId)}</small></span>
              {sessions.some(s => s.entry === entry) && <small>{t("catalog.continue")}</small>}
            </button>)}
          </div>
          {!selected && <><span>{t("catalog.none")}</span><button className="hwped-btn" type="button"
            onClick={() => { reset(); search.current?.focus(); }}>{t("catalog.reset")}</button></>}
        </div>
        {selected && <Example key={sessionKey(selected)} entry={selected} resume={!!resume} reason={reason}
          canVerify={canVerify} large={large} enlarge={enlarge} start={example => onSelect(selected, example)} />}
      </div>
    </section>
  </div>;
}

function Example({ entry, reason, resume, canVerify, large, enlarge, start }: {
  entry: CatalogEntry; reason: string; resume: boolean; canVerify: boolean; large: boolean;
  enlarge: (value: boolean) => void; start: (example: boolean) => void;
}) {
  const { t } = useHwpEditorContext();
  const pages = previewPages(entry);
  const [index, setIndex] = useState(0);
  const page = pages[index];
  const [loaded, setLoaded] = useState<{ page: number; url: string }>();
  const image = loaded && loaded.page === page ? loaded.url : null;
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const alive = useRef(true);
  const count = entry.pageCount ?? 1;
  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (page === undefined) return;
    let live = true;
    const display = (url: string | null) => { if (live) setLoaded({ page, url: url ?? "" }); };
    void previewPage(entry, page).then(display, () => display(""));
    return () => { live = false; };
  }, [entry, page]);
  function move(step: number) {
    if (index + step >= 0 && index + step < pages.length) setIndex(index + step);
  }
  async function download(role: "sample" | "blank") {
    if (!canVerify || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const original = await catalogAsset(entry, role);
      if (alive.current) downloadOriginal(original);
    } catch { if (alive.current) setFailed(true); }
    finally { if (alive.current) setLoading(false); }
  }
  return <section className="hwped-picker-detail" aria-label={entry.name}>
    {page === undefined ? <p role="status">{t("catalog.noPreview")}</p> : <div className="hwped-picker-paper">
      {image ? <img src={image} alt={entry.exampleTitle + " · " + page} onError={() => setLoaded({ page, url: "" })} /> :
        <span role="status">{t(image === null ? "catalog.loading" : "catalog.pageError")}</span>}
    </div>}
    <div className="hwped-memo-line">
      <strong>{entry.exampleTitle}</strong>
      {page !== undefined && <div className="hwped-picker-pager">
        {pages.length > 1 && <button type="button" className="hwped-btn" aria-label={t("memo.previousPage")}
          aria-disabled={index === 0} onClick={() => move(-1)}>‹</button>}
        <span>A4 · {page}/{count}</span>
        {pages.length > 1 && <button type="button" className="hwped-btn" aria-label={t("memo.nextPage")}
          aria-disabled={index === pages.length - 1} onClick={() => move(1)}>›</button>}
      </div>}
    </div>
    {page !== undefined && pages.length < count &&
      <small>{t("catalog.previewPages", { pages: pages.join(", ") })}</small>}
    {page !== undefined && <button type="button" className="hwped-btn hwped-picker-zoom" onClick={() => enlarge(!large)}>
      {t(large ? "catalog.back" : "catalog.zoom")}
    </button>}
    {entry.assets && <>
      <div className="hwped-picker-pair">
        <button type="button" className="hwped-btn" disabled={!canVerify} aria-disabled={loading || !canVerify} onClick={() => void download("sample")}>{t("catalog.sample")}</button>
        <button type="button" className="hwped-btn" disabled={!canVerify} aria-disabled={loading || !canVerify} onClick={() => void download("blank")}>{t("catalog.blank")}</button>
      </div>
      <small>{t("catalog.originals")}</small>
    </>}
    {failed && <small role="alert">{t("catalog.assetError")}</small>}
    {entry.id === "memo" && <small>{t("catalog.memo")}</small>}
    {reason && <small>{reason}</small>}
    <div className="hwped-picker-pair">
      <button type="button" className="hwped-btn hwped-btn-primary" disabled={!!reason} onClick={() => start(false)}>
        {t(resume ? "catalog.continue" : "memo.blank")}
      </button>
      {!resume && !reason && <button type="button" className="hwped-btn" onClick={() => start(true)}>{t("memo.practice")}</button>}
    </div>
  </section>;
}
