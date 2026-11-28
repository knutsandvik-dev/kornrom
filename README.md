# Kornrom

En enkel, Lightroom-inspirert fotoeditor med analog filmlook.
Tauri 2 (Rust) + TypeScript/Vite + WebGL2. Kjører på Linux, Windows og macOS.

> Status: **Trinn 1** – prosjektoppsett, IPC-røyktest og native mappevelger.

---

## Forutsetninger (alle plattformer)

| Verktøy | Versjon | Hvorfor |
|---|---|---|
| Rust (via rustup) | stable, ≥ 1.77.2 | Tauri-backend |
| Node.js | 20 LTS eller nyere | Vite/TypeScript-frontend |
| C/C++-kompilator | – | LibRaw bygges fra kildekode (trinn 2) |
| libclang | – | `bindgen` genererer Rust-bindinger til LibRaw (trinn 2) |

---

## Linux (Pop!_OS 22.04 / 24.04, Ubuntu-baserte)

```bash
# Tauri-systemavhengigheter
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config

# LibRaw-byggeavhengigheter (trinn 2): C++, zlib, lcms2, libjpeg + libclang for bindgen
sudo apt install -y g++ zlib1g-dev liblcms2-dev libjpeg-dev clang libclang-dev

# Rust
curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh
source "$HOME/.cargo/env"

# Node.js (via nvm)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
source ~/.bashrc
nvm install --lts
```

**Feilsøking Linux:** Hvis vinduet blir hvitt/blankt eller flimrer (kjent WebKitGTK-problem med
enkelte GPU-drivere, særlig NVIDIA), start med:

```bash
WEBKIT_DISABLE_DMABUF_RENDERER=1 npm run tauri dev
```

## Windows 10/11

1. Installer **Visual Studio Build Tools** med arbeidsmengden *«Desktop development with C++»*
   (MSVC + Windows SDK).
2. **WebView2** er forhåndsinstallert på Windows 10 (nyere) og 11.
3. Rust: last ned `rustup-init.exe` fra rustup.rs og velg MSVC-toolchain (standard).
4. Node.js LTS: `winget install OpenJS.NodeJS.LTS`
5. LLVM/libclang for bindgen (trinn 2):
   ```powershell
   winget install LLVM.LLVM
   setx LIBCLANG_PATH "C:\Program Files\LLVM\bin"
   ```
   Start terminalen på nytt etterpå.

## macOS

```bash
xcode-select --install          # gir clang, libclang og C++-kompilator
curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh
brew install node               # eller nvm
```

---

## Kjøre og bygge

```bash
npm install
npm run tauri dev       # utvikling med hot reload
npm run tauri build     # release-bygg og installasjonspakke
```

Første `tauri dev` tar noen minutter fordi alle Rust-avhengigheter kompileres.

### Ikoner

Ikonene i `src-tauri/icons/` er midlertidige plassholdere. Lag ditt eget ikon (1024×1024 PNG med
gjennomsiktighet) og generer alle størrelser med:

```bash
npm run tauri icon app-icon.png
```

---

## Prosjektstruktur

```
kornrom/
├── index.html               # app-skall
├── src/                     # frontend (TypeScript)
│   ├── main.ts
│   └── styles.css
├── src-tauri/               # backend (Rust)
│   ├── src/lib.rs           # Tauri-builder og kommandoer
│   ├── src/main.rs
│   ├── capabilities/        # Tauri 2-tillatelser (minimalt sett)
│   ├── icons/
│   └── tauri.conf.json
└── testbilder/              # egne RAW-filer for testing (ignorert av Git)
```

## Sikkerhetsprinsipper

- All fil-I/O skjer i Rust-backenden gjennom egne Tauri-kommandoer. `tauri-plugin-fs` brukes ikke.
- Frontend har kun `core:default` og `dialog:allow-open`.
- Originalfiler skrives aldri til. Redigeringer lagres som JSON-sidecar.
