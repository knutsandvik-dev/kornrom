# Skimre (tidl. Kornrom)

En rask, lokal og ikke-destruktiv fotoeditor med analog filmlook og trykkstudio.
Bygget med **Tauri 2 (Rust)** + **TypeScript / Vite** + **WebGL2 (`RGBA16F`)**. Kjører på Linux, Windows og macOS.

📖 Se [HELP.md](HELP.md) for brukerhåndbok (norsk og engelsk) og [CHANGELOG.md](CHANGELOG.md) for endringer mellom beta-versjonene.

---

## Hovedfunksjoner (0.4.0-rc.4)

- **Bibliotek og katalog**: Rotmapper med bakgrunnsskanning, filovervåking (`notify`), frakoblede disker, mappetre, virtualisert rutenett, **drag-and-drop** for mapper/filer og til samlinger/filmruller, RAW+JPG-paring, flyttede mapper/rotmapper, **virtuelle kopier**, nøkkelord, samlinger og **Smarte album** (`iso:>3200`, `rating>=4`, `type:raw`, m.m.).
- **Utvalg og vurdering**: Samlet **Review & Cull**-bro mellom **Gjennomgang**, **Sammenlign** (2–4 bilder), **Serier / duplikater** (burst/dHash/skarphetsscore med `2048 px` hurtiglupe) og **Velg beste…** (`2048 px` zoom), stjerner (`1–5`), flagg (`P`/`X`/`U`), fargeetiketter og **Lysbildeserie**.
- **Rediger (WebGL2 `RGBA16F`)**: Ikke-destruktiv RAW/raster-fremkalling, hvitbalanse, Auto-tone, tonekurve, kompakt 8-fargers HSL, lokale pensel-/gradientmasker, **AI-motivmaskering** (lokal U2-Netp / valgfri Silueta HD-modell), spot healing/clone/patch, **Lensfun** objektivkorrigering, filmsimuleringer, `.cube`-LUT-er, splitt-toning, halation, vignett og deterministisk filmkorn.
- **Negativlab**: Tredelt modusvelger (**Farge / S/H / Dias**), **Automatisk (Fysikk v2)** med filmprofiler innfoldet og **Rullkalibrert**, valgfri **Rec.2020** bredgamut-dekoding (`raw-neutral`), avansert kalibrering under Steg 5 (flat-field, 2-punkts nøytral, ColorChecker, soneanalyse), filmruller, valgfri lokal filmkant-OCR (`tesseract`), PNG-eksport og **batch 16-bit TIFF** (*kun RAW farge: Fysikk / Klassisk*). Nytt i rc.4: **automatisk oppretting, beskjæring og konvertering når negativet åpnes** (kan overstyres), visningen **«Vis hele negativet + utsnittsramme»** for å kontrollere beskjæringen, automatisk gjenkjenning av farge/S/H/dias, de viktigste filminnstillingene rett under filmvelgeren, kopiering av negativinnstillinger til hele rullen, positiv filmstripe og lagring til biblioteket som PNG / JPEG 95 % / 16-bit TIFF.
- **Utskrift (SELPHY / borderless)**: **Skriv ut…** i Bibliotek og Rediger (`Ctrl+P`) med forhåndsvisning, skriverinnstillinger, ferdige oppsett for **Canon SELPHY CP1500** (postkort, kant-til-kant) og valgfri **QR-kode** som overlegg (egen URL, plassering, størrelse, «alltid øverst»).
- **Layout & Trykk (beta)**: Zine-, bok- og utstillingsmaler, SELPHY-arkstørrelser og kreative postkortmaler (1–4 bilder), flersideoppsett, bladde-visning, hefte-/mini-zine-imposisjon og CMYK/RGB trykk-PDF med utfall og skjæremerker. Layout skriver nå ut **redigerte piksler** (Rediger/Negativ). Nytt **Lysbord**: planlegg en bok visuelt med forside, rygg, bakside og oppslag — bilder utenfor boken blir ikke med — med sidemaler, papir, myk/hard perm, sidenummer, utskriftsskarphet og eksport til **Scribus (`.sla`)** eller en nummerert bildemappe med `bokplan.json`/`.csv` (*Scribus-eksporten er ikke testet i Scribus ennå*).
- **DAM-verktøy**: Egen **DAM**-knapp i bibliotekets verktøylinje: XMP/IPTC-synk, batch-omdøping, duplikatsøk, flere kataloger, katalogeksport, overvåket mappe (hot folder), frakoblet disk-synk, videofiler, statisk webgalleri og fjerning av EXIF/GPS ved eksport.
- **Kart & Ansikter**: **Kart** med EXIF-GPS, **GPX-spor** og manuell stedfesting; **Ansikter** med lokal deteksjon (YuNet/Haar), personmerking og XMP MWG-RS.
- **Lightroom-import & Sikkerhetskopi**: Importer `.xmp`-sidecars, `.xmp`/`.lrtemplate`-presets og `.lrcat`-kataloger **inkludert Develop-redigeringer** (tone, farge, HSL, kurve, utsnitt, korn, vignett) — robust for store kataloger (batchvis lagring, fremdrift, hopper over utilgjengelige filer/frakoblede disker). *Importeres ikke:* lokale masker, retusjering, kamera-/objektivprofiler og Kelvin-hvitbalanse (tilnærmes). I tillegg automatiske og manuelle SQLite-sikkerhetskopier.
- **Lightroom Classic-plugin (beta 0.1 — UTESTET)**: Separat prototype «SKIMRE Negative Lab» som konverterer negativer fra Lightroom Classic med Skimres negativmotor og kan åpne bildet i Skimre (`--open-negative`). Versjon 0.1 er **ikke testet i Lightroom** og distribueres foreløpig som privat beta.
- **2. skjerm (`F2`), Hurtighandling (`Ctrl+K`) og språk**: Eget fullskjermvindu på skjerm 2, globalt `Ctrl+K`-kommandopalett, og grensesnitt på **Norsk**, **English** og **Davvisámegiella**.

---

## Forutsetninger (alle plattformer)

| Verktøy | Versjon | Hvorfor |
|---|---|---|
| Rust (via `rustup`) | stable, **≥ 1.91** | Tauri-backend (`src-tauri/Cargo.toml`) |
| Node.js | 20 LTS eller nyere | Vite/TypeScript-frontend |
| C/C++-kompilator | – | LibRaw og SQLite bygges fra kildekode |
| CMake | ≥ 3.16 | Bygging av native avhengigheter ved behov |
| Git | – | Henter LibRaw-kildekoden |
| `tesseract` *(valgfritt)* | – | Eksperimentell lokal lesing av filmkanttekst (OCR) i Negativlab |

## Linux (Pop!_OS 22.04 / 24.04, Ubuntu-baserte)

```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential cmake curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config g++ git \
  libheif-dev libheif-plugin-libde265

# Valgfritt for filmkant-OCR i Negativlab:
sudo apt install -y tesseract-ocr

curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh   # IKKE apt-versjonen av Rust
source "$HOME/.cargo/env"
```

- **HEIC/HEIF (`.heic`, `.heif`, `.hif`)**: Dekodes via `libheif-rs` + `libheif-plugin-libde265` og støttes **foreløpig kun på Linux**.
- **Node.js**: `nvm install --lts` (se `nvm-sh/nvm`).

**Feilsøking Linux**
- Hvitt/blankt vindu: `WEBKIT_DISABLE_DMABUF_RENDERER=1 npm run tauri dev`
- `IBUS-WARNING … Unable to connect to ibus` er ufarlig.

## Windows 10/11

- Visual Studio Build Tools («Desktop development with C++» + CMake), Rust (MSVC ≥ 1.91), `winget install OpenJS.NodeJS.LTS Git.Git`.
- **SmartScreen (usignerte utgivelser)**: Beta-utgivelser for Windows er foreløpig ikke kode-signert. Hvis Windows Defender SmartScreen viser «Windows beskyttet PC-en din», klikk **Mer informasjon** → **Kjør likevel**.

## macOS

- `xcode-select --install`, Rust (≥ 1.91) via `rustup`, `brew install node cmake`.
- **Gatekeeper (usignerte utgivelser)**: Beta-utgivelser for macOS er foreløpig ikke Apple-notarisert. Hvis macOS blokkerer appen ved første åpning, høyreklikk på `Skimre.app` → **Åpne**, eller fjern karanteneattributtet etter kontroll: `xattr -dr com.apple.quarantine /Applications/Skimre.app`.

---

## Kom i gang

```bash
./scripts/fetch-libraw.sh          # én gang (Windows: .\scripts\fetch-libraw.ps1)
npm ci
npm run tauri dev
```

## Tester

```bash
# Frontend (TypeScript + Vitest)
npx tsc --noEmit
npm test

# Backend (Rust)
cd src-tauri
cargo test -- --nocapture
cargo run --example raw2tiff -- ../testbilder/FIL.CR3 ../testbilder/ut.tiff --srgb
```

Legg egne RAW-filer i `testbilder/` (ignorert av Git) for å teste ekte dekoding.

---

## Bibliotek & data på disk

- **Rotmapper og skanning**: Bakgrunnsskanning registrerer først filer raskt og lager deretter miniatyrer parallelt (`CPU-kjerner − 1` tråder), mens synlige miniatyrer prioriteres først.
- **Filovervåking og frakoblede disker**: Nye, endrede, flyttede og slettede filer oppdages automatisk; frakoblede disker vises grått med bufrede miniatyrer og skannes på nytt når de kobles til.
- **Høyreklikk på rotmappe / undermappe**: *Skann på nytt*, *Inkluder undermapper*, *Vis i filbehandler*, *Flytt mappe*, *Koble til ny plassering* og *Fjern fra biblioteket…* (sletter kun katalogoppføringer og miniatyrer — aldri originalfiler).

| | Linux | Windows | macOS |
|---|---|---|---|
| Katalog (`katalog.sqlite`) | `~/.local/share/no.kornrom.app/` | `%APPDATA%\no.kornrom.app\` | `~/Library/Application Support/no.kornrom.app/` |
| Miniatyrer (`thumbs/`) | `~/.cache/no.kornrom.app/` | `%LOCALAPPDATA%\no.kornrom.app\` | `~/Library/Caches/no.kornrom.app/` |

**Linux med svært mange mapper**: Filovervåking bruker `inotify`. Får du melding om `max_user_watches`, øk grensen:

```bash
echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/90-inotify.conf
sudo sysctl --system
```

---

## Sikkerhetsprinsipper

- All fil-I/O skjer i Rust. `tauri-plugin-fs` brukes ikke.
- Frontend sender fil-ID-er for bibliotekoperasjoner, eksportkilder og `thumb://`-protokollen; backend slår opp stien i katalogen. Native dialoger brukes for import-, eksport- og opplastingsstier.
- Originalfiler skrives aldri til.

## Lisens

Skimre er lisensiert under **Mozilla Public License 2.0 (MPL-2.0)** — se [LICENSE](LICENSE).

LibRaw er dobbeltlisensiert LGPL 2.1 / CDDL 1.0. Skimre bruker LibRaw under CDDL 1.0 — se `src-tauri/THIRD_PARTY_NOTICES.md`.
