# Attribution for Film Profile Data

The digitized characteristic curve data (`invDLogE`, `dMin`, `dMax`, `logHSpan`) and the source dye absorption spectra used to derive `unmixMatrix` (Schema v2) in this directory are derived from:

- **Film Scan Calibration** by **OwlMightyCh**
- **License:** Creative Commons Attribution 4.0 International (**CC BY 4.0**) — https://creativecommons.org/licenses/by/4.0/
- **Source:** https://github.com/OwlMightyCh/film-scan-calibration

## Modifications Made for Skimre
- Extracted only the characteristic curve arrays (`log_exposure` and `statusM_density` / `density`).
- Subtracted each channel's minimum density (`D-min`) to obtain net density above base.
- Enforced strictly non-decreasing density and resampled each channel to 41 evenly spaced inverse lookup points `[netDensity, relativeLogExposure]`.
- Computed `unmixMatrix` (row-normalized 3×3 spectral cross-talk inverse, generated reproducibly via `scripts/compute_dye_unmix.py`) from the CC BY 4.0 `*_dye_density.json` curves integrated against a generic 5200 K Planckian broadband white LED and generic Gaussian RGB Bayer bands. **No third-party camera spectral sensitivity files from `data/cameras/` were used or redistributed.**
- The manufacturers' original datasheets (Kodak, Kodak Alaris, Fujifilm) remain copyright of their respective owners and are not redistributed here.
