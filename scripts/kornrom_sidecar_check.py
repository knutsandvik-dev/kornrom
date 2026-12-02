#!/usr/bin/env python3
"""Read-only validation of negative sidecars, without parsing photo pixels."""
import argparse, json, sys
from pathlib import Path

def check(path:Path):
    try:
        data=json.loads(path.read_text(encoding='utf-8'))
        if not isinstance(data,dict) or not isinstance(data.get('settings'),dict):return 'mangler settings-objekt'
        if not isinstance(data.get('version'),int):return 'mangler heltallig version'
        return None
    except (OSError,UnicodeError,json.JSONDecodeError) as e:return str(e)

def main():
    p=argparse.ArgumentParser();p.add_argument('folder',type=Path);a=p.parse_args()
    files=list(a.folder.rglob('*.kornrom-negative.json'))
    bad=[(str(f),check(f)) for f in files];bad=[x for x in bad if x[1]]
    print(f'Kontrollert {len(files)} sidecar-filer. Feil: {len(bad)}')
    for f,e in bad:print(f'{f}: {e}')
    return 1 if bad else 0
if __name__=='__main__':sys.exit(main())
