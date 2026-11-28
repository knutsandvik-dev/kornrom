//! Små tidshjelpere uten ekstra avhengigheter.

/// Antall dager fra 1970-01-01 til en gitt dato (proleptisk gregoriansk, Howard Hinnants algoritme).
pub fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// «Veggklokke»-tid → sekunder (tolket som UTC). Returnerer `None` for ugyldige verdier.
pub fn civil_to_unix(year: i64, month: i64, day: i64, hour: i64, minute: i64, second: i64) -> Option<i64> {
    let valid = (1900..=2200).contains(&year)
        && (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && (0..=23).contains(&hour)
        && (0..=59).contains(&minute)
        && (0..=60).contains(&second);
    valid.then(|| days_from_civil(year, month, day) * 86_400 + hour * 3_600 + minute * 60 + second)
}

/// Tolker EXIF-dato «ÅÅÅÅ:MM:DD TT:MM:SS».
pub fn parse_exif_datetime(s: &str) -> Option<i64> {
    let num = |range: std::ops::Range<usize>| s.get(range)?.trim().parse::<i64>().ok();
    civil_to_unix(num(0..4)?, num(5..7)?, num(8..10)?, num(11..13)?, num(14..16)?, num(17..19)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn epoch_is_zero() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
    }

    #[test]
    fn known_date() {
        // 2024-02-29 12:34:56 UTC = 1709210096
        assert_eq!(civil_to_unix(2024, 2, 29, 12, 34, 56), Some(1_709_210_096));
    }

    #[test]
    fn exif_parsing() {
        assert_eq!(parse_exif_datetime("2024:02:29 12:34:56"), Some(1_709_210_096));
        assert_eq!(parse_exif_datetime("0000:00:00 00:00:00"), None);
        assert_eq!(parse_exif_datetime("tull"), None);
    }
}
