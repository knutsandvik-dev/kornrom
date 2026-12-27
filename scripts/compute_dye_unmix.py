#!/usr/bin/env python3
"""
Computes per-stock 3x3 dye cross-talk unmixing matrices from CC BY 4.0
per-layer spectral dye density curves (OwlMightyCh/film-scan-calibration)
and updates src/negative/profiles/*.json (Schema v2).

Model:
- Broadband white LED approximation: smooth 5200K blackbody SPD (400-700 nm).
- Generic consumer Bayer camera bands: Gaussian R(605 nm, s=26), G(540 nm, s=25), B(455 nm, s=22).
- NOTE: No proprietary third-party camera SSFs are used or redistributed.
  Each film's normalized dye curves (C, M, Y) are weighted by LED * camera SSF
  to form the forward channel cross-talk matrix A (3x3, column-normalized to peak=1),
  then inverted and row-normalized (row sum = 1.0) so neutral grays stay exact.
- Usage:
    python3 scripts/compute_dye_unmix.py /tmp/fsc_dyes
"""
import json
import math
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROFILES_DIR = ROOT / "src" / "negative" / "profiles"

MAPPING = [
    ("kodak-ultramax-400.json", "Ultramax400_dye_density.json"),
    ("kodak-portra-160.json", "Portra160_dye_density.json"),
    ("kodak-portra-400.json", "Portra400_dye_density.json"),
    ("kodak-portra-800.json", "Portra800_dye_density.json"),
    ("kodak-gold-200.json", "Gold200_dye_density.json"),
    ("kodak-ektar-100.json", "Ektar100_dye_density.json"),
    ("fujifilm-superia-400.json", "SuperiaPremium400_dye_density.json"),
    ("kodak-vision3-250d.json", "Vision3_250D_dye_density.json"),
]


def planck_spd(wl_nm: float, temp_k: float = 5200.0) -> float:
    wl = wl_nm * 1e-9
    c1 = 3.741771e-16
    c2 = 1.438777e-2
    return c1 / (wl**5 * (math.exp(c2 / (wl * temp_k)) - 1.0))


def gauss(wl_nm: float, mu: float, sigma: float) -> float:
    z = (wl_nm - mu) / sigma
    return math.exp(-0.5 * z * z)


def invert_3x3(m):
    a, b, c = m[0]
    d, e, f = m[1]
    g, h, i = m[2]
    det = (
        a * (e * i - f * h)
        - b * (d * i - f * g)
        + c * (d * h - e * g)
    )
    if abs(det) < 1e-9:
        raise ValueError(f"Singular 3x3 matrix: det={det}")
    inv_det = 1.0 / det
    return [
        [(e * i - f * h) * inv_det, (c * h - b * i) * inv_det, (b * f - c * e) * inv_det],
        [(f * g - d * i) * inv_det, (a * i - c * g) * inv_det, (c * d - a * f) * inv_det],
        [(d * h - e * g) * inv_det, (b * g - a * h) * inv_det, (a * e - b * d) * inv_det],
    ]


def mat_norm_fro(m) -> float:
    return math.sqrt(sum(v * v for row in m for v in row))


def compute_matrix(dye_data: dict):
    curves = dye_data["shared_full_curves"]
    wls = curves["wavelength_nm"]
    cyan = curves["cyan"]
    magenta = curves["magenta"]
    yellow = curves["yellow"]

    # Broadband white LED (5200K) x generic RGB Bayer spectral windows
    cam_bands = [
        (605.0, 26.0),  # R channel reads mainly Cyan dye
        (540.0, 25.0),  # G channel reads mainly Magenta dye
        (455.0, 22.0),  # B channel reads mainly Yellow dye
    ]
    dyes = [cyan, magenta, yellow]

    # Forward density sensitivity A[cam_ch][dye_idx]
    A = [[0.0, 0.0, 0.0] for _ in range(3)]
    for ch, (mu, sig) in enumerate(cam_bands):
        w_sum = 0.0
        for idx, wl in enumerate(wls):
            if wl < 400 or wl > 700:
                continue
            if any(dyes[d_i][idx] is None for d_i in range(3)):
                continue
            # Slight IR/UV taper matching typical camera hot-mirror
            w = planck_spd(wl, 5200.0) * gauss(wl, mu, sig)
            w_sum += w
            for d_i in range(3):
                val = dyes[d_i][idx]
                A[ch][d_i] += w * max(0.0, float(val))
        for d_i in range(3):
            A[ch][d_i] /= max(1e-12, w_sum)

    # Normalize each column (dye) to unit sum or unit diagonal so A is dimensionless
    # Using column-normalized A keeps relative spectral leakage intact.
    for d_i in range(3):
        col_diag = max(1e-6, A[d_i][d_i])
        for ch in range(3):
            A[ch][d_i] /= col_diag

    # Invert forward cross-talk matrix A to unmix measured RGB density -> analytical CMY
    U = invert_3x3(A)

    # Row-normalize so every row sums to exactly 1.0 (preserves neutral gray densities!)
    U_norm = []
    for row in U:
        s = sum(row)
        U_norm.append([v / s for v in row])

    cond_est = mat_norm_fro(A) * mat_norm_fro(U)
    flat = [round(v, 5) for row in U_norm for v in row]
    # Re-balance diagonal slightly so float rounding keeps row sum exactly 1.0
    for r in range(3):
        off = flat[r * 3 + ((r + 1) % 3)] + flat[r * 3 + ((r + 2) % 3)]
        flat[r * 3 + r] = round(1.0 - off, 5)

    return flat, round(cond_est, 2), [[round(v, 4) for v in row] for row in A]


def main():
    if len(sys.argv) != 2:
        print("Usage: compute_dye_unmix.py <dir-with-dye-density-jsons>", file=sys.stderr)
        sys.exit(2)
    src_dir = pathlib.Path(sys.argv[1])
    for prof_name, dye_name in MAPPING:
        dye_path = src_dir / dye_name
        prof_path = PROFILES_DIR / prof_name
        dye_data = json.loads(dye_path.read_text(encoding="utf-8"))
        prof_data = json.loads(prof_path.read_text(encoding="utf-8"))
        flat, cond, fwd = compute_matrix(dye_data)
        prof_data["schemaVersion"] = 2
        prof_data["unmixMatrix"] = flat
        prof_data["unmixMeta"] = {
            "method": "broadband-5200k-gaussian-bayer-inverse",
            "illuminant": "Planck 5200K (400-700 nm)",
            "cameraModel": "Generic Gaussian Bayer R(605/26) G(540/25) B(455/22)",
            "sourceFile": dye_name,
            "license": "CC-BY-4.0",
            "conditionNumber": cond,
            "forwardCrossTalk": fwd,
            "note": "Model-based spectral approximation from surrogate-basis CC BY 4.0 dye curves; not a camera-specific IT8/ColorChecker ΔE2000 measurement.",
        }
        prof_path.write_text(json.dumps(prof_data, indent=2) + "\n", encoding="utf-8")
        print(f"{prof_name:28s} cond={cond:4.2f}  diag=({flat[0]:.3f}, {flat[4]:.3f}, {flat[8]:.3f})  off=[{flat[1]:+.3f},{flat[2]:+.3f} | {flat[3]:+.3f},{flat[5]:+.3f} | {flat[6]:+.3f},{flat[7]:+.3f}]")


if __name__ == "__main__":
    main()
