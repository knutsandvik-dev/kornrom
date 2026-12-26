# Attribution for Film Profile Data

The digitized characteristic curve data (`invDLogE`, `dMin`, `dMax`, `logHSpan`) in this directory is derived from:

- **Film Scan Calibration** by **OwlMightyCh**
- **License:** Creative Commons Attribution 4.0 International (**CC BY 4.0**) — https://creativecommons.org/licenses/by/4.0/
- **Source:** https://github.com/OwlMightyCh/film-scan-calibration

## Modifications Made for Skimre
- Extracted only the characteristic curve arrays (`log_exposure` and `statusM_density` / `density`).
- Subtracted each channel's minimum density (`D-min`) to obtain net density above base.
- Enforced strictly non-decreasing density and resampled each channel to 41 evenly spaced inverse lookup points `[netDensity, relativeLogExposure]`.
- The manufacturers' original datasheets (Kodak, Kodak Alaris, Fujifilm) remain copyright of their respective owners and are not redistributed here.
