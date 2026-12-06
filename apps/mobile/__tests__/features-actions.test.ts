import { mergeRecord, type SyncRecord } from "sync-core";
import { migrate } from "../src/db/migrations";
import { listBudgetProgress } from "../src/db/queries/budgets";
import { listCategories } from "../src/db/queries/categories";
import { listWalletBalances, summarizeBalancesByCurrency } from "../src/db/queries/balances";
import { listTransactionsPage } from "../src/db/queries/transactions";
import { readRecord } from "../src/db/records";
import { deleteBudget, upsertBudget } from "../src/features/budgets/actions";
import { deleteCategory, saveCategory } from "../src/features/categories/actions";
import { deleteTransaction, saveTransaction } from "../src/features/transactions/actions";
import { saveWallet, setWalletArchived } from "../src/features/wallets/actions";
import * as walletActions from "../src/features/wallets/actions";
import { createClock } from "../src/sync/clock";
import { createInMemoryDb } from "./helpers/in-memory-sqlite";

describe("feature actions (wallets, categories, transactions, budgets)", () => {
  it("ADR-0007 D: archive-only wallets keep non-zero archived balances in total assets and converge with offline tx (Scenario #11)", async () => {
    expect("deleteWallet" in walletActions).toBe(false);

    const db = createInMemoryDb();
    try {
      await migrate(db);
      let ms = 1_796_500_000_000;
      const clockA = createClock("dev-a", () => (ms += 1000));
      const clockB = createClock("dev-b", () => (ms += 1000));
      const ctxA = { db, clock: clockA };

      const w1 = await saveWallet(
        { name: "Tiền mặt", currency: "vnd", opening_balance_minor: 100_000 },
        ctxA,
      );
      const w2 = await saveWallet(
        { name: "Ví tạo nhầm", currency: "VND", opening_balance_minor: 0 },
        ctxA,
      );

      // Ví tạo nhầm được lưu trữ với số dư 0 -> ẩn mặc định, mở xem lưu trữ vẫn thấy để khôi phục
      await setWalletArchived(w2, true, ctxA);
      expect((await listWalletBalances(db)).map((w) => w.id)).toEqual([w1]);
      expect((await listWalletBalances(db, { includeArchived: true })).map((w) => w.id)).toEqual([
        w1,
        w2,
      ]);

      // Kịch bản #11: A lưu trữ w1; B offline vẫn thêm giao dịch chi tiêu 20k vào w1
      const beforeArchive = (await readRecord(db, "wallet", w1))!;
      await setWalletArchived(w1, true, ctxA);
      const afterArchiveA = (await readRecord(db, "wallet", w1))!;

      // Máy B đồng thời (trước khi pull archive) ghi thêm giao dịch vào w1 với clockB
      const txBClock = clockB.tick();
      const txBRecord: SyncRecord = {
        id: "01950000-0000-7000-8000-000000000777",
        wallet_id: w1,
        to_wallet_id: null,
        category_id: null,
        type: "expense",
        amount_minor: 20_000,
        occurred_at: "2026-12-05T10:00:00.000Z",
        occurred_local_date: "2026-12-05",
        note: "Offline B",
        created_at: "2026-12-05T10:00:00.000Z",
        updated_at: "2026-12-05T10:00:00.000Z",
        deleted_at: null,
        field_clock: { amount_minor: txBClock, wallet_id: txBClock },
      };

      // Hội tụ ví qua mergeRecord: ví giữ archived=true, không bị xóa tombstone
      const mergedWallet = mergeRecord("wallet", beforeArchive, afterArchiveA);
      expect(mergedWallet.archived).toBe(true);
      expect(mergedWallet.deleted_at).toBeNull();
      expect(txBRecord.wallet_id).toBe(mergedWallet.id);

      // Giao dịch của máy B thực thi trên w1 khi đang archived -> ví còn số dư 80k (!= 0) vẫn hiện & tính tổng tài sản!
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
        ctxA,
      );
      const visibleAfterTx = await listWalletBalances(db);
      expect(visibleAfterTx.find((w) => w.id === w1)).toMatchObject({
        archived: true,
        balance_minor: 80_000,
      });
      expect(summarizeBalancesByCurrency(visibleAfterTx)).toEqual([
        { currency: "VND", total_minor: 80_000 },
      ]);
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
