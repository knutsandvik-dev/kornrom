//! ALL unsafe kode for LibRaw ligger her. Resten av appen bruker kun `Processor`.

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::Path;
use std::ptr::NonNull;

use super::RawError;

// ---- C-ABI (må matche kornrom_libraw_shim.cpp) ----

#[repr(C)]
#[derive(Clone, Copy)]
pub(super) struct KrMeta {
    pub timestamp: i64,
    pub width: i32,
    pub height: i32,
    pub raw_width: i32,
    pub raw_height: i32,
    pub flip: i32,
    pub iso: f32,
    pub shutter: f32,
    pub aperture: f32,
    pub focal_len: f32,
    pub cam_mul: [f32; 4],
    pub make: [c_char; 64],
    pub model: [c_char; 64],
    pub lens: [c_char; 128],
    pub local_time: [i32; 6],
    pub fuji_film_mode: i32,
    pub black: u32,
    pub cblack: [u32; 4],
    pub maximum: u32,
    pub data_maximum: u32,
    pub colors: i32,
    pub rgb_cam: [f32; 12],
}

#[repr(C)]
struct KrDecodeParams {
    half_size: i32,
    demosaic: i32,
    highlight: i32,
    white_balance: i32,
    output_color: i32,
}

#[repr(C)]
#[derive(Default)]
struct KrImageInfo {
    width: i32,
    height: i32,
    colors: i32,
    bits: i32,
}

#[repr(C)]
#[derive(Default)]
struct KrThumbInfo {
    format: i32,
    width: i32,
    height: i32,
    colors: i32,
    bits: i32,
    data_size: u64,
}

extern "C" {
    fn kr_new() -> *mut c_void;
    fn kr_free(ctx: *mut c_void);
    fn kr_open_buffer(ctx: *mut c_void, data: *const c_void, len: usize) -> c_int;
    fn kr_open_file(ctx: *mut c_void, utf8_path: *const c_char) -> c_int;
    fn kr_get_meta(ctx: *mut c_void, out: *mut KrMeta) -> c_int;
    fn kr_process(ctx: *mut c_void, params: *const KrDecodeParams, out: *mut KrImageInfo) -> c_int;
    fn kr_copy_image_u16(ctx: *mut c_void, dst: *mut u16, len: usize) -> c_int;
    fn kr_unpack_thumb(ctx: *mut c_void, out: *mut KrThumbInfo) -> c_int;
    fn kr_unpack_thumb_min_side(ctx: *mut c_void, min_side: i32, out: *mut KrThumbInfo) -> c_int;
    fn kr_copy_thumb(ctx: *mut c_void, dst: *mut u8, len: usize) -> c_int;
    fn kr_strerror(code: c_int) -> *const c_char;
    fn kr_version() -> *const c_char;
    fn kr_set_threads(n: c_int);
    fn kr_max_threads() -> c_int;
}

/// Øvre grense for innebygd forhåndsvisning (beskytter mot korrupte filer).
const MAX_THUMB_BYTES: usize = 256 * 1024 * 1024;

// ---- Trygge hjelpere ----

fn cstr_to_string(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    // SAFETY: LibRaw returnerer pekere til statiske, nullterminerte strenger.
    unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned()
}

/// Leser en nullterminert C-streng fra en fast array (uten unsafe).
pub(super) fn array_to_string(arr: &[c_char]) -> String {
    let bytes: Vec<u8> = arr.iter().take_while(|&&c| c != 0).map(|&c| c as u8).collect();
    String::from_utf8_lossy(&bytes).trim().to_string()
}

fn check(code: c_int) -> Result<(), RawError> {
    if code == 0 {
        Ok(())
    } else {
        // SAFETY: kr_strerror er ren og returnerer statisk streng.
        let message = cstr_to_string(unsafe { kr_strerror(code) });
        Err(RawError::LibRaw { code, message })
    }
}

pub(super) fn version() -> String {
    // SAFETY: statisk streng fra LibRaw.
    cstr_to_string(unsafe { kr_version() })
}

pub(super) struct ProcessedInfo {
    pub width: u32,
    pub height: u32,
}

pub(super) enum ThumbData {
    Jpeg(Vec<u8>),
    Bitmap { width: u32, height: u32, colors: i32, bits: i32, data: Vec<u8> },
}

/// Eier en LibRaw-instans og eventuelt bufferen den leser fra. Frigjøres i Drop.
pub(super) struct Processor {
    ctx: NonNull<c_void>,
    // Ved open_buffer leser LibRaw direkte fra denne; den må leve like lenge som ctx.
    buf: Vec<u8>,
}

// SAFETY: LibRaw-instansen eies eksklusivt av Processor og brukes kun fra én tråd om gangen
// (&mut self på alle muterende kall). Den kan trygt flyttes mellom tråder.
unsafe impl Send for Processor {}

impl Processor {
    fn new_ctx(buf: Vec<u8>) -> Result<Self, RawError> {
        // SAFETY: kr_new returnerer enten gyldig peker eller null.
        let raw = unsafe { kr_new() };
        let ctx = NonNull::new(raw).ok_or(RawError::OutOfMemory)?;
        Ok(Processor { ctx, buf })
    }

    pub fn open(buf: Vec<u8>) -> Result<Self, RawError> {
        if buf.is_empty() {
            return Err(RawError::EmptyFile);
        }
        let processor = Self::new_ctx(buf)?;
        // SAFETY: ctx gyldig, buf lever i self og flyttes ikke på heapen.
        let rc = unsafe {
            kr_open_buffer(processor.ctx.as_ptr(), processor.buf.as_ptr().cast(), processor.buf.len())
        };
        check(rc)?;
        Ok(processor)
    }

    pub fn open_file(path: &Path) -> Result<Self, RawError> {
        let utf8 = path.to_str().ok_or_else(|| RawError::InvalidPath(path.to_path_buf()))?;
        let c_path = CString::new(utf8).map_err(|_| RawError::InvalidPath(path.to_path_buf()))?;
        let processor = Self::new_ctx(Vec::new())?;
        // SAFETY: ctx gyldig, c_path er nullterminert og lever under kallet.
        let rc = unsafe { kr_open_file(processor.ctx.as_ptr(), c_path.as_ptr()) };
        check(rc)?;
        Ok(processor)
    }

    pub fn metadata(&self) -> Result<KrMeta, RawError> {
        // SAFETY: KrMeta består kun av heltall, flyttall og arrays; alt-null er gyldig.
        let mut meta: KrMeta = unsafe { std::mem::zeroed() };
        // SAFETY: ctx gyldig, meta er skrivbar og har samme layout som i C.
        check(unsafe { kr_get_meta(self.ctx.as_ptr(), &mut meta) })?;
        Ok(meta)
    }

    pub fn process(&mut self, half_size: bool, demosaic: i32) -> Result<ProcessedInfo, RawError> {
        self.process_with_raw_options(half_size, demosaic, 0, 0, 1)
    }

    pub fn process_with_raw_options(
        &mut self, half_size: bool, demosaic: i32, highlight: i32, white_balance: i32, output_color: i32,
    ) -> Result<ProcessedInfo, RawError> {
        let params = KrDecodeParams {
            half_size: i32::from(half_size), demosaic,
            highlight: if highlight == 2 || highlight == 3 { highlight } else { 0 },
            white_balance: if white_balance == 1 || white_balance == 2 { white_balance } else { 0 },
            output_color: if output_color == 0 || output_color == 4 || output_color == 8 { output_color } else { 1 },
        };
        let mut info = KrImageInfo::default();
        // SAFETY: ctx gyldig, params/info er gyldige pekere for kallets varighet.
        check(unsafe { kr_process(self.ctx.as_ptr(), &params, &mut info) })?;
        if info.colors != 3 || info.bits != 16 {
            return Err(RawError::UnexpectedFormat { colors: info.colors, bits: info.bits });
        }
        let width = u32::try_from(info.width).map_err(|_| RawError::InvalidSize)?;
        let height = u32::try_from(info.height).map_err(|_| RawError::InvalidSize)?;
        if width == 0 || height == 0 {
            return Err(RawError::InvalidSize);
        }
        Ok(ProcessedInfo { width, height })
    }

    /// Kopierer siste prosesserte bilde (RGB, u16, interleaved).
    pub fn copy_rgb16(&self, info: &ProcessedInfo) -> Result<Vec<u16>, RawError> {
        let len = (info.width as usize)
            .checked_mul(info.height as usize)
            .and_then(|n| n.checked_mul(3))
            .ok_or(RawError::InvalidSize)?;
        let mut data = vec![0u16; len];
        // SAFETY: data har plass til nøyaktig `len` elementer; shim validerer lengden.
        check(unsafe { kr_copy_image_u16(self.ctx.as_ptr(), data.as_mut_ptr(), len) })?;
        Ok(data)
    }

    /// Henter innebygd forhåndsvisning.
    pub fn thumbnail(&mut self) -> Result<ThumbData, RawError> {
        self.thumbnail_with_min_side(None)
    }

    /// Henter minste innebygde JPEG-forhåndsvisning >= `min_side` piksler (raskere fra minnekort).
    pub fn thumbnail_fast(&mut self, min_side: u32) -> Result<ThumbData, RawError> {
        self.thumbnail_with_min_side(Some(min_side))
    }

    fn thumbnail_with_min_side(&mut self, min_side: Option<u32>) -> Result<ThumbData, RawError> {
        let mut info = KrThumbInfo::default();
        // SAFETY: ctx gyldig, info er skrivbar.
        let rc = match min_side {
            Some(side) => unsafe { kr_unpack_thumb_min_side(self.ctx.as_ptr(), side.min(i32::MAX as u32) as i32, &mut info) },
            None => unsafe { kr_unpack_thumb(self.ctx.as_ptr(), &mut info) },
        };
        check(rc)?;
        let len = usize::try_from(info.data_size).map_err(|_| RawError::InvalidSize)?;
        if len == 0 || len > MAX_THUMB_BYTES {
            return Err(RawError::InvalidSize);
        }
        let mut data = vec![0u8; len];
        // SAFETY: data har plass til nøyaktig `len` byte; shim validerer lengden.
        check(unsafe { kr_copy_thumb(self.ctx.as_ptr(), data.as_mut_ptr(), len) })?;
        match info.format {
            1 => Ok(ThumbData::Jpeg(data)),
            2 => Ok(ThumbData::Bitmap {
                width: u32::try_from(info.width).map_err(|_| RawError::InvalidSize)?,
                height: u32::try_from(info.height).map_err(|_| RawError::InvalidSize)?,
                colors: info.colors,
                bits: info.bits,
                data,
            }),
            _ => Err(RawError::UnexpectedFormat { colors: info.colors, bits: info.bits }),
        }
    }
}

impl Drop for Processor {
    fn drop(&mut self) {
        // SAFETY: ctx ble opprettet av kr_new og frigjøres nøyaktig én gang.
        unsafe { kr_free(self.ctx.as_ptr()) };
    }
}

/// Antall OpenMP-tråder LibRaw kan bruke i tråden som kaller (gjelder bare denne tråden).
pub(super) fn set_threads(n: i32) {
    // SAFETY: setter bare en OpenMP-innstilling; ingen pekere.
    unsafe { kr_set_threads(n) }
}

pub(super) fn max_threads() -> i32 {
    // SAFETY: ren spørring.
    unsafe { kr_max_threads() }
}
