# Skimre — Brukerhåndbok / User Guide

Skimre er en rask, lokal og ikke-destruktiv fotoeditor med analog filmfølelse. Originalfilene dine blir aldri endret.

*(English summary below)*

---

## 1. Kom i gang

1. Klikk **+ Legg til bildemappe…** i venstre panel for å legge til bildene dine.
2. Skimre indekserer bildene i bakgrunnen og lager raske miniatyrer.
3. Bruk piltastene og **Enter** (eller dobbeltklikk) for å åpne et bilde i **Rediger**.
4. Trykk **Hjelp** i topplinjen for den innebygde brukerhåndboken, eller **F1** for hurtigtaster.

## 2. Bibliotek

- **Importer bilder…**: Kopier fra minnekort eller mappe med valgfri datostruktur (f.eks. `ÅÅÅÅ / ÅÅMMDD`).
- **Søk og filter**: Søk på navn, mappe, kamera, nøkkelord, dato (`år:2024`), stjerner (`stjerner:4`), flagg (`er:valgt`), fargeetikett og filtype (`type:raw`).
- **Organisering**: Stjerner (`1–5`), flagg (`P`/`X`/`U`), fargeetiketter, nøkkelord, samlinger og filmruller.
- **Virtuelle kopier**: Merk ett eller flere bilder for å lage side-ved-side redigeringsvarianter uten å duplisere originalfilen.
- **Lightroom-import**: Gå til **Innstillinger (`Ctrl+,`) → Lightroom** for å importere `.xmp`-sidecars, `.lrcat`-flagg/samlinger og `.xmp`/`.lrtemplate`-presets.
- **Flyttede mapper**: Høyreklikk en mappe eller bruk **Innstillinger → Finn flyttede bilder** for å koble om katalogstier uten å miste tagger eller redigeringer.

## 3. Rediger

- **Ikke-destruktiv WebGL2-motor**: Sanntidsbehandling i høy presisjon (`RGBA16F`).
- **Lys og farge**: Hvitbalanse (med gråpipette), Auto-tone, Eksponering, Kontrast, Høylys, Skygger, Hvitt/Svart punkt, Tonekurve, Vibrance, Metning og kompakt 8-fargers HSL-mikser.
- **Filmlook**: Filmsimuleringer, `.cube`-LUT-er, Splitt-toning, Halation, Vignett og deterministisk Filmkorn (`G` for korntest).
- **Lokale justeringer & flekkfjerning**: Pensel-/gradientmasker og spot healing.
- **Utsnitt og geometri**: Beskjæring inkl. `XPan`, `4×5`, `8×10`, rotasjon og oppretting.
- **Kopier / lim inn**: Kopier valgte innstillingsgrupper (inkl. Filmsimulering og Negativ) over til mange bilder.
- **Sammenligning**: `\` for før/etter, `Y` for delt visning, `Ctrl+Z` / `Ctrl+Shift+Z` for angre/gjør om.

## 4. Negativlab

- **Filmruller**: Grupper skannede filmruter per rull med filmnavn, ISO og modus (Farge, S/H eller Dias/Positiv).
- **Auto-filmbase**: Mål og lagre filmbase på rullen, eller juster manuelt.
- **Justeringer**: Eksponering, kontrast, fargebalanse, støv-/ripefjerning og redigeringshistorikk.
- **Batch-eksport**: Eksporter hele rullen til 16-bit TIFF eller generer PDF-kontaktark.

## 5. 2. skjerm & eksport

- **2. skjerm (`F2`)**: Åpner et eget vindu på andre skjerm i fullskjerm med live WebGL2-speiling, zoom/panorering, bakgrunn (Mørk/Grå/Lys), info-overlay (`I`) og piltastnavigasjon.
- **Eksport (`Ctrl+E`)**: JPEG, TIFF (16-bit), PNG (8/16-bit), WebP eller AVIF — enkeltbilder eller serier med eksportprofiler og «Hopp over forkastede».

## 6. Innstillinger, språk og sikkerhetskopier

- **Innstillinger (`Ctrl+,`)**: Standard import-/eksportmappe, datomal, backup-mappe, antall sikkerhetskopier, redigeringsmodus (Enkel/Avansert) og språk (**Norsk / English**).
- **Data på disk**:
  - Katalog: `katalog.sqlite` i `~/.local/share/no.kornrom.app/` (Windows: `%APPDATA%\no.kornrom.app\`)
  - Sidecars: `*.kornrom.json` ved siden av bildene
  - Sikkerhetskopier: `Kornrom-backup/` (eller valgt mappe i Innstillinger)

---

## English Quick Guide

**Skimre** is a fast, 100% local, non-destructive RAW & analog-inspired photo editor. Your original files are never modified.

- **Library**: Add folders, import with custom date templates, search/filter, rate (`1–5`), flag (`P`/`X`/`U`), create virtual copies, import Lightroom `.lrcat`/`.xmp`/presets, and relink moved folders.
- **Develop**: Real-time WebGL2 (`RGBA16F`) tone, curve, compact 8-color HSL, local masks, spot healing, crop presets (`XPan`, `4×5`, `8×10`), film simulations, `.cube` LUTs, halation, vignette, and deterministic grain (`G`).
- **Negative Lab**: Film rolls (Color, B&W, Slide), auto film base, dust/scratch healing, edit history, batch 16-bit TIFF export, and PDF contact sheets.
- **2nd Screen (`F2`)**: Fullscreen live WebGL2 preview on a secondary monitor with zoom/pan, Dark/Gray/Light background, info HUD (`I`), and arrow-key navigation.
- **Export (`Ctrl+E`)**: JPEG, TIFF (16-bit), PNG (8/16-bit), WebP, and AVIF with reusable export profiles.
- **Settings (`Ctrl+,`)**: Switch between **Norsk** and **English**, set import/export/backup folders, and run catalog checks.
- **Help & Tour**: Click **Help** in the top bar anytime, or press **F1** for shortcuts.
