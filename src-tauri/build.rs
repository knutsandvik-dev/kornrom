//! Byggescript: kompilerer LibRaw fra `vendor/LibRaw` + vår lille C-shim, og kjører tauri-build.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn main() {
    build_libraw();
    tauri_build::build()
}

fn build_libraw() {
    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR er ikke satt"));
    let libraw_root = manifest_dir.join("vendor").join("LibRaw");
    let shim = manifest_dir.join("src").join("raw").join("kornrom_libraw_shim.cpp");

    if !libraw_root.join("libraw").join("libraw.h").exists() {
        panic!(
            "\n\nLibRaw-kildekoden mangler i {}.\n\
             Kjør fra prosjektroten:\n  \
             Linux/macOS: ./scripts/fetch-libraw.sh\n  \
             Windows:     .\\scripts\\fetch-libraw.ps1\n\n",
            libraw_root.display()
        );
    }

    let mut sources = Vec::new();
    collect_cpp(&libraw_root.join("src"), &mut sources);
    sources.sort(); // deterministisk rekkefølge
    if sources.is_empty() {
        panic!("Fant ingen .cpp-filer i {}", libraw_root.join("src").display());
    }

    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();

    let mut build = cc::Build::new();
    build
        .cpp(true)
        .include(&libraw_root)
        .files(&sources)
        .file(&shim)
        // Statisk lenking, ingen OpenMP, ingen ekstra systembiblioteker (zlib/jpeg/lcms) i MVP.
        .define("LIBRAW_NODLL", None)
        // LibRaw er treg uten optimalisering – optimaliser alltid, også i debug.
        .opt_level(2)
        .debug(false)
        .warnings(false);

    if target_env == "msvc" {
        build
            .define("_CRT_SECURE_NO_WARNINGS", None)
            .define("NOMINMAX", None)
            .flag("/W0")
            .flag("/EHsc");
    } else {
        build.flag_if_supported("-std=c++11").flag_if_supported("-w");
    }

    build.compile("kornrom_libraw");

    if target_os == "windows" {
        println!("cargo:rustc-link-lib=ws2_32");
    }

    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed={}", shim.display());
    println!("cargo:rerun-if-changed={}", libraw_root.join("libraw").join("libraw_version.h").display());
}

fn collect_cpp(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("Kunne ikke lese {}: {e}", dir.display()));
    for entry in entries {
        let path = entry.expect("Feil ved lesing av mappeoppføring").path();
        if path.is_dir() {
            collect_cpp(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("cpp") && path.to_string_lossy().ends_with("_ph.cpp") == false {
            out.push(path);
        }
    }
}
