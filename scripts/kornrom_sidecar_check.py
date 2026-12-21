#!/usr/bin/env python3
"""Read-only validation of Kornrom sidecars (.kornrom.json and .kornrom-negative.json)."""
import argparse, json, sys
from pathlib import Path

def check(path: Path):
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        if not isinstance(data, dict):
            return 'forventet JSON-objekt'
        is_negative = path.name.endswith('.kornrom-negative.json')
        if is_negative:
            if not isinstance(data.get('settings'), dict):
                return 'mangler settings-objekt'
            version = data.get('version')
            if type(version) is not int or version != 1:
                return 'ugyldig sidecar-versjon (forventet 1)'
        else:
            version = data.get('version')
            if version is not None and (type(version) is not int or version < 1):
                return 'ugyldig sidecar-versjon'
        return None
    except (OSError, UnicodeError, json.JSONDecodeError) as e:
        return str(e)

def main():
    p = argparse.ArgumentParser()
    p.add_argument('folder', type=Path)
    a = p.parse_args()
    files = sorted(set(a.folder.rglob('*.kornrom-negative.json')) | set(a.folder.rglob('*.kornrom.json')))
    bad = [(str(f), check(f)) for f in files]
    bad = [x for x in bad if x[1]]
    print(f'Kontrollert {len(files)} sidecar-filer. Feil: {len(bad)}')
    for f, e in bad:
        print(f'{f}: {e}')
    return 1 if bad else 0
if __name__=='__main__':sys.exit(main())
