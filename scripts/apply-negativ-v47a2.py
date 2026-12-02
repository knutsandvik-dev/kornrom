#!/usr/bin/env python3
"""Register additive identity module; no existing export behavior changed."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
mod=root/'src-tauri/src/develop/mod.rs'
new=root/'src-tauri/src/develop/negative_export_identity.rs'
if not mod.is_file() or not new.is_file():sys.exit('FEIL: mangler Rust-filer')
s=mod.read_text(encoding='utf-8')
line='pub mod negative_export_identity;'
if line in s:print('v4.7A-2 modul allerede registrert');sys.exit(0)
b=mod.with_name(mod.name+'.for-negativ-v47a2')
if not b.exists():shutil.copy2(mod,b)
mod.write_text(s.rstrip()+'\n'+line+'\n',encoding='utf-8')
print('Registrert negative_export_identity i develop/mod.rs')
