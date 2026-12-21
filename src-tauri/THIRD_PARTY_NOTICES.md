# Tredjepartsprogramvare i Kornrom

## LibRaw

Kornrom bruker LibRaw til å dekode RAW-filer. LibRaw er lenket statisk inn i programmet
og er **ikke endret**.

- Prosjekt: https://www.libraw.org
- Kildekode: https://github.com/LibRaw/LibRaw (versjonen er angitt i `scripts/fetch-libraw.sh`)
- Copyright © 2008–2024 LibRaw LLC
- Lisens: LibRaw er dobbeltlisensiert under GNU LGPL 2.1 og CDDL 1.0.
  Kornrom bruker LibRaw under vilkårene i **CDDL 1.0**
  (https://opensource.org/license/cddl-1-0).
  Den uendrede kildekoden til LibRaw er tilgjengelig fra lenken over.

LibRaw er basert på dcraw av Dave Coffin.

## Andre komponenter

Kornrom er bygget med Tauri, Rust-bibliotekene `image`, `rusqlite` (med SQLite, offentlig domene),
`kamadak-exif`, `tiff`, `ravif`, `sha2`, `notify-debouncer-mini`, `rayon`, `walkdir`, `half`,
`serde` og `thiserror`, samt på Linux `libheif-rs` / `libheif` / `libde265` (LGPL), og
JavaScript-pakkene fra `@tauri-apps`. De fleste Rust/JS-komponentene er lisensiert under MIT og/eller
Apache 2.0 (SQLite: offentlig domene). Fullstendig liste:

```bash
cd src-tauri && cargo tree --prefix none --format "{p} {l}" | sort -u
```
