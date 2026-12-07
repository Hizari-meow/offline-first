import {
  computeBudgetStatus,
  monthBounds,
  resolveEffectiveCategoryParents,
  resolveEffectiveLiveBudgets,
  type BudgetStatus,
  type CategoryType,
} from "../../domain";
import type { DbExecutor } from "../types";

export interface BudgetProgressItem {
  id: string;
  category_id: string;
  category_name: string;
  category_color: string | null;
  category_icon: string | null;
  period: string;
  limit_minor: number;
  spent_minor: number;
  remaining_minor: number;
  percent_used: number;
  status: BudgetStatus;
}

interface BudgetRow {
  id: string;
  category_id: string;
  category_name: string;
  category_color: string | null;
  category_icon: string | null;
  period: string;
  limit_minor: number;
  deleted_at: string | null;
}

export async function listBudgetProgress(
  db: DbExecutor,
  period: string,
): Promise<BudgetProgressItem[]> {
  const { monthStart, nextMonthStart } = monthBounds(period);
  const [rawBudgets, livingCats, perCatExpense] = await Promise.all([
    db.getAllAsync<BudgetRow>(
      `SELECT
         b.id,
         b.category_id,
         c.name AS category_name,
         c.color AS category_color,
         c.icon AS category_icon,
         b.period,
         b.limit_minor,
         b.deleted_at
       FROM budgets b
       JOIN categories c
         ON c.id = b.category_id
        AND c.deleted_at IS NULL
       WHERE b.deleted_at IS NULL
         AND b.period = ?`,
      period,
    ),
    db.getAllAsync<{
      id: string;
      parent_id: string | null;
      type: CategoryType;
      deleted_at: string | null;
    }>(`SELECT id, parent_id, type, deleted_at FROM categories WHERE deleted_at IS NULL`),
    db.getAllAsync<{ category_id: string; spent_minor: number }>(
      `SELECT category_id, SUM(amount_minor) AS spent_minor
       FROM transactions
       WHERE deleted_at IS NULL
         AND type = 'expense'
         AND category_id IS NOT NULL
         AND occurred_local_date >= ?
         AND occurred_local_date < ?
       GROUP BY category_id`,
      monthStart,
      nextMonthStart,
    ),
  ]);

  const budgets = resolveEffectiveLiveBudgets(rawBudgets);
  const effectiveParents = resolveEffectiveCategoryParents(livingCats);
  const spentByCategory = new Map<string, number>();
  for (const row of perCatExpense) {
    spentByCategory.set(row.category_id, row.spent_minor);
  }

  return budgets
    .map((row) => {
      let spentMinor = spentByCategory.get(row.category_id) ?? 0;
      for (const [catId, effParent] of effectiveParents) {
        if (effParent === row.category_id) {
          spentMinor += spentByCategory.get(catId) ?? 0;
        }
      }
      const calc = computeBudgetStatus(spentMinor, row.limit_minor);
      return {
        id: row.id,
        category_id: row.category_id,
        category_name: row.category_name,
        category_color: row.category_color,
        category_icon: row.category_icon,
        period: row.period,
        limit_minor: row.limit_minor,
        spent_minor: spentMinor,
        remaining_minor: calc.remainingMinor,
        percent_used: calc.percentUsed,
        status: calc.status,
      };
    })
    .sort((a, b) => b.percent_used - a.percent_used);
}

export async function findLiveBudgetByCategoryPeriod(
  db: DbExecutor,
  categoryId: string,
  period: string,
): Promise<{ id: string; limit_minor: number } | null> {
  return db.getFirstAsync<{ id: string; limit_minor: number }>(
    `SELECT id, limit_minor
     FROM budgets
     WHERE deleted_at IS NULL AND category_id = ? AND period = ?
     ORDER BY id ASC
     LIMIT 1`,
    categoryId,
    period,
  );
}
