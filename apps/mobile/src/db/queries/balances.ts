import type { DbExecutor } from "../types";

export interface WalletBalance {
  id: string;
  name: string;
  currency: string;
  opening_balance_minor: number;
  archived: boolean;
  balance_minor: number;
}

export interface CurrencyBalanceTotal {
  currency: string;
  total_minor: number;
}

interface WalletBalanceRow {
  id: string;
  name: string;
  currency: string;
  opening_balance_minor: number;
  archived: number;
  balance_minor: number;
}

export async function listWalletBalances(
  db: DbExecutor,
  options: { includeArchived?: boolean } = {},
): Promise<WalletBalance[]> {
  const includeArchived = options.includeArchived ? 1 : 0;
  const rows = await db.getAllAsync<WalletBalanceRow>(
    `SELECT
       w.id,
       w.name,
       w.currency,
       w.opening_balance_minor,
       w.archived,
       w.opening_balance_minor
       + COALESCE(SUM(CASE
           WHEN t.type = 'income'   AND t.wallet_id    = w.id THEN  t.amount_minor
           WHEN t.type = 'expense'  AND t.wallet_id    = w.id THEN -t.amount_minor
           WHEN t.type = 'transfer' AND t.wallet_id    = w.id THEN -t.amount_minor
           WHEN t.type = 'transfer' AND t.to_wallet_id = w.id THEN  t.amount_minor
           ELSE 0
         END), 0) AS balance_minor
     FROM wallets w
     LEFT JOIN transactions t
       ON t.deleted_at IS NULL
      AND (t.wallet_id = w.id OR t.to_wallet_id = w.id)
     WHERE w.deleted_at IS NULL
     GROUP BY w.id, w.name, w.currency, w.opening_balance_minor, w.archived
     HAVING ? = 1 OR w.archived = 0 OR balance_minor <> 0
     ORDER BY w.archived ASC, w.name ASC`,
    includeArchived,
  );

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    currency: r.currency,
    opening_balance_minor: r.opening_balance_minor,
    archived: r.archived === 1,
    balance_minor: r.balance_minor,
  }));
}

export function summarizeBalancesByCurrency(
  wallets: readonly WalletBalance[],
): CurrencyBalanceTotal[] {
  const totals = new Map<string, number>();
  for (const w of wallets) {
    if (w.archived && w.balance_minor === 0) continue;
    totals.set(w.currency, (totals.get(w.currency) ?? 0) + w.balance_minor);
  }
  return Array.from(totals.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, total_minor]) => ({ currency, total_minor }));
}
