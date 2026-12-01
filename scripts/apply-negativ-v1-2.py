#!/usr/bin/env python3
"""Fix Sony ARW preview f16 decoding in negative converter. Idempotent."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src/negative/negativeConverter.ts'
if not p.is_file(): sys.exit('FEIL: src/negative/negativeConverter.ts mangler')
try: text=p.read_text(encoding='utf-8')
except UnicodeDecodeError: sys.exit('AVBRUTT: filen er ikke UTF-8')
if 'function float16ToNumber(' in text:
 print('Float16-rettelsen er allerede installert.');sys.exit(0)
anchor="import './negativeConverter.css';"
old='const linear = Math.max(0, Math.min(1, Number(pixels[i * 4 + c])));'
if text.count(anchor)!=1 or text.count(old)!=1:
 sys.exit('AVBRUTT: Finner ikke forventet kode fra negativ ARW v1.1. Ingen filer endret.')
function='''
/** Convert IEEE 754 binary16 bit pattern from KRP1 to a JavaScript number. */
function float16ToNumber(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 0x1f;
  const fraction = bits & 0x03ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}
'''
text=text.replace(anchor,anchor+'\n'+function,1)
text=text.replace(old,'''const value = float16ToNumber(pixels[i * 4 + c]);
            const linear = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;''',1)
backup=p.with_name(p.name+'.for-negativ-v1-2')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(text,encoding='utf-8')
print('Oppdatert src/negative/negativeConverter.ts. Backup:',backup.name)
