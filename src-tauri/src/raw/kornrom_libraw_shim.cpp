// Tynn C-ABI rundt LibRaw. Rust ser bare disse funksjonene og egne, enkle structer,
// så vi slipper bindgen/libclang og er uavhengige av LibRaws interne struct-layout.
// Ingen C++-unntak får krysse grensen til Rust.

#include "libraw/libraw.h"

#include <cstdint>
#include <cstring>
#include <new>

namespace {

struct KrCtx {
    LibRaw lr;
    libraw_processed_image_t *img = nullptr;
};

void copy_str(char *dst, size_t cap, const char *src) {
    std::memset(dst, 0, cap);
    if (src) std::strncpy(dst, src, cap - 1);
}

} // namespace

extern "C" {

// Må matche KrMeta i raw/ffi.rs nøyaktig.
struct KrMeta {
    int64_t timestamp;
    int32_t width;
    int32_t height;
    int32_t raw_width;
    int32_t raw_height;
    int32_t flip;
    float iso;
    float shutter;
    float aperture;
    float focal_len;
    float cam_mul[4];
    char make[64];
    char model[64];
    char lens[128];
};

struct KrDecodeParams {
    int32_t half_size;
    int32_t demosaic; // LibRaw user_qual: 3 = AHD, 4 = DCB
};

struct KrImageInfo {
    int32_t width;
    int32_t height;
    int32_t colors;
    int32_t bits;
};

void *kr_new() {
    try {
        return new (std::nothrow) KrCtx();
    } catch (...) {
        return nullptr;
    }
}

void kr_free(void *p) {
    if (!p) return;
    KrCtx *ctx = static_cast<KrCtx *>(p);
    try {
        if (ctx->img) LibRaw::dcraw_clear_mem(ctx->img);
        delete ctx;
    } catch (...) {
    }
}

int kr_open_buffer(void *p, const void *data, size_t len) {
    if (!p || !data || len == 0) return LIBRAW_IO_ERROR;
    try {
        return static_cast<KrCtx *>(p)->lr.open_buffer(const_cast<void *>(data), len);
    } catch (const std::bad_alloc &) {
        return LIBRAW_UNSUFFICIENT_MEMORY;
    } catch (...) {
        return LIBRAW_UNSPECIFIED_ERROR;
    }
}

int kr_get_meta(void *p, KrMeta *out) {
    if (!p || !out) return LIBRAW_UNSPECIFIED_ERROR;
    try {
        const libraw_data_t &d = static_cast<KrCtx *>(p)->lr.imgdata;
        std::memset(out, 0, sizeof(KrMeta));
        out->timestamp = static_cast<int64_t>(d.other.timestamp);
        out->width = d.sizes.width;
        out->height = d.sizes.height;
        out->raw_width = d.sizes.raw_width;
        out->raw_height = d.sizes.raw_height;
        out->flip = d.sizes.flip;
        out->iso = d.other.iso_speed;
        out->shutter = d.other.shutter;
        out->aperture = d.other.aperture;
        out->focal_len = d.other.focal_len;
        for (int i = 0; i < 4; ++i) out->cam_mul[i] = d.color.cam_mul[i];
        copy_str(out->make, sizeof(out->make), d.idata.make);
        copy_str(out->model, sizeof(out->model), d.idata.model);
        copy_str(out->lens, sizeof(out->lens), d.lens.Lens);
        return LIBRAW_SUCCESS;
    } catch (...) {
        return LIBRAW_UNSPECIFIED_ERROR;
    }
}

// Dekoder til lineær 16-bit RGB med sRGB/Rec.709-primærer, orientert riktig (flip anvendt).
int kr_process(void *p, const KrDecodeParams *params, KrImageInfo *out) {
    if (!p || !params || !out) return LIBRAW_UNSPECIFIED_ERROR;
    KrCtx *ctx = static_cast<KrCtx *>(p);
    try {
        libraw_output_params_t &o = ctx->lr.imgdata.params;
        o.use_camera_wb = 1;   // kamera-WB som utgangspunkt
        o.use_auto_wb = 0;
        o.output_color = 1;    // sRGB-primærer
        o.gamm[0] = 1.0;       // lineær kurve
        o.gamm[1] = 1.0;
        o.no_auto_bright = 1;  // ingen auto-lysstyrke
        o.output_bps = 16;
        o.highlight = 0;       // klipp høylys (rekonstruksjon kan komme senere)
        o.user_qual = params->demosaic;
        o.half_size = params->half_size ? 1 : 0;

        int rc = ctx->lr.unpack();
        if (rc != LIBRAW_SUCCESS) return rc;
        rc = ctx->lr.dcraw_process();
        if (rc != LIBRAW_SUCCESS) return rc;

        if (ctx->img) {
            LibRaw::dcraw_clear_mem(ctx->img);
            ctx->img = nullptr;
        }
        int err = LIBRAW_SUCCESS;
        ctx->img = ctx->lr.dcraw_make_mem_image(&err);
        if (!ctx->img) return err != LIBRAW_SUCCESS ? err : LIBRAW_UNSPECIFIED_ERROR;
        if (ctx->img->type != LIBRAW_IMAGE_BITMAP) return LIBRAW_UNSPECIFIED_ERROR;

        out->width = ctx->img->width;
        out->height = ctx->img->height;
        out->colors = ctx->img->colors;
        out->bits = ctx->img->bits;
        return LIBRAW_SUCCESS;
    } catch (const std::bad_alloc &) {
        return LIBRAW_UNSUFFICIENT_MEMORY;
    } catch (...) {
        return LIBRAW_UNSPECIFIED_ERROR;
    }
}

// Kopierer prosessert 16-bit bilde til dst (len = antall u16-elementer).
int kr_copy_image_u16(void *p, uint16_t *dst, size_t len) {
    if (!p || !dst) return LIBRAW_UNSPECIFIED_ERROR;
    KrCtx *ctx = static_cast<KrCtx *>(p);
    const libraw_processed_image_t *img = ctx->img;
    if (!img || img->bits != 16) return LIBRAW_UNSPECIFIED_ERROR;
    size_t expected = static_cast<size_t>(img->width) * img->height * img->colors;
    if (len != expected || img->data_size < expected * sizeof(uint16_t)) return LIBRAW_UNSPECIFIED_ERROR;
    std::memcpy(dst, img->data, expected * sizeof(uint16_t));
    return LIBRAW_SUCCESS;
}

const char *kr_strerror(int code) { return LibRaw::strerror(code); }

const char *kr_version() { return LibRaw::version(); }

} // extern "C"
