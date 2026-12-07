import {
  computePercentChange,
  monthBounds,
  resolveEffectiveCategoryParents,
  shiftPeriod,
  yearBounds,
  type CategoryType,
} from "../../domain";
import type { DbExecutor } from "../types";

export interface MonthlyOverview {
  income_minor: number;
  expense_minor: number;
  net_minor: number;
}

export interface MonthlySeriesPoint {
  month: string;
  income_minor: number;
  expense_minor: number;
}

export interface CategoryExpenseSlice {
  category_id: string | null;
  category_name: string;
  color: string | null;
  total_minor: number;
  percent: number;
}

export interface DailyTrendPoint {
  day: string;
  expense_minor: number;
  avg7_minor: number;
}

export interface CategoryPeriodComparison {
  category_id: string | null;
  category_name: string;
  color: string | null;
  current_minor: number;
  previous_minor: number;
  percent_change: number | null;
}

export interface TopExpenseItem {
  id: string;
  occurred_local_date: string;
  amount_minor: number;
  note: string | null;
  category_name: string;
}

export interface MonthlyProjection {
  spent_so_far_minor: number;
  avg_per_day_minor: number;
  projected_minor: number;
}

export interface OutboxSummary {
  pending: number;
  sending: number;
  failed: number;
}

export async function getMonthlyOverview(db: DbExecutor, period: string): Promise<MonthlyOverview> {
  const { monthStart, nextMonthStart } = monthBounds(period);
  const row = await db.getFirstAsync<MonthlyOverview>(
    `SELECT
       COALESCE(SUM(CASE WHEN type = 'income'  THEN amount_minor END), 0) AS income_minor,
       COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_minor END), 0) AS expense_minor,
       COALESCE(SUM(CASE WHEN type = 'income'  THEN amount_minor END), 0)
       - COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_minor END), 0) AS net_minor
     FROM transactions
     WHERE deleted_at IS NULL
       AND type IN ('income', 'expense')
       AND occurred_local_date >= ?
       AND occurred_local_date < ?`,
    monthStart,
    nextMonthStart,
  );
  return row ?? { income_minor: 0, expense_minor: 0, net_minor: 0 };
}

export async function getYearlyMonthlySeries(
  db: DbExecutor,
  year: number,
): Promise<MonthlySeriesPoint[]> {
  const { yearStart, nextYearStart } = yearBounds(year);
  const rows = await db.getAllAsync<MonthlySeriesPoint>(
    `SELECT
       substr(occurred_local_date, 1, 7) AS month,
       SUM(CASE WHEN type = 'income'  THEN amount_minor ELSE 0 END) AS income_minor,
       SUM(CASE WHEN type = 'expense' THEN amount_minor ELSE 0 END) AS expense_minor
     FROM transactions
     WHERE deleted_at IS NULL
       AND type IN ('income', 'expense')
       AND occurred_local_date >= ?
       AND occurred_local_date < ?
     GROUP BY month
     ORDER BY month`,
    yearStart,
    nextYearStart,
  );

  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const fullYear: MonthlySeriesPoint[] = [];
  for (let m = 1; m <= 12; m += 1) {
    const month = `${year}-${String(m).padStart(2, "0")}`;
    fullYear.push(byMonth.get(month) ?? { month, income_minor: 0, expense_minor: 0 });
  }
  return fullYear;
}

export async function getExpenseByCategory(
  db: DbExecutor,
  from: string,
  to: string,
  options: { groupByParent?: boolean } = {},
): Promise<CategoryExpenseSlice[]> {
  if (options.groupByParent) {
    const [rawCats, perCat] = await Promise.all([
      db.getAllAsync<{
        id: string;
        parent_id: string | null;
        name: string;
        type: CategoryType;
        color: string | null;
        deleted_at: string | null;
      }>(
        `SELECT id, parent_id, name, type, color, deleted_at
         FROM categories
         WHERE deleted_at IS NULL`,
      ),
      db.getAllAsync<{ category_id: string | null; total_minor: number }>(
        `SELECT category_id, SUM(amount_minor) AS total_minor
         FROM transactions
         WHERE deleted_at IS NULL
           AND type = 'expense'
           AND occurred_local_date >= ?
           AND occurred_local_date < ?
         GROUP BY category_id`,
        from,
        to,
      ),
    ]);

    const effectiveParents = resolveEffectiveCategoryParents(rawCats);
    const catById = new Map(rawCats.map((c) => [c.id, c]));
    const totals = new Map<
      string | null,
      {
        category_id: string | null;
        category_name: string;
        color: string | null;
        total_minor: number;
      }
    >();

    let grandTotal = 0;
    for (const row of perCat) {
      grandTotal += row.total_minor;
      const cat = row.category_id ? catById.get(row.category_id) : undefined;
      const targetId = cat ? (effectiveParents.get(cat.id) ?? cat.id) : null;
      const targetCat = targetId ? catById.get(targetId) : undefined;
      const existing = totals.get(targetCat ? targetCat.id : null);
      if (existing) {
        existing.total_minor += row.total_minor;
      } else {
        totals.set(targetCat ? targetCat.id : null, {
          category_id: targetCat ? targetCat.id : null,
          category_name: targetCat ? targetCat.name : "Chưa phân loại",
          color: targetCat ? targetCat.color : null,
          total_minor: row.total_minor,
        });
      }
    }

    return Array.from(totals.values())
      .map((entry) => ({
        ...entry,
        percent: grandTotal > 0 ? Math.round((1000 * entry.total_minor) / grandTotal) / 10 : 0,
      }))
      .sort((a, b) => {
        if (a.total_minor !== b.total_minor) return b.total_minor - a.total_minor;
        return a.category_name < b.category_name ? -1 : a.category_name > b.category_name ? 1 : 0;
      });
  }

  return db.getAllAsync<CategoryExpenseSlice>(
    `WITH per_cat AS (
       SELECT category_id, SUM(amount_minor) AS total_minor
       FROM transactions
       WHERE deleted_at IS NULL
         AND type = 'expense'
         AND occurred_local_date >= ?
         AND occurred_local_date < ?
       GROUP BY category_id
     )
     SELECT
       c.id AS category_id,
       COALESCE(c.name, 'Chưa phân loại') AS category_name,
       c.color AS color,
       p.total_minor AS total_minor,
       ROUND(100.0 * p.total_minor / SUM(p.total_minor) OVER (), 1) AS percent
     FROM per_cat p
     LEFT JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
     ORDER BY p.total_minor DESC, category_name ASC`,
    from,
    to,
  );
}

export async function getDailyExpenseTrend(
  db: DbExecutor,
  from: string,
  to: string,
): Promise<DailyTrendPoint[]> {
  return db.getAllAsync<DailyTrendPoint>(
    `WITH RECURSIVE days(d) AS (
       SELECT date(?)
       UNION ALL
       SELECT date(d, '+1 day') FROM days WHERE d < date(?)
     ),
     daily AS (
       SELECT
         days.d AS day,
         COALESCE(SUM(t.amount_minor), 0) AS expense_minor
       FROM days
       LEFT JOIN transactions t
         ON t.occurred_local_date = days.d
        AND t.type = 'expense'
        AND t.deleted_at IS NULL
       GROUP BY days.d
     )
     SELECT
       day,
       expense_minor,
       AVG(expense_minor) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW) AS avg7_minor
     FROM daily
     ORDER BY day`,
    from,
    to,
  );
}

export async function comparePeriodByCategory(
  db: DbExecutor,
  period: string,
): Promise<CategoryPeriodComparison[]> {
  const prevPeriod = shiftPeriod(period, -1);
  const { monthStart: curStart, nextMonthStart: curEnd } = monthBounds(period);
  const { monthStart: prevStart, nextMonthStart: prevEnd } = monthBounds(prevPeriod);

  const rows = await db.getAllAsync<{
    category_id: string | null;
    category_name: string;
    color: string | null;
    current_minor: number;
    previous_minor: number;
  }>(
    `SELECT
       c.id AS category_id,
       COALESCE(c.name, 'Chưa phân loại') AS category_name,
       c.color AS color,
       SUM(CASE WHEN t.occurred_local_date >= ? AND t.occurred_local_date < ? THEN t.amount_minor ELSE 0 END) AS current_minor,
       SUM(CASE WHEN t.occurred_local_date >= ? AND t.occurred_local_date < ? THEN t.amount_minor ELSE 0 END) AS previous_minor
     FROM transactions t
     LEFT JOIN categories c ON c.id = t.category_id AND c.deleted_at IS NULL
     WHERE t.deleted_at IS NULL
       AND t.type = 'expense'
       AND t.occurred_local_date >= ?
       AND t.occurred_local_date < ?
     GROUP BY c.id, COALESCE(c.name, 'Chưa phân loại'), c.color
     ORDER BY current_minor DESC, previous_minor DESC`,
    curStart,
    curEnd,
    prevStart,
    prevEnd,
    prevStart,
    curEnd,
  );

  return rows.map((r) => ({
    ...r,
    percent_change: computePercentChange(r.current_minor, r.previous_minor),
  }));
}

export async function getTopExpenses(
  db: DbExecutor,
  from: string,
  to: string,
  limit = 5,
): Promise<TopExpenseItem[]> {
  return db.getAllAsync<TopExpenseItem>(
    `SELECT
       t.id,
       t.occurred_local_date,
       t.amount_minor,
       t.note,
       COALESCE(c.name, 'Chưa phân loại') AS category_name
     FROM transactions t
     LEFT JOIN categories c ON c.id = t.category_id AND c.deleted_at IS NULL
     WHERE t.deleted_at IS NULL
       AND t.type = 'expense'
       AND t.occurred_local_date >= ?
       AND t.occurred_local_date < ?
     ORDER BY t.amount_minor DESC
     LIMIT ?`,
    from,
    to,
    limit,
  );
}

export async function getMonthlyProjection(
  db: DbExecutor,
  period: string,
  daysElapsed: number,
): Promise<MonthlyProjection> {
  const { monthStart, nextMonthStart, daysInMonth } = monthBounds(period);
  const safeDaysElapsed = Math.max(1, Math.min(Math.trunc(daysElapsed), daysInMonth));

  const row = await db.getFirstAsync<MonthlyProjection>(
    `SELECT
       COALESCE(SUM(amount_minor), 0) AS spent_so_far_minor,
       COALESCE(SUM(amount_minor), 0) * 1.0 / ? AS avg_per_day_minor,
       CAST(COALESCE(SUM(amount_minor), 0) * 1.0 / ? * ? AS INTEGER) AS projected_minor
     FROM transactions
     WHERE deleted_at IS NULL
       AND type = 'expense'
       AND occurred_local_date >= ?
       AND occurred_local_date < ?`,
    safeDaysElapsed,
    safeDaysElapsed,
    daysInMonth,
    monthStart,
    nextMonthStart,
  );

  return row ?? { spent_so_far_minor: 0, avg_per_day_minor: 0, projected_minor: 0 };
}

export async function getOutboxSummary(db: DbExecutor): Promise<OutboxSummary> {
  const rows = await db.getAllAsync<{ status: keyof OutboxSummary; n: number }>(
    "SELECT status, COUNT(*) AS n FROM outbox GROUP BY status",
  );
  const summary: OutboxSummary = { pending: 0, sending: 0, failed: 0 };
  for (const r of rows) {
    summary[r.status] = r.n;
  }
  return summary;
}
