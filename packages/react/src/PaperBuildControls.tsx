import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JSX } from "react";
import type {
  DocumentHandle,
  ImageAsset,
  PaperAuthor,
  PaperBuildResult,
  PaperFrontMatter,
  PaperHeader,
  PaperMapV1,
} from "@hwp-editor/core";
import { paperHasMath, paperImageReferences, parsePaperFrontMatter, writePaperBody, writePaperFrontMatter } from "@hwp-editor/core";
import { ErrorLine } from "./ErrorLine.js";
import { toEditorError } from "./errors.js";
import { useHwpEditorContext } from "./context.js";
import { PaperBodyEditor } from "./PaperBodyEditor.js";
import { paperBuildStatus, paperBuildStatusReason } from "./template-support.js";

export interface PaperBuildControlsProps {
  template: DocumentHandle | null;
  map: PaperMapV1 | null;
  mapBuildable: boolean;
  manuscript: string | null;
  /** What the host passes now; `manuscript` is the panel's copy of it and follows in a later render. */
  hostManuscript: string | null;
  onManuscriptChange?: (manuscript: string | null) => void;
  onPaperBuild?: (result: PaperBuildResult, map: PaperMapV1) => void;
  onPaperManuscript?: (manuscript: string, images: ImageAsset[]) => void;
}

function inputValue(value: string | null | undefined): string {
  return value ?? "";
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/u).length;
}

type KeywordField = "keywords" | "keywords_en";
type KeywordDrafts = Record<KeywordField, string>;

function keywordDraftsFrom(manuscript: string | null): KeywordDrafts {
  if (manuscript === null) return { keywords: "", keywords_en: "" };
  try {
    const { frontMatter } = parsePaperFrontMatter(manuscript);
    return {
      keywords: (frontMatter.keywords ?? []).join("\n"),
      keywords_en: (frontMatter.keywords_en ?? []).join("\n"),
    };
  } catch {
    return { keywords: "", keywords_en: "" };
  }
}

export function PaperBuildControls({
  template,
  map,
  mapBuildable,
  manuscript,
  hostManuscript,
  onManuscriptChange,
  onPaperBuild,
  onPaperManuscript,
}: PaperBuildControlsProps): JSX.Element | null {
  const { engine, capabilities, onError, t, store, loadEpoch, loadSettled, loadInFlight } = useHwpEditorContext();
  const status = paperBuildStatus(engine, capabilities);
  const idPrefix = useId();
  const [source, setSource] = useState<string | null>(manuscript);
  const [keywordDrafts, setKeywordDrafts] = useState<KeywordDrafts>(() => keywordDraftsFrom(manuscript));
  const [images, setImages] = useState<ImageAsset[]>([]);
  const [bibliography, setBibliography] = useState<DocumentHandle | null>(null);
  const [session, setSession] = useState(0);
  const [variant, setVariant] = useState<"review" | "final">("final");
  const [math, setMath] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const [reading, setReading] = useState(0);
  const [buildResult, setBuildResult] = useState<PaperBuildResult | null>(null);
  const [error, setError] = useState<ReturnType<typeof toEditorError> | null>(null);
  const synchronizedManuscript = useRef(manuscript);
  const generation = useRef(0);

  // Only a record, so a replay of the effect changes nothing. A build can end before `manuscript` follows.
  const committedHostManuscript = useRef(hostManuscript);
  useLayoutEffect(() => { committedHostManuscript.current = hostManuscript; }, [hostManuscript]);

  useEffect(() => {
    if (manuscript === synchronizedManuscript.current) return;
    synchronizedManuscript.current = manuscript;
    setSource(manuscript);
    setKeywordDrafts(keywordDraftsFrom(manuscript));
    setImages([]);
    setBibliography(null);
    setMath(false);
    setSession(current => current + 1);
    setBuildResult(null);
    setOutdated(false);
    setError(null);
  }, [manuscript]);
  useEffect(() => () => { generation.current += 1; }, []);
  // A removed panel is told here, before the effect above. A panel that Suspense hides is told too, and shown again later.
  // The render asked for here runs after the passive effects of the commit that shows the panel, so a waiting build
  // reaches the callbacks and the load of that commit.
  const shown = useRef(true);
  const resume = useRef<() => void>(() => {});
  const [reveals, setReveals] = useState(0);
  useLayoutEffect(() => {
    if (!shown.current) setReveals(count => count + 1);
    return () => { shown.current = false; };
  }, []);
  useEffect(() => {
    shown.current = true;
    resume.current();
  }, [reveals]);

  const parsed = useMemo(() => {
    if (source === null) return { value: null, error: null };
    try {
      return { value: parsePaperFrontMatter(source), error: null };
    } catch (cause) {
      return { value: null, error: toEditorError(cause) };
    }
  }, [source]);

  const references = useMemo(() => paperImageReferences(source ?? ""), [source]);
  const missingImages = references.names.filter(name => !images.some(image => image.name === name));
  const imagesSupported = capabilities?.paperImages === "v1";
  const imageProblem = references.unsupported
    ? t("paper.imageReferenceUnsupported")
    : references.names.length > 0 && !imagesSupported ? t("paper.imagesUnsupported")
      : missingImages.length > 0 ? t("paper.imagesMissing", { names: missingImages.join(", ") }) : "";

  const body = parsed.value?.body ?? "";
  const hasMath = useMemo(() => paperHasMath(body), [body]);
  const mathSupported = capabilities?.paperFeatures?.includes("math") ?? false;
  // The author turns this on. The engine pairs any two dollar signs, so a guess from the text could eat a price.
  const mathOn = math && mathSupported;

  /** Drop the running build and say so, so its result never stands for what is on screen. */
  const retireBuild = (): void => {
    generation.current += 1;
    setBusy(false);
    if (busy) setOutdated(true);
  };
  // `busy` is read, not watched: a build that starts or ends changes no input.
  // `loadEpoch()`, not `loadInFlight`: a load that fails at once never renders as in flight.
  // The button can be pressed before this effect has run for the inputs it shows, so a build of those inputs stays.
  const inputs = useMemo(() => ({}), [template, map, source, images, bibliography, variant, mathOn, loadEpoch()]);
  const builtInputs = useRef<object | null>(null);
  useEffect(() => { if (builtInputs.current !== inputs) retireBuild(); }, [inputs]);

  const commit = (nextSource: string): void => {
    synchronizedManuscript.current = nextSource;
    setSource(nextSource);
    onManuscriptChange?.(nextSource);
    setBuildResult(null);
    setError(null);
  };

  const editFrontMatter = (update: (frontMatter: PaperFrontMatter) => PaperFrontMatter): void => {
    if (source === null || parsed.value === null) return;
    try {
      commit(writePaperFrontMatter(source, update(parsed.value.frontMatter)));
    } catch (cause) {
      setError(toEditorError(cause));
    }
  };

  const updateAuthor = (index: number, update: (author: PaperAuthor) => PaperAuthor): void => {
    if (parsed.value === null) return;
    editFrontMatter(frontMatter => {
      const authors = [...(frontMatter.authors ?? [])];
      const current = authors[index];
      if (current === undefined) return frontMatter;
      authors[index] = update(current);
      return { ...frontMatter, authors };
    });
  };

  const addAuthor = (): void => editFrontMatter(frontMatter => ({
    ...frontMatter,
    authors: [...(frontMatter.authors ?? []), { name: "" }],
  }));

  const removeAuthor = (index: number): void => editFrontMatter(frontMatter => ({
    ...frontMatter,
    authors: (frontMatter.authors ?? []).filter((_, at) => at !== index),
  }));

  const updateBioName = (previousName: string, nextName: string): void => editFrontMatter(frontMatter => {
    const bio = { ...(frontMatter.bio ?? {}) };
    if (previousName !== nextName && Object.hasOwn(bio, nextName)) return frontMatter;
    const value = bio[previousName] ?? "";
    delete bio[previousName];
    bio[nextName] = value;
    return { ...frontMatter, bio };
  });

  const addBio = (): void => editFrontMatter(frontMatter => {
    const bio = { ...(frontMatter.bio ?? {}) };
    const preferredName = frontMatter.authors?.[0]?.name ?? "";
    let name = preferredName;
    let suffix = 2;
    while (Object.hasOwn(bio, name)) name = `${preferredName} ${suffix++}`;
    bio[name] = "";
    return { ...frontMatter, bio };
  });

  const removeBio = (name: string): void => editFrontMatter(frontMatter => {
    const bio = { ...(frontMatter.bio ?? {}) };
    delete bio[name];
    return { ...frontMatter, bio };
  });

  const updateHeader = (key: keyof PaperHeader, value: string): void => editFrontMatter(frontMatter => ({
    ...frontMatter,
    header: { ...(frontMatter.header ?? {}), [key]: value },
  }));

  const build = async (): Promise<void> => {
    if (
      !status.supported || onPaperBuild === undefined || template === null || map === null ||
      !mapBuildable || source === null || parsed.value === null || imageProblem !== "" || engine.paperBuild === undefined
    ) return;
    setOutdated(false);
    setBuildResult(null);
    setError(null);
    if (!loadSettled()) {
      setError(toEditorError(new Error(t("error.loadingReplacement"))));
      return;
    }
    const current = ++generation.current;
    builtInputs.current = inputs;
    const epoch = loadEpoch();
    const hostText = committedHostManuscript.current;
    setBusy(true);
    let deliver: () => void;
    try {
      const assets = images.filter(image => references.names.includes(image.name));
      const result = await engine.paperBuild({ template, map, manuscript: source, variant, ...(assets.length === 0 ? {} : { assets }), ...(bibliography === null ? {} : { bibliography }), ...(mathOn ? { math: "latex" as const } : {}) });
      deliver = () => { setBuildResult(result); onPaperBuild(result, map); };
    } catch (cause) {
      deliver = () => { setError(toEditorError(cause)); onError?.(cause); };
    }
    if (generation.current !== current) return;
    // Hidden: deliver when it is shown again. Removed: that never comes, and neither does the result.
    if (!shown.current) await new Promise<void>(done => { resume.current = done; });
    if (generation.current !== current) return;
    // The host has committed another manuscript: the render that copies it retires this build.
    if (committedHostManuscript.current !== hostText && committedHostManuscript.current !== source) return;
    setBusy(false);
    // The host can choose another file before this component renders again.
    if (loadEpoch() !== epoch || store.getState().document !== template) setOutdated(true);
    else deliver();
  };

  const frontMatter = parsed.value?.frontMatter;
  const report = buildResult?.report;
  const titleId = `${idPrefix}-title`;
  const titleEnId = `${idPrefix}-title-en`;
  const abstractId = `${idPrefix}-abstract`;
  const abstractEnId = `${idPrefix}-abstract-en`;
  const keywordsId = `${idPrefix}-keywords`;
  const keywordsEnId = `${idPrefix}-keywords-en`;
  const acknowledgementId = `${idPrefix}-acknowledgement`;
  const headerIds = {
    volume: `${idPrefix}-header-volume`,
    number: `${idPrefix}-header-number`,
    pages: `${idPrefix}-header-pages`,
    doi: `${idPrefix}-header-doi`,
  };
  const variantId = `${idPrefix}-variant`;
  const callbackMissing = onPaperBuild === undefined;
  const statusMessage = !status.supported
    ? paperBuildStatusReason(t, status)
    : callbackMissing ? t("paper.buildHostMissing") : "";
  const disabled = busy || reading > 0 || loadInFlight || !status.supported || callbackMissing || template === null || map === null ||
    !mapBuildable || source === null || parsed.value === null || imageProblem !== "";

  if (map === null && source === null && buildResult === null && !outdated) return null;

  return (
    <section className="hwped-paper-build" aria-label={t("paper.buildSection")}>
      <h3>{t("paper.buildSection")}</h3>
      {statusMessage !== "" && <p className="hwped-hint">{statusMessage}</p>}
      {map === null && <p className="hwped-hint">{t("paper.inspectFirst")}</p>}
      {map !== null && !mapBuildable && <p className="hwped-hint">{t("paper.mapNotBuildable")}</p>}
      {source === null ? (
        <p className="hwped-hint">{t("paper.manuscriptRequired")}</p>
      ) : parsed.error !== null ? (
        <p className="hwped-hint" role="alert">{t("paper.manuscriptInvalid", { reason: parsed.error.message })}</p>
      ) : frontMatter !== undefined && (
        <>
          <section aria-label={t("paper.manuscriptSection")}>
            <h4>{t("paper.manuscriptSection")}</h4>
            <div className="hwped-field">
              <label className="hwped-label" htmlFor={titleId}>{t("paper.titleLabel")}</label>
              <input className="hwped-input" id={titleId} value={frontMatter.title}
                onChange={event => editFrontMatter(current => ({ ...current, title: event.currentTarget.value }))} />
            </div>
            <div className="hwped-field">
              <label className="hwped-label" htmlFor={titleEnId}>{t("paper.titleEnLabel")}</label>
              <input className="hwped-input" id={titleEnId} value={inputValue(frontMatter.title_en)}
                onChange={event => editFrontMatter(current => ({ ...current, title_en: event.currentTarget.value }))} />
            </div>

            <section aria-label={t("paper.authorsSection")}>
              <h4>{t("paper.authorsSection")}</h4>
              {(frontMatter.authors ?? []).map((author, index) => (
                <fieldset className="hwped-field-item" key={`author-${index}`}>
                  <legend>{t("paper.authorHeading", { index: index + 1 })}</legend>
                  {([
                    ["name", "paper.authorNameLabel"],
                    ["name_en", "paper.authorNameEnLabel"],
                    ["affiliation", "paper.affiliationLabel"],
                    ["affiliation_en", "paper.affiliationEnLabel"],
                    ["email", "paper.authorEmailLabel"],
                    ["orcid", "paper.authorOrcidLabel"],
                  ] as const).map(([key, label]) => {
                    const id = `${idPrefix}-author-${index}-${key}`;
                    return (
                      <div className="hwped-field" key={key}>
                        <label className="hwped-label" htmlFor={id}>{t(label)}</label>
                        <input className="hwped-input" id={id} value={inputValue(author[key])}
                          onChange={event => updateAuthor(index, current => ({ ...current, [key]: event.currentTarget.value }))} />
                      </div>
                    );
                  })}
                  <label className="hwped-field">
                    <input type="checkbox" checked={author.corresponding ?? false}
                      onChange={event => updateAuthor(index, current => ({ ...current, corresponding: event.currentTarget.checked }))} />
                    {t("paper.correspondingAuthor")}
                  </label>
                  <button type="button" className="hwped-btn" onClick={() => removeAuthor(index)}>
                    {t("paper.removeAuthor", { index: index + 1 })}
                  </button>
                </fieldset>
              ))}
              <button type="button" className="hwped-btn" onClick={addAuthor}>{t("paper.addAuthor")}</button>
            </section>

            {([
              ["abstract", "paper.abstractKoLabel", abstractId],
              ["abstract_en", "paper.abstractEnLabel", abstractEnId],
            ] as const).map(([key, label, id]) => {
              const value = inputValue(frontMatter[key]);
              return (
                <div className="hwped-field" key={key}>
                  <label className="hwped-label" htmlFor={id}>{t(label)}</label>
                  <textarea className="hwped-input" id={id} value={value}
                    onChange={event => editFrontMatter(current => ({ ...current, [key]: event.currentTarget.value }))} />
                  <small>{t("paper.abstractStats", { characters: Array.from(value).length, words: countWords(value) })}</small>
                </div>
              );
            })}

            {([
              ["keywords", "paper.keywordsKoLabel", keywordsId],
              ["keywords_en", "paper.keywordsEnLabel", keywordsEnId],
            ] as const).map(([key, label, id]) => (
              <div className="hwped-field" key={key}>
                <label className="hwped-label" htmlFor={id}>{t(label)}</label>
                <textarea className="hwped-input" id={id} value={keywordDrafts[key]}
                  onChange={event => {
                    const raw = event.currentTarget.value;
                    setKeywordDrafts(current => ({ ...current, [key]: raw }));
                    editFrontMatter(current => ({
                      ...current,
                      [key]: raw.split(/\r?\n/u).map(item => item.trim()).filter(Boolean),
                    }));
                  }} />
                <small>{t("paper.keywordsHint")}</small>
              </div>
            ))}

            <div className="hwped-field">
              <label className="hwped-label" htmlFor={acknowledgementId}>{t("paper.acknowledgementLabel")}</label>
              <textarea className="hwped-input" id={acknowledgementId} value={inputValue(frontMatter.acknowledgement)}
                onChange={event => editFrontMatter(current => ({ ...current, acknowledgement: event.currentTarget.value }))} />
            </div>

            <section aria-label={t("paper.bioSection")}>
              <h4>{t("paper.bioSection")}</h4>
              {Object.entries(frontMatter.bio ?? {}).map(([authorName, bio]) => {
                const nameId = `${idPrefix}-bio-name-${authorName}`;
                const bioId = `${idPrefix}-bio-text-${authorName}`;
                return (
                  <fieldset className="hwped-field-item" key={authorName}>
                    <div className="hwped-field">
                      <label className="hwped-label" htmlFor={nameId}>{t("paper.bioAuthorLabel")}</label>
                      <input className="hwped-input" id={nameId} value={authorName}
                        onChange={event => updateBioName(authorName, event.currentTarget.value)} />
                    </div>
                    <div className="hwped-field">
                      <label className="hwped-label" htmlFor={bioId}>{t("paper.bioTextLabel")}</label>
                      <textarea className="hwped-input" id={bioId} value={bio}
                        onChange={event => editFrontMatter(current => ({
                          ...current,
                          bio: { ...(current.bio ?? {}), [authorName]: event.currentTarget.value },
                        }))} />
                    </div>
                    <button type="button" className="hwped-btn" onClick={() => removeBio(authorName)}>
                      {t("paper.removeBio")}
                    </button>
                  </fieldset>
                );
              })}
              <button type="button" className="hwped-btn" onClick={addBio}>{t("paper.addBio")}</button>
            </section>

            <section aria-label={t("paper.headerSection")}>
              <h4>{t("paper.headerSection")}</h4>
              {([
                ["volume", "paper.headerVolumeLabel"],
                ["number", "paper.headerNumberLabel"],
                ["pages", "paper.headerPagesLabel"],
                ["doi", "paper.headerDoiLabel"],
              ] as const).map(([key, label]) => (
                <div className="hwped-field" key={key}>
                  <label className="hwped-label" htmlFor={headerIds[key]}>{t(label)}</label>
                  <input className="hwped-input" id={headerIds[key]} value={inputValue(frontMatter.header?.[key])}
                    onChange={event => updateHeader(key, event.currentTarget.value)} />
                </div>
              ))}
            </section>
          </section>

          <PaperBodyEditor key={session} body={body} images={images} imagesSupported={imagesSupported}
            referencedImages={references.names} onImagesChange={setImages}
            bibliography={bibliography} bibliographySupported={capabilities?.paperFeatures?.includes("bibliography") ?? false}
            onReading={change => {
              // The picked file replaces an input once it is read; a build that ends first must not be delivered.
              if (change > 0) retireBuild();
              setReading(count => count + change);
            }}
            onBibliographyChange={next => { setBibliography(next); setBuildResult(null); }}
            mathSupported={mathSupported} template={template} map={mapBuildable && status.supported ? map : null}
            onEquation={() => setMath(true)}
            onBodyChange={next => { if (source !== null) commit(writePaperBody(source, next)); }} />
          {mathSupported && (
            <label className="hwped-label">
              <input type="checkbox" checked={math} onChange={event => { setMath(event.currentTarget.checked); setBuildResult(null); }} />
              {" "}{t("paper.mathLabel")}
            </label>
          )}
          {(mathOn || hasMath) && <p className="hwped-hint">{t(mathOn ? "paper.mathOn" : mathSupported ? "paper.mathOff" : "paper.mathUnsupported")}</p>}
          <p className="hwped-hint">{t("paper.sessionOnly")}</p>
          {onPaperManuscript !== undefined && source !== null && (
            <button type="button" className="hwped-btn" onClick={() => onPaperManuscript(source, images)}>
              {t("paper.saveManuscript")}
            </button>
          )}

          <div className="hwped-field">
            <label className="hwped-label" htmlFor={variantId}>{t("paper.variantLabel")}</label>
            <select className="hwped-input" id={variantId} value={variant}
              onChange={event => {
                setVariant(event.currentTarget.value as "review" | "final");
                setBuildResult(null);
              }}>
              <option value="final">{t("paper.variantFinal")}</option>
              <option value="review">{t("paper.variantReview")}</option>
            </select>
          </div>
          {imageProblem !== "" && <p className="hwped-hint" role="status">{imageProblem}</p>}
          {loadInFlight && <p className="hwped-hint" role="status">{t("error.loadingReplacement")}</p>}
          <button type="button" className="hwped-btn hwped-btn-primary" disabled={disabled} onClick={() => void build()}>
            {busy ? t("paper.building") : t("paper.build")}
          </button>
        </>
      )}
      {outdated && <p className="hwped-hint" role="status">{t("paper.buildOutdated")}</p>}
      {report !== undefined && (
        <section aria-label={t("paper.buildReport")}>
          <h4>{t("paper.buildReport")}</h4>
          <p>{t("paper.reportVariant", { variant: t(report.variant === "review" ? "paper.variantReview" : "paper.variantFinal") })}</p>
          <p>{t("paper.pageCount", { count: report.page_count })}</p>
          <div>
            <h5>{t("paper.reportUsedRoles")}</h5>
            {Object.keys(report.roles_used).length === 0
              ? <p className="hwped-hint">{t("paper.noRolesUsed")}</p>
              : <ul>{Object.entries(report.roles_used).map(([role, count]) => <li key={role}><code>{role}</code>: {count}</li>)}</ul>}
          </div>
          <div>
            <h5>{t("paper.reportMissingRoles")}</h5>
            {report.roles_missing.length === 0
              ? <p className="hwped-hint">{t("paper.noRolesMissing")}</p>
              : <ul>{report.roles_missing.map(role => <li key={role}><code>{role}</code></li>)}</ul>}
          </div>
          <div>
            <h5>{t("paper.reportOmittedBlocks")}</h5>
            {report.omitted_blocks.length === 0
              ? <p className="hwped-hint">{t("paper.noBlocksOmitted")}</p>
              : <ul>{report.omitted_blocks.map((block: string) => <li key={block}><code>{block}</code></li>)}</ul>}
          </div>
        </section>
      )}
      {error !== null && <ErrorLine prefix={t("error.prefix.paper")} {...error} />}
    </section>
  );
}
