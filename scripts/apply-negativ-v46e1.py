#!/usr/bin/env python3
"""Register export history module, without changing database version or existing exports."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
mod=root/'src-tauri/src/develop/mod.rs'
module=root/'src-tauri/src/develop/negative_export_history.rs'
if not mod.is_file() or not module.is_file():sys.exit('FEIL: mangler Rust-modul eller develop/mod.rs')
s=mod.read_text(encoding='utf-8')
line='pub mod negative_export_history;'
if line in s:print('v4.6E-1 allerede registrert');sys.exit(0)
backup=mod.with_name(mod.name+'.for-negativ-v46e1')
if not backup.exists():shutil.copy2(mod,backup)
mod.write_text(s.rstrip()+'\n'+line+'\n',encoding='utf-8')
print('Registrert negative_export_history i develop/mod.rs')
