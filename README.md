# Kornrom

En enkel, Lightroom-inspirert fotoeditor med analog filmlook.
Tauri 2 (Rust) + TypeScript/Vite + WebGL2. Kjører på Linux, Windows og macOS.

> Status: **Trinn 2** – LibRaw-wrapper med CLI-test (`raw2tiff`) og tester.

---

## Forutsetninger (alle plattformer)

| Verktøy | Versjon | Hvorfor |
|---|---|---|
| Rust (via rustup) | stable, ≥ 1.77.2 | Tauri-backend |
| Node.js | 20 LTS eller nyere | Vite/TypeScript-frontend |
| C/C++-kompilator | – | LibRaw bygges fra kildekode |
| Git | – | Henter LibRaw-kildekoden |

LibRaw kobles til via en liten C-shim (`src-tauri/src/raw/kornrom_libraw_shim.cpp`), så
`bindgen`/libclang er **ikke** nødvendig.

---

## Linux (Pop!_OS 22.04 / 24.04, Ubuntu-baserte)

```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config g++ git

# Rust (IKKE apt-versjonen – den er for gammel)
curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh
source "$HOME/.cargo/env"

# Node.js (via nvm)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc
nvm install --lts
```

**Feilsøking Linux**
- Hvitt/blankt vindu (WebKitGTK + enkelte GPU-drivere): `WEBKIT_DISABLE_DMABUF_RENDERER=1 npm run tauri dev`
- `IBUS-WARNING … Unable to connect to ibus` er ufarlig og kan ignoreres.

## Windows 10/11

1. **Visual Studio Build Tools** med *«Desktop development with C++»*.
2. **WebView2** er forhåndsinstallert på Windows 10 (nyere) og 11.
3. Rust via `rustup-init.exe` (MSVC-toolchain).
4. `winget install OpenJS.NodeJS.LTS` og `winget install Git.Git`

## macOS

```bash
xcode-select --install
curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh
brew install node
```

---

## Hent LibRaw (én gang)

```bash
./scripts/fetch-libraw.sh          # Linux/macOS
.\scripts\fetch-libraw.ps1         # Windows (PowerShell)
```

Legger LibRaw 0.21.4 i `src-tauri/vendor/LibRaw` (ignorert av Git). Annen versjon:
`LIBRAW_VERSION=0.21.3 ./scripts/fetch-libraw.sh`.

## Kjøre og bygge

```bash
npm install
npm run tauri dev       # utvikling
npm run tauri build     # installasjonspakke
```

## RAW-test fra kommandolinjen

```bash
cd src-tauri
cargo run --example raw2tiff -- ../testbilder/IMG_0001.CR3 ../testbilder/ut_lineaer.tiff
cargo run --example raw2tiff -- ../testbilder/IMG_0001.CR3 ../testbilder/ut_srgb.tiff --srgb
cargo test -- --nocapture
```

Valg: `--half` (halv oppløsning, rask), `--dcb` (DCB i stedet for AHD), `--srgb` (gammakurve for visuell kontroll).
Lineær TIFF ser **mørk** ut i vanlige bildevisere – det er forventet.

Begrensninger i MVP: LibRaw bygges uten zlib/libjpeg, så *deflate-komprimerte* DNG
(f.eks. HDR-flettinger) og *lossy* DNG støttes ikke ennå. Vanlige kamera-RAW og DNG fra kamera/telefon virker.

---

## Prosjektstruktur

```
kornrom/
├── index.html
├── src/                         # frontend (TypeScript)
├── scripts/fetch-libraw.{sh,ps1}
├── src-tauri/
│   ├── build.rs                 # bygger LibRaw + shim, kjører tauri-build
│   ├── src/lib.rs
│   ├── src/raw/
│   │   ├── mod.rs               # trygt API: decode_file, read_metadata
│   │   ├── ffi.rs               # ALL unsafe kode
│   │   └── kornrom_libraw_shim.cpp
│   ├── examples/raw2tiff.rs
│   ├── tests/raw_decode.rs
│   └── vendor/LibRaw/           # hentet, ikke i Git
└── testbilder/                  # egne RAW-filer (ikke i Git)
```

## Sikkerhetsprinsipper

- All fil-I/O skjer i Rust-backenden. `tauri-plugin-fs` brukes ikke.
- Frontend har kun `core:default` og `dialog:allow-open`.
- Originalfiler skrives aldri til.

## Lisens for LibRaw

LibRaw er dobbeltlisensiert LGPL 2.1 / CDDL 1.0. Vi lenker statisk; ved distribusjon bør vi velge
CDDL-vilkårene eller sørge for å oppfylle LGPL (f.eks. ved å publisere kildekode). Avklares før trinn 8.
