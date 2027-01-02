// Typer og kall mot Rust-backenden. Frontend sender aldri filstier for lesing – bare ID-er.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export interface AppInfo {
  name: string;
  version: string;
  buildSha?: string;
  buildDate?: string;
  os: string;
  arch: string;
  libraw: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  currentBuild: string;
  latestVersion: string;
  latestTag: string;
  releaseUrl: string;
  downloadUrl: string;
  assetName: string | null;
  notesSnippet: string;
  updateAvailable: boolean;
  prerelease: boolean;
}

export interface LensfunMatch {
  id: string;
  maker: string;
  model: string;
  focalMm: number;
  cropFactor: number;
  a: number;
  b: number;
  c: number;
  tcaVr: number;
  tcaBr: number;
  tcaVb: number;
  tcaBb: number;
  vigK1: number;
  vigK2: number;
  vigK3: number;
  hasDistortion: boolean;
  hasTca: boolean;
  hasVignetting: boolean;
  score: number;
  source: string;
}

export interface LensfunListItem {
  id: string;
  maker: string;
  model: string;
  cropFactor: number;
  hasDistortion: boolean;
  hasTca: boolean;
  hasVignetting: boolean;
}

export interface LensfunStatus {
  dbDir: string;
  downloadedFiles: number;
  lensCount: number;
  builtinOnly: boolean;
}

export interface MapPhotoPoint {
  id: number;
  fileName: string;
  lat: number;
  lon: number;
  capturedAt: number | null;
  rating: number;
  camera: string | null;
}

export interface MapStats {
  totalFiles: number;
  geotaggedFiles: number;
  missingFiles: number;
}

export interface MapScanResult {
  scanned: number;
  found: number;
  geotaggedTotal: number;
  remaining: number;
}

export interface RootInfo {
  id: number;
  path: string;
  name: string;
  includeSubfolders: boolean;
  online: boolean;
  fileCount: number;
}

export interface FolderInfo {
  /** Relativ sti med «/», tom streng = rotmappen. */
  folder: string;
  count: number;
}

export interface FileEntry {
  id: number;
  fileName: string;
  folder: string;
  /** Unix-sekunder (ekte tidspunkt). */
  mtime: number;
  /** Kameraets «veggklokke» kodet som UTC-sekunder – vis med timeZone "UTC". */
  capturedAt: number | null;
  width: number | null;
  height: number | null;
  camera: string | null;
  hasEdit: boolean;
  /** Stjerner 0–5. */
  rating: number;
  /** 1 = valgt, −1 = forkastet, 0 = ingen. */
  flag: number;
  /** Fargeetikett: "", red, yellow, green, blue, purple. */
  label: string;
  /** Trinn 24: nøkkelord. */
  keywords: string[];
  /** Valgfrie EXIF-felt for utvidet søkespråk (iso:, f:, lens:, focal:). */
  lens?: string | null;
  iso?: string | number | null;
  aperture?: string | number | null;
  focalLength?: string | number | null;
  /** Frontend-only: satt når raden er en virtuell kopi side ved side med originalen. */
  virtualCopyId?: number;
  virtualCopyName?: string;
}

export interface PhotoInfo {
  path: string | null; bytes: number | null; format: string | null;
  lens: string | null; iso: string | null; aperture: string | null;
  shutter: string | null; focalLength: string | null; exposureBias: string | null;
  flash: string | null; whiteBalance: string | null; colorSpace: string | null;
  orientation: string | null; bitDepth: string | null;
  title: string; description: string; photographer: string; copyright: string;
  collections: string[];
  filmRolls: string[];
  filmSimulation?: string | null;
}
export type SortMode = "date" | "name";

export interface AddRootsResult {
  added: RootInfo[];
  skipped: { path: string; reason: string }[];
}

export type ScanPhase = "queued" | "scanning" | "thumbnails" | "done" | "synced" | "cancelled" | "error";

export interface ScanProgress {
  rootId: number;
  rootName: string;
  phase: ScanPhase;
  currentFolder: string;
  found: number;
  /** Oppføringer fjernet fordi filene ikke finnes lenger. */
  removed: number;
  thumbsDone: number;
  thumbsTotal: number;
  message: string | null;
}

export interface LibraryChanged {
  rootId: number;
}

/** Visningsvalg som huskes mellom oppstarter. */
export interface UiState {
  rootId: number | null;
  folder: string;
  recursive: boolean;
  sort: SortMode;
  fileId: number | null;
}

/** Binære svar kan komme som ArrayBuffer, typet array eller (eldre fallback) tall-liste. */
function toArrayBuffer(value: unknown): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return bytes.slice().buffer; // kopi → justert til byte 0
  }
  if (Array.isArray(value)) return Uint8Array.from(value as number[]).buffer;
  throw new Error("Uventet svarformat fra backend");
}

export const api = {
  getPhotoInfo: (fileId: number) => invoke<PhotoInfo>("get_photo_info", { fileId }),
  savePhotoMetadata: (fileId: number, title: string, description: string, photographer: string, copyright: string) =>
    invoke<void>("save_photo_metadata", { fileId, title, description, photographer, copyright }),
  appInfo: () => invoke<AppInfo>("app_info"),
  libraryOverview: () => invoke<RootInfo[]>("library_overview"),
  listFolders: (rootId: number) => invoke<FolderInfo[]>("list_folders", { rootId }),
  listFiles: (rootId: number, folder: string, recursive: boolean, sort: SortMode) =>
    invoke<FileEntry[]>("list_files", { rootId, folder, recursive, sort }),
  addLibraryRoots: (paths: string[]) => invoke<AddRootsResult>("add_library_roots", { paths }),
  cancelScan: () => invoke<boolean>("cancel_scan"),
  rescanRoot: (rootId: number) => invoke<void>("rescan_root", { rootId }),
  removeLibraryRoot: (rootId: number) => invoke<void>("remove_library_root", { rootId }),
  setRootSubfolders: (rootId: number, include: boolean) =>
    invoke<void>("set_root_subfolders", { rootId, include }),
  revealRoot: (rootId: number) => invoke<void>("reveal_root", { rootId }),
  revealFolder: (rootId: number, folder: string) => invoke<void>("reveal_folder", { rootId, folder }),
  revealFile: (fileId: number) => invoke<void>("reveal_file", { fileId }),
  getUiState: () => invoke<string | null>("get_ui_state"),
  setUiState: (json: string) => invoke<void>("set_ui_state", { json }),
  /** Binær RGBA16F-forhåndsvisning (se develop/previewData.ts). */
  loadPreview: async (fileId: number, maxSize: number, rawHighlight = 0, rawWhiteBalance = 0, rawOutputColor = 0): Promise<ArrayBuffer> =>
    toArrayBuffer(await invoke<unknown>("load_preview", { fileId, maxSize, rawHighlight, rawWhiteBalance, rawOutputColor })),
  /** Sidecar-JSON for et bilde, eller `null` hvis det ikke har redigeringer. */
  loadEdits: (fileId: number) => invoke<string | null>("load_edits", { fileId }),
  saveEdits: (fileId: number, json: string) => invoke<void>("save_edits", { fileId, json }),
  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),
  /** Trinn 25: alle bildene i biblioteket (søk på tvers av mapper). */
  listAllFiles: () => invoke<FileEntry[]>("list_all_files"),
  // Trinn 24: nøkkelord og samlinger
  getAllKeywords: () => invoke<{ keyword: string; count: number }[]>("get_all_keywords"),
  setFileKeywords: (fileIds: number[], add: string[], remove: string[]) =>
    invoke<{ id: number; keywords: string[] }[]>("set_file_keywords", { fileIds, add, remove }),
  listCollections: () => invoke<CollectionInfo[]>("list_collections_cmd"),
  createCollection: (name: string) => invoke<CollectionInfo>("create_collection", { name }),
  renameCollection: (id: number, name: string) => invoke<void>("rename_collection", { id, name }),
  deleteCollection: (id: number) => invoke<void>("delete_collection", { id }),
  collectionAdd: (id: number, fileIds: number[]) => invoke<number>("collection_add", { id, fileIds }),
  collectionRemove: (id: number, fileIds: number[]) => invoke<number>("collection_remove", { id, fileIds }),
  listCollectionFiles: (id: number, sort: SortMode) =>
    invoke<FileEntry[]>("list_collection_files", { id, sort }),
  /** Trinn 13: lagrer en redigert miniatyr (binært). `false` = redigeringene er endret i mellomtiden. */
  saveEditedThumb: (body: Uint8Array) => invoke<boolean>("save_edited_thumb", body),
  /** Redigerte bilder som mangler oppdatert redigert miniatyr. */
  missingEditedThumbs: (fileIds: number[]) => invoke<number[]>("missing_edited_thumbs", { fileIds }),
  /** Stjerner/flagg/etikett for ett eller flere bilder. Felt som mangler, endres ikke. */
  setFileMarks: (fileIds: number[], patch: { rating?: number; flag?: number; label?: string }) =>
    invoke<SetMarksResult>("set_file_marks", {
      fileIds,
      rating: patch.rating ?? null,
      flag: patch.flag ?? null,
      label: patch.label ?? null,
    }),
  /** Kameraets innebygde JPEG for RAW («KRQ1»), tomt svar = ingen. Bare plassholder. */
  loadQuickPreview: async (fileId: number): Promise<ArrayBuffer> =>
    toArrayBuffer(await invoke<unknown>("load_quick_preview", { fileId })),
  /** Lager forhåndsvisningen i bakgrunnen (neste/forrige bilde). */
  prefetchPreview: (fileId: number, maxSize: number, rawHighlight?: number, rawWhiteBalance?: number, rawOutputColor = 0) =>
    invoke<void>("prefetch_preview", { fileId, maxSize, rawHighlight, rawWhiteBalance, rawOutputColor }),
  /** Importerte LUT-er (kopiert til appens datamappe). */
  listLuts: () => invoke<LutFileInfo[]>("list_luts"),
  /** Kopierer en .cube-fil brukeren har valgt inn i appens LUT-mappe (validerer innholdet). */
  importLut: (path: string) => invoke<LutFileInfo>("import_lut", { path }),
  /** Teksten i en importert .cube-fil. */
  loadLut: (id: string) => invoke<string>("load_lut", { id }),
  loadUserPresets: () => invoke<string | null>("load_user_presets"),
  saveUserPresets: (json: string) => invoke<void>("save_user_presets", { json }),
  /** Bildet i full oppløsning (lengste side ≤ maxSize) – samme binærformat som forhåndsvisningen. */
  loadExportSource: async (fileId: number, maxSize: number, rawHighlight = 0, rawWhiteBalance = 0, rawOutputColor = 0): Promise<ArrayBuffer> =>
    toArrayBuffer(await invoke<unknown>("load_export_source", { fileId, maxSize, rawHighlight, rawWhiteBalance, rawOutputColor })),
  /** Sender ferdig rendrede piksler (binært) – backend koder og skriver filen. */
  exportWrite: (body: Uint8Array) => invoke<ExportWriteResult>("export_write", body),
  getExportOptions: () => invoke<string | null>("get_export_options"),
  setExportOptions: (json: string) => invoke<void>("set_export_options", { json }),
};

export interface ExportWriteResult {
  path: string;
  fileName: string;
  bytes: number;
  exif: boolean;
}

export interface LutFileInfo {
  /** Filnavn i appens LUT-mappe, f.eks. «Min film.cube». */
  id: string;
  name: string;
}

/** URL til miniatyr via egen protokoll. `v` endres når filen endres, så nettleser-cachen blir riktig. */
export function thumbUrl(file: FileEntry): string {
  return `${convertFileSrc(String(file.id), "thumb")}?v=${file.mtime}&e=${thumbVersions.get(file.id) ?? 0}`;
}

export function thumbUrlById(id: number): string {
  return `${convertFileSrc(String(id), "thumb")}?e=${thumbVersions.get(id) ?? 0}`;
}

export interface SetMarksResult {
  files: { id: number; rating: number; flag: number; label: string }[];
  /** F.eks. frakoblet disk eller ulesbar sidecar – merkingen er da bare i katalogen. */
  warnings: string[];
}

/** Trinn 13: versjon per bilde, så rutenettet henter miniatyren på nytt når den er endret. */
const thumbVersions = new Map<number, number>();

export function bumpThumb(fileId: number): void {
  thumbVersions.set(fileId, (thumbVersions.get(fileId) ?? 0) + 1);
}

/** Trinn 24 */
export interface CollectionInfo {
  id: number;
  name: string;
  count: number;
}


// v4.7E-3 + manuell backup og trygg gjenoppretting.
export interface CatalogBackup {
  name: string;
  kind?: "manual" | "auto" | "safety";
  size: number;
  valid: boolean;
  tables: number;
  error: string | null;
}

export async function listCatalogBackups(): Promise<CatalogBackup[]> {
  return invoke<CatalogBackup[]>("list_catalog_backups");
}

export function createManualCatalogBackup(): Promise<CatalogBackup> {
  return invoke<CatalogBackup>("create_manual_catalog_backup");
}

export function exportCatalogBackup(destination: string): Promise<string> {
  return invoke<string>("export_catalog_backup", { destination });
}

export function openBackupFolder(): Promise<void> {
  return invoke<void>("open_backup_folder");
}

export function deleteManualCatalogBackup(name: string): Promise<void> {
  return invoke<void>("delete_manual_catalog_backup", { name });
}

export function queueCatalogRestore(name: string): Promise<void> {
  return invoke<void>("queue_catalog_restore", { name });
}

// E7 diagnostics: read-only, never queues or replaces the catalog.
export interface RestoreStatus {
  status: string;
  message: string;
  hasRequest: boolean;
  hasState: boolean;
  hasWal: boolean;
  hasShm: boolean;
  hasJournal: boolean;
  recoveryAction: string;
}
export function getRestoreStatus(): Promise<RestoreStatus> {
  return invoke<RestoreStatus>("get_restore_status");
}
// Read-only restore preview; does not queue a restore.
export interface RestorePreview {
  name: string;
  eligible: boolean;
  reasons: string[];
  warning: string;
}
export function previewCatalogRestore(name: string): Promise<RestorePreview> {
  return invoke<RestorePreview>("preview_catalog_restore", { name });
}
export interface RestoreWorkflow {
  phase: string;
  canQueue: boolean;
  canReplace: boolean;
  nextStep: string;
  safeguards: string[];
}
export function getRestoreWorkflow(): Promise<RestoreWorkflow> {
  return invoke<RestoreWorkflow>("get_restore_workflow");
}
// Read-only audit of the catalog restore state.
export interface RestoreAudit {
  startupState: string;
  recoveryAction: string;
  blockingReasons: string[];
  replacementEnabled: boolean;
  requestExists: boolean;
  stateExists: boolean;
}
export function getRestoreAudit(): Promise<RestoreAudit> {
  return invoke<RestoreAudit>("get_restore_audit");
}
// Cancel a queued request only; rejects any started restore.
export function cancelPendingCatalogRestore(): Promise<void> {
  return invoke<void>("cancel_pending_catalog_restore");
}

export type ImportSubfolderMode =
  | "none"
  | "year_yymmdd"
  | "year_date"
  | "year_yyyymmdd"
  | "year_month"
  | "year_month_day"
  | "date_flat"
  | "custom";
export type DefaultNegativeMode = "color" | "bw" | "slide";
export type DefaultExportFormat = "jpeg" | "png" | "tiff" | "webp" | "avif";

export interface AppConfig {
  language: "nb" | "en" | "se";
  importDestDir: string | null;
  importSubfolderMode: ImportSubfolderMode;
  importSubfolderTemplate: string;
  exportDestDir: string | null;
  defaultExportFormat: DefaultExportFormat;
  defaultExportQuality: number;
  defaultNegativeMode: DefaultNegativeMode;
  backupDir: string | null;
  autoBackupKeep: number;
  telemetryOptIn: boolean;
  telemetryEndpoint: string | null;
  telemetryReadToken?: string | null;
}

export interface AppConfigView extends AppConfig {
  effectiveBackupDir: string;
  defaultBackupDir: string;
  dataDir: string;
}

export interface CatalogHealth {
  ok: boolean;
  quickCheck: string;
  tables: number;
  files: number;
  filmRolls: number;
  bytes: number;
}

export function getAppConfig(): Promise<AppConfigView> {
  return invoke<AppConfigView>("get_app_config");
}
export function saveAppConfig(config: AppConfig): Promise<AppConfigView> {
  return invoke<AppConfigView>("save_app_config", { config });
}
export function openDataFolder(): Promise<void> {
  return invoke<void>("open_data_folder");
}
export function runCatalogQuickCheck(): Promise<CatalogHealth> {
  return invoke<CatalogHealth>("run_catalog_quick_check");
}

export interface PresetImportReport {
  imported: number;
  updated: number;
  skippedFiles: string[];
  unsupportedNotes: string[];
}

export interface XmpScanSummary {
  totalFiles: number;
  xmpFound: number;
  withKeywords: number;
  withMarks: number;
  withTextMeta: number;
  withEdits: number;
  existingLumoraEdits: number;
  unsupportedNotes: string[];
}

export interface XmpImportResult {
  processed: number;
  metadataUpdated: number;
  keywordsAdded: number;
  editsWritten: number;
  editsSkippedExisting: number;
  errors: string[];
}

export function importLightroomPresets(paths: string[]): Promise<PresetImportReport> {
  return invoke<PresetImportReport>("import_lightroom_presets", { paths });
}
export function scanLightroomXmp(rootId?: number | null): Promise<XmpScanSummary> {
  return invoke<XmpScanSummary>("scan_lightroom_xmp", { rootId: rootId ?? null });
}
export function importLightroomXmp(opts: {
  rootId?: number | null;
  importMetadata: boolean;
  importEdits: boolean;
  skipExistingEdits: boolean;
}): Promise<XmpImportResult> {
  return invoke<XmpImportResult>("import_lightroom_xmp", {
    rootId: opts.rootId ?? null,
    importMetadata: opts.importMetadata,
    importEdits: opts.importEdits,
    skipExistingEdits: opts.skipExistingEdits,
  });
}

export interface LrcatScanSummary {
  catalogImages: number;
  matchedImages: number;
  withFlags: number;
  withRatings: number;
  withLabels: number;
  withKeywords: number;
  collectionsCount: number;
  withEdits?: number;
}

export interface LrcatImportResult {
  matchedImages: number;
  flagsUpdated: number;
  marksUpdated: number;
  keywordsAdded: number;
  collectionsCreated: number;
  collectionLinksAdded: number;
  editsWritten?: number;
  editsSkippedExisting?: number;
  skippedUnavailable?: number;
  errors?: string[];
}

export function scanLightroomLrcat(path: string): Promise<LrcatScanSummary> {
  return invoke<LrcatScanSummary>("scan_lightroom_lrcat", { path });
}
export function importLightroomLrcat(opts: {
  path: string;
  importFlags: boolean;
  importCollections: boolean;
  importKeywords: boolean;
  importEdits?: boolean;
  skipExistingEdits?: boolean;
}): Promise<LrcatImportResult> {
  return invoke<LrcatImportResult>("import_lightroom_lrcat", opts);
}

export interface FolderOpResult {
  updatedFiles: number;
  movedSidecars: number;
  newRootId: number;
  newFolder: string;
  skipped: string[];
}

export interface RelocatePreview {
  missingCount: number;
  matchedCount: number;
  ambiguousCount: number;
  samples: string[];
}

export interface RelocateApplyResult {
  updatedFiles: number;
  skippedConflicts: number;
  newRootId: number;
}

export function relinkRootFolder(rootId: number, newPath: string): Promise<number> {
  return invoke<number>("relink_root_folder", { rootId, newPath });
}
export function relinkSubfolder(rootId: number, oldFolder: string, newDir: string): Promise<FolderOpResult> {
  return invoke<FolderOpResult>("relink_subfolder", { rootId, oldFolder, newDir });
}
export function moveFolder(rootId: number, oldFolder: string, targetParentDir: string): Promise<FolderOpResult> {
  return invoke<FolderOpResult>("move_folder", { rootId, oldFolder, targetParentDir });
}
export function scanRelocatedFiles(searchDir: string): Promise<RelocatePreview> {
  return invoke<RelocatePreview>("scan_relocated_files", { searchDir });
}
export function applyRelocatedFiles(searchDir: string): Promise<RelocateApplyResult> {
  return invoke<RelocateApplyResult>("apply_relocated_files", { searchDir });
}

export interface MissingFolderInfo {
  rootId: number;
  folder: string;
  missingCount: number;
}

export interface MissingSummary {
  totalMissing: number;
  folders: MissingFolderInfo[];
}

export function getMissingSummary(): Promise<MissingSummary> {
  return invoke<MissingSummary>("get_missing_summary");
}

export type PrintImposition = "single" | "half_fold" | "booklet" | "trifold" | "mini_zine_8";
export type PrintFontFamily = "sans" | "serif" | "mono";
export type PrintStyleKind =
  | "punk"
  | "bw"
  | "elegant"
  | "landscape"
  | "diary"
  | "coffee"
  | "noir"
  | "book"
  | "exhibition"
  | "magazine";

export interface PrintSlotInput {
  fileId: number;
  xMm: number;
  yMm: number;
  wMm: number;
  hMm: number;
  fit: "cover" | "contain";
  zoom?: number;
  focalX?: number;
  focalY?: number;
  rotateDeg?: number;
  caption?: string;
  borderMm?: number;
  borderHex?: string;
}

export interface PrintTextBlockInput {
  xMm: number;
  yMm: number;
  wMm: number;
  text: string;
  fontSizePt?: number;
  bold?: boolean;
  align?: "left" | "center" | "right";
  colorHex?: string;
}

export interface PrintPageInput {
  label: string;
  title: string;
  subtitle: string;
  body: string;
  textXMm: number;
  textYMm: number;
  textWMm: number;
  paperHex?: string;
  textAlign?: "left" | "center" | "right";
  textFontScale?: number;
  extraTexts?: PrintTextBlockInput[];
  slots: PrintSlotInput[];
}

export type PrintPageNumPos = "outer_bottom" | "center_bottom" | "outer_top";

export interface PrintLayoutRequest {
  outputPath: string;
  pageWMm: number;
  pageHMm: number;
  bleedMm: number;
  cropMarks: boolean;
  colorBar: boolean;
  foldGuides: boolean;
  colorMode: "rgb" | "cmyk";
  imposition: PrintImposition;
  paperHex: string;
  fontFamily: PrintFontFamily;
  grayscale: boolean;
  textColorHex: string;
  accentHex: string;
  styleKind?: PrintStyleKind;
  targetDpi?: number;
  jpegQuality?: number;
  marginMm?: number;
  gutterMm?: number;
  pageNumbers?: boolean;
  pageNumberPos?: PrintPageNumPos;
  skipCoverNumbers?: boolean;
  runningHeader?: string;
  runningFooter?: string;
  qrEnabled?: boolean;
  qrUrl?: string;
  qrPosition?: "br" | "bl" | "tr" | "tl";
  qrSizeMm?: number;
  qrWhiteBg?: boolean;
  qrOnTop?: boolean;
  pages: PrintPageInput[];
}

export function exportPrintLayoutPdf(req: PrintLayoutRequest): Promise<string> {
  return invoke<string>("export_print_layout_pdf", { req });
}

export function printLayoutDirect(req: PrintLayoutRequest, printer: string | null, borderless: boolean, copies: number): Promise<string> {
  return invoke<string>("print_layout_direct", { req, printer, borderless, copies });
}

export function layoutPdfWithPixels(body: Uint8Array): Promise<string> {
  return invoke<string>("layout_pdf_with_pixels", body);
}

export interface PrinterInfo {
  name: string;
  isDefault: boolean;
  isSelphy: boolean;
  status: string;
}

export interface PrinterListInfo {
  printers: PrinterInfo[];
  defaultPrinter: string | null;
  schedulerRunning: boolean;
  platform: string;
}

export interface PrintPhotoResult {
  mode: string;
  printer: string | null;
  pdfPath: string;
  sheetWidthPx: number;
  sheetHeightPx: number;
  sheetWMm: number;
  sheetHMm: number;
  message: string;
}

export function listPrinters(): Promise<PrinterListInfo> {
  return invoke<PrinterListInfo>("list_printers");
}

export function printPhotoDirect(body: Uint8Array): Promise<PrintPhotoResult> {
  return invoke<PrintPhotoResult>("print_photo_direct", body);
}

export function saveLayoutProject(path: string, json: string): Promise<string> {
  return invoke<string>("save_layout_project", { path, json });
}

export function loadLayoutProject(path: string): Promise<string> {
  return invoke<string>("load_layout_project", { path });
}

export function openFeedbackMailto(url: string): Promise<void> {
  return invoke<void>("open_feedback_mailto", { url });
}

export function openFeedbackGithubIssue(url: string): Promise<void> {
  return invoke<void>("open_feedback_github_issue", { url });
}

export function checkForUpdates(): Promise<UpdateCheckResult> {
  return invoke<UpdateCheckResult>("check_for_updates");
}

export function openReleaseUrl(url: string): Promise<void> {
  return invoke<void>("open_release_url", { url });
}

export async function openDocsUrl(url: string): Promise<void> {
  return invoke<void>("open_docs_url", { url });
}

export interface ReleaseDownloadRow {
  tag: string;
  total: number;
  linux: number;
  windows: number;
  macos: number;
}

export interface ReleaseDownloadSummary {
  releaseCount: number;
  totalDownloads: number;
  linuxDownloads: number;
  windowsDownloads: number;
  macosDownloads: number;
  recent: ReleaseDownloadRow[];
}

export function getReleaseDownloads(): Promise<ReleaseDownloadSummary> {
  return invoke<ReleaseDownloadSummary>("get_release_downloads");
}

export interface AnonymousPingPayload {
  app: string;
  version: string;
  os: string;
  arch: string;
}

export function sendAnonymousPing(): Promise<AnonymousPingPayload> {
  return invoke<AnonymousPingPayload>("send_anonymous_ping");
}

export function lensfunStatus(): Promise<LensfunStatus> {
  return invoke<LensfunStatus>("lensfun_status");
}

export function lensfunUpdateDb(): Promise<LensfunStatus> {
  return invoke<LensfunStatus>("lensfun_update_db");
}

export function lensfunMatchLens(
  lens: string,
  focalMm: number | null,
  apertureF: number | null,
): Promise<LensfunMatch | null> {
  return invoke<LensfunMatch | null>("lensfun_match_lens", { lens, focalMm, apertureF });
}

export function lensfunSearchLenses(query: string): Promise<LensfunListItem[]> {
  return invoke<LensfunListItem[]>("lensfun_search_lenses", { query });
}

export function mapStats(): Promise<MapStats> {
  return invoke<MapStats>("map_stats");
}

export function mapListPoints(): Promise<MapPhotoPoint[]> {
  return invoke<MapPhotoPoint[]>("map_list_points");
}

export function mapScanExifGps(limit?: number): Promise<MapScanResult> {
  return invoke<MapScanResult>("map_scan_exif_gps", { limit });
}

export function setFileGps(fileIds: number[], lat: number, lon: number): Promise<number> {
  return invoke<number>("set_file_gps", { fileIds, lat, lon });
}

export function clearFileGps(fileIds: number[]): Promise<number> {
  return invoke<number>("clear_file_gps", { fileIds });
}

export interface GpxImportResult {
  trackPoints: number;
  matchedPhotos: number;
  skippedNoTime: number;
  track: [number, number][];
}

export interface GeocodeHit {
  displayName: string;
  lat: number;
  lon: number;
  offline: boolean;
}

export function mapImportGpx(opts: {
  path: string;
  maxGapSec?: number;
  tzOffsetMin?: number;
  fileIds?: number[];
}): Promise<GpxImportResult> {
  return invoke<GpxImportResult>("map_import_gpx", opts);
}

export function mapGeocodeSearch(query: string): Promise<GeocodeHit[]> {
  return invoke<GeocodeHit[]>("map_geocode_search", { query });
}

export function mapReverseGeocode(lat: number, lon: number): Promise<GeocodeHit> {
  return invoke<GeocodeHit>("map_reverse_geocode", { lat, lon });
}

export interface FaceStats {
  totalFiles: number;
  peopleCount: number;
  regionCount: number;
  namedRegionCount: number;
  unnamedRegionCount: number;
  taggedFiles: number;
}

export interface PersonSummary {
  id: number;
  name: string;
  faceCount: number;
  fileCount: number;
  coverFileId: number | null;
}

export interface FaceRegionDto {
  id: number;
  fileId: number;
  fileName: string;
  personId: number | null;
  personName: string | null;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  regionType: string;
  source: string;
  confidence: number | null;
}

export interface FaceFileItem {
  id: number;
  fileName: string;
  faceCount: number;
  capturedAt: number | null;
  rating: number;
}

export interface FaceScanResult {
  scanned: number;
  filesWithRegions: number;
  regionsImported: number;
  nextOffset: number;
  totalCandidates: number;
  done: boolean;
}

export interface FaceExportResult {
  filesWritten: number;
  regionsWritten: number;
  skipped: number;
}

export interface FaceAiStatus {
  available: boolean;
  modelsDir: string;
  detectedModels: string[];
  backend: "onnx" | "haar" | "none";
  hasOnnx: boolean;
  hasSface: boolean;
  hasHaar: boolean;
}

export function facesStats(): Promise<FaceStats> {
  return invoke<FaceStats>("faces_stats");
}

export function facesListPeople(): Promise<PersonSummary[]> {
  return invoke<PersonSummary[]>("faces_list_people");
}

export function facesListRegions(opts?: {
  fileId?: number;
  personId?: number;
  unassignedOnly?: boolean;
  limit?: number;
}): Promise<FaceRegionDto[]> {
  return invoke<FaceRegionDto[]>("faces_list_regions", opts ?? {});
}

export function facesListFilesForPerson(personId: number): Promise<FaceFileItem[]> {
  return invoke<FaceFileItem[]>("faces_list_files_for_person", { personId });
}

export function facesScanXmp(opts?: {
  offset?: number;
  limit?: number;
  fileIds?: number[];
}): Promise<FaceScanResult> {
  return invoke<FaceScanResult>("faces_scan_xmp", opts ?? {});
}

export function facesAddRegion(opts: {
  fileId: number;
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}): Promise<FaceRegionDto> {
  return invoke<FaceRegionDto>("faces_add_region", opts);
}

export function facesAssignRegion(regionId: number, name: string | null): Promise<void> {
  return invoke<void>("faces_assign_region", { regionId, name });
}

export function facesDeleteRegion(regionId: number): Promise<void> {
  return invoke<void>("faces_delete_region", { regionId });
}

export function facesClearUnassignedAi(): Promise<number> {
  return invoke<number>("faces_clear_unassigned_ai");
}

export function facesCleanupLowQuality(minConfidence = 0.88, minSize = 0.045): Promise<number> {
  return invoke<number>("faces_cleanup_low_quality", { minConfidence, minSize });
}

export interface FaceCluster {
  id: number;
  regionIds: number[];
  size: number;
  avgSimilarity: number;
}

export function facesClusterUnassigned(minSimilarity?: number): Promise<FaceCluster[]> {
  return invoke<FaceCluster[]>("faces_cluster_unassigned", { minSimilarity });
}

export function facesRenamePerson(personId: number, newName: string): Promise<void> {
  return invoke<void>("faces_rename_person", { personId, newName });
}

export function facesMergePeople(sourceId: number, targetId: number): Promise<void> {
  return invoke<void>("faces_merge_people", { sourceId, targetId });
}

export function facesDeletePerson(personId: number): Promise<void> {
  return invoke<void>("faces_delete_person", { personId });
}

export function facesExportXmp(fileIds?: number[]): Promise<FaceExportResult> {
  return invoke<FaceExportResult>("faces_export_xmp", { fileIds });
}

export function facesAiStatus(): Promise<FaceAiStatus> {
  return invoke<FaceAiStatus>("faces_ai_status");
}

export interface FaceDetectResult {
  scanned: number;
  facesFound: number;
  facesAdded: number;
  skipped: number;
  totalCandidates: number;
  nextOffset: number;
  done: boolean;
  backend: string;
}

export interface FaceMatchSuggestion {
  regionId: number;
  personId: number;
  personName: string;
  similarity: number;
}

export function facesDownloadHaarModel(): Promise<FaceAiStatus> {
  return invoke<FaceAiStatus>("faces_download_haar_model");
}

export function facesDownloadYunetModel(): Promise<FaceAiStatus> {
  return invoke<FaceAiStatus>("faces_download_yunet_model");
}

export function facesDownloadSfaceModel(): Promise<FaceAiStatus> {
  return invoke<FaceAiStatus>("faces_download_sface_model");
}

export function facesDetectLocal(opts?: {
  fileIds?: number[];
  offset?: number;
  limit?: number;
}): Promise<FaceDetectResult> {
  return invoke<FaceDetectResult>("faces_detect_local", opts ?? {});
}

export interface StatEntry {
  key: string;
  count: number;
}

export interface UsageStats {
  endpoint: string;
  totalPings: number;
  byDay: StatEntry[];
  byOs: StatEntry[];
  byVersion: StatEntry[];
  byCountry: StatEntry[];
}

export function maybeSendDailyPing(): Promise<boolean> {
  return invoke<boolean>("maybe_send_daily_ping");
}

export function getUsageStats(): Promise<UsageStats> {
  return invoke<UsageStats>("get_usage_stats");
}

export function facesSuggestMatches(minSimilarity?: number): Promise<FaceMatchSuggestion[]> {
  return invoke<FaceMatchSuggestion[]>("faces_suggest_matches", { minSimilarity });
}

export interface SegStatus {
  available: boolean;
  hasHd: boolean;
  modelsDir: string;
  modelFile: string;
}

export interface SubjectMaskResult {
  fileId: number;
  width: number;
  height: number;
  dataB64: string;
  cached: boolean;
}

export function segStatus(): Promise<SegStatus> {
  return invoke<SegStatus>("seg_status");
}

export function segDownloadModel(): Promise<SegStatus> {
  return invoke<SegStatus>("seg_download_model");
}

export function segDownloadHdModel(): Promise<SegStatus> {
  return invoke<SegStatus>("seg_download_hd_model");
}

export function segComputeSubjectMask(fileId: number): Promise<SubjectMaskResult> {
  return invoke<SubjectMaskResult>("seg_compute_subject_mask", { fileId });
}

export interface MaskCacheClearResult {
  filesRemoved: number;
  bytesFreed: number;
}

export function segClearMaskCache(): Promise<MaskCacheClearResult> {
  return invoke<MaskCacheClearResult>("seg_clear_mask_cache");
}

export interface OrtAiStatus {
  compiled: boolean;
  hasSkywater: boolean;
  hasTreenet: boolean;
  modelsDir: string;
}

export interface SemanticMaskResult {
  classId: number;
  width: number;
  height: number;
  dataB64: string;
}

export function ortStatus(): Promise<OrtAiStatus> {
  return invoke<OrtAiStatus>("ort_status");
}

export function ortDownloadSkywater(): Promise<OrtAiStatus> {
  return invoke<OrtAiStatus>("ort_download_skywater");
}

export function ortDownloadTreenet(): Promise<OrtAiStatus> {
  return invoke<OrtAiStatus>("ort_download_treenet");
}

export function ortComputeSemanticMask(fileId: number, classId: 1 | 2 | 3): Promise<SemanticMaskResult> {
  return invoke<SemanticMaskResult>("ort_compute_semantic_mask", { fileId, classId });
}

export interface LayoutProjectSummary {
  id: number;
  name: string;
  presetId: string;
  pageCount: number;
  updatedAt: number;
}

export interface LayoutProjectRecord extends LayoutProjectSummary {
  jsonData: string;
}

export function listLayoutProjects(): Promise<LayoutProjectSummary[]> {
  return invoke<LayoutProjectSummary[]>("list_layout_projects");
}

export function saveLayoutProjectDb(opts: {
  id?: number | null;
  name: string;
  presetId: string;
  jsonData: string;
}): Promise<LayoutProjectSummary> {
  return invoke<LayoutProjectSummary>("save_layout_project_db", {
    id: opts.id ?? null,
    name: opts.name,
    presetId: opts.presetId,
    jsonData: opts.jsonData,
  });
}

export function loadLayoutProjectDb(id: number): Promise<LayoutProjectRecord> {
  return invoke<LayoutProjectRecord>("load_layout_project_db", { id });
}

export function deleteLayoutProjectDb(id: number): Promise<void> {
  return invoke<void>("delete_layout_project_db", { id });
}

export interface SmartCollectionInfo {
  id: number;
  name: string;
  query: string;
  sortKey: string;
}

export function listSmartCollections(): Promise<SmartCollectionInfo[]> {
  return invoke<SmartCollectionInfo[]>("list_smart_collections");
}

export function createSmartCollection(name: string, query: string, sortKey?: string): Promise<SmartCollectionInfo> {
  return invoke<SmartCollectionInfo>("create_smart_collection", { name, query, sortKey });
}

export function deleteSmartCollection(id: number): Promise<void> {
  return invoke<void>("delete_smart_collection", { id });
}

export interface CullingScore {
  fileId: number;
  sharpness: number;
  dhashHex: string;
}

export interface DuplicateGroup {
  fileIds: number[];
  maxDistance: number;
}

export interface BurstGroup {
  fileIds: number[];
  spanSeconds: number;
  sharpestId: number;
}

export interface CullingAnalysisResult {
  scores: CullingScore[];
  duplicates: DuplicateGroup[];
  bursts: BurstGroup[];
  analyzedNow: number;
}

export function cullingAnalyzeFiles(
  fileIds: number[],
  burstSecs = 2,
  maxHamming = 6,
): Promise<CullingAnalysisResult> {
  return invoke<CullingAnalysisResult>("culling_analyze_files", {
    fileIds,
    burstSecs,
    maxHamming,
  });
}