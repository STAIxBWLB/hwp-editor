import type { Capabilities, ExportFormat, HwpEngine } from "@hwp-editor/core";
import { EXPORT_FORMATS, EXPORT_MIN_VERSION, supportedExportFormats, PAPER_ANONYMIZE_MIN_VERSION, PAPER_BUILD_MIN_VERSION, PAPER_MIN_VERSION, PAPER_REVIEW_MIN_VERSION, paperAnonymizeVersionSupported, paperBuildVersionSupported, paperReviewVersionSupported, paperVersionSupported, templateVersionSupported } from "@hwp-editor/core";
import type { TemplateMethod } from "@hwp-editor/core";
import { TEMPLATE_MIN_VERSION } from "@hwp-editor/core";
import type { MessageKey, TFunction } from "./messages.js";

const METHOD_LABEL_KEYS: Record<TemplateMethod, MessageKey> = {
  slots: "templates.methodSlots",
  fill: "templates.methodFill",
  template: "templates.methodTemplate",
  lint: "templates.methodLint",
  listTemplates: "templates.methodList",
  create: "templates.methodCreate",
};

export function templateMethodStatus(
  engine: HwpEngine,
  capabilities: Capabilities | null,
  method: TemplateMethod,
): { supported: boolean; reason: "version" | "missing" | "unadvertised" | null } {
  if (!templateVersionSupported(capabilities?.version ?? "")) {
    return { supported: false, reason: "version" };
  }
  if (typeof engine[method] !== "function") {
    return { supported: false, reason: "missing" };
  }
  if (capabilities?.templateMethods !== undefined && !capabilities.templateMethods.includes(method)) {
    return { supported: false, reason: "unadvertised" };
  }
  return { supported: true, reason: null };
}

export function templateStatusReason(
  t: TFunction,
  status: ReturnType<typeof templateMethodStatus>,
  method: TemplateMethod,
): string {
  if (status.reason === "version") return t("templates.versionRequired", { version: TEMPLATE_MIN_VERSION });
  const label = t(METHOD_LABEL_KEYS[method]);
  if (status.reason === "missing") return t("templates.methodMissing", { method: label });
  if (status.reason === "unadvertised") return t("templates.methodUnadvertised", { method: label });
  return "";
}

export function paperInspectStatus(
  engine: HwpEngine,
  capabilities: Capabilities | null,
): { supported: boolean; reason: "version" | "missing" | "unadvertised" | null } {
  if (!paperVersionSupported(capabilities?.version ?? "")) return { supported: false, reason: "version" };
  if (typeof engine.paperInspect !== "function") return { supported: false, reason: "missing" };
  if (capabilities?.paperMethods === undefined || !capabilities.paperMethods.includes("inspect")) {
    return { supported: false, reason: "unadvertised" };
  }
  return { supported: true, reason: null };
}

export function paperStatusReason(
  t: TFunction,
  status: ReturnType<typeof paperInspectStatus>,
): string {
  if (status.reason === "version") return t("paper.versionRequired", { version: PAPER_MIN_VERSION });
  if (status.reason === "missing") return t("paper.commandMissing");
  if (status.reason === "unadvertised") return t("paper.commandUnadvertised");
  return "";
}

export function paperBuildStatus(
  engine: HwpEngine,
  capabilities: Capabilities | null,
): { supported: boolean; reason: "version" | "missing" | "unadvertised" | null } {
  if (!paperBuildVersionSupported(capabilities?.version ?? "")) return { supported: false, reason: "version" };
  if (typeof engine.paperBuild !== "function") return { supported: false, reason: "missing" };
  if (capabilities?.paperMethods === undefined || !capabilities.paperMethods.includes("build")) {
    return { supported: false, reason: "unadvertised" };
  }
  return { supported: true, reason: null };
}

export function paperBuildStatusReason(
  t: TFunction,
  status: ReturnType<typeof paperBuildStatus>,
): string {
  if (status.reason === "version") return t("paper.buildVersionRequired", { version: PAPER_BUILD_MIN_VERSION });
  if (status.reason === "missing") return t("paper.buildCommandMissing");
  if (status.reason === "unadvertised") return t("paper.buildCommandUnadvertised");
  return "";
}

export function paperAnonymizeStatus(
  engine: HwpEngine,
  capabilities: Capabilities | null,
): { supported: boolean; reason: "version" | "missing" | "unadvertised" | null } {
  if (!paperAnonymizeVersionSupported(capabilities?.version ?? "")) return { supported: false, reason: "version" };
  if (typeof engine.paperAnonymize !== "function") return { supported: false, reason: "missing" };
  if (capabilities?.paperMethods === undefined || !capabilities.paperMethods.includes("anonymize")) {
    return { supported: false, reason: "unadvertised" };
  }
  return { supported: true, reason: null };
}

export function paperAnonymizeStatusReason(
  t: TFunction,
  status: ReturnType<typeof paperAnonymizeStatus>,
): string {
  if (status.reason === "version") return t("paper.anonymizeVersionRequired", { version: PAPER_ANONYMIZE_MIN_VERSION });
  if (status.reason === "missing") return t("paper.anonymizeCommandMissing");
  if (status.reason === "unadvertised") return t("paper.anonymizeCommandUnadvertised");
  return "";
}

export function exportStatus(
  engine: HwpEngine,
  capabilities: Capabilities | null,
  format: ExportFormat,
): { supported: boolean; reason: "version" | "missing" | "unadvertised" | null } {
  const version = capabilities?.version ?? "";
  if (supportedExportFormats(EXPORT_FORMATS, version).length === 0) return { supported: false, reason: "version" };
  if (typeof engine.exportDocument !== "function") return { supported: false, reason: "missing" };
  if (!supportedExportFormats(capabilities?.exportFormats, version).includes(format)) return { supported: false, reason: "unadvertised" };
  return { supported: true, reason: null };
}

export function exportStatusReason(t: TFunction, status: ReturnType<typeof exportStatus>, format: ExportFormat): string {
  if (status.reason === "version") return t("paper.exportVersionRequired", { version: EXPORT_MIN_VERSION });
  if (status.reason === "missing") return t("paper.exportCommandMissing");
  if (status.reason === "unadvertised") return t("paper.exportFormatUnadvertised", { format: format.toUpperCase() });
  return "";
}

export function paperReviewStatus(
  capabilities: Capabilities | null,
): { supported: boolean; reason: "version" | null } {
  if (!paperReviewVersionSupported(capabilities?.version ?? "")) {
    return { supported: false, reason: "version" };
  }
  return { supported: true, reason: null };
}

export function paperReviewStatusReason(
  t: TFunction,
  status: ReturnType<typeof paperReviewStatus>,
): string {
  if (status.reason === "version") return t("paper.reviewVersionRequired", { version: PAPER_REVIEW_MIN_VERSION });
  return "";
}
