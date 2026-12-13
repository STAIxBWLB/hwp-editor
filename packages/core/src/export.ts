import type { Capabilities, DocumentHandle } from "./engine.js";
import { HwpEngineError } from "./errors.js";
import { paperBuildVersionSupported } from "./paper-build.js";
import { sniffDocumentFormat } from "./segments.js";

/** Formats `ahwp convert` is offered for. DOCX is not listed: the engine drops captions there (agent-hwp #829). */
export const EXPORT_FORMATS = ["pdf", "hwp"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
/** Hancom Office refuses an HWP file with a captioned table that 2.6.0 converted (agent-hwp #830). */
export const EXPORT_MIN_VERSION = "2.7.0";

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
  // The floor is the paper build command's, so it is the same check.
  if (!Array.isArray(raw) || !paperBuildVersionSupported(version)) return [];
  return EXPORT_FORMATS.filter(format => raw.includes(format));
}

/**
 * Refuse before the conversion runs: an older engine can return a file that Hancom Office does not open.
 * A failed read of the capabilities is reported as that read (`source`), with what to check on that transport.
 */
export async function requireExportFormat(read: () => Promise<Capabilities>, format: ExportFormat, source: string, check: string): Promise<void> {
  let host: Capabilities;
  try { host = await read(); }
  catch (cause) {
    const error = cause instanceof HwpEngineError ? cause : null;
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new HwpEngineError(error?.code ?? (cause instanceof TypeError ? "unavailable" : "failed"), `Export could not read ${source} from this host (${reason}); ${check}, then retry.`, { cause, ...(error?.status === undefined ? {} : { status: error.status }) });
  }
  const { version, exportFormats } = host;
  if (exportFormats?.includes(format)) return;
  throw new HwpEngineError("unavailable", `This host does not offer ${format.toUpperCase()} export (agent-hwp ${version || "version not reported"}); upgrade it to agent-hwp ${EXPORT_MIN_VERSION} or newer with "${format}" in exportFormats, then retry.`);
}

/** Whether the bytes are the format that was asked for. */
export function exportBytesMatch(data: Uint8Array, format: ExportFormat): boolean {
  if (format === "hwp") return sniffDocumentFormat(data) === "hwp";
  return [0x25, 0x50, 0x44, 0x46, 0x2d].every((byte, index) => data[index] === byte); // %PDF-
}
