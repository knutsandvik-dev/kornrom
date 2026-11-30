#!/usr/bin/env python3
"""Kornrom 30B: RAW-parameterstotte i Rust og LibRaw C++.
Sikker, idempotent patch. Endrer ingen filer dersom forventede markorer mangler.
Standard: kamera-WB og highlight=0, identisk med gammel oppforsel.
"""
from pathlib import Path
import shutil, sys
root = Path(__file__).resolve().parent.parent
cpp = 'src-tauri/src/raw/kornrom_libraw_shim.cpp'
ffi = 'src-tauri/src/raw/ffi.rs'
raw = 'src-tauri/src/raw/mod.rs'

changes = {
 cpp: [
  ('int32_t white_balance;', '    int32_t demosaic; // LibRaw user_qual: 3 = AHD, 4 = DCB',
   '    int32_t demosaic; // LibRaw user_qual: 3 = AHD, 4 = DCB\n    int32_t highlight; // 0 = av, 1 = bland, 3 = rekonstruksjon\n    int32_t white_balance; // 0 = kamera, 1 = auto'),
  ('o.highlight = (params->highlight == 1', '        o.highlight = 0;',
   '        o.highlight = (params->highlight == 1 || params->highlight == 3) ? params->highlight : 0;'),
  ('o.use_camera_wb = params->white_balance == 0 ? 1 : 0;', '        o.use_camera_wb = 1;',
   '        o.use_camera_wb = params->white_balance == 0 ? 1 : 0;'),
  ('o.use_auto_wb = params->white_balance == 1 ? 1 : 0;', '        o.use_auto_wb = 0;',
   '        o.use_auto_wb = params->white_balance == 1 ? 1 : 0;'),
 ],
 ffi: [
  ('    white_balance: i32,', '    demosaic: i32,\n}',
   '    demosaic: i32,\n    highlight: i32,\n    white_balance: i32,\n}'),
  ('pub fn process_with_raw_options(', '    pub fn process(&mut self, half_size: bool, demosaic: i32) -> Result<ProcessedInfo, RawError> {\n'
   '        let params = KrDecodeParams { half_size: i32::from(half_size), demosaic };',
   '''    pub fn process(&mut self, half_size: bool, demosaic: i32) -> Result<ProcessedInfo, RawError> {
        self.process_with_raw_options(half_size, demosaic, 0, 0)
    }

    pub fn process_with_raw_options(
        &mut self, half_size: bool, demosaic: i32, highlight: i32, white_balance: i32,
    ) -> Result<ProcessedInfo, RawError> {
        let params = KrDecodeParams {
            half_size: i32::from(half_size), demosaic,
            highlight: if highlight == 1 || highlight == 3 { highlight } else { 0 },
            white_balance: if white_balance == 1 { 1 } else { 0 },
        };'''),
 ],
 raw: [
  ('pub enum HighlightMode {', '#[derive(Debug, Clone, Copy, Default)]\npub struct DecodeOptions {',
   '''/// LibRaw highlight modes; old images retain Off by default.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum HighlightMode { #[default] Off, Blend, Reconstruct }
impl HighlightMode {
    fn as_libraw(self) -> i32 { match self { Self::Off => 0, Self::Blend => 1, Self::Reconstruct => 3 } }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum WhiteBalanceMode { #[default] Camera, Auto }
impl WhiteBalanceMode { fn as_libraw(self) -> i32 { match self { Self::Camera => 0, Self::Auto => 1 } } }

#[derive(Debug, Clone, Copy, Default)]
pub struct DecodeOptions {'''),
  ('    pub highlight: HighlightMode,', '    pub demosaic: Demosaic,\n}',
   '    pub demosaic: Demosaic,\n    pub highlight: HighlightMode,\n    pub white_balance: WhiteBalanceMode,\n}'),
  ('options.highlight.as_libraw(), options.white_balance.as_libraw(),',
   '    let info = processor.process(options.half_size, options.demosaic.libraw_quality())?;',
   '''    let info = processor.process_with_raw_options(
        options.half_size, options.demosaic.libraw_quality(),
        options.highlight.as_libraw(), options.white_balance.as_libraw(),
    )?;'''),
  ('pub fn decode_buffer_for_target_with_options(', 'pub fn decode_buffer_for_target(\n',
   '''/// Decode for preview/export using explicit RAW choices.
/// The legacy function below keeps the old defaults for existing callers.
pub fn decode_buffer_for_target_with_options(
    buf: Vec<u8>, target_long_side: Option<u32>, options: DecodeOptions,
) -> Result<RawImage, RawError> {
    let mut processor = ffi::Processor::open(buf)?;
    let metadata = convert_meta(&processor.metadata()?);
    let half_size = target_long_side.is_some_and(|target| {
        let long = metadata.width.max(metadata.height);
        long > 0 && long / 2 >= target
    });
    let info = processor.process_with_raw_options(
        half_size, options.demosaic.libraw_quality(),
        options.highlight.as_libraw(), options.white_balance.as_libraw(),
    )?;
    let data = processor.copy_rgb16(&info)?;
    Ok(RawImage { width: info.width, height: info.height, data, metadata })
}

pub fn decode_buffer_for_target(
'''),
 ],
}

errors=[]; outputs={}
for rel, edits in changes.items():
    p=root/rel
    if not p.is_file(): errors.append(f'{rel}: mangler'); continue
    text=p.read_text(encoding='utf-8')
    for marker, old, new in edits:
        if marker in text: continue
        if old not in text: errors.append(f'{rel}: fant ikke {old[:75]!r}'); continue
        text=text.replace(old,new,1)
    outputs[p]=text
if errors:
    print('AVBRUTT. Ingen filer endret. Send denne meldingen:')
    for e in errors: print(' -',e)
    sys.exit(1)
for p,text in outputs.items():
    if text==p.read_text(encoding='utf-8'): continue
    b=p.with_name(p.name+'.for-trinn30b')
    if not b.exists(): shutil.copy2(p,b)
    p.write_text(text,encoding='utf-8')
    print('Oppdatert:',p.relative_to(root))
print('Kjernen for trinn 30B er installert. Kjor cargo check for kontroll.')
