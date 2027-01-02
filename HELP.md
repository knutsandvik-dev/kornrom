# Skimre — Brukerhåndbok / User Guide

Skimre er en rask, lokal og ikke-destruktiv fotoeditor med analog filmfølelse og trykkstudio. Originalfilene dine blir aldri endret.

*(English summary below)*

---

## 1. Kom i gang

1. Klikk **+ Legg til bildemappe…** i venstre panel (eller følg oppsettveiviseren) for å legge til bildene dine.
2. Skimre indekserer bildene i bakgrunnen og lager raske miniatyrer.
3. Bruk piltastene og **Enter** (eller dobbeltklikk) for å åpne et bilde i **Rediger** — eller åpne skannede filmruter i **Negativ**.
4. Trykk **`Ctrl+K`** for **Hurtighandling** (kommandopalett for moduler, verktøy og handlinger), **Hjelp** i topplinjen for innebygd håndbok, eller **`F1`** for hurtigtaster.

## 2. Bibliotek, utvalg og organisering

- **Importer bilder & Drag-and-drop**: Slipp mapper eller bilder rett inn i Skimre, eller kopier fra minnekort med SHA-256-verifisering, duplikatkontroll, filmrull-tilknytning og valgfri datostruktur (f.eks. `ÅÅÅÅ / ÅÅMMDD`). Dra bilder fra rutenettet rett inn på samlinger og filmruller.
- **Søk og Smarte album**: Søk på navn, mappe, kamera, nøkkelord, dato (`år:2024`), stjerner (`stjerner:4`), flagg (`er:valgt`), ISO (`iso:>3200`), fargeetikett og filtype (`type:raw`). Lagre søk som **Smarte album** (`Mer → Smarte album`).
- **Utvalg og vurdering (samlet Review & Cull-bro)**: Hopp med ett klikk mellom alle fire arbeidsflytene i topplinjen:
  - **Gjennomgang** (`Ctrl+Shift+R`): Uforstyrret fullskjermvurdering med `2048 px`-detaljkontroll, focus peaking, rask flagging og stjerner.
  - **Sammenlign** (`C`): Sammenlign 2–4 bilder side ved side med synkron `2048 px`-zoom.
  - **Serier / dup.** (`Mer → Serier / dup.`): Finn burst-serier, visuelle duplikater (dHash), skarphetsscore og `2048 px` hurtiglupe.
  - **Velg beste…** (`Mer → Velg beste…`): Parvis A/B-utvelgelse med `2048 px` `100 %`-zoom for å kåre beste bilde i en serie.
  - **Lysbildeserie** (`Shift+F`): Fullskjermvisning av utvalget eller mappen.
- **Virtuelle kopier**: Lag ikke-destruktive redigeringsvarianter side ved side i biblioteket uten å duplisere originalfilen (`Mer → + Virtuell kopi` eller høyreklikk).
- **Kart & GPX** (topplinjen / `Ctrl+K`): Vis bilder med EXIF-GPS på kart, importer **GPX-spor** for tidsbasert geotagging, eller plasser bilder manuelt via stedsøk.
- **Ansikter** (topplinjen / `Ctrl+K`): Lokal ansiktsdeteksjon (offline YuNet/Haar), navnegruppering og XMP MWG-RS-skriving/lesing.
- **Lightroom-import**: Gå til **Innstillinger (`Ctrl+,`) → Lightroom** for `.xmp`-sidecars, `.xmp`/`.lrtemplate`-presets og `.lrcat`-kataloger. `.lrcat` importerer nå også **Develop-redigeringer** (tone, farge, HSL, kurve, utsnitt, korn, vignett) når **Redigeringer** er huket av; **Behold eksisterende** hindrer at redigeringer du allerede har gjort i Skimre overskrives. Importen lagrer i porsjoner, viser fremdrift og hopper over filer på frakoblede disker, så den ikke stopper opp på store kataloger. Du trenger ikke XMP-filer. *Importeres ikke:* lokale masker, retusjering, kamera-/objektivprofiler; Kelvin-hvitbalanse tilnærmes.
- **DAM-verktøy** (knappen **DAM** i bibliotekets verktøylinje): XMP/IPTC-synk og metadata, batch-omdøping, duplikatsøk, flere kataloger, katalogeksport, overvåket mappe, frakoblet disk-synk, videofiler og statisk webgalleri.
- **Flyttede mapper**: Høyreklikk en mappe eller bruk **Innstillinger → Finn flyttede bilder** for å koble om katalogstier uten å miste tagger eller redigeringer.

## 3. Rediger

- **Ikke-destruktiv WebGL2-motor (`RGBA16F`)**: Sanntidsbehandling i høy presisjon.
- **Lys og farge**: Hvitbalanse (med gråpipette), Auto-tone, Eksponering, Kontrast, Høylys, Skygger, Hvitt/Svart punkt, Tonekurve, Vibrance, Metning og kompakt 8-fargers HSL-mikser.
- **Objektivkorrigering (Lensfun)**: Automatisk eller manuell Lensfun-korrigering for forvrengning, vignettering og kromatisk aberrasjon (databasen kan oppdateres i **Innstillinger**).
- **Lokale justeringer & AI-motivmaskering**: Pensel, lineær/radial gradient og lokal **AI-motivmaske** (`+ Motiv`, drevet av lokal U2-Netp eller valgfri HD-modell Silueta i Innstillinger), samt flekkfjerning/clone/patch (`H`/`P`/`K`/`E`).
- **Filmlook & Korn**: Filmsimuleringer, `.cube`-LUT-er, Splitt-toning, Halation, Vignett og deterministisk Filmkorn (`G` for korntest).
- **Utsnitt og geometri**: Beskjæring inkl. `XPan`, `4×5`, `8×10`, rotasjon og oppretting.
- **Kopier / lim inn & Sammenligning**: Kopier valgte innstillingsgrupper over til mange bilder, `\` for før/etter, `Y` for delt visning, `Ctrl+Z` / `Ctrl+Shift+Z` for angre/gjør om.

## 4. Negativlab

- **Tredelt modusvelger**: Bytt raskt mellom **Farge**, **S/H** (svart-hvitt) og **Dias** (positiv) øverst i Negativlab.
- **Forenklet konvertering med Fysikk v2**: Velg **Automatisk (Fysikk v2)** (valgfri filmprofil bruker spektral 3×3-avblanding og D-logE med full 16-bit TIFF-paritet) eller **Rullkalibrert**. Avanserte verktøy (2-punkts nøytral, flat-field, ColorChecker, soneanalyse, valgfri **Rec.2020** bredgamut-dekoding og manuelle motorer) ligger under **Steg 5 (Avansert)** med aktiv-merke. Eldre sidecar-profiler kan oppgraderes til Fysikk v2 med ett klikk.
- **Filmruller & Filmbase**: Mål og lagre filmbase på rullen, bruk valgfri filmkant-OCR (`tesseract` hvis installert), fjern støv/riper og gå gjennom endringshistorikk.
- **Automatikk ved åpning**: Når et negativ åpnes, rettes det automatisk opp, beskjæres og konverteres (kan slås av). Alt kan overstyres etterpå. Slå på **Vis hele negativet + utsnittsramme** for å se hele skannet med beskjæringsrammen og kontrollere at utsnittet ble riktig.
- **Viktige filminnstillinger under filmvelgeren**: De mest brukte justeringene for valgt filmlook (Fysikk v2 og klassisk, inkl. soneverktøyet) ligger rett under listen med filmer.
- **Hele rullen**: Kopier negativinnstillinger til alle bilder i rullen, vis filmstripen som positiver for å følge fremdriften, og lagre konverterte bilder til biblioteket som PNG, JPEG 95 % eller 16-bit TIFF.
- **Batch 16-bit TIFF & Kontaktark**: Eksporter konverterte negativer til 16-bit TIFF (*foreløpig kun RAW farge: Fysikk / Klassisk — ikke raster eller S/H/Dias*) eller generer PDF-kontaktark.

## 5. Layout & Trykk (Beta)

- **10 publikasjonsmaler**: Zine (Punk, B&W, Elegant, Landskap, Dagbok), Coffee Table / Noir, Fotobok, Utstillingskatalog og Blogg/Reportasje.
- **Visning og imposisjon**: Rediger enkeltsider, arkvisning eller **Bla gjennom** som oppslag; velg enkeltsider, ryggstift/booklet, 8-siders mini-zine, trefold eller kvartfold.
- **CMYK/RGB Trykk-PDF**: Sett utfall (bleed), skjære- og passermerker, papirtone, CMYK-fargekontrollstripe, DPI-kontroll og utskriftsskarphet. Layout bruker nå **redigerte bilder** fra Rediger og Negativ.
- **SELPHY og postkort**: Arkstørrelser for Canon SELPHY, maler med 1–4 bilder per ark og kreative postkortoppsett; kan skrives ut kant-til-kant (borderless).
- **Lysbord (bokplanlegger)**: Dra bilder inn på en bok med forside, rygg, bakside og oppslag. Bilder kan ligge over ryggen; bilder utenfor boken blir ikke med. Sidemaler vises skjematisk til venstre, med innstillinger for format, papir, myk/hard perm, ryggbredde, sidenummer (av/på og plassering), utskriftsskarphet og utfall. Navigasjonen ligger under boken. Eksporter til **Scribus (`.sla`)** eller en nummerert bildemappe med `bokplan.json`/`.csv` (*Scribus-eksporten er ikke testet i Scribus ennå*).

## 5b. Utskrift

- **Skriv ut…** finnes i Bibliotek og Rediger (`Ctrl+P`). Dialogen viser forhåndsvisning og lar deg velge skriver, papir, kant-til-kant og skriverinnstillinger. Ferdige oppsett for **Canon SELPHY CP1500**.
- **QR-kode**: Legg en QR-kode som peker til en valgfri nettside over bildet; velg plassering, størrelse og om den alltid skal ligge øverst.

## 6. 2. skjerm, Eksport & Sikkerhetskopi

- **2. skjerm (`F2`)**: Fullskjermvindu på andre skjerm med live WebGL2-speiling, zoom/panorering, bakgrunn (Mørk/Grå/Lys), info-overlay (`I`) og piltastnavigasjon.
- **Eksport (`Ctrl+E`)**: JPEG (8-bit), TIFF (16-bit), PNG (8/16-bit), **WebP (tapsfri 8-bit)** og AVIF (8-bit kilde) — enkeltbilder eller serier med eksportprofiler og «Hopp over forkastede».
- **Innstillinger (`Ctrl+,`) & Sikkerhetskopi**: Språk (**Norsk / English / Davvisámegiella**), mapper, automatiske/manuelle sikkerhetskopier (klikk på backup-status i bunnlinjen eller via `Ctrl+K`), og katalogintegritetssjekk.

---

## English Quick Guide

**Skimre** is a fast, local, non-destructive RAW & analog-inspired photo editor and print studio. Your original files are never modified.

- **Quick Actions (`Ctrl+K`) & Help (`F1`)**: Press `Ctrl+K` anywhere to jump between modules or trigger actions; press `F1` for keyboard shortcuts.
- **Library & Organization**: Drag-and-drop folders/files or import with SHA-256 verification, drag grid photos onto collections/film rolls, search & save **Smart Albums**, switch with 1 click across the **Review & Cull** bar (**Review** `Ctrl+Shift+R`, **Compare** `C`, **Bursts / Duplicates** with 2048 px loupe, **Pick best…** with 2048 px zoom), **Slideshow** (`Shift+F`), **Virtual Copies**, **Map / GPX** track matching, **Faces** (local YuNet/Haar + XMP MWG-RS), and relink moved folders. Lightroom `.lrcat` import now brings in metadata, collections **and Develop edits** (tone, colour, HSL, curve, crop, grain, vignette; no local masks/healing/profiles), robust for large catalogs. A **DAM** toolbar button offers XMP/IPTC sync, batch rename, duplicates, multiple catalogs, hot folder, offline sync, videos and a static web gallery.
- **Develop (WebGL2 `RGBA16F`)**: Non-destructive tone, curve, compact 8-color HSL, **Lensfun** lens corrections, local brush/gradient & **AI Subject Masking** (local U2-Netp / optional Silueta HD model), spot healing (`H`/`P`/`K`/`E`), film simulations, `.cube` LUTs, halation, vignette, and deterministic grain (`G`).
- **Negative Lab**: 3-way **Color / B&W / Slide** switch, **Automatic (Physics v2)** with Stock Profiles folded into 3×3 unmixing & D-logE (full 16-bit TIFF parity) or **Roll Calibrated**, optional **Rec.2020** wide-gamut decode & calibration controls under Step 5 (**Advanced** with active count badge), film rolls, dust/scratch healing, PDF contact sheets, and **batch 16-bit TIFF** (*RAW Color `Fysikk`/`Klassisk` only*). Negatives are auto-straightened, cropped and converted on open (overridable), with a full-negative crop review view and key film settings right under the film picker.
- **Printing**: **Print…** in Library and Develop (`Ctrl+P`) with preview, Canon SELPHY CP1500 borderless presets and an optional configurable QR-code overlay.
- **Layout & Print (Beta)**: Multi-page zine/book templates, SELPHY sheets and postcard templates, flipbook reader, booklet/mini-zine imposition, and CMYK/RGB print PDF using **edited pixels**. New **Light table** book planner (covers, spine, spreads, page templates, paper/cover/page-number settings) with Scribus `.sla` / ordered-folder export (*Scribus export not yet tested in Scribus*).
- **Lightroom Classic plugin (beta 0.1 — UNTESTED)**: A separate prototype that converts negatives inside Lightroom Classic using Skimre's engine. Version 0.1 has not been tested in Lightroom; private beta.
- **2nd Screen (`F2`) & Export (`Ctrl+E`)**: Fullscreen live WebGL2 preview on a secondary monitor; export JPEG, 16-bit TIFF, 8/16-bit PNG, **WebP (Lossless 8-bit)**, and AVIF.
- **Settings (`Ctrl+,`)**: Switch between **Norsk**, **English**, and **Davvisámegiella**, configure folders/Lensfun/AI models, and manage catalog backups.
