import { MAX_MONEY_MINOR } from "sync-core";

export { MAX_MONEY_MINOR };

const CURRENCY_META: Record<string, { decimals: number; symbol: string; after: boolean }> = {
  VND: { decimals: 0, symbol: "₫", after: true },
  USD: { decimals: 2, symbol: "$", after: false },
};

export function getCurrencyDecimals(currency: string): number {
  return CURRENCY_META[currency.toUpperCase()]?.decimals ?? 0;
}

export function assertAmountMinor(
  amountMinor: number,
  options: { allowZero?: boolean; allowNegative?: boolean } = {},
): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new Error("Số tiền phải là số nguyên an toàn");
  }
  if (Math.abs(amountMinor) > MAX_MONEY_MINOR) {
    throw new Error(`Số tiền vượt quá giới hạn cho phép (${MAX_MONEY_MINOR})`);
  }
  if (!options.allowNegative && amountMinor < 0) {
    throw new Error("Số tiền không được âm");
  }
  if (!options.allowZero && amountMinor === 0) {
    throw new Error("Số tiền phải lớn hơn 0");
  }
  return amountMinor;
}

/**
 * Chuyển chuỗi người dùng nhập thành số nguyên đơn vị nhỏ nhất (minor unit)
 * bằng xử lý chuỗi thuần, tuyệt đối không dùng `parseFloat(x) * 100`.
 */
export function parseMoneyInput(
  raw: string,
  currency: string,
  options: { allowZero?: boolean } = {},
): number {
  const decimals = getCurrencyDecimals(currency);
  const cleaned = raw.trim().replace(/\s+/g, "");
  if (!cleaned) {
    throw new Error("Vui lòng nhập số tiền");
  }
  if (cleaned.startsWith("-")) {
    throw new Error("Số tiền không được âm");
  }

  let intPart: string;
  let fracPart = "";

  if (decimals === 0) {
    // Với VND (0 chữ số thập phân): dấu . hoặc , thường là phân cách hàng nghìn (vd: 45.000 hoặc 45,000).
    // Nếu sau dấu phân cách có khác 3 chữ số (vd: "45.5"), từ chối vì tiền tệ không hỗ trợ lẻ.
    if (/^\d+$/.test(cleaned)) {
      intPart = cleaned;
    } else if (/^\d{1,3}([.,]\d{3})+$/.test(cleaned)) {
      intPart = cleaned.replace(/[.,]/g, "");
    } else {
      throw new Error("Số tiền không hợp lệ cho loại tiền tệ này");
    }
  } else {
    // Với tiền tệ có phần thập phân (vd: USD): cho phép dấu phẩy phân cách hàng nghìn và 1 dấu chấm thập phân.
    const noThousands = cleaned.replace(/,/g, "");
    const match = /^(\d+)(?:\.(\d+))?$/.exec(noThousands);
    if (!match) {
      throw new Error("Số tiền không hợp lệ");
    }
    intPart = match[1] ?? "0";
    fracPart = match[2] ?? "";
    if (fracPart.length > decimals) {
      throw new Error(`Chỉ hỗ trợ tối đa ${decimals} chữ số thập phân`);
    }
  }

  const paddedFrac = fracPart.padEnd(decimals, "0");
  const minor = Number(intPart) * 10 ** decimals + (paddedFrac ? Number(paddedFrac) : 0);
  return assertAmountMinor(minor, { allowZero: options.allowZero });
}

function groupThousands(digits: string, separator: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

export function formatMoney(amountMinor: number, currency: string): string {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new Error("Số tiền phải là số nguyên an toàn");
  }
  const code = currency.toUpperCase();
  const meta = CURRENCY_META[code];
  const decimals = meta?.decimals ?? 0;
  const sign = amountMinor < 0 ? "-" : "";
  const abs = Math.abs(amountMinor);

  if (decimals === 0) {
    const grouped = groupThousands(String(abs), ".");
    if (!meta) return `${sign}${grouped} ${code}`;
    return meta.after ? `${sign}${grouped} ${meta.symbol}` : `${sign}${meta.symbol}${grouped}`;
  }

  const scale = 10 ** decimals;
  const intPart = Math.floor(abs / scale);
  const fracPart = String(abs % scale).padStart(decimals, "0");
  const grouped = `${groupThousands(String(intPart), ",")}.${fracPart}`;
  if (!meta) return `${sign}${grouped} ${code}`;
  return meta.after ? `${sign}${grouped} ${meta.symbol}` : `${sign}${meta.symbol}${grouped}`;
}
