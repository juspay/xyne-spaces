/**
 * Excel serial dates: days since an epoch, with the time of day as the
 * fraction. Two quirks are reproduced on purpose, because files depend on
 * them:
 *  - the 1900 system counts a 29 Feb 1900 that never existed (serial 60);
 *  - the 1904 system (old Mac workbooks) starts 1462 days later.
 * All arithmetic is in UTC; a serial has no time zone.
 */

const MS_PER_DAY = 86_400_000
const EPOCH_1900 = Date.UTC(1899, 11, 30)
const OFFSET_1904 = 1462

export interface DateParts {
  year: number
  month: number // 1-12
  day: number
  hour: number
  minute: number
  second: number
  /** 0 = Sunday */
  weekday: number
}

export function serialToParts(serial: number, date1904 = false): DateParts {
  if (date1904) serial += OFFSET_1904
  let days = Math.floor(serial)
  // Round to the nearest second so 0.999999 does not print as 23:59:59.
  let secs = Math.round((serial - days) * 86400)
  if (secs >= 86400) {
    secs = 0
    days++
  }
  const hour = Math.floor(secs / 3600)
  const minute = Math.floor((secs % 3600) / 60)
  const second = secs % 60
  if (!date1904 && days === 60) {
    return { year: 1900, month: 2, day: 29, hour, minute, second, weekday: 3 }
  }
  // Serials before the phantom leap day are one day ahead of the real calendar.
  const d = new Date(EPOCH_1900 + (!date1904 && days < 60 ? days + 1 : days) * MS_PER_DAY)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour,
    minute,
    second,
    weekday: d.getUTCDay(),
  }
}

/** Month and day may overflow (month 13, day 0) and are normalised like Excel's DATE. */
export function partsToSerial(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  date1904 = false,
): number {
  const ms = Date.UTC(year, month - 1, day)
  let days = Math.round((ms - EPOCH_1900) / MS_PER_DAY)
  if (!date1904 && days <= 60) days -= 1
  if (date1904) days -= OFFSET_1904
  return days + (hour * 3600 + minute * 60 + second) / 86400
}

export function jsDateToSerial(d: Date, date1904 = false): number {
  return partsToSerial(
    d.getFullYear(),
    d.getMonth() + 1,
    d.getDate(),
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
    date1904,
  )
}
