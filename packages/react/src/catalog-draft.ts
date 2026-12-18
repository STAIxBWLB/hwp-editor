import {
  catalogAssetSha256, checkCatalogFields, renderDiagnosticsVersionSupported, sniffDocumentFormat,
  type Capabilities, type CatalogEntry, type DocumentHandle, type HwpEngine,
} from "@hwp-editor/core";
import { catalogAsset } from "./catalog-assets.js";
import practice from "./catalog/practice.json";
import type { TFunction } from "./messages.js";
import { templateMethodStatus, templateStatusReason } from "./template-support.js";

export interface CatalogDraft {
  key: string;
  example: boolean;
  // An untouched optional field is absent. A deliberate clear is an own
  // property with value "". Both clear the placeholder in the final file.
  values: Record<string, string>;
}

export const sessionKey = (entry: CatalogEntry) => entry.id + "/" + entry.revision;

const samples: Record<string, Record<string, string[]>> = practice;

export function fieldInfo(entry: CatalogEntry, id: string) {
  const [label, value] = samples[entry.id]?.[id] ?? [];
  if (!label || typeof value !== "string" || entry.revision !== 1) throw new Error("Unknown form revision");
  return { label, value };
}

export function startDraft(entry: CatalogEntry, example: boolean): CatalogDraft {
  return {
    key: sessionKey(entry), example,
    values: example ? Object.fromEntries(entry.fields!.map(f => [f.id, fieldInfo(entry, f.id).value])) : {},
  };
}

export function missingField(entry: CatalogEntry, draft: CatalogDraft) {
  return entry.fields?.find(f => f.required && !draft.values[f.id]?.trim());
}

export function formSupport(engine: HwpEngine, caps: Capabilities | null, t: TFunction): string {
  for (const method of ["slots", "fill", "lint"] as const) {
    const status = templateMethodStatus(engine, caps, method);
    if (!status.supported) return templateStatusReason(t, status, method);
  }
  if (!caps?.editable || !renderDiagnosticsVersionSupported(caps.version) || !caps.formats.includes("hwpx") || !engine.renderDiagnostics ||
      caps.renderDiagnostics !== "v1") return t("catalog.requirements");
  return "";
}

export async function fillDraft(
  engine: HwpEngine, entry: CatalogEntry, draft: CatalogDraft, t: TFunction, current: () => boolean,
): Promise<DocumentHandle> {
  const fields = entry.fields;
  if (!engine.slots || !engine.fill || !fields || !entry.assets || draft.key !== sessionKey(entry) ||
      missingField(entry, draft)) throw new Error(t("catalog.incomplete"));
  const blank = await catalogAsset(entry, "blank").catch(() => { throw new Error(t("catalog.assetError")); });
  const check = () => { if (!current()) throw new Error(t("memo.sourceChanged")); };
  check();
  const { items } = await engine.slots({ ...blank, data: blank.data.slice() });
  check();
  // The host also discovers form labels. Only raw placeholders in this
  // revision of the blank can be populated by this flow.
  const keys = new Set(fields.map(f => f.slot));
  const ambiguous = items.some(i => i.kind !== "slot" && keys.has(i.key));
  if (ambiguous || keys.size !== fields.length) throw new Error(t("catalog.mapping"));
  try {
    checkCatalogFields(entry, items.filter(i => i.kind === "slot").map(i => i.key));
  } catch { throw new Error(t("catalog.mapping")); }
  const values = Object.fromEntries(fields.map(f => [f.slot, draft.values[f.id] ?? ""]));
  const { document, report } = await engine.fill(blank, values);
  check();
  if (!report?.counts || report.replaced !== fields.length ||
      Object.keys(report.counts).length !== fields.length ||
      fields.some(f => report.counts[f.slot] !== 1) || sniffDocumentFormat(document?.data) !== "hwpx") {
    throw new Error(t("catalog.mapping"));
  }
  const data = new Uint8Array(document.data);
  const hash = await catalogAssetSha256(data);
  if (hash === entry.assets.blank.sha256 || hash === entry.assets.sample.sha256) {
    throw new Error(t("catalog.unmodified"));
  }
  return { name: entry.id + "-edited.hwpx", data };
}
