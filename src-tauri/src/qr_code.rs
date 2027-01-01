//! Offline ISO/IEC 18004 QR Code Model 2 generator (Byte mode, ECC Level M, Versions 1..8).

pub struct QrMatrix {
    pub size: usize,
    pub modules: Vec<bool>,
}

const EC_TABLE_M: [(usize, usize, usize, usize, usize, usize); 9] = [
    (0, 0, 0, 0, 0, 0),
    (26, 10, 1, 16, 0, 0),
    (44, 16, 1, 28, 0, 0),
    (70, 26, 1, 44, 0, 0),
    (100, 18, 2, 32, 0, 0),
    (134, 24, 2, 43, 0, 0),
    (172, 16, 4, 27, 0, 0),
    (196, 18, 4, 31, 0, 0),
    (242, 22, 2, 38, 2, 39),
];

fn align_positions(version: usize) -> &'static [usize] {
    match version {
        2 => &[6, 18],
        3 => &[6, 22],
        4 => &[6, 26],
        5 => &[6, 30],
        6 => &[6, 34],
        7 => &[6, 22, 38],
        8 => &[6, 24, 42],
        _ => &[],
    }
}

fn gf_tables() -> ([u8; 512], [u8; 256]) {
    let mut exp = [0u8; 512];
    let mut log = [0u8; 256];
    let mut x: u16 = 1;
    for i in 0..255 {
        exp[i] = x as u8;
        log[x as usize] = i as u8;
        x <<= 1;
        if x & 0x100 != 0 {
            x ^= 0x11d;
        }
    }
    for i in 255..512 {
        exp[i] = exp[i - 255];
    }
    (exp, log)
}

fn gf_mul(a: u8, b: u8, exp: &[u8; 512], log: &[u8; 256]) -> u8 {
    if a == 0 || b == 0 {
        0
    } else {
        exp[log[a as usize] as usize + log[b as usize] as usize]
    }
}

fn rs_compute_ec(data: &[u8], ec_count: usize, exp: &[u8; 512], log: &[u8; 256]) -> Vec<u8> {
    let mut poly = vec![1u8];
    for i in 0..ec_count {
        let mut next = vec![0u8; poly.len() + 1];
        let root = exp[i];
        for (j, &p) in poly.iter().enumerate() {
            next[j] ^= p;
            next[j + 1] ^= gf_mul(p, root, exp, log);
        }
        poly = next;
    }

    let mut res = vec![0u8; ec_count];
    for &b in data {
        let factor = b ^ res[0];
        res.copy_within(1.., 0);
        res[ec_count - 1] = 0;
        if factor != 0 {
            for j in 0..ec_count {
                res[j] ^= gf_mul(poly[j + 1], factor, exp, log);
            }
        }
    }
    res
}

fn bch_format_bits(mask: usize) -> u16 {
    let data = mask as u16 & 7; // ECC M = 00
    let mut rem = data << 10;
    let gen: u16 = 0x537;
    for i in (10..=14).rev() {
        if (rem >> i) & 1 != 0 {
            rem ^= gen << (i - 10);
        }
    }
    ((data << 10) | rem) ^ 0x5412
}

fn bch_version_bits(version: usize) -> u32 {
    let mut rem = (version as u32) << 12;
    let gen: u32 = 0x1f25;
    for i in (12..=17).rev() {
        if (rem >> i) & 1 != 0 {
            rem ^= gen << (i - 12);
        }
    }
    ((version as u32) << 12) | rem
}

pub fn encode_qr_matrix(text: &str) -> Result<QrMatrix, String> {
    let trimmed = text.trim();
    let payload = if trimmed.is_empty() {
        b"https://skimre.photo"
    } else {
        trimmed.as_bytes()
    };

    let mut version = 0usize;
    for v in 1..=8 {
        let (_, _, b1, d1, b2, d2) = EC_TABLE_M[v];
        let data_cw = b1 * d1 + b2 * d2;
        if 12 + payload.len() * 8 <= data_cw * 8 {
            version = v;
            break;
        }
    }
    if version == 0 {
        return Err("QR-URL er for lang (maks 152 tegn).".into());
    }

    let (_, ec_per_block, b1, d1, b2, d2) = EC_TABLE_M[version];
    let total_data_cw = b1 * d1 + b2 * d2;
    let mut bits = Vec::with_capacity(total_data_cw * 8);
    let push_bits = |bits: &mut Vec<u8>, val: usize, len: usize| {
        for i in (0..len).rev() {
            bits.push(((val >> i) & 1) as u8);
        }
    };
    push_bits(&mut bits, 0b0100, 4);
    push_bits(&mut bits, payload.len(), 8);
    for &b in payload {
        push_bits(&mut bits, b as usize, 8);
    }
    let max_bits = total_data_cw * 8;
    let term = (max_bits - bits.len()).min(4);
    push_bits(&mut bits, 0, term);
    while bits.len() % 8 != 0 {
        bits.push(0);
    }

    let mut data_cw = vec![0u8; total_data_cw];
    for i in 0..(bits.len() / 8) {
        let mut v = 0u8;
        for b in 0..8 {
            v = (v << 1) | bits[i * 8 + b];
        }
        data_cw[i] = v;
    }
    for (idx, i) in ((bits.len() / 8)..total_data_cw).enumerate() {
        data_cw[i] = if idx % 2 == 0 { 0xec } else { 0x11 };
    }

    let (exp, log) = gf_tables();
    let mut data_blocks = Vec::with_capacity(b1 + b2);
    let mut ec_blocks = Vec::with_capacity(b1 + b2);
    let mut off = 0;
    for _ in 0..b1 {
        let blk = &data_cw[off..off + d1];
        data_blocks.push(blk);
        ec_blocks.push(rs_compute_ec(blk, ec_per_block, &exp, &log));
        off += d1;
    }
    for _ in 0..b2 {
        let blk = &data_cw[off..off + d2];
        data_blocks.push(blk);
        ec_blocks.push(rs_compute_ec(blk, ec_per_block, &exp, &log));
        off += d2;
    }

    let mut final_bytes = Vec::with_capacity(total_data_cw + (b1 + b2) * ec_per_block);
    let max_d = d1.max(d2);
    for i in 0..max_d {
        for blk in &data_blocks {
            if i < blk.len() {
                final_bytes.push(blk[i]);
            }
        }
    }
    for i in 0..ec_per_block {
        for ec in &ec_blocks {
            final_bytes.push(ec[i]);
        }
    }

    let size = version * 4 + 17;
    let mut is_func = vec![false; size * size];
    let mut base = vec![0u8; size * size];
    let set_func = |is_func: &mut [bool], base: &mut [u8], r: isize, c: isize, dark: bool| {
        if r < 0 || c < 0 || r >= size as isize || c >= size as isize {
            return;
        }
        let idx = r as usize * size + c as usize;
        is_func[idx] = true;
        base[idx] = u8::from(dark);
    };

    let draw_finder = |is_func: &mut [bool], base: &mut [u8], r0: isize, c0: isize| {
        for dr in -1..=7 {
            for dc in -1..=7 {
                let in_outer = (0..=6).contains(&dr) && (0..=6).contains(&dc);
                let on_border = dr == 0 || dr == 6 || dc == 0 || dc == 6;
                let in_inner = (2..=4).contains(&dr) && (2..=4).contains(&dc);
                set_func(is_func, base, r0 + dr, c0 + dc, in_outer && (on_border || in_inner));
            }
        }
    };
    draw_finder(&mut is_func, &mut base, 0, 0);
    draw_finder(&mut is_func, &mut base, 0, size as isize - 7);
    draw_finder(&mut is_func, &mut base, size as isize - 7, 0);

    for i in 8..(size - 8) {
        set_func(&mut is_func, &mut base, 6, i as isize, i % 2 == 0);
        set_func(&mut is_func, &mut base, i as isize, 6, i % 2 == 0);
    }

    let align = align_positions(version);
    for &ar in align {
        for &ac in align {
            if (ar == 6 && ac == 6) || (ar == 6 && ac == size - 7) || (ar == size - 7 && ac == 6) {
                continue;
            }
            for dr in -2isize..=2 {
                for dc in -2isize..=2 {
                    let dark = dr.abs() == 2 || dc.abs() == 2 || (dr == 0 && dc == 0);
                    set_func(&mut is_func, &mut base, ar as isize + dr, ac as isize + dc, dark);
                }
            }
        }
    }

    set_func(&mut is_func, &mut base, (4 * version + 9) as isize, 8, true);
    for i in 0..9 {
        if i != 6 {
            set_func(&mut is_func, &mut base, 8, i as isize, false);
            set_func(&mut is_func, &mut base, i as isize, 8, false);
        }
    }
    for i in 0..8 {
        set_func(&mut is_func, &mut base, 8, (size - 1 - i) as isize, false);
        if i < 7 {
            set_func(&mut is_func, &mut base, (size - 1 - i) as isize, 8, false);
        }
    }

    if version >= 7 {
        let vbits = bch_version_bits(version);
        for i in 0..18 {
            let dark = ((vbits >> i) & 1) == 1;
            let r = (i / 3) as isize;
            let c = (size - 11 + (i % 3)) as isize;
            set_func(&mut is_func, &mut base, r, c, dark);
            set_func(&mut is_func, &mut base, c, r, dark);
        }
    }

    let mut bit_idx = 0usize;
    let total_bits = final_bytes.len() * 8;
    let mut upward = true;
    let mut col = (size - 1) as isize;
    while col >= 1 {
        if col == 6 {
            col = 5;
        }
        for i in 0..size {
            let r = if upward { size - 1 - i } else { i };
            for dc in 0..2 {
                let c = col as usize - dc;
                let idx = r * size + c;
                if !is_func[idx] {
                    let dark = if bit_idx < total_bits {
                        ((final_bytes[bit_idx >> 3] >> (7 - (bit_idx & 7))) & 1) == 1
                    } else {
                        false
                    };
                    base[idx] = u8::from(dark);
                    bit_idx += 1;
                }
            }
        }
        upward = !upward;
        col -= 2;
    }

    let mut best_penalty = u32::MAX;
    let mut best_grid = base.clone();
    for mask in 0..8 {
        let mut g = base.clone();
        for r in 0..size {
            for c in 0..size {
                if is_func[r * size + c] {
                    continue;
                }
                let inv = match mask {
                    0 => (r + c) % 2 == 0,
                    1 => r % 2 == 0,
                    2 => c % 3 == 0,
                    3 => (r + c) % 3 == 0,
                    4 => ((r / 2) + (c / 3)) % 2 == 0,
                    5 => ((r * c) % 2) + ((r * c) % 3) == 0,
                    6 => (((r * c) % 2) + ((r * c) % 3)) % 2 == 0,
                    _ => (((r + c) % 2) + ((r * c) % 3)) % 2 == 0,
                };
                if inv {
                    g[r * size + c] ^= 1;
                }
            }
        }

        let fbits = bch_format_bits(mask);
        for i in 0..15 {
            let dark = ((fbits >> i) & 1) as u8;
            if i < 6 {
                g[i * size + 8] = dark;
            } else if i < 8 {
                g[(i + 1) * size + 8] = dark;
            } else {
                g[(size - 15 + i) * size + 8] = dark;
            }
            if i < 8 {
                g[8 * size + (size - 1 - i)] = dark;
            } else if i < 9 {
                g[8 * size + 7] = dark;
            } else {
                g[8 * size + (14 - i)] = dark;
            }
        }

        let pen = penalty_score(&g, size);
        if pen < best_penalty {
            best_penalty = pen;
            best_grid = g;
        }
    }

    Ok(QrMatrix {
        size,
        modules: best_grid.into_iter().map(|v| v == 1).collect(),
    })
}

fn penalty_score(g: &[u8], size: usize) -> u32 {
    let mut score = 0u32;
    for r in 0..size {
        let mut run = 1u32;
        for c in 1..size {
            if g[r * size + c] == g[r * size + c - 1] {
                run += 1;
            } else {
                if run >= 5 {
                    score += run - 2;
                }
                run = 1;
            }
        }
        if run >= 5 {
            score += run - 2;
        }
    }
    for c in 0..size {
        let mut run = 1u32;
        for r in 1..size {
            if g[r * size + c] == g[(r - 1) * size + c] {
                run += 1;
            } else {
                if run >= 5 {
                    score += run - 2;
                }
                run = 1;
            }
        }
        if run >= 5 {
            score += run - 2;
        }
    }
    for r in 0..(size - 1) {
        for c in 0..(size - 1) {
            let v = g[r * size + c];
            if v == g[r * size + c + 1] && v == g[(r + 1) * size + c] && v == g[(r + 1) * size + c + 1] {
                score += 3;
            }
        }
    }
    let dark: usize = g.iter().map(|&v| v as usize).sum();
    let pct = (dark * 100) / (size * size);
    score += ((pct as isize - 50).unsigned_abs() as u32 / 5) * 10;
    score
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_url_with_valid_finder_patterns() {
        let qr = encode_qr_matrix("https://skimre.photo").unwrap();
        assert_eq!(qr.size, 25);
        assert!(qr.modules[0]);
        assert!(!qr.modules[25 + 1]);
        assert!(qr.modules[3 * 25 + 3]);
    }
}
