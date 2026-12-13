import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, Dispatch, JSX, SetStateAction } from "react";
import {
  imageAssetMediaType, isImageAssetName, MAX_IMAGE_ASSET_BYTES, MAX_IMAGE_ASSETS_TOTAL_BYTES, MAX_PAPER_IMAGES,
  paperFigureMarkdown, paperLabelIdValid, paperLabels, paperTableMarkdown,
} from "@hwp-editor/core";
import type { DocumentHandle, ImageAsset, PaperMapV1 } from "@hwp-editor/core";
import { ErrorLine } from "./ErrorLine.js";
import { toEditorError } from "./errors.js";
import { useHwpEditorContext } from "./context.js";
import { EquationInsert } from "./EquationInsert.js";
import { ReferencesPanel } from "./ReferencesPanel.js";

export interface PaperBodyEditorProps {
  /** Markdown after the front matter. */
  body: string;
  images: ImageAsset[];
  imagesSupported: boolean;
  /** Image names the manuscript uses; a generated name never takes one of them. */
  referencedImages: string[];
  bibliography: DocumentHandle | null;
  bibliographySupported: boolean;
  mathSupported: boolean;
  /** The template and role map an equation preview is built with; null while a build is not possible. */
  template: DocumentHandle | null;
  map: PaperMapV1 | null;
  onBodyChange: (body: string) => void;
  /** An equation was inserted from the form. */
  onEquation: () => void;
  onImagesChange: Dispatch<SetStateAction<ImageAsset[]>>;
  onBibliographyChange: (bibliography: DocumentHandle | null) => void;
  /** 1 when a file read starts and -1 when it ends, so that the host can hold a build meanwhile. */
  onReading: (change: 1 | -1) => void;
}

/** Keep the file's own name when it is safe, free and matches the bytes; otherwise generate one. */
function imageName(name: string, data: Uint8Array, used: string[], referenced: string[]): string | null {
  const mediaType = imageAssetMediaType(data);
  if (mediaType === null) return null;
  const taken = (candidate: string, names: string[]): boolean =>
    names.some(other => other.toLowerCase() === candidate.toLowerCase());
  const matches = /[.]png$/i.test(name) === (mediaType === "image/png");
  if (isImageAssetName(name) && matches && !taken(name, used)) return name;
  const extension = mediaType === "image/png" ? "png" : "jpg";
  let index = 1;
  while (taken(`image-${index}.${extension}`, [...used, ...referenced])) index += 1;
  return `image-${index}.${extension}`;
}

/** Figure or table fields. The label id is checked here because the engine ignores a bad one silently. */
function CaptionedInsert({ kind, images = [], labels, disabled = false, onInsert }: {
  kind: "fig" | "tbl";
  images?: ImageAsset[];
  labels: string[];
  disabled?: boolean;
  onInsert: (markdown: string) => void;
}): JSX.Element {
  const { t } = useHwpEditorContext();
  const idPrefix = useId();
  const [image, setImage] = useState("");
  const [caption, setCaption] = useState("");
  const [captionEn, setCaptionEn] = useState("");
  const [id, setId] = useState("");
  const [refusal, setRefusal] = useState("");
  const figure = kind === "fig";
  const selected = images.some(item => item.name === image) ? image : images[0]?.name ?? "";
  const title = t(figure ? "paper.insertFigure" : "paper.insertTable");

  const insert = (): void => {
    const reason = figure && caption.includes("`") ? t("paper.captionBacktick")
      : captionEn.includes('"') ? t("paper.captionEnQuote")
        : !paperLabelIdValid(id) ? t("paper.labelInvalid")
          : labels.includes(`${kind}:${id}`) ? t("paper.labelInUse", { label: `${kind}:${id}` }) : "";
    setRefusal(reason);
    if (reason !== "") return;
    const fields = { caption, captionEn, id };
    onInsert(figure ? paperFigureMarkdown(selected, fields) : paperTableMarkdown(fields));
    setCaption(""); setCaptionEn(""); setId("");
  };

  return (
    <fieldset className="hwped-field-item" disabled={disabled}>
      <legend>{title}</legend>
      {figure && (
        <div className="hwped-field">
          <label className="hwped-label" htmlFor={`${idPrefix}-image`}>{t("paper.figureImageLabel")}</label>
          <select className="hwped-input" id={`${idPrefix}-image`} value={selected} disabled={images.length === 0}
            onChange={event => setImage(event.currentTarget.value)}>
            {images.length === 0 && <option value="">{t("paper.figureImageNone")}</option>}
            {images.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
          </select>
        </div>
      )}
      {([
        ["caption", "paper.captionLabel", caption, setCaption],
        ["caption-en", "paper.captionEnLabel", captionEn, setCaptionEn],
        ["id", "paper.labelIdLabel", id, setId],
      ] as const).map(([key, label, value, set]) => (
        <div className="hwped-field" key={key}>
          <label className="hwped-label" htmlFor={`${idPrefix}-${key}`}>{t(label)}</label>
          <input className="hwped-input" id={`${idPrefix}-${key}`} value={value}
            onChange={event => { set(event.currentTarget.value); setRefusal(""); }} />
        </div>
      ))}
      <p className="hwped-hint">{t("paper.labelIdHint")}</p>
      {refusal !== "" && <p className="hwped-hint" role="alert">{refusal}</p>}
      <button type="button" className="hwped-btn" disabled={figure && selected === ""} onClick={insert}>{title}</button>
    </fieldset>
  );
}

export function PaperBodyEditor({
  body: source, images, imagesSupported, referencedImages, bibliography, bibliographySupported,
  mathSupported, template, map,
  onBodyChange, onEquation, onImagesChange, onBibliographyChange, onReading,
}: PaperBodyEditorProps): JSX.Element {
  const { onError, t } = useHwpEditorContext();
  const idPrefix = useId();
  // A textarea reports its value and cursor with LF line ends only.
  const body = source.replace(/\r\n?/g, "\n");
  const labels = useMemo(() => paperLabels(body), [body]);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const touched = useRef(false);
  const nextCursor = useRef<number | null>(null);
  const mounted = useRef(false);
  const [reference, setReference] = useState("");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<ReturnType<typeof toEditorError> | null>(null);
  const selectedReference = labels.includes(reference) ? reference : labels[0] ?? "";

  /** Ends the count of the running read once, whichever comes first: its end or the removal of this editor. */
  const pending = useRef(false);
  const endReading = (): void => {
    if (pending.current) onReading(-1);
    pending.current = false;
  };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; endReading(); };
  }, []);
  useLayoutEffect(() => {
    const cursor = nextCursor.current;
    if (cursor === null) return;
    nextCursor.current = null;
    touched.current = true;
    textarea.current?.focus();
    textarea.current?.setSelectionRange(cursor, cursor);
  });

  /** Insert at the cursor, or at the end while the user has not placed one yet. */
  const insert = (text: string, block: boolean): void => {
    const element = textarea.current;
    const start = touched.current && element !== null ? element.selectionStart : body.length;
    const end = touched.current && element !== null ? element.selectionEnd : body.length;
    const before = body.slice(0, start), after = body.slice(end);
    const lead = !block || before === "" ? "" : "\n".repeat(Math.max(0, 2 - (/\n*$/.exec(before)?.[0].length ?? 0)));
    const tail = block
      ? after === "" ? "\n" : "\n".repeat(Math.max(0, 2 - (/^\n*/.exec(after)?.[0].length ?? 0)))
      // The engine would read a letter or digit right after a label reference as part of it.
      : text.startsWith("@") && /^[A-Za-z0-9_.:-]*[A-Za-z0-9_-]/.test(after) ? " " : "";
    nextCursor.current = start + lead.length + text.length;
    onBodyChange(`${before}${lead}${text}${tail}${after}`);
  };

  const attach = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    if (files.length === 0) return;
    setError(null);
    setReading(true);
    pending.current = true;
    onReading(1);
    try {
      const next = [...images];
      for (const file of files) {
        if (file.size === 0 || file.size > MAX_IMAGE_ASSET_BYTES) throw new Error(`${file.name}: ${t("image.invalidSize")}`);
        let data: Uint8Array;
        try { data = new Uint8Array(await file.arrayBuffer()); } catch { throw new Error(`${file.name}: ${t("image.readError")}`); }
        const name = imageName(file.name, data, next.map(image => image.name), referencedImages);
        if (name === null) throw new Error(`${file.name}: ${t("image.invalidType")}`);
        next.push({ name, data });
      }
      if (next.length > MAX_PAPER_IMAGES || next.reduce((total, image) => total + image.data.length, 0) > MAX_IMAGE_ASSETS_TOTAL_BYTES) {
        throw new Error(t("paper.imagesLimit", { count: MAX_PAPER_IMAGES, miB: MAX_IMAGE_ASSETS_TOTAL_BYTES / (1024 * 1024) }));
      }
      if (mounted.current) onImagesChange(next);
    } catch (failure) {
      if (mounted.current) { setError(toEditorError(failure)); onError?.(failure); }
    } finally {
      input.value = "";
      endReading();
      if (mounted.current) setReading(false);
    }
  };

  const bodyId = `${idPrefix}-body`, filesId = `${idPrefix}-files`, referenceId = `${idPrefix}-reference`;
  return (
    <section aria-label={t("paper.bodySection")} aria-busy={reading}>
      <h4>{t("paper.bodySection")}</h4>
      <div className="hwped-field">
        <label className="hwped-label" htmlFor={bodyId}>{t("paper.bodyLabel")}</label>
        <textarea ref={textarea} className="hwped-textarea" id={bodyId} rows={14} spellCheck={false} value={body}
          onFocus={() => { touched.current = true; }} onChange={event => onBodyChange(event.currentTarget.value)} />
      </div>

      <div className="hwped-field">
        <label className="hwped-label" htmlFor={filesId}>{t("paper.imagesLabel")}</label>
        <input id={filesId} type="file" multiple accept="image/png,image/jpeg" disabled={!imagesSupported || reading}
          onChange={event => void attach(event)} />
        {!imagesSupported && <p className="hwped-hint">{t("paper.imagesUnsupported")}</p>}
        {reading && <p className="hwped-hint" role="status">{t("image.reading")}</p>}
        {images.length > 0 && (
          <ul aria-label={t("paper.imagesAttached")}>
            {images.map(image => (
              <li key={image.name}>
                <code>{image.name}</code>{" "}
                <button type="button" className="hwped-btn" disabled={reading}
                  onClick={() => onImagesChange(current => current.filter(item => item.name !== image.name))}>
                  {t("paper.removeImage", { name: image.name })}
                </button>
              </li>
            ))}
          </ul>
        )}
        {error !== null && <ErrorLine prefix={t("error.prefix.image")} {...error} />}
      </div>

      <CaptionedInsert kind="fig" images={images} labels={labels} disabled={!imagesSupported} onInsert={text => insert(text, true)} />
      <CaptionedInsert kind="tbl" labels={labels} onInsert={text => insert(text, true)} />
      <EquationInsert labels={labels} supported={mathSupported} template={template} map={map} onInsert={text => { insert(text, true); onEquation(); }} />

      <div className="hwped-field">
        <label className="hwped-label" htmlFor={referenceId}>{t("paper.referenceLabel")}</label>
        <select className="hwped-input" id={referenceId} value={selectedReference} disabled={labels.length === 0}
          onChange={event => setReference(event.currentTarget.value)}>
          {labels.length === 0 && <option value="">{t("paper.referenceNone")}</option>}
          {labels.map(label => <option key={label} value={label}>{label}</option>)}
        </select>
        <button type="button" className="hwped-btn" disabled={selectedReference === ""}
          onClick={() => insert(`@${selectedReference}`, false)}>{t("paper.insertReference")}</button>
      </div>

      <ReferencesPanel body={body} bibliography={bibliography} supported={bibliographySupported}
        onChange={onBibliographyChange} onInsert={text => insert(text, false)} onReading={onReading} />
    </section>
  );
}
