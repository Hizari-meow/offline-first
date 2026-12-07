export interface LiveBudgetCandidate {
  id: string;
  category_id: string;
  period: string;
  deleted_at: string | null;
}

/**
 * Khử trùng ngân sách đang sống cùng (category_id, period) tại thời điểm đọc (ADR-0013).
 *
 * - Chỉ xét bản ghi `deleted_at === null`.
 * - Nếu có nhiều thiết bị tạo đồng thời cho cùng (category_id, period), giữ duy nhất bản ghi có `id`
 *   nhỏ nhất theo thứ tự từ điển (tương ứng tạo sớm nhất với UUIDv7).
 * - Hàm thuần, bất biến theo thứ tự mảng đầu vào và lũy đẳng; không ghi đè dữ liệu DB.
 */
export function resolveEffectiveLiveBudgets<T extends LiveBudgetCandidate>(
  budgets: readonly T[],
): T[] {
  const winners = new Map<string, T>();

  for (const b of budgets) {
    if (b.deleted_at !== null) continue;
    const key = `${b.category_id}\0${b.period}`;
    const current = winners.get(key);
    if (!current || b.id < current.id) {
      winners.set(key, b);
    }
  }

  return Array.from(winners.values()).sort((a, b) => {
    if (a.period !== b.period) return a.period > b.period ? -1 : 1;
    if (a.category_id !== b.category_id) return a.category_id < b.category_id ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
