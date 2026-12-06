import type { CategoryType } from "../../domain";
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
  if (type) {
    return db.getAllAsync<CategoryItem>(
      `SELECT id, parent_id, name, type, icon, color, deleted_at
       FROM categories
       WHERE deleted_at IS NULL AND type = ?
       ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, name ASC`,
      type,
    );
  }

  return db.getAllAsync<CategoryItem>(
    `SELECT id, parent_id, name, type, icon, color, deleted_at
     FROM categories
     WHERE deleted_at IS NULL
     ORDER BY type ASC, CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, name ASC`,
  );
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
