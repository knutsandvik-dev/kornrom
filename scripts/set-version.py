#!/usr/bin/env python3
"""Setter samme versjon i package.json, src-tauri/Cargo.toml og src-tauri/tauri.conf.json.

Bruk:  python3 scripts/set-version.py 0.2.0
Lag deretter tag:  git commit -am "Versjon 0.2.0" && git tag v0.2.0 && git push --follow-tags
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

if len(sys.argv) != 2 or not re.fullmatch(r"\d+\.\d+\.\d+", sys.argv[1]):
    sys.exit("Bruk: python3 scripts/set-version.py 1.2.3")
version = sys.argv[1]

for rel in ("package.json", "src-tauri/tauri.conf.json"):
    p = ROOT / rel
    data = json.loads(p.read_text(encoding="utf-8"))
    data["version"] = version
    p.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{rel}: {version}")

cargo = ROOT / "src-tauri/Cargo.toml"
text = cargo.read_text(encoding="utf-8")
new, n = re.subn(r'(?m)^(version\s*=\s*)"[^"]*"', rf'\g<1>"{version}"', text, count=1)
if n != 1:
    sys.exit("Fant ikke version i Cargo.toml")
cargo.write_text(new, encoding="utf-8")
print(f"src-tauri/Cargo.toml: {version}")
print("\nNeste: cd src-tauri && cargo check (oppdaterer Cargo.lock), så commit og tag.")
