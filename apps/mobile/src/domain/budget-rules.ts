import { resolveEffectiveLiveBudgets } from "sync-core";
import { parsePeriod } from "./dates";
import { MAX_MONEY_MINOR, assertAmountMinor, formatMoney } from "./money";
import type { CategoryRef } from "./transaction-rules";

export { resolveEffectiveLiveBudgets };

export type BudgetStatus = "ok" | "warning" | "over";

export function validateBudgetInput(
  input: { category_id: string; period: string; limit_minor: number },
  category?: CategoryRef,
): void {
  parsePeriod(input.period);
  assertAmountMinor(input.limit_minor);

  if (!category || category.deleted_at !== null) {
    throw new Error("Danh mục ngân sách không tồn tại hoặc đã bị xóa");
  }
  if (category.type !== "expense") {
    throw new Error("Ngân sách chỉ áp dụng cho danh mục Chi tiêu");
  }
}

/**
 * ADR-0014: Tính trạng thái ngân sách bằng số nguyên thuần trên (spent, limit):
 * - over:    spent > limit
 * - warning: spent * 5 >= limit * 4 (và spent <= limit)
 * - ok:      spent * 5 < limit * 4
 * Không dùng số thực và không suy ra trạng thái từ percentUsed đã làm tròn.
 */
export function computeBudgetStatus(
  spentMinor: number,
  limitMinor: number,
): { percentUsed: number; remainingMinor: number; status: BudgetStatus } {
  assertAmountMinor(limitMinor);
  const safeSpent = Math.max(0, Math.trunc(spentMinor));
  if (!Number.isSafeInteger(safeSpent) || safeSpent > MAX_MONEY_MINOR * 10) {
    throw new Error("Tổng chi tiêu vượt giới hạn số nguyên an toàn");
  }
  const remainingMinor = limitMinor - safeSpent;
  const percentUsed = Math.round((safeSpent * 1000) / limitMinor) / 10;

  let status: BudgetStatus = "ok";
  if (safeSpent > limitMinor) {
    status = "over";
  } else if (safeSpent * 5 >= limitMinor * 4) {
    status = "warning";
  }

  return { percentUsed, remainingMinor, status };
}

export function formatBudgetRemainingLabel(remainingMinor: number, currency = "VND"): string {
  if (remainingMinor < 0) {
    return `Vượt ${formatMoney(Math.abs(remainingMinor), currency)}`;
  }
  if (remainingMinor === 0) {
    return "Đã dùng hết";
  }
  return `Còn ${formatMoney(remainingMinor, currency)}`;
}

export function summarizeBudgetAlerts<T extends { status: BudgetStatus }>(
  items: readonly T[],
): { overItems: T[]; warningItems: T[] } {
  return {
    overItems: items.filter((b) => b.status === "over"),
    warningItems: items.filter((b) => b.status === "warning"),
  };
}

export function computePercentChange(currentMinor: number, previousMinor: number): number | null {
  if (previousMinor <= 0) return null;
  return Math.round(((currentMinor - previousMinor) * 1000) / previousMinor) / 10;
}
