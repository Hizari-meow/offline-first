import { migrate } from "../src/db/migrations";
import { listBudgetProgress } from "../src/db/queries/budgets";
import { listCategories } from "../src/db/queries/categories";
import { listWalletBalances } from "../src/db/queries/balances";
import { listTransactionsPage } from "../src/db/queries/transactions";
import { deleteBudget, upsertBudget } from "../src/features/budgets/actions";
import { deleteCategory, saveCategory } from "../src/features/categories/actions";
import { deleteTransaction, saveTransaction } from "../src/features/transactions/actions";
import { deleteWallet, saveWallet, setWalletArchived } from "../src/features/wallets/actions";
import { createClock } from "../src/sync/clock";
import { createInMemoryDb } from "./helpers/in-memory-sqlite";

describe("feature actions (wallets, categories, transactions, budgets)", () => {
  it("creates, archives, and guards wallet deletion when live transactions exist", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      const clock = createClock("dev-feat", () => 1_796_500_000_000);
      const ctx = { db, clock };

      const w1 = await saveWallet(
        { name: "Tiền mặt", currency: "vnd", opening_balance_minor: 100_000 },
        ctx,
      );
      const w2 = await saveWallet(
        { name: "Ví phụ", currency: "VND", opening_balance_minor: 0 },
        ctx,
      );

      await saveTransaction(
        {
          wallet_id: w1,
          to_wallet_id: null,
          category_id: null,
          type: "expense",
          amount_minor: 20_000,
          occurred_at: "2026-12-05T10:00:00.000Z",
          occurred_local_date: "2026-12-05",
          note: "Test",
        },
        ctx,
      );

      await expect(deleteWallet(w1, ctx)).rejects.toThrow(/giao dịch/i);
      await setWalletArchived(w1, true, ctx);
      const allWithArchived = await listWalletBalances(db, { includeArchived: true });
      expect(allWithArchived.find((w) => w.id === w1)?.archived).toBe(true);

      await deleteWallet(w2, ctx);
      const remaining = await listWalletBalances(db, { includeArchived: true });
      expect(remaining.map((w) => w.id)).toEqual([w1]);
    } finally {
      db.close();
    }
  });

  it("enforces 2-level category rules and cascades soft-delete atomically per ADR-0003", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      let t = 1_796_500_000_000;
      const clock = createClock("dev-feat", () => {
        t += 1000;
        return t;
      });
      const ctx = { db, clock };

      const wId = await saveWallet(
        { name: "Ví", currency: "VND", opening_balance_minor: 500_000 },
        ctx,
      );
      const parentId = await saveCategory(
        { name: "Ăn uống", type: "expense", parent_id: null, color: "#E11D48", icon: "fast-food" },
        ctx,
      );
      const childId = await saveCategory(
        { name: "Cà phê", type: "expense", parent_id: parentId, color: "#F97316", icon: "cafe" },
        ctx,
      );

      // Chặn cấp 3
      await expect(
        saveCategory({ name: "Cà phê sữa", type: "expense", parent_id: childId }, ctx),
      ).rejects.toThrow(/2 cấp/i);

      // Giao dịch và ngân sách gắn với danh mục cha
      const txId = await saveTransaction(
        {
          wallet_id: wId,
          to_wallet_id: null,
          category_id: parentId,
          type: "expense",
          amount_minor: 50_000,
          occurred_at: "2026-12-05T10:00:00.000Z",
          occurred_local_date: "2026-12-05",
          note: "Bữa trưa",
        },
        ctx,
      );
      await upsertBudget({ category_id: parentId, period: "2026-12", limit_minor: 300_000 }, ctx);

      // Xóa mềm danh mục cha -> giao dịch thành Chưa phân loại (null), con lên cấp 1, ngân sách bị xóa mềm
      await deleteCategory(parentId, ctx);

      const cats = await listCategories(db);
      expect(cats.map((c) => c.id)).toEqual([childId]);
      expect(cats[0]?.parent_id).toBeNull();

      const page = await listTransactionsPage(db);
      const tx = page.items.find((x) => x.id === txId);
      expect(tx?.category_id).toBeNull();
      expect(tx?.category_name).toBeNull();

      const budgets = await listBudgetProgress(db, "2026-12");
      expect(budgets).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("upserts budget without hitting unique index conflict and soft-deletes transactions/budgets", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      let t = 1_796_500_000_000;
      const clock = createClock("dev-feat", () => {
        t += 1000;
        return t;
      });
      const ctx = { db, clock };

      const wId = await saveWallet(
        { name: "Ví", currency: "VND", opening_balance_minor: 1_000_000 },
        ctx,
      );
      const cId = await saveCategory({ name: "Mua sắm", type: "expense", parent_id: null }, ctx);

      const b1 = await upsertBudget(
        { category_id: cId, period: "2026-12", limit_minor: 500_000 },
        ctx,
      );
      const b2 = await upsertBudget(
        { category_id: cId, period: "2026-12", limit_minor: 900_000 },
        ctx,
      );
      expect(b2).toBe(b1);

      const budgets = await listBudgetProgress(db, "2026-12");
      expect(budgets).toHaveLength(1);
      expect(budgets[0]?.limit_minor).toBe(900_000);

      const txId = await saveTransaction(
        {
          wallet_id: wId,
          to_wallet_id: null,
          category_id: cId,
          type: "expense",
          amount_minor: 100_000,
          occurred_at: "2026-12-05T10:00:00.000Z",
          occurred_local_date: "2026-12-05",
          note: "Áo",
        },
        ctx,
      );
      await deleteTransaction(txId, ctx);
      expect((await listTransactionsPage(db)).items).toHaveLength(0);

      await deleteBudget(b1, ctx);
      expect(await listBudgetProgress(db, "2026-12")).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});
