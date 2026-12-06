import { parsePeriod } from "./dates";
import { assertAmountMinor } from "./money";
import type { CategoryRef } from "./transaction-rules";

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

export function computeBudgetStatus(
  spentMinor: number,
  limitMinor: number,
): { percentUsed: number; remainingMinor: number; status: BudgetStatus } {
  assertAmountMinor(limitMinor);
  const safeSpent = Math.max(0, Math.trunc(spentMinor));
  const remainingMinor = limitMinor - safeSpent;
  const percentUsed = Math.round((safeSpent * 1000) / limitMinor) / 10;

  let status: BudgetStatus = "ok";
  if (safeSpent >= limitMinor) {
    status = "over";
  } else if (safeSpent * 10 >= limitMinor * 8) {
    status = "warning";
  }

  return { percentUsed, remainingMinor, status };
}

export function computePercentChange(currentMinor: number, previousMinor: number): number | null {
  if (previousMinor <= 0) return null;
  return Math.round(((currentMinor - previousMinor) * 1000) / previousMinor) / 10;
}
