# Endringslogg / Changelog

Alle merkbare endringer i Skimre. Beta-versjoner er «release candidates» (rc) og kan inneholde feil.

## 0.4.0-rc.4 — 2027-01-02

Endringer siden forrige publiserte beta (**0.4.0-rc.2**). rc.3 ble kun bygget internt.

### Negativ
- **Automatikk ved åpning**: negativer rettes opp, beskjæres og konverteres automatisk når de åpnes. Alt kan overstyres etterpå, og funksjonen kan slås av.
- **Vis hele negativet + utsnittsramme**: kontroller at beskjæringen ble riktig.
- **Viktige filminnstillinger** (inkl. soneverktøy) rett under filmvelgeren for Fysikk v2 og klassiske filmlooks.
- Automatisk gjenkjenning av **farge / S/H / dias** med forhåndsvalgt modus.
- Bedre auto rett opp, isolering av enkeltbilde på filmstriper med flere ruter, vern mot mørk filmholder, fiks for cyan/blått stikk i høylys.
- Beholder valgt utsnittsformat ved manuell justering, og valgfri prosentvis innstramming av kanten.
- Kopier negativinnstillinger til hele rullen, valgfri **positiv filmstripe** og riktig oppdatert ferdigindikator.
- Lagre til biblioteket som **PNG, JPEG 95 % eller 16-bit TIFF**.
- Forklarende navn og hjelpetekster på avanserte valg; 24 kuraterte, åpent lisensierte testbilder (**Testbilder (24)** i Negativ og under **Mer**).
- Fanebasert verktøypanel i Rediger.

### Utskrift
- **Skriv ut…** i Bibliotek og Rediger (`Ctrl+P`) med forhåndsvisning og skriverinnstillinger.
- Ferdige oppsett for **Canon SELPHY CP1500**, inkludert kant-til-kant (borderless).
- **QR-kode** som overlegg med valgfri URL, plassering, størrelse og «alltid øverst».

### Layout
- SELPHY-arkstørrelser, maler med 1–4 bilder per ark og kreative postkortoppsett.
- Utskriftsinnstillinger inkl. borderless og RGB/CMYK.
- Layout-PDF bruker nå **redigerte piksler** fra Rediger/Negativ (tidligere beta-begrensning er fjernet).
- Nytt **Lysbord**: bokplanlegger med forside, rygg, bakside, oppslag, skjematiske sidemaler, papir, myk/hard perm, sidenummer og utskriftsskarphet. Eksport til Scribus (`.sla`) eller nummerert mappe med `bokplan.json`/`.csv`. *Scribus-eksporten er ikke testet i Scribus.*

### Bibliotek / DAM
- Ny **DAM**-knapp: XMP/IPTC-synk, batch-omdøping, duplikatsøk, flere kataloger, katalogeksport, overvåket mappe, frakoblet disk-synk, videofiler, statisk webgalleri og fjerning av EXIF/GPS ved eksport.

### Lightroom
- Robust `.lrcat`-import som også tar med **Develop-redigeringer** (tone, farge, HSL, kurve, utsnitt, korn, vignett). Lagrer i porsjoner på 500, viser fremdrift og hopper over utilgjengelige filer / frakoblede disker.
- Ikke importert: lokale masker, retusjering, kamera-/objektivprofiler; Kelvin-hvitbalanse tilnærmes.
- Skimre tar imot `--open-negative <fil>` fra Lightroom-pluginen.
- **Lightroom Classic-plugin 0.1 (beta, UTESTET)** publiseres separat som privat beta.

### Kjente begrensninger
- Nye funksjoner er dekket av automatiske tester, men ikke fullstendig håndtestet på alle plattformer.
- Windows- og macOS-bygg er ikke kodesignert/notarisert.

## 0.4.0-rc.2

Se utgivelsesnotatene på GitHub: <https://github.com/knutsandvik-dev/kornrom/releases/tag/v0.4.0-rc.2>.
