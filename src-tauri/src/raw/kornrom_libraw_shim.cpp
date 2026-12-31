// Tynn C-ABI rundt LibRaw. Rust ser bare disse funksjonene og egne, enkle structer,
// så vi slipper bindgen/libclang og er uavhengige av LibRaws interne struct-layout.
// Ingen C++-unntak får krysse grensen til Rust.

#include "libraw/libraw.h"

#include <cstdint>
#include <cstring>
#include <ctime>
#include <new>

#ifdef _OPENMP
#include <omp.h>
#endif
#include <string>

#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif

namespace {

struct KrCtx {
    LibRaw lr;
    libraw_processed_image_t *img = nullptr;
    libraw_processed_image_t *thumb = nullptr;
};

void copy_str(char *dst, size_t cap, const char *src) {
    std::memset(dst, 0, cap);
    if (src) std::strncpy(dst, src, cap - 1);
}

// LibRaw lager timestamp med mktime() (lokal tid). Vi gjør om tilbake til
// «veggklokke»-felter, slik at Rust kan lagre opptakstid uavhengig av tidssone.
bool to_local_tm(time_t ts, std::tm &out) {
#if defined(_WIN32)
    return localtime_s(&out, &ts) == 0;
#else
    return localtime_r(&ts, &out) != nullptr;
#endif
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
    int32_t local_time[6]; // år, måned (1–12), dag, time, minutt, sekund. år = 0 hvis ukjent.
    int32_t fuji_film_mode; // Fujifilm MakerNote FilmMode (0xFFFF = ikke satt / ikke Fujifilm).
    uint32_t black;
    uint32_t cblack[4];
    uint32_t maximum;
    uint32_t data_maximum;
    int32_t colors;
    float rgb_cam[12]; // row-major 3x4 camera-to-sRGB matrix from LibRaw
};

struct KrDecodeParams {
    int32_t half_size;
    int32_t demosaic; // LibRaw user_qual: 3 = AHD, 4 = DCB
    int32_t highlight; // 0 = av/clip, 2 = bland (blend_highlights), 3 = rekonstruksjon
    int32_t white_balance; // 0 = kamera, 1 = auto, 2 = nøytral (1,1,1,1 — ingen kamera-AWB-drift)
    int32_t output_color; // 0 = raw, 1 = sRGB (standard), 4 = ProPhoto D65, 8 = Rec.2020
};

struct KrImageInfo {
    int32_t width;
    int32_t height;
    int32_t colors;
    int32_t bits;
};

struct KrThumbInfo {
    int32_t format; // 1 = JPEG, 2 = bitmap, 0 = ukjent
    int32_t width;
    int32_t height;
    int32_t colors;
    int32_t bits;
    uint64_t data_size;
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
        if (ctx->thumb) LibRaw::dcraw_clear_mem(ctx->thumb);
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

// Åpner fil direkte (LibRaw leser bare de delene den trenger – mye raskere enn å lese hele filen
// når vi kun skal ha metadata og innebygd forhåndsvisning). Stien er UTF-8.
int kr_open_file(void *p, const char *utf8_path) {
    if (!p || !utf8_path) return LIBRAW_IO_ERROR;
    try {
        KrCtx *ctx = static_cast<KrCtx *>(p);
#if defined(_WIN32) && defined(LIBRAW_WIN32_UNICODEPATHS)
        int n = MultiByteToWideChar(CP_UTF8, 0, utf8_path, -1, nullptr, 0);
        if (n <= 0) return LIBRAW_IO_ERROR;
        std::wstring wide(static_cast<size_t>(n), L'\0');
        if (MultiByteToWideChar(CP_UTF8, 0, utf8_path, -1, &wide[0], n) <= 0) return LIBRAW_IO_ERROR;
        return ctx->lr.open_file(wide.c_str());
#else
        return ctx->lr.open_file(utf8_path);
#endif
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
        out->fuji_film_mode = static_cast<int32_t>(d.makernotes.fuji.FilmMode);
        out->black = static_cast<uint32_t>(d.color.black);
        for (int i = 0; i < 4; ++i) out->cblack[i] = static_cast<uint32_t>(d.color.cblack[i]);
        out->maximum = static_cast<uint32_t>(d.color.maximum);
        out->data_maximum = static_cast<uint32_t>(d.color.data_maximum);
        out->colors = static_cast<int32_t>(d.idata.colors);
        for (int r = 0; r < 3; ++r)
            for (int c = 0; c < 4; ++c)
                out->rgb_cam[r * 4 + c] = d.color.rgb_cam[r][c];

        std::tm t{};
        if (d.other.timestamp > 0 && to_local_tm(d.other.timestamp, t)) {
            out->local_time[0] = t.tm_year + 1900;
            out->local_time[1] = t.tm_mon + 1;
            out->local_time[2] = t.tm_mday;
            out->local_time[3] = t.tm_hour;
            out->local_time[4] = t.tm_min;
            out->local_time[5] = t.tm_sec;
        }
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
        if (params->white_balance == 2) {
            // Fast kameraspesifikk D65/dagslysbalanse (pre_mul): ingen bilde-til-bilde AWB-hopp på rullen,
            // men bevarer sensorbalanse så sRGB rgb_cam ikke nuller ut blå-/rødkanal til 0.0.
            o.use_camera_wb = 0;
            o.use_auto_wb = 0;
            const libraw_colordata_t &col = ctx->lr.imgdata.color;
            if (col.pre_mul[0] > 0.0f && col.pre_mul[1] > 0.0f && col.pre_mul[2] > 0.0f) {
                o.user_mul[0] = col.pre_mul[0];
                o.user_mul[1] = col.pre_mul[1];
                o.user_mul[2] = col.pre_mul[2];
                o.user_mul[3] = col.pre_mul[3] > 0.0f ? col.pre_mul[3] : col.pre_mul[1];
            } else {
                o.user_mul[0] = 0.0f;
                o.user_mul[1] = 0.0f;
                o.user_mul[2] = 0.0f;
                o.user_mul[3] = 0.0f;
            }
            // Hindre bildespesifikk auto-nedskalering av hvittpunkt på negativer.
            o.adjust_maximum_thr = 0.0f;
            ctx->lr.imgdata.rawparams.options |= LIBRAW_RAWOPTIONS_CAMERAWB_FALLBACK_TO_DAYLIGHT;
        } else {
            o.use_camera_wb = params->white_balance == 0 ? 1 : 0;
            o.use_auto_wb = params->white_balance == 1 ? 1 : 0;
            o.user_mul[0] = 0.0f;
            o.user_mul[1] = 0.0f;
            o.user_mul[2] = 0.0f;
            o.user_mul[3] = 0.0f;
            if (o.use_camera_wb == 1) {
                ctx->lr.imgdata.rawparams.options |= LIBRAW_RAWOPTIONS_CAMERAWB_FALLBACK_TO_DAYLIGHT;
            } else {
                ctx->lr.imgdata.rawparams.options &= ~LIBRAW_RAWOPTIONS_CAMERAWB_FALLBACK_TO_DAYLIGHT;
            }
        }
        o.output_color = (params->output_color == 0 || params->output_color == 4 || params->output_color == 8)
            ? params->output_color
            : 1;
        o.gamm[0] = 1.0;
        o.gamm[1] = 1.0;
        o.no_auto_bright = 1;
        o.output_bps = 16;
        // LibRaw: 0 = clip, 1 = unclip (no blend), 2 = blend_highlights(), 3+ = recover_highlights().
        o.highlight = (params->highlight == 2 || params->highlight == 3) ? params->highlight : 0;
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

// Pakker ut innebygd forhåndsvisning (vanligvis en stor JPEG) uten å dekode RAW-dataene.
int kr_unpack_thumb(void *p, KrThumbInfo *out) {
    if (!p || !out) return LIBRAW_UNSPECIFIED_ERROR;
    KrCtx *ctx = static_cast<KrCtx *>(p);
    try {
        std::memset(out, 0, sizeof(KrThumbInfo));
        int rc = ctx->lr.unpack_thumb();
        if (rc != LIBRAW_SUCCESS) return rc;

        if (ctx->thumb) {
            LibRaw::dcraw_clear_mem(ctx->thumb);
            ctx->thumb = nullptr;
        }
        int err = LIBRAW_SUCCESS;
        ctx->thumb = ctx->lr.dcraw_make_mem_thumb(&err);
        if (!ctx->thumb) return err != LIBRAW_SUCCESS ? err : LIBRAW_UNSPECIFIED_ERROR;

        const libraw_processed_image_t *t = ctx->thumb;
        out->format = t->type == LIBRAW_IMAGE_JPEG ? 1 : (t->type == LIBRAW_IMAGE_BITMAP ? 2 : 0);
        out->width = t->width;
        out->height = t->height;
        out->colors = t->colors;
        out->bits = t->bits;
        out->data_size = t->data_size;
        return LIBRAW_SUCCESS;
    } catch (const std::bad_alloc &) {
        return LIBRAW_UNSUFFICIENT_MEMORY;
    } catch (...) {
        return LIBRAW_UNSPECIFIED_ERROR;
    }
}

// Leser JPEG-dimensjoner fra SOF-markør uten å dekode hele bildet.
static bool kr_jpeg_dimensions(const uint8_t *data, size_t len, int32_t *w_out, int32_t *h_out) {
    if (!data || len < 4 || data[0] != 0xFF || data[1] != 0xD8) return false;
    size_t i = 2;
    while (i + 1 < len) {
        if (data[i] != 0xFF) {
            ++i;
            continue;
        }
        while (i < len && data[i] == 0xFF) ++i;
        if (i >= len) break;
        uint8_t marker = data[i++];
        if (marker == 0x00 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7)) {
            continue;
        }
        if (marker == 0xD8 || marker == 0xD9 || marker == 0xDA) {
            break;
        }
        if (i + 2 > len) break;
        uint16_t seg_len = (static_cast<uint16_t>(data[i]) << 8) | data[i + 1];
        if (seg_len < 2 || i + seg_len > len) break;
        bool is_sof = (marker >= 0xC0 && marker <= 0xCF) &&
                      marker != 0xC4 && marker != 0xC8 && marker != 0xCC;
        if (is_sof && seg_len >= 7) {
            int32_t h = (static_cast<int32_t>(data[i + 3]) << 8) | data[i + 4];
            int32_t w = (static_cast<int32_t>(data[i + 5]) << 8) | data[i + 6];
            if (w > 0 && h > 0) {
                *w_out = w;
                *h_out = h;
                return true;
            }
            return false;
        }
        i += seg_len;
    }
    return false;
}

// Velger den minste innebygde JPEG-forhåndsvisningen som minst er `min_side` piksler bred/høy
// (mye raskere over minnekort enn å lese fullstørrelse embedded JPEG på 3–8 MB).
// Faller tilbake til standard unpack_thumb() hvis ingen passende finnes.
int kr_unpack_thumb_min_side(void *p, int32_t min_side, KrThumbInfo *out) {
    if (!p || !out) return LIBRAW_UNSPECIFIED_ERROR;
    KrCtx *ctx = static_cast<KrCtx *>(p);
    try {
        std::memset(out, 0, sizeof(KrThumbInfo));
        const libraw_thumbnail_list_t &list = ctx->lr.imgdata.thumbs_list;
        const int32_t min_fallback_dim = (min_side > 0 && min_side < 256) ? min_side : 256;
        int best_idx = -1;
        unsigned best_len = 0;
        int fallback_idx = -1;
        unsigned fallback_len = 0;

        for (int i = 0; i < list.thumbcount && i < LIBRAW_THUMBNAIL_MAXCOUNT; ++i) {
            const libraw_thumbnail_item_t &it = list.thumblist[i];
            if (it.tlength == 0 || it.tformat != LIBRAW_INTERNAL_THUMBNAIL_JPEG) continue;
            int max_dim = it.twidth > it.theight ? it.twidth : it.theight;
            if (max_dim >= min_side) {
                if (best_idx < 0 || it.tlength < best_len) {
                    best_idx = i;
                    best_len = it.tlength;
                }
            } else if (it.tlength >= 8192 && it.tlength <= 450 * 1024 &&
                       (max_dim == 0 || max_dim >= min_fallback_dim)) {
                if (fallback_idx < 0 || it.tlength < fallback_len) {
                    fallback_idx = i;
                    fallback_len = it.tlength;
                }
            }
        }

        int chosen = best_idx >= 0 ? best_idx : fallback_idx;
        bool using_fallback = (best_idx < 0 && fallback_idx >= 0);
        int rc = (chosen >= 0) ? ctx->lr.unpack_thumb_ex(chosen) : ctx->lr.unpack_thumb();
        if (rc != LIBRAW_SUCCESS && chosen >= 0) {
            using_fallback = false;
            rc = ctx->lr.unpack_thumb();
        }
        if (rc != LIBRAW_SUCCESS) return rc;

        if (ctx->thumb) {
            LibRaw::dcraw_clear_mem(ctx->thumb);
            ctx->thumb = nullptr;
        }
        int err = LIBRAW_SUCCESS;
        ctx->thumb = ctx->lr.dcraw_make_mem_thumb(&err);
        if (!ctx->thumb) return err != LIBRAW_SUCCESS ? err : LIBRAW_UNSPECIFIED_ERROR;

        if (using_fallback) {
            int32_t dec_w = ctx->thumb->width;
            int32_t dec_h = ctx->thumb->height;
            if (ctx->thumb->type == LIBRAW_IMAGE_JPEG) {
                (void)kr_jpeg_dimensions(ctx->thumb->data, ctx->thumb->data_size, &dec_w, &dec_h);
            }
            int32_t dec_max = dec_w > dec_h ? dec_w : dec_h;
            if (dec_max < min_fallback_dim) {
                LibRaw::dcraw_clear_mem(ctx->thumb);
                ctx->thumb = nullptr;
                int fb_rc = ctx->lr.unpack_thumb();
                if (fb_rc != LIBRAW_SUCCESS) return fb_rc;
                err = LIBRAW_SUCCESS;
                ctx->thumb = ctx->lr.dcraw_make_mem_thumb(&err);
                if (!ctx->thumb) return err != LIBRAW_SUCCESS ? err : LIBRAW_UNSPECIFIED_ERROR;
            }
        }

        const libraw_processed_image_t *t = ctx->thumb;
        out->format = t->type == LIBRAW_IMAGE_JPEG ? 1 : (t->type == LIBRAW_IMAGE_BITMAP ? 2 : 0);
        out->width = t->width;
        out->height = t->height;
        out->colors = t->colors;
        out->bits = t->bits;
        out->data_size = t->data_size;
        return LIBRAW_SUCCESS;
    } catch (const std::bad_alloc &) {
        return LIBRAW_UNSUFFICIENT_MEMORY;
    } catch (...) {
        return LIBRAW_UNSPECIFIED_ERROR;
    }
}

int kr_copy_thumb(void *p, uint8_t *dst, size_t len) {
    if (!p || !dst) return LIBRAW_UNSPECIFIED_ERROR;
    const libraw_processed_image_t *t = static_cast<KrCtx *>(p)->thumb;
    if (!t || len != static_cast<size_t>(t->data_size)) return LIBRAW_UNSPECIFIED_ERROR;
    std::memcpy(dst, t->data, len);
    return LIBRAW_SUCCESS;
}

const char *kr_strerror(int code) { return LibRaw::strerror(code); }

// Trinn 10: antall OpenMP-tråder for tråden som kaller (OpenMP har innstillingen per tråd).
void kr_set_threads(int n) {
#ifdef _OPENMP
    if (n > 0) omp_set_num_threads(n);
#else
    (void)n;
#endif
}

int kr_max_threads() {
#ifdef _OPENMP
    return omp_get_max_threads();
#else
    return 1;
#endif
}

const char *kr_version() { return LibRaw::version(); }

} // extern "C"
