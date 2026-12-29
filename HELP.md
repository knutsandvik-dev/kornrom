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

- **Importer bilder…**: Kopier fra minnekort eller mappe med SHA-256-verifisering, duplikatkontroll, filmrull-tilknytning og valgfri datostruktur (f.eks. `ÅÅÅÅ / ÅÅMMDD`).
- **Søk og Smarte album**: Søk på navn, mappe, kamera, nøkkelord, dato (`år:2024`), stjerner (`stjerner:4`), flagg (`er:valgt`), ISO (`iso:>3200`), fargeetikett og filtype (`type:raw`). Lagre søk som **Smarte album** (`Mer → Smarte album`).
- **Utvalg og vurdering**:
  - **Gjennomgang** (`Ctrl+Shift+R`): Uforstyrret fullskjermvurdering med rask flagging og stjerner.
  - **Sammenlign** (`C`): Sammenlign 2–4 bilder side ved side.
  - **Serier / dup.** (`Mer → Serier / dup.`): Finn burst-serier, visuelle duplikater (dHash) og skarphetsscore.
  - **Velg beste…** (`Mer → Velg beste…`): Parvis A/B-utvelgelse for å kåre beste bilde i en serie.
  - **Lysbildeserie** (`Shift+F`): Fullskjermvisning av utvalget eller mappen.
- **Virtuelle kopier**: Lag ikke-destruktive redigeringsvarianter side ved side i biblioteket uten å duplisere originalfilen (`Mer → + Virtuell kopi` eller høyreklikk).
- **Kart & GPX** (topplinjen / `Ctrl+K`): Vis bilder med EXIF-GPS på kart, importer **GPX-spor** for tidsbasert geotagging, eller plasser bilder manuelt via stedsøk.
- **Ansikter** (topplinjen / `Ctrl+K`): Lokal ansiktsdeteksjon (offline YuNet/Haar), navnegruppering og XMP MWG-RS-skriving/lesing.
- **Lightroom-import**: Gå til **Innstillinger (`Ctrl+,`) → Lightroom** for `.xmp`-sidecars, `.xmp`/`.lrtemplate`-presets og `.lrcat`-kataloger (*`.lrcat` importerer kun metadata og samlinger — ingen Develop-justeringer*).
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
- **Konverteringsmotorer inkl. Fysikk v2**: Velg mellom Auto, **Fysikk v2** (hybrid float32-motor med CC BY 4.0 spektral 3×3-avblanding, midttone-ankret D-logE, 2-punkts nøytral og flat-field/ColorChecker), Filmprofil, Kalibrert eller Egenkalibrert.
- **Filmruller & Filmbase**: Mål og lagre filmbase på rullen, bruk valgfri filmkant-OCR (`tesseract` hvis installert), fjern støv/riper og gå gjennom endringshistorikk.
- **Batch 16-bit TIFF & Kontaktark**: Eksporter konverterte negativer til 16-bit TIFF (*foreløpig kun RAW farge: Fysikk / Klassisk — ikke raster eller S/H/Dias*) eller generer PDF-kontaktark.

## 5. Layout & Trykk (Beta)

- **10 publikasjonsmaler**: Zine (Punk, B&W, Elegant, Landskap, Dagbok), Coffee Table / Noir, Fotobok, Utstillingskatalog og Blogg/Reportasje.
- **Visning og imposisjon**: Rediger enkeltsider, arkvisning eller **Bla gjennom** som oppslag; velg enkeltsider, ryggstift/booklet, 8-siders mini-zine, trefold eller kvartfold.
- **CMYK/RGB Trykk-PDF**: Sett utfall (bleed), skjære- og passermerker, papirtone, CMYK-fargekontrollstripe og DPI-kontroll.
- **Beta-begrensning**: Layout PDF skriver foreløpig ut **originale bildefiler uten justeringer fra Rediger eller Negativ**. Eksporter ferdigredigerte kopier først hvis du vil ha med justeringer i trykk-PDF.

## 6. 2. skjerm, Eksport & Sikkerhetskopi

- **2. skjerm (`F2`)**: Fullskjermvindu på andre skjerm med live WebGL2-speiling, zoom/panorering, bakgrunn (Mørk/Grå/Lys), info-overlay (`I`) og piltastnavigasjon.
- **Eksport (`Ctrl+E`)**: JPEG (8-bit), TIFF (16-bit), PNG (8/16-bit), **WebP (tapsfri 8-bit)** og AVIF (8-bit kilde) — enkeltbilder eller serier med eksportprofiler og «Hopp over forkastede».
- **Innstillinger (`Ctrl+,`) & Sikkerhetskopi**: Språk (**Norsk / English / Davvisámegiella**), mapper, automatiske/manuelle sikkerhetskopier (klikk på backup-status i bunnlinjen eller via `Ctrl+K`), og katalogintegritetssjekk.

---

## English Quick Guide

**Skimre** is a fast, local, non-destructive RAW & analog-inspired photo editor and print studio. Your original files are never modified.

- **Quick Actions (`Ctrl+K`) & Help (`F1`)**: Press `Ctrl+K` anywhere to jump between modules or trigger actions; press `F1` for keyboard shortcuts.
- **Library & Organization**: Import with SHA-256 verification, search & save **Smart Albums**, use **Review** (`Ctrl+Shift+R`), **Compare** (`C`), **Bursts / Duplicates**, **Pick best…**, **Slideshow** (`Shift+F`), **Virtual Copies**, **Map / GPX** track matching, **Faces** (local YuNet/Haar + XMP MWG-RS), and relink moved folders. Lightroom `.lrcat` import brings in **metadata & collections only (no Develop adjustments)**.
- **Develop (WebGL2 `RGBA16F`)**: Non-destructive tone, curve, compact 8-color HSL, **Lensfun** lens corrections, local brush/gradient & **AI Subject Masking** (local U2-Netp / optional Silueta HD model), spot healing (`H`/`P`/`K`/`E`), film simulations, `.cube` LUTs, halation, vignette, and deterministic grain (`G`).
- **Negative Lab**: 3-way **Color / B&W / Slide** switch, **Physics v2** spectral unmixing & D-logE engine, film rolls, dust/scratch healing, PDF contact sheets, and **batch 16-bit TIFF** (*RAW Color `Fysikk`/`Klassisk` only*).
- **Layout & Print (Beta)**: Multi-page zine/book templates, flipbook reader, booklet/mini-zine imposition, and CMYK/RGB print PDF. *Beta limitation: Layout Print PDF currently prints original source files without Develop or Negative adjustments.*
- **2nd Screen (`F2`) & Export (`Ctrl+E`)**: Fullscreen live WebGL2 preview on a secondary monitor; export JPEG, 16-bit TIFF, 8/16-bit PNG, **WebP (Lossless 8-bit)**, and AVIF.
- **Settings (`Ctrl+,`)**: Switch between **Norsk**, **English**, and **Davvisámegiella**, configure folders/Lensfun/AI models, and manage catalog backups.
