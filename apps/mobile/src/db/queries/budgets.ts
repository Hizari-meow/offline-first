import { computeBudgetStatus, monthBounds, type BudgetStatus } from "../../domain";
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
  spent_minor: number;
}

export async function listBudgetProgress(
  db: DbExecutor,
  period: string,
): Promise<BudgetProgressItem[]> {
  const { monthStart, nextMonthStart } = monthBounds(period);
  const rows = await db.getAllAsync<BudgetRow>(
    `SELECT
       b.id,
       b.category_id,
       c.name AS category_name,
       c.color AS category_color,
       c.icon AS category_icon,
       b.period,
       b.limit_minor,
       COALESCE(SUM(t.amount_minor), 0) AS spent_minor
     FROM budgets b
     JOIN categories c
       ON c.id = b.category_id
      AND c.deleted_at IS NULL
     LEFT JOIN transactions t
       ON t.deleted_at IS NULL
      AND t.type = 'expense'
      AND t.occurred_local_date >= ?
      AND t.occurred_local_date < ?
      AND t.category_id IN (
        SELECT id FROM categories
        WHERE deleted_at IS NULL
          AND (id = b.category_id OR parent_id = b.category_id)
      )
     WHERE b.deleted_at IS NULL
       AND b.period = ?
     GROUP BY b.id, b.category_id, c.name, c.color, c.icon, b.period, b.limit_minor`,
    monthStart,
    nextMonthStart,
    period,
  );

  return rows
    .map((row) => {
      const calc = computeBudgetStatus(row.spent_minor, row.limit_minor);
      return {
        id: row.id,
        category_id: row.category_id,
        category_name: row.category_name,
        category_color: row.category_color,
        category_icon: row.category_icon,
        period: row.period,
        limit_minor: row.limit_minor,
        spent_minor: row.spent_minor,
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
     LIMIT 1`,
    categoryId,
    period,
  );
}
