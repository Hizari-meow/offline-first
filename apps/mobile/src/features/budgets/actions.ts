import { findLiveBudgetByCategoryPeriod, listCategories } from "../../db/queries";
import type { DbClient } from "../../db/types";
import { validateBudgetInput } from "../../domain";
import type { ClockPort } from "../../sync/clock";
import { mutate } from "../../sync/mutate";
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
  return mutate(ctx.db, ctx.clock, "budget", { id: budgetId }, { remove: true, origin: "user" });
}
