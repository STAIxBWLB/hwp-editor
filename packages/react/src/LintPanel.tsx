import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, JSX } from "react";
import { parseVenueProfile } from "@hwp-editor/core";
import type { LintFinding, LintProfile, LintReport, PaperBuildVariant, PaperMapV1, VenueProfileV1 } from "@hwp-editor/core";
import { ErrorLine } from "./ErrorLine.js";
import { toEditorError } from "./errors.js";
import { useHwpEditorContext } from "./context.js";
import { templateMethodStatus, templateStatusReason } from "./template-support.js";

const MAX_VENUE_PROFILE_BYTES = 64 * 1024;

/** Held by the editor, because this panel unmounts when another tab opens. */
export interface VenueChoice {
  /** The profile the user opened from a file. */
  opened: VenueProfileV1 | null;
  /** `""` for none, `"file"` for the opened profile, or `host:<id>:<position>`. */
  key: string;
  variant: PaperBuildVariant;
}
export const NO_VENUE: VenueChoice = { opened: null, key: "", variant: "review" };

export interface LintPanelProps {
  /** The role map of the open document from the Paper panel, or null when that panel has none for it. */
  map: PaperMapV1 | null;
  venueProfiles: readonly VenueProfileV1[];
  choice: VenueChoice;
  onChoice: (choice: VenueChoice) => void;
}

export function LintPanel({ map, venueProfiles, choice, onChoice }: LintPanelProps): JSX.Element {
  const { engine, store, state, capabilities, onError, t } = useHwpEditorContext();
  const status = templateMethodStatus(engine, capabilities, "lint");
  const [profile, setProfile] = useState<LintProfile>("gongmun");
  const [report, setReport] = useState<LintReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof toEditorError> | null>(null);
  const generation = useRef(0);
  const document = state.document;
  const [venueError, setVenueError] = useState<ReturnType<typeof toEditorError> | null>(null);
  const pick = useRef(0);
  const venueSupported = capabilities?.paperFeatures?.includes("venue-lint") === true;
  const venues = [
    ...venueProfiles.map((item, index) => ({ key: `host:${item.id}:${index}`, profile: item })),
    ...(choice.opened === null ? [] : [{ key: "file", profile: choice.opened }]),
  ];
  const venue = venueSupported ? venues.find(item => item.key === choice.key)?.profile : undefined;
  // By content: a host may pass new profile objects on every render.
  const venueIdentity = venue === undefined ? "" : JSON.stringify([venue, choice.variant]);

  useEffect(() => {
    generation.current += 1;
    setReport(null);
    setBusy(false);
    setError(null);
  }, [document, profile, venueIdentity, map]);
  useEffect(() => () => { generation.current += 1; pick.current += 1; }, []);

  const choose = (next: Partial<VenueChoice>): void => {
    pick.current += 1;
    setVenueError(null);
    onChoice({ ...choice, ...next });
  };
  const openVenue = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (file === undefined) return;
    const current = ++pick.current;
    setVenueError(null);
    const tooLarge = file.size > MAX_VENUE_PROFILE_BYTES;
    try {
      if (tooLarge) throw new Error(t("lint.venueTooLarge", { name: file.name, kiB: MAX_VENUE_PROFILE_BYTES / 1024 }));
      const opened = parseVenueProfile(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())));
      if (pick.current === current) choose({ opened, key: "file" });
    } catch (cause) {
      if (pick.current !== current) return;
      const failure = tooLarge ? cause : new Error(t("lint.venueInvalid", { name: file.name, reason: cause instanceof Error ? cause.message : String(cause) }), { cause });
      setVenueError(toEditorError(failure));
      onError?.(failure);
    } finally { input.value = ""; }
  };

  const run = async (): Promise<void> => {
    if (document === null || engine.lint === undefined || !status.supported) return;
    const current = ++generation.current;
    setBusy(true); setError(null); setReport(null);
    try {
      const result = await engine.lint(document, venue === undefined ? profile : { profile, venue, variant: choice.variant, ...(map === null ? {} : { map }) });
      if (generation.current === current && store.getState().document === document) setReport(result);
    } catch (e) {
      // One guard for both halves of the failure. A lint that answers after
      // the document was switched, the profile was changed or this panel was
      // unmounted describes a request nobody is waiting for: the panel's own
      // line stays empty, and the host must not be told the work failed,
      // because it was the document and not the request that moved.
      if (generation.current === current) {
        setError(toEditorError(e));
        onError?.(e);
      }
    } finally { if (generation.current === current) setBusy(false); }
  };

  const errors = report?.findings.filter((item) => item.severity === "error") ?? [];
  const warnings = report?.findings.filter((item) => item.severity === "warning") ?? [];

  const findingItem = (finding: LintFinding, index: number): JSX.Element => (
    <li className="hwped-field-item" key={`${finding.rule_id}-${index}`}>
      {/* A venue rule judges the whole paper; the engine gives it line 1 and no context. */}
      <strong>{finding.rule_id}</strong>{!finding.rule_id.startsWith("paper/") && <> <span>{t("lint.location", { line: finding.line, col: finding.col })}</span></>}
      <p>{finding.message}</p>
      {!finding.rule_id.startsWith("paper/") && <small>{finding.context ?? t("lint.noContext")}</small>}
    </li>
  );

  return (
    <div className="hwped-panel" role="region" aria-label={t("lint.panelAria")}>
      {!status.supported && <p className="hwped-hint">{t("lint.disabled", { reason: templateStatusReason(t, status, "lint"), remedy: t("templates.remedy") })}</p>}
      {status.supported && (
        <>
          <div className="hwped-row">
            <label className="hwped-label" htmlFor="hwped-lint-profile">{t("lint.profile")}</label>
            <select id="hwped-lint-profile" className="hwped-input" value={profile} onChange={(e) => setProfile(e.target.value as LintProfile)}>
              <option value="gongmun">{t("lint.gongmun")}</option>
              <option value="report">{t("lint.report")}</option>
            </select>
          </div>
          <div className="hwped-field">
            <label className="hwped-label" htmlFor="hwped-lint-venue">{t("lint.venue")}</label>
            <select id="hwped-lint-venue" className="hwped-input" disabled={!venueSupported} value={venue === undefined ? "" : choice.key}
              onChange={(e) => choose({ key: e.target.value })}>
              <option value="">{t("lint.venueNone")}</option>
              {venues.map(item => <option key={item.key} value={item.key}>{venues.some(other => other !== item && other.profile.id === item.profile.id) ? `${item.profile.id} (${item.profile.source.read_date})` : item.profile.id}</option>)}
            </select>
            <label className="hwped-label" htmlFor="hwped-lint-venue-file">{t("lint.venueFile")}</label>
            <input id="hwped-lint-venue-file" type="file" accept=".json" disabled={!venueSupported} onChange={(e) => void openVenue(e)} />
            {!venueSupported && <p className="hwped-hint">{t("lint.venueUnsupported")}</p>}
            {venueError !== null && <ErrorLine prefix={t("error.prefix.venue")} {...venueError} />}
          </div>
          {venue !== undefined && <div className="hwped-field">
            <label className="hwped-label" htmlFor="hwped-lint-variant">{t("lint.variant")}</label>
            <select id="hwped-lint-variant" className="hwped-input" value={choice.variant}
              onChange={(e) => choose({ variant: e.target.value as PaperBuildVariant })}>
              <option value="review">{t("paper.variantReview")}</option>
              <option value="final">{t("paper.variantFinal")}</option>
            </select>
            <p className="hwped-hint">{t("lint.venueSource", { url: venue.source.url, date: venue.source.read_date })} {t("lint.venueNote")}</p>
            <p className="hwped-hint">{t(map === null ? "lint.rolesInferred" : "lint.rolesFromPaper")}</p>
          </div>}
          <button type="button" className="hwped-btn hwped-btn-primary" disabled={document === null || busy} onClick={() => void run()}>
            {busy ? t("lint.running") : t("lint.run")}
          </button>
          {report !== null && report.findings.length === 0 && <p className="hwped-hint">{t("lint.clean")}</p>}
          {errors.length > 0 && <section aria-label={t("lint.errors", { count: errors.length })}>
            <h3>{t("lint.errors", { count: errors.length })}</h3>
            <ul className="hwped-fields">{errors.map(findingItem)}</ul>
          </section>}
          {warnings.length > 0 && <section aria-label={t("lint.warnings", { count: warnings.length })}>
            <h3>{t("lint.warnings", { count: warnings.length })}</h3>
            <ul className="hwped-fields">{warnings.map(findingItem)}</ul>
          </section>}
        </>
      )}
      {error !== null && <ErrorLine prefix={t("error.prefix.lint")} {...error} />}
    </div>
  );
}
