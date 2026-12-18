import {
  base64, validateCatalog, verifyCatalogAsset, type CatalogEntry, type DocumentHandle,
} from "@hwp-editor/core";
import manifest from "@hwp-editor/core/catalog/manifest.json";
import { files } from "./catalog/files.js";

export const catalog = validateCatalog(manifest);

export async function catalogAsset(entry: CatalogEntry, role: "sample" | "blank"): Promise<DocumentHandle> {
  const asset = entry.assets?.[role];
  const load = asset && files[asset.path];
  const name = entry.id + "-" + role + ".hwpx";
  if (!load || asset.path !== "catalog/forms/" + name) throw new Error("Missing catalogue file");
  const data = base64.decode((await load()).default);
  if (!await verifyCatalogAsset(asset, data)) throw new Error("Catalogue file checksum mismatch");
  return { name, data };
}

// pageCount describes the source document. The distribution may contain a
// subset of its pages, so use the loader keys and retain their source numbers.
export function previewPages(entry: CatalogEntry): number[] {
  const prefix = entry.id + "-";
  return Object.keys(files)
    .filter(key => key.startsWith(prefix))
    .map(key => Number(key.slice(prefix.length)))
    .filter(page => Number.isInteger(page) && page > 0 && page <= (entry.pageCount ?? 1))
    .sort((a, b) => a - b);
}

export async function previewPage(entry: CatalogEntry, page: number): Promise<string | null> {
  const load = files[entry.id + "-" + page];
  if (!load || page > (entry.pageCount ?? 1)) return null;
  const url = (await load()).default;
  if (!/^data:image\/(?:png|jpeg);base64,/.test(url)) throw new Error("Invalid catalogue page");
  return url;
}

export function downloadOriginal(file: DocumentHandle) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(file.data)], { type: "application/hwp+zip" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
