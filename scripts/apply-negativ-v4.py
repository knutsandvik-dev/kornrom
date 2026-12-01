#!/usr/bin/env python3
"""Negative v4 phase 1: per-channel RGB midtone correction. Requires v3.1."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/negative/negativeConverter.ts'
if not p.exists() or not (root/'src/negative/negativeCurves.ts').exists():sys.exit('FEIL: negativmodul eller negativeCurves.ts mangler')
s=p.read_text(encoding='utf-8')
if 'adjustRgbMidtones' in s:print('Negativ v4 allerede installert');sys.exit(0)
changes=[
("import './negativeCrop31.css';", "import './negativeCrop31.css';\nimport { adjustRgbMidtones, type RGBShift } from './negativeCurves';"),
("  const geometry: Geometry = { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 };", """  const rgbShifts: RGBShift = [0, 0, 0];
  const rgbGroup = document.createElement('fieldset');
  rgbGroup.className = 'kr-negative-rgb';
  const legend = document.createElement('legend'); legend.textContent = 'RGB-mellomtoner';
  rgbGroup.append(legend);
  (['Rød', 'Grønn', 'Blå'] as const).forEach((name, i) => {
    const label = document.createElement('label'); label.textContent = name;
    const input = document.createElement('input'); input.type = 'range';
    input.min = '-100'; input.max = '100'; input.step = '1'; input.value = '0';
    const output = document.createElement('output'); output.textContent = '0';
    input.addEventListener('input', () => {
      rgbShifts[i] = Number(input.value) / 100;
      output.textContent = input.value; schedule();
    });
    label.append(input, output); rgbGroup.append(label);
  });
  const geometry: Geometry = { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 };"""),
("baseText, controls, geomControls, cropBar", "baseText, controls, rgbGroup, geomControls, cropBar"),
("      const balanced = balancePositive(converted, Number(balanceStrength.value) / 100);", "      const balanced = adjustRgbMidtones(balancePositive(converted, Number(balanceStrength.value) / 100), rgbShifts);"),
]
errors=[]
for a,b in changes:
 if s.count(a)!=1:errors.append(f'{s.count(a)} treff for {a[:70]}')
 else:s=s.replace(a,b,1)
if errors:sys.exit('AVBRUTT uten endringer:\n'+'\n'.join(errors))
b=p.with_name(p.name+'.for-negativ-v4')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/negative/negativeConverter.ts; backup:',b.name)
