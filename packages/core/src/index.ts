export type {
  Capabilities,
  ComposeResult,
  ComposeOptions,
  DocumentHandle,
  EditOptions,
  EditResult,
  ImageAsset,
  HwpEngine,
  PageImage,
  LayoutRow,
  PageLayout,
  PageImageFormat,
  RenderOptions,
  ValidationError,
  ValidationReport,
} from "./engine.js";
export {
  PAPER_ANONYMIZE_MIN_VERSION,
  PAPER_ANONYMIZE_ROLES,
  blindReviewCopy,
  normalizePaperNames,
  paperAnonymizeVersionSupported,
  parseAnonymizeReport,
} from "./paper-anonymize.js";
export type {
  AnonymizeReportV1,
  PaperAnonymizeFinding,
  PaperAnonymizeRequest,
  PaperAnonymizeResult,
  PaperAnonymizeRole,
  PaperAnonymizeScrubbed,
} from "./paper-anonymize.js";
export { EXPORT_FORMATS, EXPORT_MIN_VERSION, exportBytesMatch, isExportFormat, supportedExportFormats } from "./export.js";
export type { ExportFormat, ExportResult } from "./export.js";
export {
  BIBLIOGRAPHY_EXTENSIONS,
  MAX_BIBLIOGRAPHY_BYTES,
  PAPER_FEATURES,
  bibliographyEntries,
  reservedCitationKeys,
  bibliographyExtension,
  citationKeySupported,
  unsupportedCitationKeys,
  supportedPaperFeatures,
  validateBibliography,
} from "./bibliography.js";
export type { BibliographyEntry, PaperFeature } from "./bibliography.js";
export { lintOptions, parseVenueProfile } from "./venue.js";
export type { VenueLint, VenueProfileV1 } from "./venue.js";
export { PAPER_MIN_VERSION, PAPER_REVIEW_MIN_VERSION, PAPER_METHODS, PAPER_ROLES, paperVersionSupported, paperReviewVersionSupported, parsePaperMap, parsePaperMethods } from "./paper.js";
export {
  PAPER_BUILD_MIN_VERSION,
  parsePaperBuildReport,
  parsePaperFrontMatter,
  paperBuildVersionSupported,
  paperEquationLatexValid,
  paperEquationMarkdown,
  paperFigureMarkdown,
  paperHasMath,
  paperImageReferences,
  paperLabelIdValid,
  paperLabels,
  paperTableMarkdown,
  writePaperBody,
  writePaperFrontMatter,
} from "./paper-build.js";
export type {
  PaperAuthor,
  PaperBuildReportV1,
  PaperBuildRequest,
  PaperBuildResult,
  PaperBuildVariant,
  PaperCaption,
  PaperFrontMatter,
  PaperHeader,
  PaperImageReferences,
  PaperLabelKind,
  PaperManuscript,
  PaperOmittedBlock,
} from "./paper-build.js";
export type {
  PaperBodyRange,
  PaperBorderLine,
  PaperColumnDefinition,
  PaperColumns,
  PaperConfidence,
  PaperEvidence,
  PaperFurnitureSlot,
  PaperMapV1,
  PaperMethod,
  PaperPage,
  PaperRole,
  PaperRoleProposal,
  PaperSection,
  PaperStyle,
  PaperStyleKind,
  PaperSummary,
} from "./paper.js";
export {
  imageAssetMediaType,
  imageAssetsMatchOps,
  imageAssetsMismatch,
  isImageAssetName,
  validateImageAssets,
  composeAssetPlacements,
  composeAssetsVersionSupported,
  requireComposeAssets,
  MAX_IMAGE_ASSET_BYTES,
  MAX_IMAGE_ASSET_MIB,
  MAX_IMAGE_ASSETS,
  MAX_IMAGE_ASSETS_TOTAL_BYTES,
  MAX_COMPOSE_ASSET_PLACEMENTS,
  MAX_COMPOSE_STAGED_BYTES,
  MAX_PAPER_IMAGES,
  COMPOSE_ASSETS_MIN_VERSION,
} from "./assets.js";
export type { ImageAssetsMismatch, ComposeAssetPlacement } from "./assets.js";
export {
  parseRenderReport,
  renderDiagnosticsFrom,
  renderDiagnosticsVersionSupported,
  RENDER_DIAGNOSTICS_MIN_VERSION,
  RENDER_DIAGNOSTICS_NEXT_STEP,
} from "./render-diagnostics.js";
export type {
  RenderDiagnostics,
  RenderReport,
  RenderReportFont,
  RenderReportFontCoverage,
  RenderReportIssue,
} from "./render-diagnostics.js";
export {
  DISTRIBUTION_NEXT_STEP,
  HwpEngineError,
  isHwpEngineError,
  isHwpErrorCode,
  PROTECTED_NEXT_STEP,
  protectedReasonFromDiagnostics,
  toHwpErrorCode,
} from "./errors.js";
export type { HwpErrorCode, HwpEngineErrorOptions } from "./errors.js";
export {
  OP_FLAGS,
  opsToArgv,
  opsToJson,
  argvToOps,
} from "./ops.js";
export type {
  AddressedEditOp,
  EditAddress,
  ParagraphAddress,
  CloneTableMode,
  EditOp,
  MetaKey,
  PageSetupKey,
  ParagraphAlignment,
  ParaShapeKey,
  StyleEditOp,
  StyleProps,
  StyleRef,
} from "./ops.js";
export {
  documentFormat,
  offsetToRef,
  markdownLength,
  parseCatEnvelope,
  hasDirectFormatting,
  projectShapeAttrs,
  publishedTableCount,
  runCoverage,
  segmentAtOffset,
  segmentAtRef,
  segmentRef,
  segmentText,
  shownSpan,
  sniffDocumentFormat,
  tableCountMismatch,
  validateCatEnvelope,
  validateProjectedMetadata,
} from "./segments.js";
export type {
  CatEnvelope,
  DirectChar,
  DirectPara,
  DocumentFormat,
  RunCoverage,
  Segment,
  RunControl,
  SegmentKind,
  SegmentRef,
  ShapeAttrs,
} from "./segments.js";
export {
  bodyStyle,
  parseStyleTable,
  parseStyleTableResponse,
  presetStyleOps,
  stylesVersionSupported,
  STYLE_TABLE_PRESETS,
} from "./styles.js";
export type { StyleInfo, StyleTable, StyleTablePreset } from "./styles.js";
export {
  carriesPresetSwitch,
  presetBatchOptions,
  readPresetBatch,
} from "./style-batch.js";
export type { PresetBatchReading, PresetBatchRefusal } from "./style-batch.js";
export { compareSegments, formatAddresses, formatTargets, hasOwnRef, isSectionDefinitionParagraph, paragraphAddress, paragraphRuns, resolveSelection, segmentPath, selectedParagraphs, selectSimilar, selectionAction } from "./selection.js";
export type { FormatTarget, SelectionRefusal, SelectionTargets } from "./selection.js";
export type {
  DocumentSpecV2,
  TemplateDataV1,
  TemplateSpecV1,
} from "./spec.js";
export {
  createStore,
  initialState,
  reducer,
} from "./state.js";
export type {
  EditorAction,
  EditorError,
  EditorState,
  EditorStatus,
  EditorStore,
  MarkdownRangeSelection,
} from "./state.js";
export { base64, createHttpEngine } from "./http-engine.js";
export type { HttpEngineOptions } from "./http-engine.js";
export { createTauriEngine } from "./tauri.js";
export type {
  TauriDocumentRef,
  TauriEngineOptions,
  TauriInvoke,
} from "./tauri.js";
export type {
  CapabilitiesResponse,
  CreateRequest,
  FillResponse,
  SlotsResponse,
  LintResponse,
  TemplatesResponse,
  TemplateRequest,
  TemplateResponse,
  ComposeRequest,
  ComposeResponse,
  EditResponse,
  ErrorResponse,
  ReadResponse,
  RenderPageWire,
  RenderResponse,
  ValidateResponse,
  PaperInspectResponse,
  PaperBuildResponse,
  ExportResponse,
} from "./protocol.js";

export { parsePageLayout, parseRenderLayouts, RENDER_LAYOUT_NEXT_STEP } from "./layout.js";
export { TEMPLATE_MIN_VERSION, TEMPLATE_METHODS, templateVersionSupported, parseTemplateInputs, parseTemplateReport, parseFillReport, parseLintReport, parseEmbeddedTemplates, parseTemplateMethods, reportObject, reportString, reportSchemaVersion, reportCount, reportArray } from "./templates.js";
export type { TemplateReport, EmbeddedTemplate, FillReport, FillResult, LintFinding, LintProfile, LintReport, TemplateInput, TemplateInputs, TemplateMethod } from "./templates.js";
export {
  COMPONENT_LISTS_MIN_VERSION,
  componentListMap,
  componentListsSupported,
  componentStyleMap,
  documentSpecFromComponents,
  isComponentError,
  loadComponents,
  STARTER_COMPONENTS,
  substituteParams,
  validateComponent,
} from "./components.js";
export { ComponentError } from "./components.js";
export type {
  Component,
  ComponentErrorCode,
  ComponentFetch,
  ComponentFetchResponse,
  ComponentIndex,
  ComponentInput,
  ComponentsSource,
  ComposeComponentsOptions,
  FilledComponent,
  LoadComponentsOptions,
} from "./components.js";
export {
  deriveMemo, MAX_REPETITIONS, MEMO_RECIPE, RECIPE_LIMITS, RecipeError, resolveRecipe, validateRecipe,
} from "./recipes.js";
export type {
  BudgetItem, DerivedMemo, MemoData, MemoTask, MemoWarning, Recipe, RecipeErrorCode, RecipePart,
  ResolvedRecipe, UnavailablePart,
} from "./recipes.js";
export { categoryColor, deriveTheme, DOCUMENT_PALETTES } from "./themes.js";
export type { DocumentColors, DocumentPalette, DocumentTheme, ThemeToken, ThemeWarning } from "./themes.js";
export {
  COMPOSE_STYLE_ROWS,
  composeSpecForVersion,
  DOCUMENT_PROFILE_NAMES,
  DOCUMENT_PROFILES,
  OFFICIAL_BODY_PROFILE,
  OFFICIAL_PROFILE,
} from "./profiles.js";
export type { DocumentProfile, ProfileName } from "./profiles.js";
export {
  EDIT_REPORT_MIN_VERSION,
  EDIT_REFUSAL_CODES,
  refusalCodesSupported,
  editReportSupported,
  insertedParagraphIds,
  segmentIdPath,
  parseEditReport,
  withCallerName,
  sanitizeEditReport,
} from "./edit-report.js";
export type { EditIdPair, EditOpOutcome, EditReport, EditReportRefusal, EditRefusalCode, EditRefusalIssue, PreservationRefusalEvent } from "./edit-report.js";
export type { Blocks, List } from "./generated/document-spec-v2.js";
export { classifyEditRefusal, editRefusalMarker, isEditRefusalKind, reportRefusalFields } from "./refusals.js";
export type { EditRefusalKind } from "./refusals.js";
export {
  classifyInsertionRefusal,
  engineErrorReason,
  FILE_LINE_HEAD,
  insertionRefusalLine,
  NO_ENGINE_CAUSE,
  isInsertionRefusal,
  STOPPED_WITHOUT_DIAGNOSTIC,
  UNCLASSIFIED_EDIT_STEP,
  UNCLASSIFIED_FILE_STEP,
  unclassifiedEditLine,
  withoutPaths,
} from "./insertion-refusals.js";
export type { InsertionRefusal } from "./insertion-refusals.js";

export * from "./forms.js";
export * from "./catalog.js";
