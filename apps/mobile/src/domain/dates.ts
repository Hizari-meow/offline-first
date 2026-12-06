const PERIOD_REGEX = /^(\d{4})-(\d{2})$/;
const LOCAL_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function daysInUtcMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isValidLocalDate(value: string): boolean {
  const m = LOCAL_DATE_REGEX.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= daysInUtcMonth(year, month);
}

/**
 * Chuyển mốc thời gian UTC sang chuỗi YYYY-MM-DD theo múi giờ địa phương lúc tạo giao dịch.
 */
export function toLocalDate(date: Date, timeZone?: string): string {
  if (timeZone) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const year = parts.find((p) => p.type === "year")?.value;
    const month = parts.find((p) => p.type === "month")?.value;
    const day = parts.find((p) => p.type === "day")?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  }

  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function currentPeriod(date = new Date(), timeZone?: string): string {
  return toLocalDate(date, timeZone).slice(0, 7);
}

export function parsePeriod(period: string): { year: number; month: number } {
  const match = PERIOD_REGEX.exec(period);
  if (!match) {
    throw new Error("Kỳ ngân sách phải có định dạng YYYY-MM");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) {
    throw new Error("Tháng trong kỳ ngân sách phải từ 01 đến 12");
  }
  return { year, month };
}

export function shiftPeriod(period: string, deltaMonths: number): string {
  const { year, month } = parsePeriod(period);
  const d = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}

export function monthBounds(period: string): {
  period: string;
  monthStart: string;
  nextMonthStart: string;
  daysInMonth: number;
} {
  const { year, month } = parsePeriod(period);
  const nextPeriod = shiftPeriod(period, 1);
  return {
    period,
    monthStart: `${period}-01`,
    nextMonthStart: `${nextPeriod}-01`,
    daysInMonth: daysInUtcMonth(year, month),
  };
}

export function yearBounds(year: number): { yearStart: string; nextYearStart: string } {
  if (!Number.isInteger(year) || year < 1970 || year > 9999) {
    throw new Error("Năm không hợp lệ");
  }
  return {
    yearStart: `${year}-01-01`,
    nextYearStart: `${year + 1}-01-01`,
  };
}

export function trailingDaysRange(
  endLocalDate: string,
  days: number,
): { from: string; to: string } {
  if (!isValidLocalDate(endLocalDate)) {
    throw new Error("Ngày kết thúc không hợp lệ");
  }
  if (!Number.isInteger(days) || days < 1) {
    throw new Error("Số ngày phải >= 1");
  }
  const [y, m, d] = endLocalDate.split("-").map(Number);
  const endUtc = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  const startUtc = new Date(endUtc.getTime() - (days - 1) * 86_400_000);
  const from = `${startUtc.getUTCFullYear()}-${pad2(startUtc.getUTCMonth() + 1)}-${pad2(startUtc.getUTCDate())}`;
  return { from, to: endLocalDate };
}
