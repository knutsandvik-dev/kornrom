// Lightweight, zero-dependency i18n module for LUMORA (Norwegian Bokmål + English).
// Active locale is read synchronously from localStorage so UI strings evaluated at
// module load (like slider group headers) immediately match the user's choice.
export type Locale = "nb" | "en";

export const LANG_STORAGE_KEY = "kornrom.lang.v1";

const NB = {
  // App / topbar / modes
  "splash.opening": "Åpner biblioteket…",
  "mode.library": "Bibliotek",
  "mode.develop": "Rediger",
  "mode.negative": "Negativlab",
  "nav.left.library": "Bibliotek",
  "nav.left.looks": "Utseende",
  "panel.library": "Bibliotek",
  "action.addFolder": "+ Legg til bildemappe…",
  "action.addFolderPrimary": "Legg til bildemappe…",
  "action.cancel": "Avbryt",
  "action.save": "Lagre",
  "action.reset": "Nullstill",
  "action.useDefault": "Bruk standard",
  "action.chooseFolder": "Velg mappe…",
  "welcome.title": "Velkommen til LUMORA",
  "welcome.body": "Legg til en eller flere mapper med bilder for å komme i gang.",
  "welcome.note": "Originalfilene dine blir aldri endret.",
  "toolbar.includeSubfolders": "Ta med undermapper",
  "toolbar.sort": "Sorter",
  "toolbar.sort.date": "Opptaksdato (nyeste først)",
  "toolbar.sort.name": "Filnavn",
  "editor.back": "← Bibliotek",
  "editor.beforeAfter": "Før/etter (\\)",
  "editor.grainTest": "Korntest",
  "editor.export": "Eksporter…",
  "editor.fit": "Tilpass",
  "editor.zoom100": "100 %",

  // Workflow layout & editor modes
  "wf.simple": "Enkel",
  "wf.advanced": "Avansert",
  "wf.basic": "Lys og farge",
  "wf.film": "Filmlook",
  "wf.local": "Lokale justeringer",
  "wf.detail": "Detaljer",
  "wf.raw": "Objektiv og RAW",
  "wf.geometry": "Utsnitt og geometri",
  "wf.other": "Flere verktøy",

  // Develop slider group titles
  "dev.group.presets": "Presets",
  "dev.group.crop": "Beskjær og rett opp",
  "dev.group.wb": "Hvitbalanse",
  "dev.group.tone": "Tone",
  "dev.group.curve": "Kurve",
  "dev.group.color": "Farge",
  "dev.group.hsl": "HSL-farger",
  "dev.group.local": "Lokale justeringer",
  "dev.group.raw": "RAW-fremkalling",
  "dev.group.lens": "Objektivkorrigering",
  "dev.group.detail": "Detalj",
  "dev.group.split": "Splitt-toning",
  "dev.group.film": "Filmsimulering",
  "dev.group.lut": "Fargeprofil (LUT)",
  "dev.group.halation": "Halation",
  "dev.group.vignette": "Vignett",
  "dev.group.grain": "Korn",

  // HSL mixer
  "hsl.hue": "Fargetone",
  "hsl.sat": "Metning",
  "hsl.lum": "Lysstyrke",
  "hsl.all": "Alle",
  "hsl.color.Red": "Rød",
  "hsl.color.Orange": "Oransje",
  "hsl.color.Yellow": "Gul",
  "hsl.color.Green": "Grønn",
  "hsl.color.Aqua": "Cyan",
  "hsl.color.Blue": "Blå",
  "hsl.color.Purple": "Lilla",
  "hsl.color.Magenta": "Magenta",

  // Settings dialog
  "settings.button": "⚙ Innstillinger",
  "settings.title": "Innstillinger",
  "settings.tab.paths": "Mapper og import",
  "settings.tab.backup": "Sikkerhetskopi og data",
  "settings.tab.editor": "Redigering",
  "settings.tab.lightroom": "Lightroom",
  "settings.loading": "Laster innstillinger…",
  "settings.saving": "Lagrer…",
  "settings.saved": "Innstillinger lagret.",
  "settings.savedRestart": "Innstillinger lagret. Start LUMORA på nytt for fullt språkbytte.",
  "settings.importDest.label": "Standard import-målmappe",
  "settings.importDest.hint": "Forhåndsutfylles når du åpner «Importer bilder…». Du kan fortsatt velge en annen mappe ved import.",
  "settings.importDest.empty": "Ingen standardmappe valgt",
  "settings.subfolder.label": "Undermappe ved import",
  "settings.subfolder.none": "Ingen (behold kildestruktur)",
  "settings.subfolder.custom": "Egendefinert mal…",
  "settings.subfolder.hint": "Plassholdere for egendefinert mal: {YYYY}, {YY}, {MM}, {DD}.",
  "settings.subfolder.example": "Eksempel: {path} · Bruker EXIF-opptaksdato (fallback til fildato).",
  "settings.exportDest.label": "Standard eksportmappe",
  "settings.exportDest.hint": "Brukes som forslag i «Eksporter…» når ingen eksportmappe er satt i denne økten.",
  "settings.exportDest.empty": "Ingen standardmappe valgt",
  "settings.reloc.label": "Finn flyttede bilder (oppdater katalogen)",
  "settings.reloc.hint": "Skanner en valgt mappe etter savnede bilder fra katalogen (matcher på filnavn + eksakt filstørrelse) og oppdaterer stiene uten å miste tagger, samlinger, filmruller eller redigeringer.",
  "settings.reloc.pick": "Velg mappe å søke i…",
  "settings.reloc.apply": "Oppdater katalog",
  "settings.backupDir.label": "Mappe for sikkerhetskopier",
  "settings.backupDir.hint": "Lagres utenfor katalogen i config.json slik at oppstartsgjenoppretting finner den før databasen åpnes. Eksisterende kopier blir liggende trygt i den gamle mappen.",
  "settings.backupDir.empty": "Standardmappe (Dokumenter/Kornrom-backup/automatisk)",
  "settings.backupKeep.label": "Automatiske sikkerhetskopier å beholde",
  "settings.backupKeep.note": "stykker (standard: 14, gjelder ved neste automatiske backup)",
  "settings.tools.label": "Mapper og katalogkontroll",
  "settings.tools.openBackup": "Åpne backup-mappe",
  "settings.tools.openData": "Åpne datamappe",
  "settings.tools.checkDb": "Kjør katalogsjekk",
  "settings.lang.label": "Språk / Language",
  "settings.lang.hint": "Gjelder neste gang LUMORA startes på nytt.",
  "settings.editorMode.label": "Standard redigeringsmodus",
  "settings.editorMode.hint": "Enkel viser Lys og farge, Filmlook og Utsnitt. Avansert viser også Detaljer, Lokale justeringer og Objektiv/RAW.",
  "settings.bg.label": "Standard bakgrunn i Rediger",
  "settings.bg.hint": "Bakgrunnsfarge rundt fotografiet (proofing-flate).",
  "settings.bg.dark": "Mørk",
  "settings.bg.gray": "Grå",
  "settings.bg.light": "Lys",
  "settings.expDef.label": "Standard eksportformat og kvalitet",
  "settings.expDef.note": "kvalitet (1–100, gjelder når ingen eksportvalg er lagret ennå)",
  "settings.negMode.label": "Standard negativtype i Negativlab",
  "settings.negMode.hint": "Brukes for nye filer uten sidecar og uten arvet prosess fra filmrull (B&W / E-6 fra rull prioriteres alltid).",
  "settings.negMode.color": "Farge",
  "settings.negMode.bw": "S/H",
  "settings.negMode.slide": "Dias",
  "settings.lrPreset.label": "Lightroom-presets (.xmp / .lrtemplate)",
  "settings.lrPreset.hint": "Importerer tone, kurve, 8-fargers HSL, splitt-toning, vignett, korn, skarphet og støyreduksjon som egne LUMORA-presets.",
  "settings.lrPreset.btn": "Importer LR-presets…",
  "settings.lrXmp.label": "Lightroom XMP-sidecars (.xmp ved siden av bildene)",
  "settings.lrXmp.hint": "I Lightroom: merk bildene og trykk Ctrl+S (Lagre metadata til fil). LUMORA leser .xmp skrivebeskyttet og rører aldri originalfilene.",
  "settings.lrXmp.scan": "Skann biblioteket for .xmp",
  "settings.lrXmp.import": "Importer fra .xmp",
  "settings.lrXmp.cbMeta": "Tagger, stjerner, fargeetiketter, tittel, beskrivelse, fotograf og copyright",
  "settings.lrXmp.cbEdits": "Redigeringer (tone, kurve, HSL, splitt-toning, vignett, korn, beskjæring)",
  "settings.lrXmp.cbSkip": "Ikke overskriv bilder som allerede har redigeringer i LUMORA",
  "settings.lrcat.label": "Lightroom-katalog (.lrcat) — flagg og samlinger",
  "settings.lrcat.hint": "Lager alltid en midlertidig kopi og åpner den skrivebeskyttet — originalkatalogen din låses eller endres aldri.",
  "settings.lrcat.pick": "Velg .lrcat…",
  "settings.lrcat.import": "Importer fra .lrcat",
  "settings.lrcat.cbFlags": "Flagg (Valgt/Forkastet), stjerner og fargeetiketter (beholder eksisterende merker)",
  "settings.lrcat.cbCols": "Samlinger (Collections)",
  "settings.lrcat.cbKw": "Nøkkelord/tagger fra katalogen",

  // Develop slider labels
  "slider.temperature": "Temperatur",
  "slider.tint": "Tint",
  "slider.exposure": "Eksponering",
  "slider.contrast": "Kontrast",
  "slider.highlights": "Høylys",
  "slider.shadows": "Skygger",
  "slider.whites": "Hvitt punkt",
  "slider.blacks": "Svart punkt",
  "slider.vibrance": "Vibrance",
  "slider.saturation": "Metning",
  "slider.rawHighlight": "Høylys (0 av, 1 bland, 3 rekonstruer)",
  "slider.rawWhiteBalance": "RAW-hvitbalanse (0 kamera, 1 auto)",
  "slider.lensDistortion": "Fortegning",
  "slider.lensVignette": "Korriger vignettering",
  "slider.lensCA": "Rød/blå fargeforskyvning",
  "slider.sharpAmount": "Skarphet",
  "slider.sharpRadius": "Radius",
  "slider.sharpMasking": "Maske (bare kanter)",
  "slider.noiseLuma": "Støy – lysstyrke",
  "slider.noiseColor": "Støy – farge",
  "slider.splitShadowHue": "Skygger – nyanse",
  "slider.splitShadowSat": "Skygger – styrke",
  "slider.splitHighlightHue": "Høylys – nyanse",
  "slider.splitHighlightSat": "Høylys – styrke",
  "slider.strength": "Styrke",
  "slider.filmExposure": "Filmeksponering",
  "slider.amount": "Mengde",
  "slider.threshold": "Terskel",
  "slider.midpoint": "Midtpunkt",
  "slider.grainSize": "Størrelse",
  "slider.grainRoughness": "Ruhet",
  "slider.grainColor": "Farge",

  // Import & Export core labels
  "import.open": "Importer bilder…",
  "import.title": "Importer bilder",
  "import.pickSource": "Velg kilde (mappe eller minnekort)…",
  "import.pickDest": "Velg målmappe…",
  "import.rollOptional": "Filmrull (valgfritt)",
  "neg.copyLook": "Kopier look",
  "neg.pasteLook": "Lim inn look",
  "neg.applyRoll": "Bruk look på rullen",
} as const;

export type I18nKey = keyof typeof NB;

const EN: Record<I18nKey, string> = {
  // App / topbar / modes
  "splash.opening": "Opening library…",
  "mode.library": "Library",
  "mode.develop": "Develop",
  "mode.negative": "Negative Lab",
  "nav.left.library": "Library",
  "nav.left.looks": "Looks",
  "panel.library": "Library",
  "action.addFolder": "+ Add photo folder…",
  "action.addFolderPrimary": "Add photo folder…",
  "action.cancel": "Cancel",
  "action.save": "Save",
  "action.reset": "Reset",
  "action.useDefault": "Use default",
  "action.chooseFolder": "Choose folder…",
  "welcome.title": "Welcome to LUMORA",
  "welcome.body": "Add one or more folders of photos to get started.",
  "welcome.note": "Your original files are never modified.",
  "toolbar.includeSubfolders": "Include subfolders",
  "toolbar.sort": "Sort",
  "toolbar.sort.date": "Capture date (newest first)",
  "toolbar.sort.name": "File name",
  "editor.back": "← Library",
  "editor.beforeAfter": "Before/after (\\)",
  "editor.grainTest": "Grain test",
  "editor.export": "Export…",
  "editor.fit": "Fit",
  "editor.zoom100": "100 %",

  // Workflow layout & editor modes
  "wf.simple": "Simple",
  "wf.advanced": "Advanced",
  "wf.basic": "Light & Color",
  "wf.film": "Film Look",
  "wf.local": "Local Adjustments",
  "wf.detail": "Detail",
  "wf.raw": "Lens & RAW",
  "wf.geometry": "Crop & Geometry",
  "wf.other": "More Tools",

  // Develop slider group titles
  "dev.group.presets": "Presets",
  "dev.group.crop": "Crop & Straighten",
  "dev.group.wb": "White Balance",
  "dev.group.tone": "Tone",
  "dev.group.curve": "Curve",
  "dev.group.color": "Color",
  "dev.group.hsl": "HSL Color",
  "dev.group.local": "Local Adjustments",
  "dev.group.raw": "RAW Development",
  "dev.group.lens": "Lens Correction",
  "dev.group.detail": "Detail",
  "dev.group.split": "Split Toning",
  "dev.group.film": "Film Simulation",
  "dev.group.lut": "Color Profile (LUT)",
  "dev.group.halation": "Halation",
  "dev.group.vignette": "Vignette",
  "dev.group.grain": "Grain",

  // HSL mixer
  "hsl.hue": "Hue",
  "hsl.sat": "Saturation",
  "hsl.lum": "Luminance",
  "hsl.all": "All",
  "hsl.color.Red": "Red",
  "hsl.color.Orange": "Orange",
  "hsl.color.Yellow": "Yellow",
  "hsl.color.Green": "Green",
  "hsl.color.Aqua": "Aqua",
  "hsl.color.Blue": "Blue",
  "hsl.color.Purple": "Purple",
  "hsl.color.Magenta": "Magenta",

  // Settings dialog
  "settings.button": "⚙ Settings",
  "settings.title": "Settings",
  "settings.tab.paths": "Folders & Import",
  "settings.tab.backup": "Backup & Data",
  "settings.tab.editor": "Editing",
  "settings.tab.lightroom": "Lightroom",
  "settings.loading": "Loading settings…",
  "settings.saving": "Saving…",
  "settings.saved": "Settings saved.",
  "settings.savedRestart": "Settings saved. Restart LUMORA to apply the new language everywhere.",
  "settings.importDest.label": "Default import destination",
  "settings.importDest.hint": "Pre-filled when opening “Import photos…”. You can still pick a different folder during import.",
  "settings.importDest.empty": "No default folder selected",
  "settings.subfolder.label": "Import subfolder format",
  "settings.subfolder.none": "None (keep source structure)",
  "settings.subfolder.custom": "Custom template…",
  "settings.subfolder.hint": "Placeholders for custom template: {YYYY}, {YY}, {MM}, {DD}.",
  "settings.subfolder.example": "Example: {path} · Uses EXIF capture date (falls back to file date).",
  "settings.exportDest.label": "Default export folder",
  "settings.exportDest.hint": "Used as the default in “Export…” when no export folder is set for this session.",
  "settings.exportDest.empty": "No default folder selected",
  "settings.reloc.label": "Find moved photos (update catalog)",
  "settings.reloc.hint": "Scans a chosen folder for missing catalog photos (matches file name + exact byte size) and updates paths without losing tags, collections, film rolls, or edits.",
  "settings.reloc.pick": "Choose folder to scan…",
  "settings.reloc.apply": "Update catalog",
  "settings.backupDir.label": "Backup folder",
  "settings.backupDir.hint": "Stored outside the catalog in config.json so startup recovery finds it before opening the database. Existing copies remain safely in the old folder.",
  "settings.backupDir.empty": "Default folder (Documents/Kornrom-backup/automatisk)",
  "settings.backupKeep.label": "Automatic backups to keep",
  "settings.backupKeep.note": "copies (default: 14, applies on the next automatic backup)",
  "settings.tools.label": "Folders & catalog check",
  "settings.tools.openBackup": "Open backup folder",
  "settings.tools.openData": "Open data folder",
  "settings.tools.checkDb": "Run catalog check",
  "settings.lang.label": "Language / Språk",
  "settings.lang.hint": "Applies the next time LUMORA is restarted.",
  "settings.editorMode.label": "Default editing mode",
  "settings.editorMode.hint": "Simple shows Light & Color, Film Look, and Crop. Advanced also shows Detail, Local Adjustments, and Lens/RAW.",
  "settings.bg.label": "Default editor background",
  "settings.bg.hint": "Background tone surrounding the photo (proofing surface).",
  "settings.bg.dark": "Dark",
  "settings.bg.gray": "Gray",
  "settings.bg.light": "Light",
  "settings.expDef.label": "Default export format & quality",
  "settings.expDef.note": "quality (1–100, applies when no export options are saved yet)",
  "settings.negMode.label": "Default negative mode in Negative Lab",
  "settings.negMode.hint": "Used for fresh files without a sidecar or inherited film roll process (roll B&W / E-6 always wins).",
  "settings.negMode.color": "Color",
  "settings.negMode.bw": "B&W",
  "settings.negMode.slide": "Slide",
  "settings.lrPreset.label": "Lightroom presets (.xmp / .lrtemplate)",
  "settings.lrPreset.hint": "Imports tone, curve, 8-color HSL, split toning, vignette, grain, sharpening, and noise reduction as LUMORA presets.",
  "settings.lrPreset.btn": "Import LR presets…",
  "settings.lrXmp.label": "Lightroom XMP sidecars (.xmp beside photos)",
  "settings.lrXmp.hint": "In Lightroom: select photos and press Ctrl+S (Save Metadata to File). LUMORA reads .xmp read-only and never touches originals.",
  "settings.lrXmp.scan": "Scan library for .xmp",
  "settings.lrXmp.import": "Import from .xmp",
  "settings.lrXmp.cbMeta": "Tags, ratings, color labels, title, description, photographer, and copyright",
  "settings.lrXmp.cbEdits": "Edits (tone, curve, HSL, split toning, vignette, grain, crop)",
  "settings.lrXmp.cbSkip": "Do not overwrite photos that already have LUMORA edits",
  "settings.lrcat.label": "Lightroom catalog (.lrcat) — flags & collections",
  "settings.lrcat.hint": "Always makes a temporary copy and opens it read-only — your original catalog is never locked or modified.",
  "settings.lrcat.pick": "Choose .lrcat…",
  "settings.lrcat.import": "Import from .lrcat",
  "settings.lrcat.cbFlags": "Flags (Pick/Reject), ratings, and color labels (keeps existing marks)",
  "settings.lrcat.cbCols": "Collections",
  "settings.lrcat.cbKw": "Keywords/tags from catalog",

  // Develop slider labels
  "slider.temperature": "Temperature",
  "slider.tint": "Tint",
  "slider.exposure": "Exposure",
  "slider.contrast": "Contrast",
  "slider.highlights": "Highlights",
  "slider.shadows": "Shadows",
  "slider.whites": "Whites",
  "slider.blacks": "Blacks",
  "slider.vibrance": "Vibrance",
  "slider.saturation": "Saturation",
  "slider.rawHighlight": "Highlights (0 off, 1 blend, 3 rebuild)",
  "slider.rawWhiteBalance": "RAW WB (0 camera, 1 auto)",
  "slider.lensDistortion": "Distortion",
  "slider.lensVignette": "Fix vignette",
  "slider.lensCA": "Red/blue fringe (CA)",
  "slider.sharpAmount": "Sharpening",
  "slider.sharpRadius": "Radius",
  "slider.sharpMasking": "Masking (edges only)",
  "slider.noiseLuma": "Noise — luminance",
  "slider.noiseColor": "Noise — color",
  "slider.splitShadowHue": "Shadows — hue",
  "slider.splitShadowSat": "Shadows — amount",
  "slider.splitHighlightHue": "Highlights — hue",
  "slider.splitHighlightSat": "Highlights — amount",
  "slider.strength": "Strength",
  "slider.filmExposure": "Film exposure",
  "slider.amount": "Amount",
  "slider.threshold": "Threshold",
  "slider.midpoint": "Midpoint",
  "slider.grainSize": "Size",
  "slider.grainRoughness": "Roughness",
  "slider.grainColor": "Color",

  // Import & Export core labels
  "import.open": "Import photos…",
  "import.title": "Import photos",
  "import.pickSource": "Choose source (folder or card)…",
  "import.pickDest": "Choose destination folder…",
  "import.rollOptional": "Film roll (optional)",
  "neg.copyLook": "Copy look",
  "neg.pasteLook": "Paste look",
  "neg.applyRoll": "Apply look to roll",
};

export const DICTS: Readonly<Record<Locale, Readonly<Record<I18nKey, string>>>> = { nb: NB, en: EN };

function readInitialLocale(): Locale {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(LANG_STORAGE_KEY) === "en" ? "en" : "nb";
    }
  } catch { /* fallback */ }
  return "nb";
}

let activeLocale: Locale = readInitialLocale();

export function getLocale(): Locale {
  return activeLocale;
}

export function setLocale(locale: Locale): void {
  activeLocale = locale === "en" ? "en" : "nb";
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LANG_STORAGE_KEY, activeLocale);
    }
  } catch { /* optional */ }
  if (typeof document !== "undefined") {
    document.documentElement.lang = activeLocale === "en" ? "en" : "no";
  }
}

export function intlLocale(): string {
  return activeLocale === "en" ? "en-US" : "nb-NO";
}

export function t(key: I18nKey, vars?: Record<string, string | number>, locale?: Locale): string {
  const dict = DICTS[locale ?? activeLocale];
  let out = dict[key] ?? NB[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      out = out.replaceAll(`{${k}}`, String(v));
    }
  }
  return out;
}

/** Updates static elements in index.html marked with data-i18n attributes. */
export function applyHtmlTranslations(): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = activeLocale === "en" ? "en" : "no";
  for (const el of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = el.dataset.i18n as I18nKey | undefined;
    if (key) el.textContent = t(key);
  }
  for (const el of document.querySelectorAll<HTMLElement>("[data-i18n-aria]")) {
    const key = el.dataset.i18nAria as I18nKey | undefined;
    if (key) el.setAttribute("aria-label", t(key));
  }
}
