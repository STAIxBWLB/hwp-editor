import { useEffect, useId, useRef, useState } from "react";
import type { JSX } from "react";
import { PAPER_ROLES, paragraphAddress, selectedParagraphs } from "@hwp-editor/core";
import type { AnonymizeReportV1, DocumentHandle, ImageAsset, PaperBuildResult, PaperMapV1, PaperRole, PaperRoleProposal, PaperStyle } from "@hwp-editor/core";
import { ErrorLine } from "./ErrorLine.js";
import { toEditorError } from "./errors.js";
import { useHwpEditorContext } from "./context.js";
import { paperInspectStatus, paperReviewStatus, paperReviewStatusReason, paperStatusReason } from "./template-support.js";
import { PaperBuildControls } from "./PaperBuildControls.js";
import { PaperAnonymizeControls } from "./PaperAnonymizeControls.js";
import { PaperExportControls } from "./PaperExportControls.js";

export interface PaperPanelProps {
  /** Called with the unchanged engine map after inspection and with corrections only after Export map is clicked. */
  onPaperMap?: (map: PaperMapV1) => void;
  /** Markdown opened by the host for this paper build session. */
  manuscript?: string | null;
  /** Called with built bytes, the engine report and the map the build used. */
  onPaperBuild?: (result: PaperBuildResult, map: PaperMapV1) => void;
  /** Called with the current manuscript text and its attached images when the user saves them. */
  onPaperManuscript?: (manuscript: string, images: ImageAsset[]) => void;
  /** Called with a scrubbed copy and its engine report. */
  onPaperAnonymize?: (document: DocumentHandle, report: AnonymizeReportV1) => void;
  /** Receives each exported file; the open document is not replaced. */
  onPaperExport?: (document: DocumentHandle) => void;
  /** Called with the map this panel shows, corrections included, and the document it belongs to. */
  onMapChange?: (paper: MappedPaper | null) => void;
}

/** A role map and the bytes of the document it describes; a host gives a build its own name. */
export interface MappedPaper {
  data: DocumentHandle["data"];
  map: PaperMapV1;
}

const BUILD_CONSTRAINED_ROLES = new Set<PaperRole>([
  "title", "title_en", "abstract", "abstract_en", "keywords", "keywords_en",
  "author", "author_en", "affiliation", "affiliation_en", "acknowledgement", "bio", "bio_heading",
  "heading1", "heading2", "heading3", "heading4",
]);

interface RoleStyleConflict {
  first: PaperRole;
  second: PaperRole;
  style: PaperStyle;
}

function conflictForRoleStyle(map: PaperMapV1, role: PaperRole, style: PaperStyle): RoleStyleConflict | null {
  for (const [otherRole, proposal] of Object.entries(map.roles) as [PaperRole, PaperRoleProposal][]) {
    if (
      otherRole !== role && proposal.style.id === style.id &&
      (BUILD_CONSTRAINED_ROLES.has(role) || BUILD_CONSTRAINED_ROLES.has(otherRole))
    ) {
      return { first: role, second: otherRole, style };
    }
  }
  return null;
}

function roleStyleConflicts(map: PaperMapV1): RoleStyleConflict[] {
  const seen = new Map<number, { role: PaperRole; style: PaperStyle }>();
  const conflicts: RoleStyleConflict[] = [];
  for (const [role, proposal] of Object.entries(map.roles) as [PaperRole, PaperRoleProposal][]) {
    const previous = seen.get(proposal.style.id);
    if (previous !== undefined && (BUILD_CONSTRAINED_ROLES.has(previous.role) || BUILD_CONSTRAINED_ROLES.has(role))) {
      conflicts.push({ first: previous.role, second: role, style: proposal.style });
    } else if (previous === undefined) {
      seen.set(proposal.style.id, { role, style: proposal.style });
    }
  }
  return conflicts;
}

function hasNonParagraphRoleStyle(map: PaperMapV1): boolean {
  return Object.values(map.roles).some(proposal => proposal.style.kind !== "paragraph");
}

function selectionsForMap(map: PaperMapV1): Partial<Record<PaperRole, string>> {
  const selections: Partial<Record<PaperRole, string>> = {};
  for (const [role, proposal] of Object.entries(map.roles) as [PaperRole, PaperRoleProposal][]) {
    selections[role] = proposal.style.kind === "paragraph" ? String(proposal.style.id) : "";
  }
  return selections;
}

export function PaperPanel({ onPaperMap, manuscript = null, onPaperBuild, onPaperManuscript, onPaperAnonymize, onPaperExport, onMapChange }: PaperPanelProps = {}): JSX.Element {
  const { engine, store, state, envelope, capabilities, editable, onError, t } = useHwpEditorContext();
  const status = paperInspectStatus(engine, capabilities);
  const reviewStatus = paperReviewStatus(capabilities);
  const [map, setMap] = useState<PaperMapV1 | null>(null);
  const [currentManuscript, setCurrentManuscript] = useState<string | null>(manuscript);
  const [inspectedTemplate, setInspectedTemplate] = useState<DocumentHandle | null>(null);
  const [selectedStyleIds, setSelectedStyleIds] = useState<Partial<Record<PaperRole, string>>>({});
  const [roleForSelection, setRoleForSelection] = useState<PaperRole | "">("");

  // Copied while rendering, not in an effect, so no commit shows the text of one manuscript with the host passing another.
  const [hostManuscript, setHostManuscript] = useState(manuscript);
  if (hostManuscript !== manuscript) {
    setHostManuscript(manuscript);
    setCurrentManuscript(manuscript);
  }
  useEffect(() => {
    onMapChange?.(map === null || inspectedTemplate === null ? null : { data: inspectedTemplate.data, map });
  }, [map, inspectedTemplate, onMapChange]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof toEditorError> | null>(null);
  const generation = useRef(0);
  const idPrefix = useId();
  const document = state.document;

  useEffect(() => {
    generation.current += 1;
    setMap(null);
    setInspectedTemplate(null);
    setSelectedStyleIds({});
    setRoleForSelection("");
    setBusy(false);
    setError(null);
  }, [document]);
  useEffect(() => () => { generation.current += 1; }, []);

  const inspect = async (): Promise<void> => {
    if (document === null || engine.paperInspect === undefined || !status.supported) return;
    const current = ++generation.current;
    setBusy(true);
    setMap(null);
    setSelectedStyleIds({});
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
      setInspectedTemplate(document);
      setSelectedStyleIds(selectionsForMap(result));
      onPaperMap?.(result);
    }
  };

  const mappedRoles = map === null ? [] : Object.entries(map.roles) as [PaperRole, PaperRoleProposal][];
  const styles = map === null ? [] : Array.from(new Map(
    [...mappedRoles.map(([, proposal]) => proposal.style), ...map.unmapped]
      .filter(style => style.kind === "paragraph")
      .map(style => [style.id, style] as const),
  ).values());
  const conflicts = map === null ? [] : roleStyleConflicts(map);
  const exportBlocked = map === null || conflicts.length > 0 || hasNonParagraphRoleStyle(map);
  const selected = envelope === null ? [] : selectedParagraphs(envelope, state);
  const roleProposal = map === null || roleForSelection === "" ? undefined : map.roles[roleForSelection];
  const canTagSelection = editable && selected.length > 0 && roleProposal?.style.kind === "paragraph";

  const tagSelection = (): void => {
    if (!canTagSelection || roleProposal === undefined) return;
    store.dispatch({
      type: "queueOps",
      ops: selected.map(paragraph => ({
        kind: "apply-style" as const,
        address: paragraphAddress(paragraph),
        style: roleProposal.style.id,
      })),
    });
  };

  const confirmRole = (role: PaperRole, selectedStyle: PaperStyle): void => {
    if (map === null || !reviewStatus.supported || selectedStyle.kind !== "paragraph" || conflictForRoleStyle(map, role, selectedStyle) !== null) return;
    const next: PaperMapV1 = {
      ...map,
      roles: {
        ...map.roles,
        [role]: { style: selectedStyle, confidence: "high", evidence: "reviewed" },
      },
      missing: map.missing.filter(missing => missing !== role),
    };
    setMap(next);
    setSelectedStyleIds(previous => ({ ...previous, [role]: String(selectedStyle.id) }));
  };

  const clearRole = (role: PaperRole): void => {
    if (map === null || !reviewStatus.supported) return;
    const roles = { ...map.roles };
    delete roles[role];
    const next: PaperMapV1 = {
      ...map,
      roles,
      missing: map.missing.includes(role) ? map.missing : [...map.missing, role],
    };
    setMap(next);
    setSelectedStyleIds(previous => ({ ...previous, [role]: "" }));
  };

  const exportMap = (): void => {
    if (map !== null && !exportBlocked) onPaperMap?.(map);
  };

  const renderRole = (role: PaperRole, proposal?: PaperRoleProposal): JSX.Element => {
    const selection = selectedStyleIds[role] ?? (proposal === undefined || proposal.style.kind !== "paragraph" ? "" : String(proposal.style.id));
    const selectedStyle = styles.find(style => String(style.id) === selection);
    const conflict = map !== null && selectedStyle !== undefined
      ? conflictForRoleStyle(map, role, selectedStyle)
      : null;
    const nonParagraphProposal = proposal !== undefined && proposal.style.kind !== "paragraph";
    const inputId = `${idPrefix}-paper-${proposal === undefined ? "missing" : "mapped"}-${role}`;
    const conflictId = `${inputId}-conflict`;
    const styleKindId = `${inputId}-style-kind`;
    const roleLabelId = `${inputId}-role-label`;
    const actionLabelId = `${inputId}-action-label`;
    const clearLabelId = `${inputId}-clear-label`;
    const actionLabel = proposal === undefined ? t("paper.setRole") : t("paper.confirmRole");

    return (
      <li className="hwped-field-item" key={`${proposal === undefined ? "missing" : "mapped"}:${role}`}>
        <strong id={roleLabelId}>{role}</strong>
        {proposal !== undefined && (
          <>
            <span>{proposal.style.name}</span>
            <small>{t("paper.proposalDetail", { confidence: proposal.confidence, evidence: proposal.evidence })}</small>
          </>
        )}
        {reviewStatus.supported && map !== null && (
          <>
            <label htmlFor={inputId}>{t("paper.styleForRole", { role })}</label>
            <select
              id={inputId}
              className="hwped-input"
              value={selection}
              aria-describedby={[
                conflict === null ? null : conflictId,
                nonParagraphProposal ? styleKindId : null,
              ].filter((id): id is string => id !== null).join(" ") || undefined}
              onChange={event => {
                const selectedStyleId = event.currentTarget.value;
                setSelectedStyleIds(previous => ({ ...previous, [role]: selectedStyleId }));
              }}
            >
              {(proposal === undefined || nonParagraphProposal) && <option value="">{t("paper.chooseStyle")}</option>}
              {styles.map(style => (
                <option value={String(style.id)} key={style.id}>
                  {`${style.name} / ${style.english_name} (#${style.id})`}
                </option>
              ))}
            </select>
            {conflict !== null && (
              <p id={conflictId} className="hwped-hint">
                {t("paper.duplicateStyleWarning", {
                  first: conflict.first,
                  second: conflict.second,
                  style: conflict.style.name,
                })}
              </p>
            )}
            {nonParagraphProposal && (
              <p id={styleKindId} className="hwped-hint">{t("paper.nonParagraphStyleWarning")}</p>
            )}
            <div className="hwped-row">
              <button
                type="button"
                className="hwped-btn"
                aria-labelledby={`${actionLabelId} ${roleLabelId}`}
                disabled={selectedStyle === undefined || conflict !== null}
                onClick={() => selectedStyle !== undefined && confirmRole(role, selectedStyle)}
              >
                <span id={actionLabelId}>{actionLabel}</span>
              </button>
              {proposal !== undefined && (
                <button
                  type="button"
                  className="hwped-btn"
                  aria-labelledby={`${clearLabelId} ${roleLabelId}`}
                  onClick={() => clearRole(role)}
                >
                  <span id={clearLabelId}>{t("paper.clearRole")}</span>
                </button>
              )}
            </div>
          </>
        )}
      </li>
    );
  };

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
              {reviewStatus.supported && onPaperMap !== undefined && (
                <button
                  type="button"
                  className="hwped-btn hwped-btn-primary"
                  disabled={exportBlocked}
                  onClick={exportMap}
                >
                  {t("paper.exportMap")}
                </button>
              )}
              {!reviewStatus.supported && (
                <p className="hwped-hint">{paperReviewStatusReason(t, reviewStatus)}</p>
              )}
              {conflicts.map((conflict, index) => (
                <p className="hwped-hint" key={`${conflict.first}:${conflict.second}:${index}`}>
                  {t("paper.duplicateStyleWarning", {
                    first: conflict.first,
                    second: conflict.second,
                    style: conflict.style.name,
                  })}
                </p>
              ))}
              <section>
                <h3>{t("paper.mappedRoles", { count: mappedRoles.length })}</h3>
                {mappedRoles.length === 0
                  ? <p className="hwped-hint">{t("paper.noMappedRoles")}</p>
                  : <ul className="hwped-fields">{mappedRoles.map(([role, proposal]) => renderRole(role, proposal))}</ul>}
              </section>
              <section>
                <h3>{t("paper.missingRoles", { count: map.missing.length })}</h3>
                {map.missing.length === 0
                  ? <p className="hwped-hint">{t("paper.noMissingRoles")}</p>
                  : <ul className="hwped-fields">{map.missing.map(role => renderRole(role))}</ul>}
              </section>
              <section>
                <h3>{t("paper.unmappedStyles", { count: map.unmapped.length })}</h3>
                {map.unmapped.length === 0
                  ? <p className="hwped-hint">{t("paper.noUnmappedStyles")}</p>
                  : <ul className="hwped-fields">{map.unmapped.map((style, index) => <li className="hwped-field-item" key={`${style.id}:${index}`}><span>{style.name}</span><small>{style.english_name}</small></li>)}</ul>}
              </section>
            </>
          )}
          <section>
            <h3>{t("paper.tagSelection")}</h3>
            <p className="hwped-hint">{t("paper.tagSelectionHint")}</p>
            <div className="hwped-field">
              <label className="hwped-label" htmlFor={`${idPrefix}-role-selection`}>{t("paper.tagSelectionRole")}</label>
              <select
                className="hwped-input"
                id={`${idPrefix}-role-selection`}
                value={roleForSelection}
                disabled={map === null || !editable}
                onChange={event => setRoleForSelection(event.currentTarget.value as PaperRole | "")}
              >
                <option value="">{t("paper.chooseRole")}</option>
                {PAPER_ROLES.map(role => (
                  <option value={role} key={role} disabled={map?.roles[role]?.style.kind !== "paragraph"}>
                    {role}
                  </option>
                ))}
              </select>
            </div>
            {selected.length === 0 && <p className="hwped-hint">{t("paper.tagSelectionNoParagraph")}</p>}
            <button type="button" className="hwped-btn" disabled={!canTagSelection} onClick={tagSelection}>
              {t("paper.tagSelectionApply")}
            </button>
          </section>
          <PaperBuildControls
            template={inspectedTemplate}
            map={map}
            mapBuildable={!exportBlocked}
            manuscript={currentManuscript}
            onManuscriptChange={setCurrentManuscript}
            {...(onPaperBuild === undefined ? {} : { onPaperBuild })}
            {...(onPaperManuscript === undefined ? {} : { onPaperManuscript })}
          />
        </>
      )}
      <PaperAnonymizeControls
        document={document}
        map={map}
        manuscript={currentManuscript}
        {...(onPaperAnonymize === undefined ? {} : { onPaperAnonymize })}
      />
      <PaperExportControls document={document} {...(onPaperExport === undefined ? {} : { onPaperExport })} />
      {error !== null && <ErrorLine prefix={t("error.prefix.paper")} {...error} />}
    </div>
  );
}
