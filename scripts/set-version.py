#!/usr/bin/env python3
"""Setter eller sjekker samme versjon i package.json, src-tauri/Cargo.toml,
src-tauri/Cargo.lock (lumora) og src-tauri/tauri.conf.json.

Bruk:  python3 scripts/set-version.py 0.4.0
       python3 scripts/set-version.py 0.4.0-rc.1
       python3 scripts/set-version.py --check [--tag v0.4.0]
Lag deretter tag:  git commit -am "Versjon 0.4.0" && git tag v0.4.0 && git push --follow-tags
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEMVER_RE = re.compile(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?")
CARGO_VER_RE = re.compile(r'(?m)^(version\s*=\s*)"([^"]*)"')
LOCK_PKG_RE = re.compile(
    r'(\[\[package\]\]\s*\nname\s*=\s*"lumora"\s*\nversion\s*=\s*)"([^"]*)"'
)


def read_versions() -> dict[str, str]:
    versions: dict[str, str] = {}
    for rel in ("package.json", "src-tauri/tauri.conf.json"):
        data = json.loads((ROOT / rel).read_text(encoding="utf-8"))
        versions[rel] = str(data.get("version", ""))

    cargo_text = (ROOT / "src-tauri/Cargo.toml").read_text(encoding="utf-8")
    m = CARGO_VER_RE.search(cargo_text)
    if not m:
        sys.exit("Fant ikke version i src-tauri/Cargo.toml")
    versions["src-tauri/Cargo.toml"] = m.group(2)

    lock_text = (ROOT / "src-tauri/Cargo.lock").read_text(encoding="utf-8")
    m_lock = LOCK_PKG_RE.search(lock_text)
    if not m_lock:
        sys.exit("Fant ikke lumora-versjon i src-tauri/Cargo.lock")
    versions["src-tauri/Cargo.lock"] = m_lock.group(2)
    return versions


def check_versions(tag: str | None) -> int:
    versions = read_versions()
    unique = set(versions.values())
    if len(unique) != 1:
        print("FEIL: Ulike versjoner i manifestene:", file=sys.stderr)
        for k, v in versions.items():
            print(f"  {k}: {v}", file=sys.stderr)
        return 1

    manifest_ver = next(iter(unique))
    if not SEMVER_RE.fullmatch(manifest_ver):
        print(f"FEIL: Ugyldig SemVer i manifestene: {manifest_ver}", file=sys.stderr)
        return 1

    if tag is not None:
        expected = tag[1:] if tag.startswith(("v", "V")) else tag
        if expected != manifest_ver:
            print(
                f"FEIL: Tag '{tag}' ({expected}) matcher ikke manifestversjon '{manifest_ver}'.",
                file=sys.stderr,
            )
            return 1

    print(f"OK: Alle manifester har versjon {manifest_ver}")
    return 0


def set_versions(version: str) -> int:
    if not SEMVER_RE.fullmatch(version):
        sys.exit("Bruk: python3 scripts/set-version.py 0.4.0 (eller 0.4.0-rc.1)")

    for rel in ("package.json", "src-tauri/tauri.conf.json"):
        p = ROOT / rel
        data = json.loads(p.read_text(encoding="utf-8"))
        data["version"] = version
        p.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"{rel}: {version}")

    cargo = ROOT / "src-tauri/Cargo.toml"
    text = cargo.read_text(encoding="utf-8")
    new, n = CARGO_VER_RE.subn(rf'\g<1>"{version}"', text, count=1)
    if n != 1:
        sys.exit("Fant ikke version i src-tauri/Cargo.toml")
    cargo.write_text(new, encoding="utf-8")
    print(f"src-tauri/Cargo.toml: {version}")

    lock = ROOT / "src-tauri/Cargo.lock"
    lock_text = lock.read_text(encoding="utf-8")
    new_lock, n_lock = LOCK_PKG_RE.subn(rf'\g<1>"{version}"', lock_text, count=1)
    if n_lock != 1:
        sys.exit("Fant ikke lumora-versjon i src-tauri/Cargo.lock")
    lock.write_text(new_lock, encoding="utf-8")
    print(f"src-tauri/Cargo.lock (lumora): {version}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Synkroniser eller verifiser Skimre-versjon.")
    parser.add_argument("version", nargs="?", help="Ny versjon (f.eks. 0.4.0 eller 0.4.0-rc.1)")
    parser.add_argument("--check", action="store_true", help="Verifiser at alle manifester matcher")
    parser.add_argument("--tag", help="Valgfri git-tagg å sammenligne mot (f.eks. v0.4.0)")
    args = parser.parse_args()

    if args.check:
        if args.version is not None:
            parser.error("Kan ikke kombinere posisjonell versjon med --check")
        return check_versions(args.tag)
    if args.version is None:
        parser.error("Oppgi versjon eller --check")
    return set_versions(args.version)


if __name__ == "__main__":
    raise SystemExit(main())
