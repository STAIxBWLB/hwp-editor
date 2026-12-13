import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, JSX } from "react";
import { BIBLIOGRAPHY_EXTENSIONS, bibliographyEntries, MAX_BIBLIOGRAPHY_BYTES, reservedCitationKeys, unsupportedCitationKeys } from "@hwp-editor/core";
import type { DocumentHandle } from "@hwp-editor/core";
import { ErrorLine } from "./ErrorLine.js";
import { toEditorError } from "./errors.js";
import { useHwpEditorContext } from "./context.js";
import { useMounted } from "./mounted.js";

export interface ReferencesPanelProps {
  /** Markdown body, read only to notice citations that have no bibliography. */
  body: string;
  bibliography: DocumentHandle | null;
  supported: boolean;
  onChange: (bibliography: DocumentHandle | null) => void;
  onInsert: (markdown: string) => void;
  /** 1 when a file read starts and -1 when it ends, so that the host can hold a build meanwhile. */
  onReading: (change: 1 | -1) => void;
}

/** Attach one bibliography for the session and cite its entries. The engine formats them. */
export function ReferencesPanel({ body, bibliography, supported, onChange, onInsert, onReading }: ReferencesPanelProps): JSX.Element {
  const { onError, t } = useHwpEditorContext();
  const idPrefix = useId();
  // Only the newest pick of a mounted panel may report its file.
  const pick = useRef(0);
  const mounted = useMounted();
  const reading = useRef(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<ReturnType<typeof toEditorError> | null>(null);
  // Read once in `attach`, so a file that reaches this line parses.
  const entries = useMemo(() => bibliography === null ? [] : bibliographyEntries(bibliography), [bibliography]);
  const refused = useMemo(() => bibliography === null ? [] : unsupportedCitationKeys(bibliography), [bibliography]);
  const reserved = useMemo(() => new Set(bibliography === null ? [] : reservedCitationKeys(bibliography)), [bibliography]);
  // As a JSON string with its white space spelled out, so no two keys read the same.
  const quoted = refused.map(id => JSON.stringify(id).replace(/(?! )[\p{White_Space}\p{Cc}]/gu, space => `\\u${space.charCodeAt(0).toString(16).padStart(4, "0")}`));
  const needle = query.trim().toLowerCase();
  const matches = entries.filter(({ key, title = "" }) => `${key} ${title}`.toLowerCase().includes(needle));
  const key = matches.some(entry => entry.key === selected) ? selected : matches[0]?.key ?? "";

  /** Forget the file being read, so that a slow one no longer holds the build. */
  const retirePick = (): void => {
    pick.current += 1;
    if (reading.current) onReading(-1);
    reading.current = false;
  };
  useEffect(() => retirePick, []);

  const attach = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (file === undefined) return;
    retirePick();
    const current = pick.current;
    setError(null);
    reading.current = true;
    onReading(1);
    try {
      let next: DocumentHandle;
      let reason = t("paper.bibliographyInvalid", { miB: MAX_BIBLIOGRAPHY_BYTES / (1024 * 1024) });
      try {
        if (file.size > MAX_BIBLIOGRAPHY_BYTES) throw new Error("too large");
        next = { name: file.name, data: new Uint8Array(await file.arrayBuffer()) };
        // A file with only refused ids attaches too, so the hint can name them.
        if (bibliographyEntries(next).length === 0 && unsupportedCitationKeys(next).length === 0) {
          if (reservedCitationKeys(next).length > 0) reason = t("paper.bibliographyReserved");
          throw new Error("no entry to cite");
        }
      } catch (cause) {
        throw new Error(`${file.name}: ${reason}`, { cause });
      }
      if (mounted.current && pick.current === current) { setQuery(""); onChange(next); }
    } catch (failure) {
      if (mounted.current && pick.current === current) { setError(toEditorError(failure)); onError?.(failure); }
    } finally {
      input.value = "";
      if (pick.current === current) retirePick();
    }
  };

  const fileId = `${idPrefix}-file`, searchId = `${idPrefix}-search`, entryId = `${idPrefix}-entry`;
  return (
    <fieldset className="hwped-field-item">
      <legend>{t("paper.bibliographySection")}</legend>
      <div className="hwped-field">
        <label className="hwped-label" htmlFor={fileId}>{t("paper.bibliographyLabel")}</label>
        <input id={fileId} type="file" accept={BIBLIOGRAPHY_EXTENSIONS.join(",")} disabled={!supported}
          onChange={event => void attach(event)} />
        {!supported && <p className="hwped-hint">{t("paper.bibliographyUnsupported")}</p>}
        {supported && bibliography === null && /\[@(?!(?:fig|tbl|eq|sec):)[^\p{White_Space}\]]/u.test(body) && (
          <p className="hwped-hint" role="status">{t("paper.bibliographyMissing")}</p>
        )}
        {error !== null && <ErrorLine prefix={t("error.prefix.bibliography")} {...error} />}
      </div>
      {bibliography !== null && (
        <>
          <p>
            <code>{bibliography.name}</code>{" "}
            <button type="button" className="hwped-btn" onClick={() => { retirePick(); onChange(null); }}>
              {t("paper.removeBibliography", { name: bibliography.name })}
            </button>
          </p>
          {refused.length > 0 && (
            <p className="hwped-hint hwped-keys" role="status">
              {t("paper.citationKeysRefused", { count: refused.length, keys: quoted.slice(0, 10).join(", ") + (refused.length > 10 ? ", ..." : "") })}
            </p>
          )}
          {/* Valid characters alone would not make these entries citable. */}
          {entries.length === 0 && refused.every(id => reserved.has(id)) && (
            <p className="hwped-hint" role="status">{t("paper.bibliographyReserved")}</p>
          )}
          {refused.length > 10 && (
            <details className="hwped-hint hwped-keys">
              <summary>{t("paper.citationKeysRefusedAll", { count: refused.length })}</summary>
              {quoted.join(", ")}
            </details>
          )}
          <div className="hwped-field">
            <label className="hwped-label" htmlFor={searchId}>{t("paper.citationSearch")}</label>
            <input className="hwped-input" id={searchId} type="search" value={query} onChange={event => setQuery(event.currentTarget.value)} />
          </div>
          <div className="hwped-field">
            <label className="hwped-label" htmlFor={entryId}>{t("paper.citationLabel")}</label>
            <select className="hwped-input" id={entryId} value={key} disabled={matches.length === 0}
              onChange={event => setSelected(event.currentTarget.value)}>
              {matches.length === 0 && <option value="">{t("paper.citationNone")}</option>}
              {matches.map(entry => (
                <option key={entry.key} value={entry.key}>{entry.title === undefined ? entry.key : `${entry.key}: ${entry.title}`}</option>
              ))}
            </select>
            <button type="button" className="hwped-btn" disabled={key === ""} onClick={() => onInsert(`[@${key}]`)}>
              {t("paper.insertCitation")}
            </button>
          </div>
          <p className="hwped-hint">{t("paper.bibliographyHint")}</p>
        </>
      )}
    </fieldset>
  );
}
