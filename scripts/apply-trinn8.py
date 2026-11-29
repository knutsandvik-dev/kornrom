#!/usr/bin/env python3
"""Trinn 8: gjør tauri.conf.json klar for pakking. Trygt å kjøre flere ganger.

- macOS: ad hoc-signering («-»), som Apple Silicon krever for å starte appen.
- Tar med THIRD_PARTY_NOTICES.md (LibRaw-lisens) i installasjonen.
- Utgiver, copyright og beskrivelse.
"""
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
conf_path = ROOT / "src-tauri/tauri.conf.json"
conf = json.loads(conf_path.read_text(encoding="utf-8"))
before = json.dumps(conf, sort_keys=True)

bundle = conf.setdefault("bundle", {})
bundle.setdefault("publisher", "Knut Sandvik")
bundle.setdefault("copyright", "© 2026 Knut Sandvik")
bundle.setdefault("shortDescription", "Fotoeditor med analog filmlook")
bundle.setdefault(
    "longDescription",
    "Kornrom er en enkel, Lightroom-inspirert fotoeditor for RAW og vanlige bildeformater, "
    "med filmpresets, korn, halation og ikke-destruktiv redigering.",
)
resources = bundle.setdefault("resources", [])
if isinstance(resources, list) and "THIRD_PARTY_NOTICES.md" not in resources:
    resources.append("THIRD_PARTY_NOTICES.md")
mac = bundle.setdefault("macOS", {})
mac.setdefault("signingIdentity", "-")
mac.setdefault("minimumSystemVersion", "11.0")

if json.dumps(conf, sort_keys=True) == before:
    print("tauri.conf.json var allerede oppdatert.")
else:
    backup = conf_path.with_name("tauri.conf.json.for-trinn8")
    if not backup.exists():
        shutil.copy2(conf_path, backup)
    conf_path.write_text(json.dumps(conf, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print("Oppdatert src-tauri/tauri.conf.json (kopi: tauri.conf.json.for-trinn8)")

if not (ROOT / "src-tauri/THIRD_PARTY_NOTICES.md").exists():
    print("ADVARSEL: src-tauri/THIRD_PARTY_NOTICES.md mangler – pakk ut trinn 8-zip-filen på nytt.")
if not (ROOT / "package-lock.json").exists():
    print("ADVARSEL: package-lock.json mangler – kjør «npm install» og commit filen (GitHub Actions bruker npm ci).")
print("\nTest lokalt: npm run tauri build")
