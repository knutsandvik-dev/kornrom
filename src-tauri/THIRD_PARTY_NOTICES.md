# Tredjepartsprogramvare og lisenser i Skimre

Denne filen distribueres sammen med Skimre sammen med lisenstekstene i `licenses/`.

---

## 1. LibRaw 0.21.4 (CDDL-1.0) og innebygde delkomponenter

Skimre bruker **LibRaw 0.21.4** (commit `9646d776c7c61976080a8f2be67928df0750493e`) til å dekode
kamera-RAW-filer. LibRaw er lenket statisk inn i programmet som et separat bibliotek og er **ikke endret**.

- **Prosjekt:** https://www.libraw.org
- **Uendret kildekode (CDDL § 3.1):** https://github.com/LibRaw/LibRaw/tree/0.21.4 (hentes i bygget via `scripts/fetch-libraw.sh` / `scripts/fetch-libraw.ps1`)
- **Copyright:** Copyright © 2008–2024 LibRaw LLC (`info@libraw.org`)
- **Valgt lisens:** LibRaw er dobbeltlisensiert under GNU LGPL 2.1 og **CDDL 1.0**. Skimre bruker og distribuerer LibRaw under vilkårene i **Common Development and Distribution License (CDDL) Version 1.0**.
- **Full lisenstekst og opphavsrettsnotiser (medfølger i installasjonen):**
  - `licenses/LibRaw-LICENSE.CDDL`
  - `licenses/LibRaw-COPYRIGHT`

### Tredjepartskode som inngår i LibRaw (iht. `licenses/LibRaw-COPYRIGHT`)

- **`dcraw.c`:** Copyright © 1997–2018 Dave Coffin (`dcoffin a cybercom o net`). LibRaw bruker ikke restriktive (`RESTRICTED`) deler av `dcraw.c`.
- **DCB-demosaicing og FBDD-støyreduksjon:** Copyright © 2010 Jacek Gozdz (`cuniek@kft.umcs.lublin.pl`), lisensiert under BSD 3-Clause-lignende lisens.
- **X3F-utpakker (Foveon):** Copyright © 2010 Roland Karlsson (`roland@proxel.se`), alle rettigheter forbeholdt, BSD-lignende lisens.
- **Adobe DNG SDK 1.4 (utdrag):** Copyright © 2005 Adobe Systems Incorporated, lisensiert under MIT-lisensen.

---

## 2. Rust-biblioteker og systemkomponenter

- **Tauri v2 & `@tauri-apps/*`** (`tauri`, `tauri-build`, `tauri-plugin-dialog`, `@tauri-apps/api`, `@tauri-apps/plugin-dialog`): Copyright © The Tauri Programme within The Commons Conservancy — **Apache-2.0 OR MIT**.
- **SQLite & `rusqlite`:** SQLite er i det **offentlige domene (Public Domain)**; `rusqlite` er lisensiert under **MIT**.
- **`tract-onnx` / `tract` (`0.23.12`):** Ren-Rust ONNX-inferensmotor fra Sonos — **Apache-2.0 OR MIT** (https://github.com/sonos/tract).
- **`ort` (`2.0.0-rc.15`, valgfri Cargo-feature `ort-ai`, ikke aktivert i standardbygg):** Rust-bindinger mot Microsoft ONNX Runtime — `ort` er lisensiert under **Apache-2.0 OR MIT** (https://github.com/pykeio/ort); ONNX Runtime er lisensiert under **MIT** (Copyright © Microsoft Corporation).
- **`ureq` (`2.12.1`), `rustls` og `webpki-roots`:** Ren-Rust HTTPS-klient og TLS-stakk brukt kun ved brukerinitierte modell-/profilnedlastinger og valgfri oppdateringssjekk — `ureq`: **MIT OR Apache-2.0**; `rustls`: **Apache-2.0 OR ISC OR MIT**; `webpki-roots` (Mozilla CA-sertifikater): **MPL-2.0** ( `cdla` / MPL-2.0 ).
- **`ravif` (`0.13.0`) og `rav1e`:** Ren-Rust AV1/AVIF-bildekoding — `ravif`: **BSD-3-Clause** (Copyright © Kornel Lesiński); `rav1e`: **BSD-2-Clause** (Copyright © Xiph.Org Foundation og bidragsytere).
- **`libheif-rs` / `libheif` / `libde265` (kun Linux, dynamisk lenkede systempakker):**
  - `libheif-rs`: **MIT**
  - `libheif` (`libheif1`): **LGPL-3.0-or-later** (Copyright © Struktur AG, dynamisk lenket via operativsystemets delte bibliotek)
  - `libde265` (`libheif-plugin-libde265`): **LGPL-3.0-or-later** (Copyright © Struktur AG, lastet som delt systemplugin på Linux)
- **`libgomp` (GNU OpenMP Runtime Library, dynamisk lenket på Linux via `libgomp1` / `libgomp`):**
  Lisensiert under **GPL-3.0-or-later WITH GCC-exception-3.1** (GCC Runtime Library Exception v3.1, som tillater lenking i uavhengig lisensiert programvare kompilert med GCC).
- **Øvrige Rust- og frontend-pakker:** `image`, `tiff`, `kamadak-exif` (BSD-2-Clause), `flate2`, `sha2`, `rayon`, `walkdir`, `notify-debouncer-mini`, `half`, `serde`, `serde_json`, `thiserror`, `gtk-rs` / `webkit2gtk` (MIT).

Fullstendig maskinlesbar oversikt over alle Rust-avhengigheter kan genereres fra kildekoden med:

```bash
cd src-tauri && cargo tree --prefix none --format "{p} {l}" | sort -u
```

---

## 3. Valgfrie databaser og AI-modeller (lastes kun ned på forespørsel fra brukeren)

Følgende filer er **ikke** pakket inn i installasjonsfilene, men kan lastes ned lokalt til brukerens
programdatamappe når brukeren eksplisitt ber om det i Skimre:

- **Lensfun objektivkalibreringsdatabase**
  - Prosjekt og kilde: https://lensfun.github.io / https://github.com/lensfun/lensfun
  - Lisens: **CC-BY-SA-3.0** (Creative Commons Attribution-ShareAlike 3.0 Unported — https://creativecommons.org/licenses/by-sa/3.0/).
  - De innebygde startprofilene i `src-tauri/src/lensfun.rs` og eventuelle nedlastede Lensfun XML-filer er tilgjengelige under CC-BY-SA-3.0 med kreditering til Lensfun-prosjektet og dets bidragsytere.
- **OpenCV Haar-kaskade (`haarcascade_frontalface_default.xml`, OpenCV 4.10.0)**
  - Kilde: https://github.com/opencv/opencv
  - Copyright © Intel Corporation / OpenCV contributors — **Apache-2.0 / BSD-3-Clause**.
- **OpenCV Zoo YuNet (`face_detection_yunet_2023mar.onnx`)**
  - Kilde: https://github.com/opencv/opencv_zoo (`models/face_detection_yunet`)
  - Copyright © Shiqi Yu / OpenCV Zoo contributors — **MIT License**.
- **OpenCV Zoo SFace (`face_recognition_sface_2021dec.onnx`)**
  - Kilde: https://github.com/opencv/opencv_zoo (`models/face_recognition_sface`) / https://huggingface.co/opencv/face_recognition_sface
  - Copyright © Yaoyao Zhong et al. / OpenCV Zoo contributors — **Apache-2.0**.
- **U2-Net / U2-Netp (`u2netp.onnx` og `silueta.onnx`)**
  - Kilde: https://github.com/xuebinqin/U-2-Net / https://github.com/danielgatis/rembg
  - Copyright © Xuebin Qin et al. — **Apache-2.0**.
- **Valgfrie `ort-ai`-modeller (kun ved eget bygg med `--features ort-ai`):**
  - `SkyWater SegFormer B2` (`Realcat/skywater_seg`): **MIT**
  - `TreeNet Denoise Super Light` (`AyedaOk/rawlab-models`): **MIT**
