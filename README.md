# Skimre (tidl. Kornrom)

En enkel, Lightroom-inspirert fotoeditor med analog filmlook.
Tauri 2 (Rust) + TypeScript/Vite + WebGL2. Kjører på Linux, Windows og macOS.

📖 Se [HELP.md](HELP.md) for brukerhåndbok (norsk og engelsk).

> Status: **Trinn 3b** – bibliotek med rotmapper, skanning, filovervåking, frakoblede disker,
> mappetre, virtualisert rutenett og miniatyrcache.

---

## Forutsetninger (alle plattformer)

| Verktøy | Versjon | Hvorfor |
|---|---|---|
| Rust (via rustup) | stable, ≥ 1.85 | Tauri-backend |
| Node.js | 20 LTS eller nyere | Vite/TypeScript-frontend |
| C/C++-kompilator | – | LibRaw og SQLite bygges fra kildekode |
| Git | – | Henter LibRaw-kildekoden |

## Linux (Pop!_OS 22.04 / 24.04, Ubuntu-baserte)

```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev pkg-config g++ git

curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh   # IKKE apt-versjonen av Rust
source "$HOME/.cargo/env"
```

Node.js: `nvm install --lts` (se nvm-sh/nvm).

**Feilsøking Linux**
- Hvitt/blankt vindu: `WEBKIT_DISABLE_DMABUF_RENDERER=1 npm run tauri dev`
- `IBUS-WARNING … Unable to connect to ibus` er ufarlig.

## Windows 10/11

Visual Studio Build Tools («Desktop development with C++»), Rust (MSVC), `winget install OpenJS.NodeJS.LTS Git.Git`.

## macOS

`xcode-select --install`, Rust via rustup, `brew install node`.

---

## Kom i gang

```bash
./scripts/fetch-libraw.sh          # én gang (Windows: .\scripts\fetch-libraw.ps1)
npm install
npm run tauri dev
```

## Tester

```bash
cd src-tauri
cargo test -- --nocapture
cargo run --example raw2tiff -- ../testbilder/FIL.CR3 ../testbilder/ut.tiff --srgb
```

Legg egne RAW-filer i `testbilder/` (ignorert av Git) for å teste ekte dekoding.

---

## Bibliotek (trinn 3)

- **Legg til bildemappe…** åpner den native mappevelgeren. Flere mapper kan velges.
  Mapper som overlapper med eksisterende rotmapper avvises med forklaring.
- Skanning skjer i bakgrunnen (én skannetråd). Først registreres filene (raskt, bare filnavn,
  størrelse og endringstid), deretter lages miniatyrer på CPU-kjerner − 1 tråder.
- Miniatyrer som vises på skjermen lages **med en gang** i en egen liten trådpool, så du kan bla
  mens bakgrunnsjobben pågår.
- RAW: bruker kameraets innebygde JPEG-forhåndsvisning (rask). Mangler den, dekodes RAW i halv oppløsning.
- Opptaksdato, kamera og dimensjoner leses mens miniatyren lages (LibRaw / EXIF).

### Hvor ligger dataene?

| | Linux | Windows | macOS |
|---|---|---|---|
| Katalog (`katalog.sqlite`) | `~/.local/share/no.kornrom.app/` | `%APPDATA%\no.kornrom.app\` | `~/Library/Application Support/no.kornrom.app/` |
| Miniatyrer (`thumbs/`) | `~/.cache/no.kornrom.app/` | `%LOCALAPPDATA%\no.kornrom.app\` | `~/Library/Caches/no.kornrom.app/` |

Stiene skrives også til terminalen ved oppstart. Slett begge for å starte med tomt bibliotek.

### Vedlikehold av biblioteket (trinn 3b)

- **Høyreklikk på en rotmappe** (eller Shift+F10): *Skann på nytt*, *Inkluder undermapper*,
  *Vis i filbehandler* og *Fjern fra biblioteket…*.
- **Fjern fra biblioteket** sletter bare katalogoppføringer og miniatyrer – aldri bildefiler eller sidecars.
- **Inkrementell skanning:** ved oppstart og «Skann på nytt» registreres nye og endrede filer, og
  oppføringer for slettede filer fjernes. Kunne noe ikke leses (f.eks. ustabil NAS), slettes ingenting.
- **Filovervåking:** nye, endrede, flyttede og slettede filer oppdateres automatisk etter ca. 1,5 s.
  Sidecar-filer (`*.kornrom.json`) oppdaterer «har redigering».
- **Frakoblede disker:** sjekkes hvert 5. sekund. Frakoblede mapper vises grått med bufrede miniatyrer,
  og redigering er slått av. Når disken kommer tilbake, skannes den automatisk.
- **Visningsvalg huskes:** valgt mappe, «ta med undermapper», sortering og valgt bilde.

**Linux med svært mange mapper:** filovervåking bruker inotify. Får du en melding om
`max_user_watches` i terminalen, øk grensen:

```bash
echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/90-inotify.conf
sudo sysctl --system
```

---

## Prosjektstruktur

```
kornrom/
├── index.html
├── src/
│   ├── main.ts                  # oppstart og sammenkobling
│   ├── api.ts                   # typer + kall mot backend
│   ├── styles.css
│   └── library/
│       ├── tree.ts              # mappetre
│       ├── grid.ts              # virtualisert rutenett
│       └── scanStatus.ts        # fremdrift
├── scripts/fetch-libraw.{sh,ps1}
├── src-tauri/
│   ├── build.rs                 # bygger LibRaw + shim
│   ├── src/lib.rs               # Tauri-oppsett, kommandoer, thumb://-protokoll
│   ├── src/formats.rs           # sentral liste over filformater
│   ├── src/timeutil.rs
│   ├── src/raw/                 # LibRaw: mod.rs (trygt API), ffi.rs (all unsafe), shim.cpp
│   ├── src/library/             # mod.rs, db.rs (SQLite), scan.rs, watch.rs, commands.rs
│   ├── src/thumbs/              # mod.rs (generering + cache), protocol.rs
│   ├── examples/raw2tiff.rs
│   └── tests/raw_decode.rs
└── testbilder/
```

## Sikkerhetsprinsipper

- All fil-I/O skjer i Rust. `tauri-plugin-fs` brukes ikke.
- Frontend sender bare fil-ID-er for bibliotekoperasjoner, eksportkilder og `thumb://`-protokollen;
  backend slår opp stien i katalogen, så bare registrerte bilder kan leses derfra. Enkelte kommandoer
  (import, eksportmål, `add_library_roots`, `import_lut`) tar imot stier valgt i native dialoger.
- Frontend har kun `core:default`, `dialog:allow-open` og `dialog:allow-ask`.
- Originalfiler skrives aldri til.

## Lisens

Skimre er lisensiert under **Mozilla Public License 2.0 (MPL-2.0)** — se [LICENSE](LICENSE).

LibRaw er dobbeltlisensiert LGPL 2.1 / CDDL 1.0. Skimre bruker LibRaw under CDDL 1.0 – se
`src-tauri/THIRD_PARTY_NOTICES.md`.
