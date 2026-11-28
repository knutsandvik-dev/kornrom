//! ALL unsafe kode for LibRaw ligger her. Resten av appen bruker kun `Processor`.

use std::ffi::{c_char, c_int, c_void, CStr};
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
}

#[repr(C)]
struct KrDecodeParams {
    half_size: i32,
    demosaic: i32,
}

#[repr(C)]
#[derive(Default)]
struct KrImageInfo {
    width: i32,
    height: i32,
    colors: i32,
    bits: i32,
}

extern "C" {
    fn kr_new() -> *mut c_void;
    fn kr_free(ctx: *mut c_void);
    fn kr_open_buffer(ctx: *mut c_void, data: *const c_void, len: usize) -> c_int;
    fn kr_get_meta(ctx: *mut c_void, out: *mut KrMeta) -> c_int;
    fn kr_process(ctx: *mut c_void, params: *const KrDecodeParams, out: *mut KrImageInfo) -> c_int;
    fn kr_copy_image_u16(ctx: *mut c_void, dst: *mut u16, len: usize) -> c_int;
    fn kr_strerror(code: c_int) -> *const c_char;
    fn kr_version() -> *const c_char;
}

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

/// Eier en LibRaw-instans og bufferen den leser fra. Frigjøres i Drop.
pub(super) struct Processor {
    ctx: NonNull<c_void>,
    // LibRaw leser direkte fra denne bufferen; den må leve like lenge som ctx.
    buf: Vec<u8>,
}

// SAFETY: LibRaw-instansen eies eksklusivt av Processor og brukes kun fra én tråd om gangen
// (&mut self på alle muterende kall). Den kan trygt flyttes mellom tråder.
unsafe impl Send for Processor {}

impl Processor {
    pub fn open(buf: Vec<u8>) -> Result<Self, RawError> {
        if buf.is_empty() {
            return Err(RawError::EmptyFile);
        }
        // SAFETY: kr_new returnerer enten gyldig peker eller null.
        let raw = unsafe { kr_new() };
        let ctx = NonNull::new(raw).ok_or(RawError::OutOfMemory)?;
        let processor = Processor { ctx, buf };
        // SAFETY: ctx er gyldig, buf lever i self og flyttes ikke på heapen.
        let rc = unsafe {
            kr_open_buffer(processor.ctx.as_ptr(), processor.buf.as_ptr().cast(), processor.buf.len())
        };
        check(rc)?; // ved feil droppes processor og ctx frigjøres
        Ok(processor)
    }

    pub fn metadata(&self) -> Result<KrMeta, RawError> {
        // SAFETY: KrMeta består kun av heltall, flyttall og char-arrays; alt-null er gyldig.
        let mut meta: KrMeta = unsafe { std::mem::zeroed() };
        // SAFETY: ctx gyldig, meta er skrivbar og har samme layout som i C.
        check(unsafe { kr_get_meta(self.ctx.as_ptr(), &mut meta) })?;
        Ok(meta)
    }

    pub fn process(&mut self, half_size: bool, demosaic: i32) -> Result<ProcessedInfo, RawError> {
        let params = KrDecodeParams { half_size: i32::from(half_size), demosaic };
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
}

impl Drop for Processor {
    fn drop(&mut self) {
        // SAFETY: ctx ble opprettet av kr_new og frigjøres nøyaktig én gang.
        unsafe { kr_free(self.ctx.as_ptr()) };
    }
}
