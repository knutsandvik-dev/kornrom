# SKIMRE — Professional UI/UX Design Audit & Polish Roadmap

**Date:** 2026-12-27  
**Version audited:** `Skimre v0.3.0-beta.106` (`ac3058e`)  
**Repository status:** Clean working tree (zero production code modified during this audit)  
**Scope:** Complete read-only inspection of `index.html`, `src/main.ts`, `src/styles.css`, `src/ui/*` (27 files), `src/library/*`, `src/layout/*`, `src/import/*`, `src/develop/*`, and `src/negative/*`.

---

## A. Executive Assessment

### Design Maturity: **7.1 / 10 — Strong Foundation, Assembled Feature-by-Feature**

SKIMRE already gets the **hardest foundational decisions right**:
- Its darkroom base palette («Stille mørkerom») achieves **AAA contrast** on primary text (`#dedede` on `#161616` = **13.45:1**) and amber accent CTAs (`#161616` on `#c9a26b` = **7.64:1**).
- It uses `tabular-nums` on numeric readouts, zoom labels, status bar, and metadata (`src/ui/tokens.css:437-446`).
- It has genuine reference-grade patterns already in the codebase — notably `kr20-tabs` (`src/main.ts:2121-2137`) with full ARIA roving `tabindex` + Arrow navigation, `#export-dialog` (`index.html:148-196`) with semantic `<dialog>`/`<fieldset>`/`<output>`/`aria-live`, and `src/ui/darkDialogs.ts` dark modal replacements.
- It avoids visual gimmicks, loud gradients, and generic SaaS aesthetics.

What keeps SKIMRE from feeling like a **finished, commercially credible Capture One / Linear / Hasselblad-tier instrument** is **consistency and polish**, not lack of capability:
1. **Split design system:** `:root` tokens are split between `src/styles.css:6-22` and `src/ui/tokens.css:6-38` (with 7 silent overrides, 47 mismatched `var()` fallbacks, 5 unused `--space-*` tokens, and **600+ raw hex occurrences** across stylesheets).
2. **Real functional UX bugs:** False `✓` save confirmation on Map errors, `Esc` closing Layout without unsaved-changes confirmation, global keyboard shortcuts firing behind open modal dialogs, `physPickMode` immune to `Escape`, falsely-green `✓ Tone/farge` badge in Negative Lab, broken onboarding spotlight behind `showModal()` top layer, and missing CSS rules (`.is-active` in Faces, `.is-accent` in Layout).
3. **No unified icon system:** Only **1 inline SVG chevron** exists in the core UI (`src/styles.css:213`); everything else mixes Unicode glyphs (`⛶`, `⌄`, `✦`, `⚑`, `★`, `×`, `▾`, `↓`, `✉`) that render unevenly across Linux, Windows, and macOS.
4. **Incomplete accessibility & motion hygiene:** `prefers-reduced-motion` is missing in **7 of 9** animated `src/ui/` stylesheets; **zero dialogs restore focus** on close; `BackupPanel` uses a `<div>` overlay instead of `<dialog>`; several modal dialogs hide errors behind the dialog or lack progress/cancel controls.
5. **Fragile localization/layout coupling:** `toolbarGroups.ts` and `negativeLabLayout.ts` route/hide buttons by matching localized label text rather than stable `data-*` attributes, and several modules bypass `t()` with hardcoded Norwegian strings.

**Verdict:** SKIMRE does **not** need a rewrite or a new UI framework. Consolidating its existing CSS tokens, fixing verified P0 UX bugs, adding a tiny `currentColor` SVG icon set, and aligning modal/control patterns across modules will elevate the entire app dramatically with low architectural risk.

---

## B. Quantitative Baseline (Verified Counts)

| Area | Key Verified Measurements |
|---|---|
| **Core Shell (`index.html`, `src/styles.css`, `src/ui/*`)** | 30 files (10,277 lines) · **310 hex** in CSS (157 non-fallback, 129 unique) · **47 mismatched `var()` fallbacks** · **17 `font-size` values** (8 px–28 px, incl. `9/10.5/11.5/12.5/13.5px`) · **5 `font-weight` values** (incl. non-standard `650`) · **12+ radii** · **3× `z-index: 10000` collisions** · **1 inline SVG** in core UI · **7/9** animated stylesheets missing `prefers-reduced-motion` |
| **Develop (`src/develop/*.css` & `.ts`)** | 15 CSS files · **73 non-`var()` hex** · **48 non-`var()` `rgb()/rgba()`** · 8 `font-size` values (`9px–16px`) · 10 `border-radius` values · 6 `!important` · 40 main sliders + 24 HSL + 7 mask + 3 brush + 3 heal + 1 film strength + 1 crop angle · `dblclick` reset present |
| **Negative Lab (`src/negative/*.css` & `.ts`)** | 8 CSS files · **27 non-`var()` hex** · **48 non-`var()` `rgb()/rgba()`** · 9 `font-size` values (incl. **`9.8px`**) · 12 `border-radius` values · 16 sliders · **0 `dblclick` resets** · **0 spinners / `aria-busy`** · `9` JS `setProperty(..., "important")` calls |
| **Library, Faces, Map, Layout, Import/Export** | **152 hex / 41 radii / 10 `!important`** in `layoutModule.css` alone · 7 duplicated/overridden selectors + dead `.kr-layout-side` in `layoutModule.css` · 27 hex in `filmRolls.css` · 23 in `filterBar.css` · 20 in `organize.css` · 17 in `exportDialog.css` · 13 in `photoImportDialog.css` |
| **Duplicated CSS Selectors** | **61 selectors** duplicated across Develop + Negative + `tokens.css` (e.g. `.editor-toolbar` **5×**, `.slider-row` **3×**, `.statusbar` **3×**, `.kr-filmstrip-item` **3×**) |

---

## C. Screen-by-Screen Review

| Screen / Module | Strengths | Verified Weaknesses | Priority Direction |
|---|---|---|---|
| **Topbar & Shell** (`index.html`, `src/main.ts`, `src/ui/toolbarGroups.ts`) | Clean dark horizontal navigation, `Ctrl+K` palette, second-screen support | `.topbar .mode` mixes workspace tabs with modal launchers (`#kr-map-btn`, `#kr-faces-btn`, `#mode-layout`) with no `.active` state; `toolbarGroups.ts:74-78,130-136` groups buttons via regex on translated text; stale `fbBanner` key (`v0.3.0-beta.52`, `main.ts:2070`) | Add `data-tb-group` attributes, visually distinguish modal buttons from mode tabs, tie banner dismissal key to live app version |
| **Library Grid & Sidebar** (`src/library/grid.ts`, `tree.ts`, `organize.ts`, `filmRolls.ts`, `filterBar.ts`) | Fast virtual grid, RAW+JPEG pairing, smart collections, film rolls | `.cell-marks` overlaps `.kr-pair-label` (`RAW+JPG`); hidden paired JPEGs leak into selection (`grid.ts:118-127`); `tree.ts` has no arrow-key nav on subfolders; `Collections` (non-collapsible, `ask()`) vs `Film Rolls` (collapsible, `darkConfirm()`) inconsistent; neither accepts drag-and-drop; `FilterBar` hides active restored filters behind collapsed toggle; hardcoded strings in `scanStatus.ts`, `grid.ts`, `filterBar.ts` | Fix overlap & selection leak, unify panel chrome + DnD, add tree keyboard nav, localize hardcoded strings |
| **Filmstrip** (`src/ui/filmstrip.ts`, `filmstrip.css`, `filmstrip33b.css`) | Compact navigation across Develop, stars/flags/edited indicators | **WCAG FAIL (2.41:1)** inactive flag (`filmstrip33b.css:14,31`); uses `#d6a458` instead of `--accent`; invalid ARIA nesting (`role="option"` wrapping interactive `<button>`s); hardcoded ARIA labels & errors | Lift inactive icon contrast ≥4.5:1, unify `--accent`, fix ARIA pattern & add Arrow-key nav |
| **Develop (Editor)** (`src/develop/editor.ts`, `panel.ts`, `compare.ts`, `localTool.ts`, `spotHealUi.ts`, `filmLooksPanel.ts`) | `Simple`/`Advanced` progressive disclosure (`workflowLayout.ts`), WebGL2 `RGBA16F` pipeline, `dblclick` reset on main sliders, histogram | `.kr17-value` shows unformatted raw string (`panel.ts:661-665,700-702`); sub-tool sliders (`filmLooksPanel`, `spotHealUi`) lack numeric input & reset; `compare.ts` handle is pointer-only; no Undo/Redo buttons in toolbar; hardcoded Norwegian in `panel.ts`, `localMasks.ts:70-76`, `editor.ts` | Format numeric inputs with units, add subtle Undo/Redo icons + `role="slider"` compare handle, finish i18n |
| **Negative Lab** (`src/negative/negativeConverter.ts`, `negativeLabLayout.ts`, `negativeHealUi.ts`, `negativeNumericInputs.ts`, `negativeBatchExport.ts`) | Dedicated 6-step workflow, 5 conversion modes (`Auto · Filmprofil · Kalibrert · Egenkalib. · Fysikk v2`), non-destructive sidecars, safety checks | False `✓ Tone/farge` on untouched photos (`negativeConverter.ts:267-274`); `negativeNumericInputs.ts` breaks heal radius scale (`0,01` vs `10`) & polls every 300 ms on *any* open dialog; `physPickMode` ignores `Escape` & overlaps pickers; fragile text-matching proxy buttons (`negativeLabLayout.ts:213-236`); unstyled `.kr-neg-selfcal-status`; **0 spinners**, **0 `dblclick` resets**, no zoom/split-compare | Fix P0 state bugs, replace text-matching with `data-*` selectors, fix heal input formatting, add processing spinner & `dblclick` resets |
| **Layout / Print Studio** (`src/layout/layoutModule.ts`, `layoutModule.css`) | Rich book/zine/imposition/CMYK-PDF capabilities | `Esc` exits immediately with **no unsaved confirmation** (`layoutModule.ts:862`); missing `Ctrl+S`/`Ctrl+P`/zoom keys; `.is-accent` undefined (`layoutModule.ts:2166`); 10 `!important` rules + 7 duplicated blocks + dead `.kr-layout-side`; reopened projects show empty frames if pool changed; no PDF export progress/cancel; `baseScale` ignores viewport; duplicated `ICONS.open` | Add unsaved guard & `Ctrl+S`, define/replace `.is-accent`, clean up dead/dup CSS, add PDF export progress |
| **Map & Geotagging** (`src/library/mapView.ts`, `mapView.css`) | Offline fallback + GPX track import + cluster view | **Fake `✓` success on save error** (`mapView.ts:770-772`); swallowed errors & unvalidated lat/lon ranges (`:837-862`); errors overwrite header stats (`:911,978,1005`); `slice(0,60)` silently drops cluster photos; `?` opens generic Library help; zoom `aria-label` is `"+"/"−"`; GPX options hardcoded | Surface real errors, validate coordinates, add dedicated status area & contextual notice for >60 items |
| **Faces** (`src/library/facesView.ts`, `facesView.css`) | Local YuNet/SFace recognition & clustering | `.is-active` undefined (`:655,707`) — toggles show no active state; `scopeSel` ignores `"folder"`/`"catalog"`; batch XMP scan / model downloads lack progress/cancel; clickable `<div>` cards not keyboard-focusable; truncated captions lack `title` | Add `.is-active` styling, convert card triggers to `<button>`, wire scope properly & add progress feedback |
| **Import & Export Dialogs** (`src/import/photoImportDialog.*`, `src/develop/exportDialog.*`) | Clear `#export-dialog` semantics, profile saving | Import locks dialog with **no progress bar / cancel**; swallowed duplicate-check error resets `duplicates` (`photoImportDialog.ts:350-352`); `KiB`/`MiB` vs `MB` unit mismatch; reversed button order (`[Copy, Close]` vs `[Close, Export]`); `deleteProfile`/`saveProfile` lack confirm/overwrite warning; `webp` hides quality slider; `direction: rtl` risk on Windows paths (`exportDialog.css:31`) | Add import progress/cancel, unify `MB` & button order, add profile delete/overwrite confirm, fix `webp` & path truncation |
| **Settings, Help, Backup, Palette, Onboarding** (`src/ui/*`) | Good `tokens.css` base, `darkDialogs` helper, search in Help | `BackupPanel` uses `<div>` overlay (no focus trap / invisible to `dialog[open]` guards); `onboardingTour.css:308` spotlight sits **behind** `showModal()` top layer; `helpDialog.ts:100` hardcodes **`0.3.0-beta.77`**; missing `aria-controls`/`Arrow` nav on Settings & Help tabs; `commandPalette.ts` lacks `combobox`/`listbox` ARIA & opens over other modals; 9 native OS `ask()` calls remain | Migrate `BackupPanel` to `<dialog>`, fix spotlight/version/ARIA, replace remaining OS `ask()` with localized `darkConfirm()` |

---

## D. Visual Inconsistencies & WCAG Contrast Summary

### Verified Real Contrast Ratios
- **Passing (AA / AAA):** `--text` on `--surface-0..4` = **14.04 / 13.45 / 12.39 / 11.25 / 9.81:1 [AAA]** · `--muted` (`#969696`) on `--surface-0..3` = **6.38 / 6.12 / 5.64 / 5.12:1 [AA]** · `--on-accent` on `--accent` = **7.64:1 [AAA]** · `--accent-text` on `--surface-2` = **11.94:1 [AAA]** · `--error` on `--surface-1/2` = **6.17 / 5.69:1 [AA]** · `negativeStatus` badges = **5.35–6.51:1 [AA]**.
- **Failing / Sub-AA (< 4.5:1):**
  - **2.41:1 [FAIL]:** Filmstrip inactive flag (`src/ui/filmstrip33b.css:14,31`).
  - **3.01:1 [Sub-AA]:** `.kr-neg-step-arrow` (`src/ui/tokens.css:355`, `opacity: 0.6`).
  - **4.10:1 [AA-Large only]:** Filmstrip active/hover flag (`src/ui/filmstrip33b.css:14`).
  - **4.38–4.46:1 [AA-Large only]:** `--muted` on `--surface-4` (`#303030`) and pre-override `#8a8a8a` on `#262626`.

### Token, Typography, Icon & Motion Drift
- **Accent drift:** `--accent: #c9a26b` (`styles.css:14`) vs `#e9bb76` (`negativeLabLayout.css:10,12`, `negativeConverter.css:38`), `#e0a960` (`negativeLabLayout.css:465`), `#d6a458` (`filmstrip.css:7,13`).
- **Muted drift:** `#969696` (`tokens.css:37`) vs `#8a8a8a` (`styles.css:13`), `#9b9a97` (`negativeLabLayout.css`), `#9a9a9a` (`negativeConverter.css`), `#b3b2af` (`negativeLabLayout.css:362`).
- **Radius drift:** `--radius-lg` is `14px` (`tokens.css:23`) vs fallback `12px` (`negativeBatchExport.css:1`, `negativeHistoryPanel.css:1`, `filmRolls.css:52`, `photoImportDialog.css:12`); 12+ distinct radii overall.
- **Typography drift:** 17 sizes (`8px`–`28px`, incl. `9px`, `9.8px`, `10.5px`, `11.5px`, `12.5px`, `13.5px`) and non-standard `font-weight: 650` (5×).
- **Zero-token stylesheets:** `onboardingTour.css` (46 raw hex), `filmstrip.css` (11 raw hex), `negativeStatus.css` (8 raw hex), `fullscreen.css` (2 raw hex).
- **`z-index: 10000` tie:** `#kr19-toast`, `.backup-overlay:not([hidden])`, and `.kr-tour-spot`.
- **`prefers-reduced-motion` missing** in 7/9 animated `src/ui/` CSS files (`backupPanel`, `commandPalette`, `compactWorkspace`, `filmstrip33b`, `fullscreen`, `helpDialog`, `onboardingTour`).
- **Dialog button order mismatch:** Import puts `[Primary, Close]`; Export & Film Rolls put `[Cancel/Close, Primary]`.

---

## E. Proposed SKIMRE Design Direction — *«Nordisk Mørkeromsinstrument»*

**Philosophy:** *"Professional tools. Beautifully simple. Built for photographers."*

Inspired by Scandinavian industrial design, Hasselblad/Leica hardware precision, and quiet darkroom discipline — **never** a Lightroom clone or generic SaaS dashboard:

1. **Neutral Darkroom Elevation (single canonical `tokens.css`):**
   - `--surface-0: #111111` (photo canvas & deep well)
   - `--surface-1: #161616` (app shell & sidebars)
   - `--surface-2: #1e1e1e` (panels, cards, dialogs)
   - `--surface-3: #262626` (hover & raised controls)
   - `--surface-4: #303030` (active pressed / track — pair muted text at `#a3a3a3` so contrast stays **≥5.2:1**)
   - One warm brass/amber accent (`--accent: #c9a26b`, `--accent-hover: #d8b47f`, `--accent-text: #f0d7ae`), restrained semantic tokens (`--success: #6fbf8a`, `--warning: #d9a75a`, `--error: #e07a6a`, `--info: #78a9d6`).
2. **Instrument Typography Scale (no fractional pixels):**
   - `--text-2xs: 10px` (badges/shortcuts only — never body labels)
   - `--text-xs: 11px` (section metadata, hints, compact labels)
   - `--text-sm: 12px` (controls, slider labels, menus, table cells)
   - `--text-base: 13px` (default UI body, dialog copy)
   - `--text-md: 15px` (panel/dialog titles)
   - `--text-lg: 18px` (empty-state & welcome titles)
   - Weights limited to `400`, `500`, `600`, `700` (replace `650` → `600`). Always `tabular-nums` for numeric values, dimensions, ratings, and timestamps.
3. **Strict Spacing & Geometry Scale:**
   - `--space-1..5` (`4 / 8 / 12 / 16 / 24px`) actually applied across panels, toolbars, and dialogs.
   - Radii limited to `--radius-sm: 6px` (inputs, buttons, badges), `--radius-md: 10px` (cards, grouped panels), `--radius-lg: 14px` (dialogs), `--radius-pill: 999px` (toggles, status chips).
   - Control heights: `--control-h: 28px` (compact toolbars/sliders), `--control-h-md: 32px` (standard buttons/inputs).
4. **Crisp Minimal Icon Set (`src/ui/icons.ts`):**
   - One tiny zero-dependency helper returning `14px`/`16px` `currentColor` inline SVGs (`stroke-width: 1.5`, `stroke-linecap: round`, `stroke-linejoin: round`) replacing mismatched Unicode glyphs (`⛶`, `⌄`, `✦`, `⚑`, `★`, `×`, `▾`, `↓`, `✉`).
5. **Motion & Focus Discipline:**
   - Unified `--ease: 140ms ease` with global `@media (prefers-reduced-motion: reduce)` safety reset.
   - Unified 2px solid `--accent` `:focus-visible` outline across `button, select, input, textarea, a, summary, [tabindex]`.
   - Single `z-index` scale (`--z-base`, `--z-sticky`, `--z-menu`, `--z-toast`, `--z-modal-fallback`).
6. **Progressive Disclosure First:**
   - Every workspace shows the **photograph + essential controls** by default; specialized/experimental tools stay neatly grouped under calm, collapsible disclosures.

---

## F. Prioritized Improvement Backlog

### P0 — Critical Usability, Data-Safety & Trust Bugs

| # | Problem | User Impact | Proposed Solution | Relevant Files | Complexity | Acceptance Criteria |
|---|---|---|---|---|---|---|
| **P0-1** | Map reports fake `✓` success when GPS save fails; swallows errors & accepts invalid lat/lon | Silent data loss & false trust | Check result before calling `applySavedFeedback()`, validate `lat ∈ [-90,90]` & `lon ∈ [-180,180]`, surface error in dedicated status bar | `src/library/mapView.ts:770-772, 837-862, 911, 978, 1005` | Small | Forced failure shows error state (never `✓`); invalid coordinates show validation error |
| **P0-2** | Global shortcuts (`c`, `Shift+F`, `Ctrl+Shift+R`, `Ctrl+E`, `Ctrl+F`, `Ctrl+K`) fire behind open modal dialogs | Unexpected overlapping modals, broken typing/focus | Add one shared `isModalOpen()` helper (`dialog[open], .backup-overlay:not([hidden])`) guarding all global shortcuts | `src/main.ts:1383, 1975, 2018, 2375`, `src/ui/commandPalette.ts:121-127` | Small | Pressing any global shortcut inside Settings/Map/Faces/Layout/Import/Export does not open another modal |
| **P0-3** | `Esc` closes Layout Studio immediately with no unsaved-changes confirmation | Accidental loss of up to 40 undo steps of book/zine work | Track `dirty` flag in `layoutModule.ts`; prompt `darkConfirm()` on `Esc`/close when dirty | `src/layout/layoutModule.ts:862` | Small | Closing a modified Layout project asks before discarding; unmodified closes instantly |
| **P0-4** | Negative Lab `updateReadiness()` marks `✓ Tone/farge` on untouched photos; `physPickMode` ignores `Escape` & overlaps pickers | Misleading workflow status & stuck crosshair cursor | Fix defaults comparison (`balanceStrength !== 0` / explicit touch flag); centralize `cancelAllPickers()` wired to `Escape` & all picker toggles | `src/negative/negativeConverter.ts:267-274, 317, 324, 1013-1034, 1415-1428, 3295-3320` | Small | Fresh photo shows Tone incomplete; `Esc` exits `physPickMode` and resets cursor |
| **P0-5** | Negative Lab heal radius input displays raw `0,01` instead of `10` & polls every 300 ms during *any* open dialog | Broken retouch UX & unnecessary background polling | Format/parse using `<output>` display scale (or `data-scale` attribute) & scope watcher to `#kr-negative-dialog[open]` | `src/negative/negativeNumericInputs.ts:10-13, 37, 74, 84-89`, `src/negative/negativeHealUi.ts:81-91` | Small | Heal radius reads `4–35` & accepts typed integers; interval stops when Negative Lab is closed |
| **P0-6** | Missing CSS rules (`.is-active` in Faces, `.is-accent` in Layout) & `RAW+JPG` badge overlaps star ratings | Broken toggle feedback & unreadable badges on paired RAW+JPGs | Define `.is-active` in `facesView.css`, change `.is-accent` → `.is-primary`, move `.kr-pair-label` to top-left/bottom-right | `src/library/facesView.ts:655,707`, `src/layout/layoutModule.ts:2166`, `src/library/grid.css:9-12`, `src/library/marks.css:2-6` | Small | Toggles highlight clearly; rated RAW+JPG shows both stars and badge with zero overlap |
| **P0-7** | Stale hardcoded versions (`helpDialog.ts:100` `beta.77`, `main.ts:2070` `beta.52`) & swallowed import duplicate-check failure | Wrong version shown in Help/feedback; duplicate-import risk | Fetch live version from Tauri `getVersion()`; show warning/disable copy when duplicate scan fails | `src/ui/helpDialog.ts:100`, `src/main.ts:2070`, `src/import/photoImportDialog.ts:350-352` | Small | Help displays exact `package.json` version; failed duplicate scan warns user |
| **P0-8** | Broken onboarding spotlight behind `showModal()` top layer | Highlighted topbar button hidden behind blurred backdrop | Either remove `.kr-tour-spot` or switch tour highlight to non-modal/SVG-cutout overlay | `src/ui/onboardingTour.css:308-317`, `src/ui/onboardingTour.ts:345` | Medium | Active step clearly spotlights the intended control without being covered by backdrop |

### P1 — High-Impact Professional Polish

| # | Problem | User Impact | Proposed Solution | Relevant Files | Complexity | Acceptance Criteria |
|---|---|---|---|---|---|---|
| **P1-1** | Split `:root` tokens, 47 mismatched fallbacks, 600+ raw hex colors, fractional fonts, `650` weight | Inconsistent surfaces, harder maintenance, subtle visual seams | Merge `styles.css` `:root` + `tokens.css` into one canonical sheet; add `--text-*`, `--font-mono`, `--success`/`--warning`/`--info`, `--z-*`, `--shadow-*`; remove stale fallbacks | `src/styles.css`, `src/ui/tokens.css`, `src/ui/settingsDialog.css`, `src/ui/onboardingTour.css`, `src/ui/filmstrip.css`, `src/ui/negativeStatus.css` | Medium | Single source of truth for palette/type/radii/z-index; `onboardingTour`/`filmstrip`/`negativeStatus` use tokens |
| **P1-2** | No SVG icon system (mixed Unicode `⛶`, `⌄`, `✦`, `⚑`, `★`, `×`) | Cross-platform rendering mismatch (Linux/Windows/macOS) | Add tiny zero-dependency `src/ui/icons.ts` with 14–16 px `currentColor` stroke SVGs (`stroke-width: 1.5`) | `src/ui/icons.ts` + topbar/filmstrip/dialogs/toolbar | Medium | Consistent crisp icons across all core controls |
| **P1-3** | Filmstrip inactive flag fails WCAG (`2.41:1`); `.kr-neg-step-arrow` (`3.01:1`); global `prefers-reduced-motion` missing in 7/9 UI CSS files | Poor legibility & vestibular discomfort | Lift icon contrast ≥4.5:1; add `@media (prefers-reduced-motion: reduce)` globally in `tokens.css` & module CSS | `src/ui/filmstrip33b.css`, `src/ui/tokens.css`, `src/ui/*.css` | Small | All interactive icons ≥4.5:1; reduced-motion disables decorative transitions |
| **P1-4** | `BackupPanel` is a `<div>` overlay; 9 native OS `ask()` calls remain; zero dialogs restore focus on close | Broken focus trapping, OS-theme jarring prompts, lost keyboard place | Migrate `BackupPanel` to native `<dialog>`, replace 9 `ask()` with localized `darkConfirm()`, add tiny `openModal(dlg, trigger)` focus-restore helper | `src/ui/backupPanel.ts`, `src/ui/darkDialogs.ts`, `src/main.ts`, `src/library/organize.ts` | Medium | All modals use unified dark `<dialog>` chrome and restore focus to trigger on close |
| **P1-5** | Fragile text-matching routing in `toolbarGroups.ts` & `negativeLabLayout.ts` | Translations (esp. Sámi `se`) break layout/visibility | Add explicit `data-tb-group` and `data-neg-action` attributes; eliminate proxy-button `aria-pressed`/tooltip desync | `src/ui/toolbarGroups.ts`, `src/negative/negativeLabLayout.ts`, `src/negative/negativeConverter.ts` | Medium | Switching language `nb ↔ en ↔ se` keeps all buttons/proxies properly placed & synced |
| **P1-6** | Develop numeric inputs lose formatting (`panel.ts:661-665`), Negative Lab has 0 `dblclick` resets & 0 spinners | Sliders feel less precise than Lightroom/Capture One | Format `.kr17-value` with `def.format(val)`, add `dblclick` reset + subtle spinner (`aria-busy`) to Negative Lab, add `Ctrl+S`/zoom in Layout | `src/develop/panel.ts`, `src/negative/negativeConverter.ts`, `src/negative/negativeNumericInputs.ts`, `src/layout/layoutModule.ts` | Medium | Sliders display units/signs cleanly, double-click resets value, async Negative Lab ops show spinner |
| **P1-7** | Progress & cancellation missing in Import, Layout PDF, Contact Sheet PDF, Culling, Slideshow video | App appears frozen on large folders or exports | Add indeterminate/determinate progress + `Cancel`/`AbortController` wiring; keep errors visible inside modals | `src/import/photoImportDialog.ts`, `src/layout/layoutModule.ts`, `src/library/filmRolls.ts`, `src/library/cullingDialog.ts`, `src/library/slideshow.ts` | Medium–Large | Long operations show progress, can be cancelled cleanly, and show inline error messages |

### P2 — Workflow & Accessibility Refinements

| # | Problem | User Impact | Proposed Solution | Relevant Files | Complexity | Acceptance Criteria |
|---|---|---|---|---|---|---|
| **P2-1** | Hardcoded Norwegian strings bypass `t()`; `QUERY_HELP` evaluated eagerly; missing `se` keys; `"Smart albums"` vs `"Smart collections"` | Mixed languages in EN/SE mode & inconsistent terminology | Localize `darkDialogs`, `negativeStatus`, `scanStatus`, `grid`, `filterBar`, `panel`, `localMasks`, `editor`, `negativeBatchExport`, `layoutModule`; make `QUERY_HELP` a getter; align Smart Collections term | `src/i18n.ts` + listed modules | Medium | `i18n.test.ts` green; zero hardcoded NO labels when switched to EN |
| **P2-2** | ARIA gaps: `commandPalette` (`combobox`/`listbox`), `settingsDialog`/`helpDialog` tabs, `compare.ts` handle (`role="slider"`), `tree.ts` keyboard nav, icon-only `aria-label`s, missing `<label htmlFor>` | Screen-reader & keyboard-only users blocked | Match `kr20-tabs` pattern on Settings & Help; add `role="slider"` + Arrow keys to Compare split; add Arrow nav to `tree.ts`; fix `facesView` card `<button>`s | `src/ui/commandPalette.ts`, `settingsDialog.ts`, `helpDialog.ts`, `src/develop/compare.ts`, `src/library/tree.ts`, `facesView.ts` | Medium | Full keyboard tabbing & arrow navigation across core dialogs, Compare, and Folder Tree |
| **P2-3** | Library ergonomics: `VirtualGrid` selection leak, `FilmRoll` stale error on reopen, `SeriesPicker` odd-index math, `FilterBar` hides active restored filters, silent truncation in Map (`60`) / Culling (`120`) | Confusing selection counts, missed items, stale errors | Filter `present` against `this.files`, reset `err.hidden` in `openDialog()`, fix `SeriesPicker` index math, expand `FilterBar` if restored filters active, show `"Showing 60 of N"` banner | `src/library/grid.ts`, `filmRolls.ts`, `seriesPicker.ts`, `filterBar.ts`, `mapView.ts`, `cullingDialog.ts` | Small | Zero leaked IDs, no stale errors, clear truncation counts |
| **P2-4** | `Collections` vs `Film Rolls` parity & drag-and-drop | Extra clicks to organize photos into collections/rolls | Make `Collections` collapsible, allow dropping selected photos onto Collections/Film Rolls, harmonize context menus & sidebar flex height | `src/library/organize.ts`, `organize.css`, `src/library/filmRolls.ts`, `filmRolls.css` | Medium | Users can drag photos directly onto collections & rolls; both panels collapse cleanly |
| **P2-5** | `shortcutHelp.ts` (`F1`) omits Layout, Map, Faces, Compare, Review, Series, Slideshow; Map/Faces `?` opens Library help; redundant `grid.ts` `"Snarveier ?"` | Poor shortcut discoverability | Add missing module sections to `shortcutHelp.ts`, route `?` to contextual Help sections, remove redundant `grid.ts` modal | `src/ui/shortcutHelp.ts`, `src/library/grid.ts`, `facesView.ts`, `mapView.ts` | Small | `F1` documents every module; `?` opens the matching module help tab |
| **P2-6** | Develop toolbar missing Undo/Redo icons; Export dialog unit (`MB`/`MiB`), `webp` quality slider, confirm on profile delete/overwrite | Friction for Lightroom/Capture One switchers | Add compact Undo/Redo buttons in Develop toolbar, unify `MiB`/`MB` formatting, show quality slider for `webp`, confirm delete/overwrite | `src/develop/editor.ts`, `src/develop/exportDialog.ts` | Small | Undo/Redo clickable in Develop; Export consistent across formats |

### P3 — Advanced Refinements & Architectural CSS Hygiene

| # | Problem | Proposed Solution | Relevant Files | Complexity |
|---|---|---|---|---|
| **P3-1** | 61 duplicated CSS selectors & 10 `!important` rules in `layoutModule.css` + dead `.kr-layout-side` + misplaced `.kr-history*` in `exportDialog.css` | Consolidate duplicate blocks, delete dead `.kr-layout-side`, move `.kr-history*` to dedicated CSS, drop `!important` overrides | `src/layout/layoutModule.css`, `src/develop/editor.css`, `src/develop/curveEditor.css`, `src/ui/tokens.css`, `src/develop/exportDialog.css` | Medium |
| **P3-2** | Fullscreen Review / Slideshow / Layout canvas render 512 px thumbnails (also drives Laplacian focus peaking!) | Load medium/full preview lazily when entering Review (100 % zoom) or Slideshow | `src/library/reviewMode.ts`, `slideshow.ts`, `layoutModule.ts` | Medium–Large |
| **P3-3** | Reopened Layout project shows empty frames when library pool changes | Resolve slot file metadata by catalog `fileIds` directly instead of filtered `this.poolMap` | `src/layout/layoutModule.ts` | Medium |
| **P3-4** | Negative Lab lacks zoom, background proofing toggle, and split before/after compare | Reuse `compare.ts` pattern + lightweight zoom/pan controls in Negative Lab canvas | `src/negative/negativeConverter.ts`, `src/develop/compare.ts` | Medium–Large |

---

## G. Design Hypotheses (Require Visual / User Verification)

These are **not proven code bugs**, but strong design hypotheses to verify visually in the live app across `nb`, `en`, and `se` on both `1280×720` laptops and HiDPI monitors:

1. **5-tab conversion bar truncation (`negativeLabLayout.css:372-384`):** At `≤1120 px` (`235–260 px` sidebar), 5 equal columns yield ~44–48 px per tab at `9.8 px` font — verify readability and truncation for `Filmprofil`, `Kalibrert`, `Egenkalib.`, `Fysikk v2`, and Sámi labels.
2. **Step 3 (`Velg filmtype`) cognitive load:** Having 5 mode tabs + recommendation banner + edge reader + 2-column film grid + presets + conditional Self-cal/Physics v2 panels open simultaneously may feel dense to first-time analog users.
3. **Top 6-step bar vs accordion duplication (`negativeLabLayout.ts:86-154`):** Check whether the top horizontal bar adds orientation value or mainly consumes vertical height on 720–768 px laptop screens.
4. **Onboarding tour modal density (`onboardingTour.ts`):** Combining module selector, logo, 3 slogans, title, description, bullets, dots, 2 checkboxes, and up to 5 buttons in one `650 px` modal may feel heavy on first run.
5. **Compare split session persistence (`compare.ts:116`):** Reopening Develop in split mode on a *different* photo may surprise users expecting a normal full view.
6. **Sub-11 px labels (`9px`, `9.8px`, `10px`, `10.5px`) & nested scrolling (`.kr-looks-grid.is-capped`):** Verify legibility on non-HiDPI screens and trackpad scroll ergonomics.

---

## H. Recommended Phased Implementation Plan

1. **Sprint 1 — P0 Quick Wins & Trust Fixes (low risk, zero architectural churn):**
   - `P0-1` Map error handling & validation
   - `P0-2` Global `isModalOpen()` shortcut guard
   - `P0-3` Layout unsaved-changes `Esc` guard
   - `P0-4` Negative Lab false `✓ Tone/farge` + `physPickMode` `Escape` cleanup
   - `P0-5` Negative Lab heal radius scale + scoped watcher
   - `P0-6` Faces `.is-active`, Layout `.is-accent`, `RAW+JPG` overlap
   - `P0-7` Live app version in `helpDialog.ts` & `main.ts` banner key + Import duplicate-scan warning
2. **Sprint 2 — Phase 1 Design System Consolidation:**
   - `P1-1` Single canonical `tokens.css` (merge `styles.css` `:root`, add semantic/type/z-index tokens, align 47 fallbacks, migrate zero-token files)
   - `P1-2` Tiny `src/ui/icons.ts` inline SVG set
   - `P1-3` Fix WCAG contrast (`filmstrip33b.css`, `.kr-neg-step-arrow`, `--muted` on `--surface-4`) + global `prefers-reduced-motion`
3. **Sprint 3 — Phase 2 Professional Polish & Modal Unification:**
   - `P1-4` `BackupPanel` → `<dialog>`, replace 9 OS `ask()` with localized `darkConfirm()`, focus-restore helper
   - `P1-5` `data-tb-group` & `data-neg-action` (replace regex/text routing)
   - `P1-6` Formatted numeric inputs, Negative Lab `dblclick` resets + spinner, Layout `Ctrl+S`
   - `P1-7` Inline errors + progress/cancel for Import, PDF exports, Culling, Slideshow
4. **Sprint 4 — Phase 3/4 Workflow, Accessibility & CSS Hygiene:**
   - `P2-1..P2-6` Complete i18n, ARIA patterns, Library ergonomics & DnD, `F1` help coverage, Develop Undo/Redo & Export polish
   - `P3-1..P3-4` CSS deduplication, high-res Review/Slideshow previews, catalog-resolved Layout slots, Negative Lab zoom/compare

---

## I. Verification Checklist (After Each Implementation Sprint)

- `node -e "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json','utf8'))"`
- `npm run build && npm test` (TypeScript, Vite bundle, `i18n.test.ts` nb/en/se parity, all unit tests)
- `cargo test --lib` (when touching Rust/Tauri commands)
- Manual visual & keyboard pass across: Library (incl. rated RAW+JPG), Develop (Simple & Advanced, Compare), Negative Lab (steps 1–6 + 5 tabs), Layout (`Esc` dirty guard), Map (invalid/offline GPS), Faces (toggles), Settings/Help tabs, `nb` + `en` + `se`, and `1280×720` + HiDPI viewports.
