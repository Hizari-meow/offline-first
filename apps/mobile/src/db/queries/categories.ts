import { resolveEffectiveCategoryParents, type CategoryType } from "../../domain";
import type { DbExecutor } from "../types";

export interface CategoryItem {
  id: string;
  parent_id: string | null;
  name: string;
  type: CategoryType;
  icon: string | null;
  color: string | null;
  deleted_at: string | null;
}

export async function listCategories(db: DbExecutor, type?: CategoryType): Promise<CategoryItem[]> {
  const rows = await db.getAllAsync<CategoryItem>(
    `SELECT id, parent_id, name, type, icon, color, deleted_at
     FROM categories
     WHERE deleted_at IS NULL`,
  );

  // ADR-0003 Mục 3: chuẩn hóa cây tối đa 2 cấp tại thời điểm đọc, giữ nguyên parent_id lưu trong DB.
  const effectiveParents = resolveEffectiveCategoryParents(rows);
  const filtered = rows
    .filter((row) => !type || row.type === type)
    .map((row) => ({
      ...row,
      parent_id: effectiveParents.get(row.id) ?? null,
    }));

  filtered.sort((a, b) => {
    if (!type && a.type !== b.type) {
      return a.type < b.type ? -1 : 1;
    }
    const aDepth = a.parent_id === null ? 0 : 1;
    const bDepth = b.parent_id === null ? 0 : 1;
    if (aDepth !== bDepth) return aDepth - bDepth;
    return a.name.localeCompare(b.name);
  });

  return filtered;
}

export async function findCategoryCascadeIds(
  db: DbExecutor,
  categoryId: string,
): Promise<{
  childCategoryIds: string[];
  transactionIds: string[];
  budgetIds: string[];
}> {
  const [children, txs, budgets] = await Promise.all([
    db.getAllAsync<{ id: string }>(
      "SELECT id FROM categories WHERE deleted_at IS NULL AND parent_id = ?",
      categoryId,
    ),
    db.getAllAsync<{ id: string }>(
      "SELECT id FROM transactions WHERE deleted_at IS NULL AND category_id = ?",
      categoryId,
    ),
    db.getAllAsync<{ id: string }>(
      "SELECT id FROM budgets WHERE deleted_at IS NULL AND category_id = ?",
      categoryId,
    ),
  ]);

  return {
    childCategoryIds: children.map((r) => r.id),
    transactionIds: txs.map((r) => r.id),
    budgetIds: budgets.map((r) => r.id),
  };
}
