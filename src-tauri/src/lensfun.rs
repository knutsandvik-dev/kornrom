//! Ren Rust Lensfun-parser og objektivprofildatabase (ingen C-FFI eller eksterne XML-crates).
//!
//! Kombinerer innebygde profiler for populære objektiver med valgfri nedlasting av den
//! offisielle åpne Lensfun XML-databasen til `<app_data_dir>/lensfun/`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::Manager;

const LENSFUN_RAW_BASE: &str =
    "https://raw.githubusercontent.com/lensfun/lensfun/v0.3.4/data/db/";
const MIN_LENSFUN_XML_BYTES: usize = 64;
const MAX_LENSFUN_XML_BYTES: usize = 2_097_152;

/// Allowlist av offisielle Lensfun XML-filer som kan lastes ned.
const LENSFUN_DB_FILES: &[&str] = &[
    "mil-sony.xml",
    "mil-fujifilm.xml",
    "mil-canon.xml",
    "mil-nikon.xml",
    "mil-olympus.xml",
    "mil-panasonic.xml",
    "mil-leica.xml",
    "mil-pentax.xml",
    "mil-sigma.xml",
    "mil-tamron.xml",
    "slr-canon.xml",
    "slr-nikon.xml",
    "slr-sony.xml",
    "slr-sigma.xml",
    "slr-tamron.xml",
    "slr-pentax.xml",
    "compact-ricoh.xml",
    "compact-fujifilm.xml",
    "compact-sony.xml",
    "compact-leica.xml",
    "misc.xml",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DistortionSample {
    pub focal: f64,
    pub model: String,
    pub a: f64,
    pub b: f64,
    pub c: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcaSample {
    pub focal: f64,
    pub vr: f64,
    pub br: f64,
    pub vb: f64,
    pub bb: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VignetteSample {
    pub focal: f64,
    pub aperture: f64,
    pub k1: f64,
    pub k2: f64,
    pub k3: f64,
}

#[derive(Debug, Clone)]
pub struct LensProfile {
    pub maker: String,
    pub model: String,
    pub full_name: String,
    pub norm_name: String,
    pub tokens: Vec<String>,
    pub crop_factor: f64,
    pub distortion: Vec<DistortionSample>,
    pub tca: Vec<TcaSample>,
    pub vignetting: Vec<VignetteSample>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LensfunMatch {
    pub id: String,
    pub maker: String,
    pub model: String,
    pub focal_mm: f64,
    pub crop_factor: f64,
    /// ptlens distortion [a, b, c] (0,0,0 = identity)
    pub a: f64,
    pub b: f64,
    pub c: f64,
    /// poly3 TCA [vr, br, vb, bb] (1,0,1,0 = identity)
    pub tca_vr: f64,
    pub tca_br: f64,
    pub tca_vb: f64,
    pub tca_bb: f64,
    /// pa vignetting [k1, k2, k3] (0,0,0 = identity)
    pub vig_k1: f64,
    pub vig_k2: f64,
    pub vig_k3: f64,
    pub has_distortion: bool,
    pub has_tca: bool,
    pub has_vignetting: bool,
    pub score: f64,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LensfunListItem {
    pub id: String,
    pub maker: String,
    pub model: String,
    pub crop_factor: f64,
    pub has_distortion: bool,
    pub has_tca: bool,
    pub has_vignetting: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LensfunStatus {
    pub db_dir: String,
    pub downloaded_files: usize,
    pub lens_count: usize,
    pub builtin_only: bool,
}

/// Curated offline starter profiles so Lensfun works right out of the box on all OSes.
const BUILTIN_LENSFUN_XML: &str = r#"
<lensdatabase version="2">
  <lens>
    <maker>Sony</maker>
    <model>FE 24-70mm f/2.8 GM</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="24" a="0.015" b="-0.056" c="0.018"/>
      <distortion model="ptlens" focal="35" a="0.008" b="-0.022" c="0.009"/>
      <distortion model="ptlens" focal="50" a="0.004" b="-0.004" c="-0.004"/>
      <distortion model="ptlens" focal="70" a="-0.003" b="0.014" c="-0.006"/>
      <tca model="poly3" focal="24" br="-0.00018" vr="1.00045" bb="0.00022" vb="0.99962"/>
      <tca model="poly3" focal="70" br="-0.00009" vr="1.00022" bb="0.00012" vb="0.99978"/>
      <vignetting model="pa" focal="24" aperture="2.8" distance="1000" k1="-1.12" k2="0.48" k3="-0.12"/>
      <vignetting model="pa" focal="50" aperture="2.8" distance="1000" k1="-0.82" k2="0.34" k3="-0.08"/>
      <vignetting model="pa" focal="70" aperture="2.8" distance="1000" k1="-0.92" k2="0.38" k3="-0.09"/>
    </calibration>
  </lens>
  <lens>
    <maker>Sony</maker>
    <model>FE 35mm f/1.4 GM</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="35" a="0.004" b="-0.024" c="0.008"/>
      <tca model="poly3" focal="35" br="-0.00008" vr="1.00018" bb="0.00009" vb="0.99982"/>
      <vignetting model="pa" focal="35" aperture="1.4" distance="1000" k1="-1.32" k2="0.58" k3="-0.14"/>
      <vignetting model="pa" focal="35" aperture="2.8" distance="1000" k1="-0.72" k2="0.28" k3="-0.06"/>
    </calibration>
  </lens>
  <lens>
    <maker>Sony</maker>
    <model>FE 50mm f/1.8</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="50" a="0.003" b="-0.014" c="0.004"/>
      <tca model="poly3" focal="50" br="-0.00011" vr="1.00025" bb="0.00015" vb="0.99974"/>
      <vignetting model="pa" focal="50" aperture="1.8" distance="1000" k1="-1.18" k2="0.52" k3="-0.11"/>
      <vignetting model="pa" focal="50" aperture="4" distance="1000" k1="-0.45" k2="0.16" k3="-0.03"/>
    </calibration>
  </lens>
  <lens>
    <maker>Sony</maker>
    <model>FE 85mm f/1.8</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="85" a="-0.002" b="0.015" c="-0.005"/>
      <tca model="poly3" focal="85" br="-0.00005" vr="1.00012" bb="0.00007" vb="0.99985"/>
      <vignetting model="pa" focal="85" aperture="1.8" distance="1000" k1="-1.05" k2="0.44" k3="-0.10"/>
    </calibration>
  </lens>
  <lens>
    <maker>Fujifilm</maker>
    <model>XF 23mm f/1.4 R</model>
    <cropfactor>1.5</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="23" a="0.009" b="-0.028" c="0.009"/>
      <tca model="poly3" focal="23" br="-0.00014" vr="1.00032" bb="0.00016" vb="0.99971"/>
      <vignetting model="pa" focal="23" aperture="1.4" distance="1000" k1="-1.02" k2="0.42" k3="-0.10"/>
      <vignetting model="pa" focal="23" aperture="2.8" distance="1000" k1="-0.56" k2="0.21" k3="-0.04"/>
    </calibration>
  </lens>
  <lens>
    <maker>Fujifilm</maker>
    <model>XF 35mm f/1.4 R</model>
    <cropfactor>1.5</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="35" a="0.004" b="-0.014" c="0.005"/>
      <tca model="poly3" focal="35" br="-0.00007" vr="1.00018" bb="0.00009" vb="0.99982"/>
      <vignetting model="pa" focal="35" aperture="1.4" distance="1000" k1="-0.96" k2="0.39" k3="-0.09"/>
    </calibration>
  </lens>
  <lens>
    <maker>Fujifilm</maker>
    <model>XF 18-55mm f/2.8-4 R LM OIS</model>
    <cropfactor>1.5</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="18" a="0.019" b="-0.068" c="0.022"/>
      <distortion model="ptlens" focal="35" a="0.002" b="-0.006" c="0.003"/>
      <distortion model="ptlens" focal="55" a="-0.003" b="0.016" c="-0.006"/>
      <tca model="poly3" focal="18" br="-0.00021" vr="1.00048" bb="0.00024" vb="0.99958"/>
      <tca model="poly3" focal="55" br="-0.00006" vr="1.00015" bb="0.00009" vb="0.99984"/>
      <vignetting model="pa" focal="18" aperture="2.8" distance="1000" k1="-1.05" k2="0.44" k3="-0.11"/>
      <vignetting model="pa" focal="55" aperture="4" distance="1000" k1="-0.68" k2="0.26" k3="-0.06"/>
    </calibration>
  </lens>
  <lens>
    <maker>Fujifilm</maker>
    <model>XF 56mm f/1.2 R</model>
    <cropfactor>1.5</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="56" a="-0.001" b="0.008" c="-0.003"/>
      <tca model="poly3" focal="56" br="-0.00005" vr="1.00012" bb="0.00006" vb="0.99988"/>
      <vignetting model="pa" focal="56" aperture="1.2" distance="1000" k1="-1.16" k2="0.49" k3="-0.12"/>
    </calibration>
  </lens>
  <lens>
    <maker>Canon</maker>
    <model>RF 35mm f/1.8 Macro IS STM</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="35" a="0.012" b="-0.044" c="0.015"/>
      <tca model="poly3" focal="35" br="-0.00012" vr="1.00029" bb="0.00015" vb="0.99972"/>
      <vignetting model="pa" focal="35" aperture="1.8" distance="1000" k1="-1.28" k2="0.55" k3="-0.13"/>
    </calibration>
  </lens>
  <lens>
    <maker>Canon</maker>
    <model>RF 50mm f/1.8 STM</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="50" a="0.006" b="-0.022" c="0.007"/>
      <tca model="poly3" focal="50" br="-0.00009" vr="1.00021" bb="0.00011" vb="0.99980"/>
      <vignetting model="pa" focal="50" aperture="1.8" distance="1000" k1="-1.14" k2="0.47" k3="-0.11"/>
    </calibration>
  </lens>
  <lens>
    <maker>Canon</maker>
    <model>EF 24-70mm f/2.8L II USM</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="24" a="0.014" b="-0.052" c="0.017"/>
      <distortion model="ptlens" focal="50" a="0.002" b="-0.005" c="0.001"/>
      <distortion model="ptlens" focal="70" a="-0.002" b="0.012" c="-0.005"/>
      <vignetting model="pa" focal="24" aperture="2.8" distance="1000" k1="-1.04" k2="0.43" k3="-0.10"/>
    </calibration>
  </lens>
  <lens>
    <maker>Nikon</maker>
    <model>Nikkor Z 40mm f/2</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="40" a="0.006" b="-0.020" c="0.006"/>
      <tca model="poly3" focal="40" br="-0.00008" vr="1.00018" bb="0.00010" vb="0.99982"/>
      <vignetting model="pa" focal="40" aperture="2" distance="1000" k1="-1.08" k2="0.45" k3="-0.11"/>
    </calibration>
  </lens>
  <lens>
    <maker>Nikon</maker>
    <model>Nikkor Z 24-70mm f/4 S</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="24" a="0.016" b="-0.058" c="0.019"/>
      <distortion model="ptlens" focal="50" a="0.001" b="-0.002" c="0.001"/>
      <distortion model="ptlens" focal="70" a="-0.003" b="0.014" c="-0.005"/>
      <vignetting model="pa" focal="24" aperture="4" distance="1000" k1="-0.94" k2="0.39" k3="-0.09"/>
    </calibration>
  </lens>
  <lens>
    <maker>Ricoh</maker>
    <model>GR III 28mm f/2.8</model>
    <cropfactor>1.5</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="18.3" a="0.008" b="-0.026" c="0.009"/>
      <tca model="poly3" focal="18.3" br="-0.00010" vr="1.00024" bb="0.00012" vb="0.99976"/>
      <vignetting model="pa" focal="18.3" aperture="2.8" distance="1000" k1="-0.88" k2="0.35" k3="-0.08"/>
    </calibration>
  </lens>
  <lens>
    <maker>Ricoh</maker>
    <model>GR IIIx 40mm f/2.8</model>
    <cropfactor>1.5</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="26.1" a="0.003" b="-0.011" c="0.004"/>
      <vignetting model="pa" focal="26.1" aperture="2.8" distance="1000" k1="-0.72" k2="0.28" k3="-0.06"/>
    </calibration>
  </lens>
  <lens>
    <maker>Leica</maker>
    <model>Summilux-M 35mm f/1.4 ASPH</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="35" a="0.003" b="-0.016" c="0.005"/>
      <vignetting model="pa" focal="35" aperture="1.4" distance="1000" k1="-1.12" k2="0.46" k3="-0.11"/>
    </calibration>
  </lens>
  <lens>
    <maker>Sigma</maker>
    <model>28-70mm f/2.8 DG DN Contemporary</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="28" a="0.014" b="-0.048" c="0.016"/>
      <distortion model="ptlens" focal="50" a="0.002" b="-0.003" c="0.001"/>
      <distortion model="ptlens" focal="70" a="-0.004" b="0.018" c="-0.007"/>
      <vignetting model="pa" focal="28" aperture="2.8" distance="1000" k1="-1.02" k2="0.42" k3="-0.10"/>
    </calibration>
  </lens>
  <lens>
    <maker>Tamron</maker>
    <model>28-75mm f/2.8 Di III RXD</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="28" a="0.012" b="-0.046" c="0.015"/>
      <distortion model="ptlens" focal="50" a="0.001" b="-0.004" c="0.002"/>
      <distortion model="ptlens" focal="75" a="-0.004" b="0.016" c="-0.006"/>
      <vignetting model="pa" focal="28" aperture="2.8" distance="1000" k1="-0.98" k2="0.40" k3="-0.09"/>
    </calibration>
  </lens>
  <lens>
    <maker>Olympus</maker>
    <model>M.Zuiko Digital ED 12-40mm f/2.8 PRO</model>
    <cropfactor>2</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="12" a="0.018" b="-0.064" c="0.021"/>
      <distortion model="ptlens" focal="25" a="0.002" b="-0.006" c="0.002"/>
      <distortion model="ptlens" focal="40" a="-0.002" b="0.011" c="-0.004"/>
      <vignetting model="pa" focal="12" aperture="2.8" distance="1000" k1="-0.92" k2="0.37" k3="-0.09"/>
    </calibration>
  </lens>
  <lens>
    <maker>Panasonic</maker>
    <model>Lumix S 20-60mm f/3.5-5.6</model>
    <cropfactor>1</cropfactor>
    <calibration>
      <distortion model="ptlens" focal="20" a="0.022" b="-0.072" c="0.024"/>
      <distortion model="ptlens" focal="35" a="0.004" b="-0.012" c="0.004"/>
      <distortion model="ptlens" focal="60" a="-0.003" b="0.014" c="-0.005"/>
      <vignetting model="pa" focal="20" aperture="3.5" distance="1000" k1="-1.10" k2="0.46" k3="-0.11"/>
    </calibration>
  </lens>
</lensdatabase>
"#;

static CACHE: OnceLock<Mutex<Option<(PathBuf, Vec<LensProfile>, usize)>>> = OnceLock::new();

fn cache() -> &'static Mutex<Option<(PathBuf, Vec<LensProfile>, usize)>> {
    CACHE.get_or_init(|| Mutex::new(None))
}

fn lensfun_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Fant ikke app-datamappe: {e}"))?
        .join("lensfun");
    Ok(dir)
}

fn decode_xml_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

fn parse_attrs(tag_body: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let bytes = tag_body.as_bytes();
    let mut i = 0;
    // Hopp over tagnavnet
    while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i].is_ascii_whitespace() || bytes[i] == b'/') {
            i += 1;
        }
        let key_start = i;
        while i < bytes.len() && bytes[i] != b'=' && !bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if key_start == i {
            break;
        }
        let key = &tag_body[key_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let quote = bytes[i];
        if quote != b'"' && quote != b'\'' {
            continue;
        }
        i += 1;
        let val_start = i;
        while i < bytes.len() && bytes[i] != quote {
            i += 1;
        }
        let val = decode_xml_entities(&tag_body[val_start..i]);
        if i < bytes.len() {
            i += 1;
        }
        map.insert(key.to_ascii_lowercase(), val);
    }
    map
}

fn num_attr(attrs: &HashMap<String, String>, key: &str) -> Option<f64> {
    attrs.get(key)?.trim().parse::<f64>().ok().filter(|v| v.is_finite())
}

fn normalize_name(raw: &str) -> (String, Vec<String>) {
    let lower = raw
        .to_ascii_lowercase()
        .replace("f/", " f ")
        .replace(['/', '-', '_', ',', '(', ')', '[', ']', ':'], " ");
    // Split letter <-> digit boundaries so Fujifilm-style "XF23mmF1.4 R" matches "XF 23mm f/1.4 R".
    let mut spaced = String::with_capacity(lower.len() + 16);
    let mut prev: Option<char> = None;
    for ch in lower.chars() {
        if let Some(p) = prev {
            let split = (p.is_ascii_alphabetic() && ch.is_ascii_digit())
                || (p.is_ascii_digit() && ch.is_ascii_alphabetic());
            if split {
                spaced.push(' ');
            }
        }
        spaced.push(ch);
        prev = Some(ch);
    }
    let mut tokens: Vec<String> = spaced
        .split_whitespace()
        .filter(|t| !t.is_empty() && *t != "mm")
        .map(String::from)
        .collect();
    tokens.sort();
    tokens.dedup();
    let norm = spaced
        .split_whitespace()
        .filter(|t| *t != "mm")
        .collect::<Vec<_>>()
        .join(" ");
    (norm, tokens)
}

pub fn parse_lensfun_xml(xml: &str) -> Vec<LensProfile> {
    let mut out = Vec::new();
    let mut pos = 0;
    let bytes = xml.as_bytes();
    let mut in_lens = false;
    let mut maker = String::new();
    let mut model = String::new();
    let mut crop_factor = 1.0_f64;
    let mut distortion = Vec::new();
    let mut tca = Vec::new();
    let mut vignetting = Vec::new();
    let mut active_text_tag: Option<&str> = None;

    while pos < bytes.len() {
        let Some(lt_rel) = xml[pos..].find('<') else {
            break;
        };
        let lt = pos + lt_rel;
        if in_lens {
            if let Some(tag) = active_text_tag {
                let text = decode_xml_entities(xml[pos..lt].trim());
                if !text.is_empty() {
                    match tag {
                        "maker" if maker.is_empty() => maker = text,
                        "model" if model.is_empty() => model = text,
                        "cropfactor" => {
                            if let Ok(cf) = text.parse::<f64>() {
                                if cf.is_finite() && cf > 0.1 && cf < 20.0 {
                                    crop_factor = cf;
                                }
                            }
                        }
                        _ => {}
                    }
                }
                active_text_tag = None;
            }
        }

        if xml[lt..].starts_with("<!--") {
            if let Some(end_rel) = xml[lt + 4..].find("-->") {
                pos = lt + 4 + end_rel + 3;
                continue;
            } else {
                break;
            }
        }
        let Some(gt_rel) = xml[lt + 1..].find('>') else {
            break;
        };
        let gt = lt + 1 + gt_rel;
        let raw_tag = xml[lt + 1..gt].trim();
        pos = gt + 1;

        if raw_tag.starts_with('?') || raw_tag.starts_with('!') {
            continue;
        }
        if let Some(close_name) = raw_tag.strip_prefix('/') {
            let cname = close_name.trim().to_ascii_lowercase();
            if cname == "lens" && in_lens {
                if !model.is_empty()
                    && (!distortion.is_empty() || !tca.is_empty() || !vignetting.is_empty())
                {
                    let full_name = if maker.is_empty()
                        || model
                            .to_ascii_lowercase()
                            .starts_with(&maker.to_ascii_lowercase())
                    {
                        model.clone()
                    } else {
                        format!("{maker} {model}")
                    };
                    let (norm_name, tokens) = normalize_name(&full_name);
                    out.push(LensProfile {
                        maker: maker.clone(),
                        model: model.clone(),
                        full_name,
                        norm_name,
                        tokens,
                        crop_factor,
                        distortion: distortion.clone(),
                        tca: tca.clone(),
                        vignetting: vignetting.clone(),
                    });
                }
                in_lens = false;
                maker.clear();
                model.clear();
                crop_factor = 1.0;
                distortion.clear();
                tca.clear();
                vignetting.clear();
            }
            continue;
        }

        let name = raw_tag
            .split(|c: char| c.is_ascii_whitespace() || c == '/')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();

        match name.as_str() {
            "lens" => {
                in_lens = true;
                maker.clear();
                model.clear();
                crop_factor = 1.0;
                distortion.clear();
                tca.clear();
                vignetting.clear();
            }
            "maker" if in_lens => active_text_tag = Some("maker"),
            "model" if in_lens => active_text_tag = Some("model"),
            "cropfactor" if in_lens => active_text_tag = Some("cropfactor"),
            "distortion" if in_lens => {
                let attrs = parse_attrs(raw_tag);
                let model_s = attrs
                    .get("model")
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                let focal = num_attr(&attrs, "focal").unwrap_or(50.0);
                if model_s == "ptlens" {
                    distortion.push(DistortionSample {
                        focal,
                        model: model_s,
                        a: num_attr(&attrs, "a").unwrap_or(0.0),
                        b: num_attr(&attrs, "b").unwrap_or(0.0),
                        c: num_attr(&attrs, "c").unwrap_or(0.0),
                    });
                } else if model_s == "poly3" {
                    // Approximate poly3 k1 into ptlens b term cleanly
                    let k1 = num_attr(&attrs, "k1").unwrap_or(0.0);
                    distortion.push(DistortionSample {
                        focal,
                        model: model_s,
                        a: 0.0,
                        b: k1,
                        c: 0.0,
                    });
                }
            }
            "tca" if in_lens => {
                let attrs = parse_attrs(raw_tag);
                let model_s = attrs
                    .get("model")
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                let focal = num_attr(&attrs, "focal").unwrap_or(50.0);
                if model_s == "poly3" {
                    tca.push(TcaSample {
                        focal,
                        vr: num_attr(&attrs, "vr").unwrap_or(1.0),
                        br: num_attr(&attrs, "br").unwrap_or(0.0),
                        vb: num_attr(&attrs, "vb").unwrap_or(1.0),
                        bb: num_attr(&attrs, "bb").unwrap_or(0.0),
                    });
                } else if model_s == "linear" {
                    tca.push(TcaSample {
                        focal,
                        vr: num_attr(&attrs, "kr").unwrap_or(1.0),
                        br: 0.0,
                        vb: num_attr(&attrs, "kb").unwrap_or(1.0),
                        bb: 0.0,
                    });
                }
            }
            "vignetting" if in_lens => {
                let attrs = parse_attrs(raw_tag);
                let model_s = attrs
                    .get("model")
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if model_s == "pa" {
                    vignetting.push(VignetteSample {
                        focal: num_attr(&attrs, "focal").unwrap_or(50.0),
                        aperture: num_attr(&attrs, "aperture").unwrap_or(2.8),
                        k1: num_attr(&attrs, "k1").unwrap_or(0.0),
                        k2: num_attr(&attrs, "k2").unwrap_or(0.0),
                        k3: num_attr(&attrs, "k3").unwrap_or(0.0),
                    });
                }
            }
            _ => {}
        }
    }
    out
}

fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

fn interp_distortion(samples: &[DistortionSample], focal: f64) -> Option<(f64, f64, f64)> {
    if samples.is_empty() {
        return None;
    }
    let mut sorted: Vec<&DistortionSample> = samples.iter().collect();
    sorted.sort_by(|a, b| a.focal.partial_cmp(&b.focal).unwrap_or(std::cmp::Ordering::Equal));
    if sorted.len() == 1 || focal <= sorted[0].focal {
        let s = sorted[0];
        return Some((s.a, s.b, s.c));
    }
    let last = sorted[sorted.len() - 1];
    if focal >= last.focal {
        return Some((last.a, last.b, last.c));
    }
    for w in sorted.windows(2) {
        let (lo, hi) = (w[0], w[1]);
        if focal >= lo.focal && focal <= hi.focal {
            let span = (hi.focal - lo.focal).max(1e-6);
            let t = (focal - lo.focal) / span;
            return Some((lerp(lo.a, hi.a, t), lerp(lo.b, hi.b, t), lerp(lo.c, hi.c, t)));
        }
    }
    Some((last.a, last.b, last.c))
}

fn interp_tca(samples: &[TcaSample], focal: f64) -> Option<(f64, f64, f64, f64)> {
    if samples.is_empty() {
        return None;
    }
    let mut sorted: Vec<&TcaSample> = samples.iter().collect();
    sorted.sort_by(|a, b| a.focal.partial_cmp(&b.focal).unwrap_or(std::cmp::Ordering::Equal));
    if sorted.len() == 1 || focal <= sorted[0].focal {
        let s = sorted[0];
        return Some((s.vr, s.br, s.vb, s.bb));
    }
    let last = sorted[sorted.len() - 1];
    if focal >= last.focal {
        return Some((last.vr, last.br, last.vb, last.bb));
    }
    for w in sorted.windows(2) {
        let (lo, hi) = (w[0], w[1]);
        if focal >= lo.focal && focal <= hi.focal {
            let span = (hi.focal - lo.focal).max(1e-6);
            let t = (focal - lo.focal) / span;
            return Some((
                lerp(lo.vr, hi.vr, t),
                lerp(lo.br, hi.br, t),
                lerp(lo.vb, hi.vb, t),
                lerp(lo.bb, hi.bb, t),
            ));
        }
    }
    Some((last.vr, last.br, last.vb, last.bb))
}

fn interp_vignette(samples: &[VignetteSample], focal: f64, aperture: f64) -> Option<(f64, f64, f64)> {
    if samples.is_empty() {
        return None;
    }
    // Finn nærmeste brennvidde/blender-par (vekt brennvidde tyngre enn blender)
    let best = samples.iter().min_by(|x, y| {
        let dx = ((x.focal - focal) / focal.max(10.0)).abs() * 3.0
            + ((x.aperture - aperture) / aperture.max(1.4)).abs();
        let dy = ((y.focal - focal) / focal.max(10.0)).abs() * 3.0
            + ((y.aperture - aperture) / aperture.max(1.4)).abs();
        dx.partial_cmp(&dy).unwrap_or(std::cmp::Ordering::Equal)
    })?;
    Some((best.k1, best.k2, best.k3))
}

pub fn match_lens_profile(
    profiles: &[LensProfile],
    query: &str,
    focal_mm: Option<f64>,
    aperture_f: Option<f64>,
    source: &str,
) -> Option<LensfunMatch> {
    let q_trim = query.trim();
    if q_trim.is_empty() {
        return None;
    }
    let (q_norm, q_tokens) = normalize_name(q_trim);
    if q_tokens.is_empty() {
        return None;
    }

    let mut best: Option<(&LensProfile, f64)> = None;
    for p in profiles {
        if p.norm_name == q_norm {
            best = Some((p, 1.0));
            break;
        }
        let shared = q_tokens.iter().filter(|t| p.tokens.contains(t)).count();
        if shared == 0 {
            continue;
        }
        let dice = (2.0 * shared as f64) / (q_tokens.len() + p.tokens.len()) as f64;
        let sub_bonus = if p.norm_name.contains(&q_norm) || q_norm.contains(&p.norm_name) {
            0.2
        } else {
            0.0
        };
        let score = (dice + sub_bonus).min(0.99);
        if score >= 0.45 && best.map(|(_, bs)| score > bs).unwrap_or(true) {
            best = Some((p, score));
        }
    }

    let (profile, score) = best?;
    let default_focal = profile
        .distortion
        .first()
        .map(|s| s.focal)
        .or_else(|| profile.vignetting.first().map(|s| s.focal))
        .or_else(|| profile.tca.first().map(|s| s.focal))
        .unwrap_or(50.0);
    let focal = focal_mm.filter(|f| *f > 0.0 && *f < 2000.0).unwrap_or(default_focal);
    let aperture = aperture_f.filter(|a| *a >= 0.7 && *a <= 64.0).unwrap_or(2.8);

    let dist = interp_distortion(&profile.distortion, focal);
    let tca = interp_tca(&profile.tca, focal);
    let vig = interp_vignette(&profile.vignetting, focal, aperture);

    Some(LensfunMatch {
        id: profile.full_name.clone(),
        maker: profile.maker.clone(),
        model: profile.model.clone(),
        focal_mm: focal,
        crop_factor: profile.crop_factor,
        a: dist.map(|d| d.0).unwrap_or(0.0),
        b: dist.map(|d| d.1).unwrap_or(0.0),
        c: dist.map(|d| d.2).unwrap_or(0.0),
        tca_vr: tca.map(|t| t.0).unwrap_or(1.0),
        tca_br: tca.map(|t| t.1).unwrap_or(0.0),
        tca_vb: tca.map(|t| t.2).unwrap_or(1.0),
        tca_bb: tca.map(|t| t.3).unwrap_or(0.0),
        vig_k1: vig.map(|v| v.0).unwrap_or(0.0),
        vig_k2: vig.map(|v| v.1).unwrap_or(0.0),
        vig_k3: vig.map(|v| v.2).unwrap_or(0.0),
        has_distortion: dist.is_some(),
        has_tca: tca.is_some(),
        has_vignetting: vig.is_some(),
        score,
        source: source.to_string(),
    })
}

pub fn validate_lensfun_xml(xml: &str) -> Result<Vec<LensProfile>, String> {
    let trimmed = xml.trim();
    if trimmed.len() < MIN_LENSFUN_XML_BYTES || xml.len() > MAX_LENSFUN_XML_BYTES {
        return Err("Ugyldig størrelse på Lensfun XML-fil.".into());
    }
    let Some(open_idx) = trimmed.find("<lensdatabase") else {
        return Err("Lensfun XML mangler <lensdatabase>-rot.".into());
    };
    let after_open = open_idx + "<lensdatabase".len();
    if !matches!(
        trimmed.as_bytes().get(after_open).copied(),
        Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n')
    ) {
        return Err("Ugyldig <lensdatabase>-tagg i Lensfun XML.".into());
    }
    let Some(close_idx) = trimmed.rfind("</lensdatabase>") else {
        return Err("Trunkert Lensfun XML (mangler </lensdatabase>).".into());
    };
    if open_idx >= close_idx {
        return Err("Ugyldig struktur i Lensfun XML.".into());
    }
    let parsed = parse_lensfun_xml(xml);
    if parsed.is_empty() {
        return Err("Lensfun XML inneholder ingen gyldige objektivprofiler.".into());
    }
    Ok(parsed)
}

fn load_profiles_from_dir(dir: &Path) -> (Vec<LensProfile>, usize) {
    let mut all = parse_lensfun_xml(BUILTIN_LENSFUN_XML);
    let mut seen: HashMap<String, usize> = all
        .iter()
        .enumerate()
        .map(|(i, p)| (p.norm_name.clone(), i))
        .collect();
    let mut downloaded_files = 0usize;

    if let Ok(entries) = fs::read_dir(dir) {
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("xml"))
            .collect();
        paths.sort();
        for path in paths {
            let Ok(meta) = fs::metadata(&path) else {
                continue;
            };
            if !meta.is_file()
                || (meta.len() as usize) < MIN_LENSFUN_XML_BYTES
                || (meta.len() as usize) > MAX_LENSFUN_XML_BYTES
            {
                continue;
            }
            if let Ok(xml) = fs::read_to_string(&path) {
                if let Ok(parsed) = validate_lensfun_xml(&xml) {
                    downloaded_files += 1;
                    for p in parsed {
                        if let Some(&idx) = seen.get(&p.norm_name) {
                            all[idx] = p;
                        } else {
                            seen.insert(p.norm_name.clone(), all.len());
                            all.push(p);
                        }
                    }
                }
            }
        }
    }
    (all, downloaded_files)
}

fn get_or_load(app: &tauri::AppHandle, force_reload: bool) -> Result<(PathBuf, Vec<LensProfile>, usize), String> {
    let dir = lensfun_dir(app)?;
    let mut guard = cache().lock().map_err(|_| "Lensfun-lås feilet".to_string())?;
    if !force_reload {
        if let Some((ref cached_dir, ref profiles, files)) = *guard {
            if cached_dir == &dir {
                return Ok((cached_dir.clone(), profiles.clone(), files));
            }
        }
    }
    let (profiles, files) = load_profiles_from_dir(&dir);
    *guard = Some((dir.clone(), profiles.clone(), files));
    Ok((dir, profiles, files))
}

fn fetch_db_file(file_name: &str) -> Result<String, String> {
    if !LENSFUN_DB_FILES.contains(&file_name) {
        return Err(format!("Ukjent Lensfun-fil avvist: {file_name}"));
    }
    let url = format!("{LENSFUN_RAW_BASE}{file_name}");
    crate::net::https_get_text(
        &url,
        &[("User-Agent", "Skimre")],
        Duration::from_secs(15),
        3,
        MAX_LENSFUN_XML_BYTES as u64,
    )
    .map_err(|e| format!("Nedlasting feilet for {file_name}: {e}"))
}

#[tauri::command]
pub async fn lensfun_status(app: tauri::AppHandle) -> Result<LensfunStatus, String> {
    let (dir, profiles, files) = get_or_load(&app, false)?;
    Ok(LensfunStatus {
        db_dir: dir.to_string_lossy().into_owned(),
        downloaded_files: files,
        lens_count: profiles.len(),
        builtin_only: files == 0,
    })
}

#[tauri::command]
pub async fn lensfun_update_db(app: tauri::AppHandle) -> Result<LensfunStatus, String> {
    let dir = lensfun_dir(&app)?;
    let dir_clone = dir.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        fs::create_dir_all(&dir_clone).map_err(|e| format!("Kunne ikke opprette lensfun-mappe: {e}"))?;
        let mut ok_count = 0usize;
        for file_name in LENSFUN_DB_FILES {
            if let Ok(xml) = fetch_db_file(file_name) {
                if validate_lensfun_xml(&xml).is_ok() {
                    let target = dir_clone.join(file_name);
                    let tmp = dir_clone.join(format!("{file_name}.tmp"));
                    let write_ok = std::fs::File::create(&tmp)
                        .and_then(|mut f| {
                            use std::io::Write;
                            f.write_all(xml.as_bytes())?;
                            f.sync_all()
                        })
                        .and_then(|()| fs::rename(&tmp, &target));
                    if write_ok.is_ok() {
                        ok_count += 1;
                    } else {
                        let _ = fs::remove_file(&tmp);
                    }
                }
            }
        }
        if ok_count == 0 {
            return Err("Klarte ikke å laste ned Lensfun-filer. Sjekk internettforbindelsen.".into());
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Lensfun-oppdatering avbrutt: {e}"))??;

    let (dir, profiles, files) = get_or_load(&app, true)?;
    Ok(LensfunStatus {
        db_dir: dir.to_string_lossy().into_owned(),
        downloaded_files: files,
        lens_count: profiles.len(),
        builtin_only: files == 0,
    })
}

#[tauri::command]
pub async fn lensfun_match_lens(
    app: tauri::AppHandle,
    lens: String,
    focal_mm: Option<f64>,
    aperture_f: Option<f64>,
) -> Result<Option<LensfunMatch>, String> {
    let (_dir, profiles, files) = get_or_load(&app, false)?;
    let source = if files > 0 { "lensfun-db" } else { "lensfun-builtin" };
    Ok(match_lens_profile(&profiles, &lens, focal_mm, aperture_f, source))
}

#[tauri::command]
pub async fn lensfun_search_lenses(
    app: tauri::AppHandle,
    query: String,
) -> Result<Vec<LensfunListItem>, String> {
    let (_dir, profiles, _files) = get_or_load(&app, false)?;
    let (q_norm, _) = normalize_name(&query);
    let mut items: Vec<LensfunListItem> = profiles
        .iter()
        .filter(|p| q_norm.is_empty() || p.norm_name.contains(&q_norm))
        .take(80)
        .map(|p| LensfunListItem {
            id: p.full_name.clone(),
            maker: p.maker.clone(),
            model: p.model.clone(),
            crop_factor: p.crop_factor,
            has_distortion: !p.distortion.is_empty(),
            has_tca: !p.tca.is_empty(),
            has_vignetting: !p.vignetting.is_empty(),
        })
        .collect();
    items.sort_by(|a, b| a.id.to_ascii_lowercase().cmp(&b.id.to_ascii_lowercase()));
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_builtin_and_matches_exif_aliases() {
        let profiles = parse_lensfun_xml(BUILTIN_LENSFUN_XML);
        assert!(profiles.len() >= 18);

        let sony = match_lens_profile(&profiles, "FE 24-70mm F2.8 GM", Some(50.0), Some(2.8), "test")
            .expect("sony 24-70 match");
        assert!(sony.has_distortion);
        assert!(sony.has_tca);
        assert!(sony.has_vignetting);
        assert!((sony.a - 0.004).abs() < 1e-4);

        let fuji = match_lens_profile(&profiles, "XF23mmF1.4 R", Some(23.0), Some(1.4), "test")
            .expect("fuji xf 23 match");
        assert_eq!(fuji.crop_factor, 1.5);

        let canon =
            match_lens_profile(&profiles, "RF 35mm F1.8 Macro IS STM", Some(35.0), Some(2.0), "test")
                .expect("canon rf 35 match");
        assert!(canon.has_distortion);

        let missing = match_lens_profile(&profiles, "Completely Unknown Lens 999mm", Some(999.0), None, "test");
        assert!(missing.is_none());
    }

    #[test]
    fn interpolates_focal_lengths_and_handles_comments_entities() {
        let xml = r#"
        <lensdatabase version="2">
          <!-- Comment with <lens> fake tag -->
          <lens>
            <maker>Test &amp; Co</maker>
            <model>Zoom 20-60mm f/4</model>
            <cropfactor>1</cropfactor>
            <calibration>
              <distortion model="ptlens" focal="20" a="0.02" b="-0.06" c="0.02"/>
              <distortion model="ptlens" focal="60" a="0.00" b="0.02" c="0.00"/>
              <vignetting model="pa" focal="20" aperture="4" distance="1000" k1="-1.0" k2="0.4" k3="-0.1"/>
            </calibration>
          </lens>
        </lensdatabase>
        "#;
        let profiles = parse_lensfun_xml(xml);
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].maker, "Test & Co");
        let mid = match_lens_profile(&profiles, "Test & Co Zoom 20-60mm f/4", Some(40.0), Some(4.0), "test")
            .expect("mid match");
        assert!((mid.a - 0.01).abs() < 1e-6);
        assert!((mid.b - -0.02).abs() < 1e-6);
        assert!((mid.c - 0.01).abs() < 1e-6);
    }

    #[test]
    fn pins_stable_lensfun_ref_and_validates_xml_bounds_and_tags() {
        assert!(LENSFUN_RAW_BASE.starts_with("https://raw.githubusercontent.com/lensfun/lensfun/v"));
        assert!(!LENSFUN_RAW_BASE.contains("/master/"));
        assert!(validate_lensfun_xml(BUILTIN_LENSFUN_XML).is_ok());

        // Empty / below minimum size
        assert!(validate_lensfun_xml("").is_err());
        assert!(validate_lensfun_xml("<lensdatabase></lensdatabase>").is_err());

        // Truncated (missing closing </lensdatabase>)
        let truncated = r#"
        <lensdatabase version="2">
          <lens>
            <maker>Sony</maker>
            <model>FE 50mm f/1.8</model>
            <calibration>
              <distortion model="ptlens" focal="50" a="0.003" b="-0.014" c="0.004"/>
            </calibration>
          </lens>
        "#;
        assert!(validate_lensfun_xml(truncated).is_err());

        // Wrong root tag
        let wrong_root = format!("<opencv_storage>{}</opencv_storage>", " ".repeat(120));
        assert!(validate_lensfun_xml(&wrong_root).is_err());

        // Valid wrapper tags but zero valid <lens> calibrations
        let empty_db = format!("<lensdatabase version=\"2\">{}</lensdatabase>", " ".repeat(120));
        assert!(validate_lensfun_xml(&empty_db).is_err());

        // Oversized (> 2 MiB)
        let oversized = format!(
            "<lensdatabase version=\"2\">{}<!-- {} --></lensdatabase>",
            BUILTIN_LENSFUN_XML,
            "x".repeat(MAX_LENSFUN_XML_BYTES)
        );
        assert!(validate_lensfun_xml(&oversized).is_err());
    }
}
