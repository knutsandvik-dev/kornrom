#!/usr/bin/env python3
"""Safely add retry selection to export history; never auto-run an export."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
hp=root/'src/negative/negativeHistoryPanel.ts'
bp=root/'src/negative/negativeBatchExport.ts'
try:h=hp.read_text(encoding='utf-8');b=bp.read_text(encoding='utf-8')
except (OSError,UnicodeDecodeError) as exc:sys.exit(f'AVBRUTT: {exc}')
if 'kr46e4Retry' in h:print('v4.6E-4 allerede installert');sys.exit(0)
markers=[(h,'export function installNegativeHistoryButton(host:HTMLElement):void {'),(h,'async function openHistory():Promise<void> {'),(h,'detail.append(heading,save,table);'),(b,"import { invoke } from '@tauri-apps/api/core';"),(b,'installNegativeHistoryButton(dialog);')]
for text,needle in markers:
 if text.count(needle)!=1:sys.exit(f'AVBRUTT: uventet kildekode ved {needle}. Ingen filer endret.')
h=h.replace('export function installNegativeHistoryButton(host:HTMLElement):void {',"export function installNegativeHistoryButton(host:HTMLElement, kr46e4Retry?: (names: string[]) => boolean):void {",1)
h=h.replace('void openHistory();','void openHistory(kr46e4Retry);',1)
h=h.replace('async function openHistory():Promise<void> {','async function openHistory(kr46e4Retry?: (names: string[]) => boolean):Promise<void> {',1)
h=h.replace('detail.append(heading,save,table);', '''detail.append(heading,save,table);
      const failed = [...new Set(items.filter(i => i.status === 'failed').map(i => i.source_path))];
      if (failed.length && kr46e4Retry) {
        const retry = button(`Prøv ${failed.length} feilede på nytt…`, () => {
          // Selection only. A separate dialog requires confirmation before exporting.
          if (kr46e4Retry(failed)) dlg.close();
        });
        retry.className = 'kr46e4-retry';
        detail.append(retry);
      }''',1)
# In v4.6E-3 this is attached to the batch dialog. Only unique, exact file names are eligible.
b=b.replace('installNegativeHistoryButton(dialog);','''installNegativeHistoryButton(dialog, (names) => {
    if (busy) return false;
    const matches: BatchFile[] = [];
    const missing: string[] = [];
    const ambiguous: string[] = [];
    for (const name of names) {
      const normalized = name.replace(/\\\\/g, '/').split('/').pop() ?? name;
      const candidates = visible.filter(f => f.fileName === normalized && isRaw(f));
      if (candidates.length === 1) matches.push(candidates[0]);
      else if (!candidates.length) missing.push(normalized);
      else ambiguous.push(normalized);
    }
    if (missing.length || ambiguous.length || !matches.length) {
      window.alert(`Kan ikke velge feilede negativer sikkert. Mangler i gjeldende visning: ${missing.join(', ') || 'ingen'}. Flere med samme navn: ${ambiguous.join(', ') || 'ingen'}. Ingen eksport startet.`);
      return false;
    }
    // Close current dialog before opening a fresh batch selection.
    dialog.close();
    window.setTimeout(() => openNegativeBatchExport(matches, matches, kr45cAfterExport), 0);
    return true;
  });''',1)
for p,s in ((hp,h),(bp,b)):
 backup=p.with_name(p.name+'.for-negativ-v46e4')
 if not backup.exists():shutil.copy2(p,backup)
 p.write_text(s,encoding='utf-8')
print('Oppdatert historikkpanel og batchdialog. Eksport krever fortsatt bekreftelse.')
