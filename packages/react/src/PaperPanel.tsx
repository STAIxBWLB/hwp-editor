import { useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import type { PaperMapV1 } from "@hwp-editor/core";
import { ErrorLine } from "./ErrorLine.js";
import { toEditorError } from "./errors.js";
import { useHwpEditorContext } from "./context.js";
import { paperInspectStatus, paperStatusReason } from "./template-support.js";

export interface PaperPanelProps {
  /** The host receives the engine map unchanged after a successful inspection. */
  onPaperMap?: (map: PaperMapV1) => void;
}

export function PaperPanel({ onPaperMap }: PaperPanelProps = {}): JSX.Element {
  const { engine, store, state, capabilities, onError, t } = useHwpEditorContext();
  const status = paperInspectStatus(engine, capabilities);
  const [map, setMap] = useState<PaperMapV1 | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof toEditorError> | null>(null);
  const generation = useRef(0);
  const document = state.document;

  useEffect(() => {
    generation.current += 1;
    setMap(null);
    setBusy(false);
    setError(null);
  }, [document]);
  useEffect(() => () => { generation.current += 1; }, []);

  const inspect = async (): Promise<void> => {
    if (document === null || engine.paperInspect === undefined || !status.supported) return;
    const current = ++generation.current;
    setBusy(true);
    setMap(null);
    setError(null);
    let result: PaperMapV1;
    try {
      result = await engine.paperInspect(document);
    } catch (cause) {
      if (generation.current === current) {
        setError(toEditorError(cause));
        onError?.(cause);
      }
      return;
    } finally {
      if (generation.current === current) setBusy(false);
    }
    if (generation.current === current && store.getState().document === document) {
      setMap(result);
      onPaperMap?.(result);
    }
  };

  const roles = map === null ? [] : Object.entries(map.roles);

  return (
    <div className="hwped-panel" role="region" aria-label={t("paper.panelAria")} aria-busy={busy}>
      {!status.supported && <p className="hwped-hint">{paperStatusReason(t, status)}</p>}
      {status.supported && document === null && <p className="hwped-hint">{t("paper.openDocument")}</p>}
      {status.supported && document !== null && (
        <>
          <button type="button" className="hwped-btn hwped-btn-primary" disabled={busy} onClick={() => void inspect()}>
            {busy ? t("paper.inspecting") : t("paper.inspect")}
          </button>
          {map !== null && (
            <>
              <section>
                <h3>{t("paper.mappedRoles", { count: roles.length })}</h3>
                {roles.length === 0
                  ? <p className="hwped-hint">{t("paper.noMappedRoles")}</p>
                  : <ul className="hwped-fields">{roles.map(([role, proposal]) => (
                    <li className="hwped-field-item" key={role}>
                      <strong>{role}</strong>
                      <span>{proposal.style.name}</span>
                      <small>{t("paper.proposalDetail", { confidence: proposal.confidence, evidence: proposal.evidence })}</small>
                    </li>
                  ))}</ul>}
              </section>
              <section>
                <h3>{t("paper.missingRoles", { count: map.missing.length })}</h3>
                {map.missing.length === 0
                  ? <p className="hwped-hint">{t("paper.noMissingRoles")}</p>
                  : <ul className="hwped-fields">{map.missing.map(role => <li className="hwped-field-item" key={role}><code>{role}</code></li>)}</ul>}
              </section>
              <section>
                <h3>{t("paper.unmappedStyles", { count: map.unmapped.length })}</h3>
                {map.unmapped.length === 0
                  ? <p className="hwped-hint">{t("paper.noUnmappedStyles")}</p>
                  : <ul className="hwped-fields">{map.unmapped.map((style, index) => <li className="hwped-field-item" key={`${style.id}:${index}`}><span>{style.name}</span><small>{style.english_name}</small></li>)}</ul>}
              </section>
            </>
          )}
        </>
      )}
      {error !== null && <ErrorLine prefix={t("error.prefix.paper")} {...error} />}
    </div>
  );
}
