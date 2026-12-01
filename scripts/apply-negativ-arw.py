#!/usr/bin/env python3
"""Add ARW support via Kornrom's existing LibRaw preview API.
No native file picker: select an ARW in the library first.
"""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/negative/negativeConverter.ts'
m=root/'src/main.ts'
if not p.is_file() or not m.is_file():sys.exit('FEIL: negativkonvertering v1 eller main.ts mangler')
try:s=p.read_text(encoding='utf-8');main=m.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: ugyldig UTF-8, ingen filer endret')
if 'openNegativeConverterFromArw' in s:
 print('ARW-oppdateringen er allerede installert');sys.exit(0)
old="import './negativeConverter.css';"
if old not in s or 'const render = () =>' not in s or '  input.addEventListener(' not in s or "const negativeButton = document.createElement('button');" not in main:
 sys.exit('AVBRUTT: kildekoden avviker fra negativkonvertering v1. Ingen filer endret')
# Extend function with a library file id and call existing preview API.
s=s.replace(old,old+'''\nimport { api } from '../api';
import { parsePreview } from '../develop/previewData';''',1)
s=s.replace('export function openNegativeConverter(): void {','''export function openNegativeConverterFromArw(fileId: number, fileName: string): void {
  openNegativeConverter({ fileId, fileName });
}

export function openNegativeConverter(raw?: { fileId: number; fileName: string }): void {''',1)
s=s.replace("  if (old) { old.showModal(); return; }", "  if (old) { old.remove(); }",1)
anchor="  input.addEventListener('change', async () => {"
insert='''  // ARW uses Kornrom's LibRaw decoder, not the browser file input.
  if (raw) {
    input.hidden = true;
    status.textContent = `Dekoder ${raw.fileName} med LibRaw …`;
    void (async () => {
      try {
        const decoded = parsePreview(await api.loadPreview(raw.fileId, 3000));
        const width = decoded.width, height = decoded.height;
        if (width < 1 || height < 1 || width * height > 12000000) throw new Error('Ugyldig bildestørrelse');
        // The existing preview is linear RGBA16F decoded by parsePreview.
        const pixels = decoded.data;
        const bytes = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < width * height; i++) {
          for (let c = 0; c < 3; c++) {
            const linear = Math.max(0, Math.min(1, Number(pixels[i * 4 + c])));
            const srgb = linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
            bytes[i * 4 + c] = Math.round(srgb * 255);
          }
          bytes[i * 4 + 3] = 255;
        }
        canvas.width = width; canvas.height = height;
        source = new ImageData(bytes, width, height);
        base = [255, 255, 255];
        baseText.textContent = 'Filmbase: nøytral. Klikk på ubelyst filmkant.';
        exportButton.disabled = false;
        render();
      } catch (err) { status.textContent = `Kunne ikke dekode ARW: ${String(err)}`; }
    })();
  }
'''
s=s.replace(anchor,insert+anchor,1)
# Modify library button: if selected ARW, route through LibRaw, otherwise existing dialog.
old="negativeButton.addEventListener('click', openNegativeConverter);"
new="""negativeButton.addEventListener('click', () => {
  const file = selectedFiles()[0] ?? state.selectedFile;
  if (file && /\\.arw$/i.test(file.fileName)) openNegativeConverterFromArw(file.id, file.fileName);
  else openNegativeConverter();
});"""
if old not in main:sys.exit('AVBRUTT: negativknapp mangler. Ingen filer endret')
main=main.replace(old,new,1)
main="import { openNegativeConverterFromArw } from './negative/negativeConverter';\n"+main
for path,text in [(p,s),(m,main)]:
 b=path.with_name(path.name+'.for-negativ-arw')
 if not b.exists():shutil.copy2(path,b)
 path.write_text(text,encoding='utf-8')
 print('Oppdatert:',path.relative_to(root))
