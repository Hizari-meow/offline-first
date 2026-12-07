import { findLiveBudgetByCategoryPeriod, listCategories } from "../../db/queries";
import type { DbClient } from "../../db/types";
import { validateBudgetInput } from "../../domain";
import type { ClockPort } from "../../sync/clock";
import { mutate, mutateBatch } from "../../sync/mutate";
import { getRuntime } from "../../sync/runtime";

export interface ActionContext {
  db: DbClient;
  clock: ClockPort;
}

export interface UpsertBudgetInput {
  id?: string;
  category_id: string;
  period: string;
  limit_minor: number;
}

export async function upsertBudget(
  input: UpsertBudgetInput,
  ctx: ActionContext = getRuntime(),
): Promise<string> {
  const categories = await listCategories(ctx.db);
  const category = categories.find((c) => c.id === input.category_id);
  validateBudgetInput(
    { category_id: input.category_id, period: input.period, limit_minor: input.limit_minor },
    category,
  );

  const existing = input.id
    ? { id: input.id }
    : await findLiveBudgetByCategoryPeriod(ctx.db, input.category_id, input.period);

  return mutate(
    ctx.db,
    ctx.clock,
    "budget",
    {
      id: existing?.id,
      category_id: input.category_id,
      period: input.period,
      limit_minor: input.limit_minor,
    },
    { origin: "user" },
  );
}

export async function deleteBudget(
  budgetId: string,
  ctx: ActionContext = getRuntime(),
): Promise<string> {
  // ADR-0013: khi có nhiều bản ghi ngân sách sống trùng (category_id, period) do tạo offline đồng thời,
  // xóa tất cả bản ghi cùng nhóm để bản ghi từng bị ẩn ở tầng đọc không trồi lên sau khi xóa.
  const target = await ctx.db.getFirstAsync<{ category_id: string; period: string }>(
    `SELECT category_id, period FROM budgets WHERE id = ? LIMIT 1`,
    budgetId,
  );

  if (!target) {
    return mutate(ctx.db, ctx.clock, "budget", { id: budgetId }, { remove: true, origin: "user" });
  }

  const groupRows = await ctx.db.getAllAsync<{ id: string }>(
    `SELECT id FROM budgets WHERE deleted_at IS NULL AND category_id = ? AND period = ?`,
    target.category_id,
    target.period,
  );
  const ids = Array.from(new Set([budgetId, ...groupRows.map((r) => r.id)]));

  await mutateBatch(
    ctx.db,
    ctx.clock,
    ids.map((id) => ({
      entity: "budget" as const,
      patch: { id },
      remove: true,
      origin: "user" as const,
    })),
  );
  return budgetId;
}
