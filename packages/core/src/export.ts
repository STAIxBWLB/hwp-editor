import type { DocumentHandle } from "./engine.js";
import { paperAnonymizeVersionSupported } from "./paper-anonymize.js";
import { sniffDocumentFormat } from "./segments.js";

/** Formats `ahwp convert` is offered for. DOCX is not listed: the engine drops captions there (agent-hwp #829). */
export const EXPORT_FORMATS = ["pdf", "hwp"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
/** Export was verified against this release only, so an older one does not advertise it. */
export const EXPORT_MIN_VERSION = "2.6.0";

export interface ExportResult {
  document: DocumentHandle;
  /** Engine warnings with host paths removed, in engine order. */
  warnings: string[];
}

export function isExportFormat(value: unknown): value is ExportFormat {
  return (EXPORT_FORMATS as readonly unknown[]).includes(value);
}

/** The known formats a host may offer: none below the verified engine release or without an advertisement. */
export function supportedExportFormats(raw: unknown, version: string): ExportFormat[] {
  // The floor is the paper anonymize command's, so it is the same check.
  if (!Array.isArray(raw) || !paperAnonymizeVersionSupported(version)) return [];
  return EXPORT_FORMATS.filter(format => raw.includes(format));
}

/** Whether the bytes are the format that was asked for. */
export function exportBytesMatch(data: Uint8Array, format: ExportFormat): boolean {
  if (format === "hwp") return sniffDocumentFormat(data) === "hwp";
  return [0x25, 0x50, 0x44, 0x46, 0x2d].every((byte, index) => data[index] === byte); // %PDF-
}
