//! Byggescript: kompilerer LibRaw fra `vendor/LibRaw` + vår lille C-shim, og kjører tauri-build.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn main() {
    emit_build_metadata();
    build_libraw();
    tauri_build::build()
}

fn emit_build_metadata() {
    let git_out = |args: &[&str]| -> Option<String> {
        let output = std::process::Command::new("git").args(args).output().ok()?;
        if !output.status.success() {
            return None;
        }
        let s = String::from_utf8(output.stdout).ok()?.trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    };
    let sha = git_out(&["rev-parse", "--short=7", "HEAD"]).unwrap_or_else(|| "dev".into());
    let date = git_out(&["log", "-1", "--format=%cs"]).unwrap_or_default();
    println!("cargo:rustc-env=SKIMRE_BUILD_SHA={sha}");
    println!("cargo:rustc-env=SKIMRE_BUILD_DATE={date}");
    if let Some(git_dir) = git_out(&["rev-parse", "--git-dir"]) {
        println!("cargo:rerun-if-changed={git_dir}/HEAD");
        if let Ok(head) = fs::read_to_string(Path::new(&git_dir).join("HEAD")) {
            if let Some(r) = head.trim().strip_prefix("ref: ") {
                let ref_path = Path::new(&git_dir).join(r);
                if ref_path.exists() {
                    println!("cargo:rerun-if-changed={}", ref_path.display());
                }
            }
        }
    }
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
    sources.sort();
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
        .define("LIBRAW_NODLL", None)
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
    if target_os == "windows" {
        build.define("LIBRAW_WIN32_UNICODEPATHS", None);
    }

    // Trinn 10: flertråding (OpenMP) i LibRaw på Linux (GCC) og Windows (MSVC). Slå av med KORNROM_NO_OPENMP=1.
    println!("cargo:rerun-if-env-changed=KORNROM_NO_OPENMP");
    let no_omp = env::var_os("KORNROM_NO_OPENMP").is_some();
    let compiler = build.get_compiler();
    let openmp_linux = target_os == "linux" && !no_omp && compiler.is_like_gnu() && !compiler.is_like_clang();
    let openmp_msvc = target_os == "windows" && !no_omp && compiler.is_like_msvc();
    if openmp_linux {
        build.flag("-fopenmp");
    } else if openmp_msvc {
        build.flag("/openmp");
    }

    build.compile("kornrom_libraw");

    if openmp_linux {
        println!("cargo:rustc-link-lib=gomp");
    }

    if target_os == "windows" {
        println!("cargo:rustc-link-lib=ws2_32");
    }

    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed={}", shim.display());
    println!(
        "cargo:rerun-if-changed={}",
        libraw_root.join("libraw").join("libraw_version.h").display()
    );
}

/// Samler LibRaws .cpp-filer, men hopper over `*_ph.cpp` («amalgamerings»-filer som
/// #include-r andre kildefiler og gir duplikate symboler). LibRaws Makefile utelater dem også.
fn collect_cpp(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries =
        fs::read_dir(dir).unwrap_or_else(|e| panic!("Kunne ikke lese {}: {e}", dir.display()));
    for entry in entries {
        let path = entry.expect("Feil ved lesing av mappeoppføring").path();
        if path.is_dir() {
            collect_cpp(&path, out);
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.ends_with(".cpp") && !name.ends_with("_ph.cpp") {
            out.push(path);
        }
    }
}
