import { getCurrencyDecimals } from "./money";

export const UTF8_BOM = "\uFEFF";

export interface CsvTransactionRow {
  id: string;
  date: string;
  occurred_at: string;
  type: string;
  amount_minor: number;
  currency: string;
  wallet_name: string;
  to_wallet_name: string | null;
  category_name: string | null;
  note: string | null;
}

const FORMULA_PREFIX_RE = /^[\t\r\n ]*[=+\-@]/;
const CONTROL_PREFIX_RE = /^[\t\r]/;

/**
 * Chuyển số tiền minor unit sang chuỗi major unit dùng số nguyên thuần,
 * tránh sai số floating-point (VD: 55000 VND -> "55000", 5 cents USD -> "0.05").
 */
export function formatAmountMajorCsv(amountMinor: number, currency: string): string {
  const decimals = getCurrencyDecimals(currency);
  const truncated = Math.trunc(amountMinor);
  const sign = truncated < 0 ? "-" : "";
  const abs = Math.abs(truncated);
  if (decimals <= 0) {
    return `${sign}${abs}`;
  }
  const factor = 10 ** decimals;
  const whole = Math.floor(abs / factor);
  const frac = String(abs % factor).padStart(decimals, "0");
  return `${sign}${whole}.${frac}`;
}

/**
 * Chống CSV formula injection (=, +, -, @, kể cả tab/space đứng trước)
 * và escape theo chuẩn RFC 4180 khi chứa dấu phẩy, ngoặc kép hoặc xuống dòng.
 */
export function sanitizeCsvCell(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) {
    return "";
  }
  const str = String(raw);
  const safe = FORMULA_PREFIX_RE.test(str) || CONTROL_PREFIX_RE.test(str) ? `'${str}` : str;
  if (/[,"\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function buildTransactionsCsv(rows: readonly CsvTransactionRow[]): string {
  const header = "id,date,occurred_at,type,amount,currency,wallet,to_wallet,category,note";
  const lines = rows.map((row) =>
    [
      row.id,
      row.date,
      row.occurred_at,
      row.type,
      formatAmountMajorCsv(row.amount_minor, row.currency),
      row.currency,
      row.wallet_name,
      row.to_wallet_name ?? "",
      row.category_name ?? "",
      row.note ?? "",
    ]
      .map(sanitizeCsvCell)
      .join(","),
  );
  return `${UTF8_BOM}${[header, ...lines].join("\r\n")}`;
}
