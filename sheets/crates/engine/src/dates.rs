//! Excel serial dates; a port of `packages/core/src/dates.ts`.

const OFFSET_1904: f64 = 1462.0;
/// Days from 1899-12-30 (serial 0 of the 1900 system) to 1970-01-01.
const EPOCH_1900_TO_UNIX: i64 = 25_569;
/// `Date` covers +-100,000,000 days around 1970; beyond that JavaScript yields NaN.
const MAX_DAYS: f64 = 100_000_000.0;

pub struct Parts {
    pub year: f64,
    pub month: f64,
    pub day: f64,
    pub hour: f64,
    pub minute: f64,
    pub second: f64,
    /// 0 = Sunday
    pub weekday: f64,
}

/// Days since 1970-01-01 for a proleptic Gregorian date (month 1-12).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + if m <= 2 { 1 } else { 0 }, m, d)
}

pub fn days_in_month(y: i64, m: i64) -> i64 {
    days_from_civil(if m == 12 { y + 1 } else { y }, if m == 12 { 1 } else { m + 1 }, 1) - days_from_civil(y, m, 1)
}

pub fn serial_to_parts(serial: f64, date1904: bool) -> Parts {
    let serial = if date1904 { serial + OFFSET_1904 } else { serial };
    let mut days = serial.floor();
    // Round to the nearest second so 0.999999 does not print as 23:59:59.
    let mut secs = crate::value::js_round((serial - days) * 86400.0);
    if secs >= 86400.0 {
        secs = 0.0;
        days += 1.0;
    }
    let hour = (secs / 3600.0).floor();
    let minute = ((secs % 3600.0) / 60.0).floor();
    let second = secs % 60.0;
    if !date1904 && days == 60.0 {
        return Parts { year: 1900.0, month: 2.0, day: 29.0, hour, minute, second, weekday: 3.0 };
    }
    // Serials before the phantom leap day are one day ahead of the real calendar.
    let d = if !date1904 && days < 60.0 { days + 1.0 } else { days };
    if !(d.abs() < MAX_DAYS) {
        let n = f64::NAN;
        return Parts { year: n, month: n, day: n, hour, minute, second, weekday: n };
    }
    let unix = d as i64 - EPOCH_1900_TO_UNIX;
    let (y, m, dd) = civil_from_days(unix);
    Parts { year: y as f64, month: m as f64, day: dd as f64, hour, minute, second, weekday: (unix + 4).rem_euclid(7) as f64 }
}

/// Month and day may overflow (month 13, day 0) and are normalised like Excel's DATE.
pub fn parts_to_serial(year: f64, month: f64, day: f64, hour: f64, minute: f64, second: f64, date1904: bool) -> f64 {
    if !(year.abs() < 1e7 && month.abs() < 1e9 && day.abs() < 1e10) {
        return f64::NAN;
    }
    let m0 = month as i64 - 1;
    let y = year as i64 + m0.div_euclid(12);
    let unix = days_from_civil(y, m0.rem_euclid(12) + 1, 1) + day as i64 - 1;
    if (unix as f64).abs() > MAX_DAYS {
        return f64::NAN;
    }
    let mut days = (unix + EPOCH_1900_TO_UNIX) as f64;
    if !date1904 && days <= 60.0 {
        days -= 1.0;
    }
    if date1904 {
        days -= OFFSET_1904;
    }
    days + (hour * 3600.0 + minute * 60.0 + second) / 86400.0
}

/// The serial for a wall-clock instant given as milliseconds since the Unix epoch in local time.
pub fn local_ms_to_serial(local_ms: f64, date1904: bool) -> f64 {
    let days = (local_ms / 86_400_000.0).floor();
    let secs = ((local_ms - days * 86_400_000.0) / 1000.0).floor();
    let (y, m, d) = civil_from_days(days as i64);
    parts_to_serial(y as f64, m as f64, d as f64, (secs / 3600.0).floor(), ((secs % 3600.0) / 60.0).floor(), secs % 60.0, date1904)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn excel_serials() {
        assert_eq!(parts_to_serial(1900.0, 1.0, 1.0, 0.0, 0.0, 0.0, false), 1.0);
        assert_eq!(parts_to_serial(1900.0, 3.0, 1.0, 0.0, 0.0, 0.0, false), 61.0);
        assert_eq!(parts_to_serial(2024.0, 1.0, 1.0, 0.0, 0.0, 0.0, false), 45292.0);
        let p = serial_to_parts(45292.5, false);
        assert_eq!((p.year, p.month, p.day, p.hour, p.weekday), (2024.0, 1.0, 1.0, 12.0, 1.0));
        let p = serial_to_parts(1.0, false);
        assert_eq!((p.year, p.month, p.day), (1900.0, 1.0, 1.0));
    }
}
