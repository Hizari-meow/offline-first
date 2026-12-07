import { migrate } from "../src/db/migrations";
import { listBudgetProgress } from "../src/db/queries/budgets";
import { listWalletBalances, summarizeBalancesByCurrency } from "../src/db/queries/balances";
import { listCategories } from "../src/db/queries/categories";
import {
  comparePeriodByCategory,
  getDailyExpenseTrend,
  getExpenseByCategory,
  getMonthlyOverview,
  getMonthlyProjection,
  getOutboxSummary,
  getTopExpenses,
  getYearlyMonthlySeries,
} from "../src/db/queries/stats";
import { listTransactionsPage } from "../src/db/queries/transactions";
import { createClock } from "../src/sync/clock";
import { mutate } from "../src/sync/mutate";
import { applyPullBatch } from "../src/sync/sync-state";
import { createInMemoryDb } from "./helpers/in-memory-sqlite";

describe("SQLite stats, balance, budget, and cursor queries (Part E)", () => {
  it("accurately handles 23:30 month-end transactions, transfers, soft-deleted records, and 2-level categories", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      let tickMs = 1_796_500_000_000;
      const clock = createClock("dev-query-test", () => {
        tickMs += 1000;
        return tickMs;
      });

      const wCash = await mutate(db, clock, "wallet", {
        name: "Tiền mặt",
        currency: "VND",
        opening_balance_minor: 1_000_000,
        archived: false,
      });
      const wBank = await mutate(db, clock, "wallet", {
        name: "Ngân hàng",
        currency: "VND",
        opening_balance_minor: 5_000_000,
        archived: false,
      });
      const wArchivedZero = await mutate(db, clock, "wallet", {
        name: "Ví lưu trữ rỗng",
        currency: "VND",
        opening_balance_minor: 0,
        archived: true,
      });
      const wArchivedNonZero = await mutate(db, clock, "wallet", {
        name: "Ví đã lưu trữ",
        currency: "VND",
        opening_balance_minor: 999_999,
        archived: true,
      });
      await mutate(
        db,
        clock,
        "wallet",
        {
          name: "Ví đã xóa",
          currency: "VND",
          opening_balance_minor: 888_888,
          archived: false,
        },
        { remove: true },
      );

      const cFood = await mutate(db, clock, "category", {
        name: "Ăn uống",
        type: "expense",
        color: "#E11D48",
        icon: "restaurant-outline",
        parent_id: null,
      });
      const cCoffee = await mutate(db, clock, "category", {
        name: "Cà phê",
        type: "expense",
        color: "#F97316",
        icon: "cafe-outline",
        parent_id: cFood,
      });
      const cSalary = await mutate(db, clock, "category", {
        name: "Lương",
        type: "income",
        color: "#059669",
        icon: "cash-outline",
        parent_id: null,
      });

      // Tháng 11
      await mutate(db, clock, "transaction", {
        wallet_id: wCash,
        to_wallet_id: null,
        category_id: cFood,
        type: "expense",
        amount_minor: 200_000,
        occurred_at: "2026-11-20T05:00:00.000Z",
        occurred_local_date: "2026-11-20",
        note: "Ăn tháng 11",
      });

      // Tháng 12: thu lương + chi ăn uống + chi cà phê (23:30 cuối tháng VN) + chưa phân loại + chuyển ví + bản ghi đã xóa
      await mutate(db, clock, "transaction", {
        wallet_id: wBank,
        to_wallet_id: null,
        category_id: cSalary,
        type: "income",
        amount_minor: 10_000_000,
        occurred_at: "2026-12-01T02:00:00.000Z",
        occurred_local_date: "2026-12-01",
        note: "Lương tháng 12",
      });
      await mutate(db, clock, "transaction", {
        wallet_id: wCash,
        to_wallet_id: null,
        category_id: cFood,
        type: "expense",
        amount_minor: 300_000,
        occurred_at: "2026-12-10T05:00:00.000Z",
        occurred_local_date: "2026-12-10",
        note: "Cơm trưa",
      });
      await mutate(db, clock, "transaction", {
        wallet_id: wCash,
        to_wallet_id: null,
        category_id: null,
        type: "expense",
        amount_minor: 150_000,
        occurred_at: "2026-12-15T06:00:00.000Z",
        occurred_local_date: "2026-12-15",
        note: "Chi khác",
      });
      await mutate(db, clock, "transaction", {
        wallet_id: wBank,
        to_wallet_id: wCash,
        category_id: null,
        type: "transfer",
        amount_minor: 1_000_000,
        occurred_at: "2026-12-20T08:00:00.000Z",
        occurred_local_date: "2026-12-20",
        note: "Rút tiền mặt",
      });
      await mutate(
        db,
        clock,
        "transaction",
        {
          wallet_id: wCash,
          to_wallet_id: null,
          category_id: cFood,
          type: "expense",
          amount_minor: 9_999_999,
          occurred_at: "2026-12-18T08:00:00.000Z",
          occurred_local_date: "2026-12-18",
          note: "Đã xóa nhầm",
        },
        { remove: true },
      );
      // 23:30 ngày 31/12/2026 theo múi giờ UTC-5 (UTC là 2027-01-01T04:30:00Z -> vẫn thuộc 2026-12-31!)
      await mutate(db, clock, "transaction", {
        wallet_id: wCash,
        to_wallet_id: null,
        category_id: cCoffee,
        type: "expense",
        amount_minor: 50_000,
        occurred_at: "2027-01-01T04:30:00.000Z",
        occurred_local_date: "2026-12-31",
        note: "Cà phê giao thừa",
      });
      // 00:30 ngày 01/01/2027 giờ VN (UTC là 2026-12-31T17:30:00Z -> phải tính sang 2027-01-01!)
      await mutate(db, clock, "transaction", {
        wallet_id: wCash,
        to_wallet_id: null,
        category_id: cFood,
        type: "expense",
        amount_minor: 400_000,
        occurred_at: "2026-12-31T17:30:00.000Z",
        occurred_local_date: "2027-01-01",
        note: "Ăn sáng năm mới",
      });

      // Ngân sách 400k trên danh mục cha Ăn uống (thực chi = 300k cha + 50k con Cà phê = 350k = 87.5%)
      await mutate(db, clock, "budget", {
        category_id: cFood,
        period: "2026-12",
        limit_minor: 400_000,
      });

      // E1: Số dư ví (ADR-0007 Phương án D: ví lưu trữ có số dư != 0 vẫn hiện và cộng vào tổng tài sản; ví lưu trữ rỗng bị ẩn mặc định)
      const balances = await listWalletBalances(db);
      expect(balances.find((w) => w.id === wArchivedZero)).toBeUndefined();
      expect(balances.find((w) => w.id === wArchivedNonZero)?.balance_minor).toBe(999_999);
      expect(balances.find((w) => w.id === wBank)?.balance_minor).toBe(14_000_000);
      expect(balances.find((w) => w.id === wCash)?.balance_minor).toBe(900_000);
      expect(summarizeBalancesByCurrency(balances)).toEqual([
        { currency: "VND", total_minor: 15_899_999 },
      ]);

      // E2: Tổng quan tháng 2026-12
      const overview = await getMonthlyOverview(db, "2026-12");
      expect(overview).toEqual({
        income_minor: 10_000_000,
        expense_minor: 500_000,
        net_minor: 9_500_000,
      });

      // E3: 12 tháng năm 2026 (điền 0 cho tháng trống)
      const series = await getYearlyMonthlySeries(db, 2026);
      expect(series).toHaveLength(12);
      expect(series[0]).toEqual({ month: "2026-01", income_minor: 0, expense_minor: 0 });
      expect(series[10]).toEqual({ month: "2026-11", income_minor: 0, expense_minor: 200_000 });
      expect(series[11]).toEqual({
        month: "2026-12",
        income_minor: 10_000_000,
        expense_minor: 500_000,
      });

      // E4: Chi theo danh mục (chi tiết & gộp cha)
      const byLeaf = await getExpenseByCategory(db, "2026-12-01", "2027-01-01", {
        groupByParent: false,
      });
      expect(byLeaf).toEqual([
        {
          category_id: cFood,
          category_name: "Ăn uống",
          color: "#E11D48",
          total_minor: 300_000,
          percent: 60,
        },
        {
          category_id: null,
          category_name: "Chưa phân loại",
          color: null,
          total_minor: 150_000,
          percent: 30,
        },
        {
          category_id: cCoffee,
          category_name: "Cà phê",
          color: "#F97316",
          total_minor: 50_000,
          percent: 10,
        },
      ]);

      const byParent = await getExpenseByCategory(db, "2026-12-01", "2027-01-01", {
        groupByParent: true,
      });
      expect(byParent).toEqual([
        {
          category_id: cFood,
          category_name: "Ăn uống",
          color: "#E11D48",
          total_minor: 350_000,
          percent: 70,
        },
        {
          category_id: null,
          category_name: "Chưa phân loại",
          color: null,
          total_minor: 150_000,
          percent: 30,
        },
      ]);

      // E5: Đường xu hướng 30 ngày (điền ngày trống + avg7_minor)
      const trend = await getDailyExpenseTrend(db, "2026-12-02", "2026-12-31");
      expect(trend).toHaveLength(30);
      expect(trend.find((d) => d.day === "2026-12-02")?.expense_minor).toBe(0);
      expect(trend.find((d) => d.day === "2026-12-10")?.expense_minor).toBe(300_000);
      expect(trend.find((d) => d.day === "2026-12-31")?.expense_minor).toBe(50_000);
      expect(trend.find((d) => d.day === "2026-12-31")?.avg7_minor).toBeCloseTo(50_000 / 7, 1);

      // E6: Ngân sách gộp chi tiêu con
      const budgets = await listBudgetProgress(db, "2026-12");
      expect(budgets).toHaveLength(1);
      expect(budgets[0]).toMatchObject({
        category_id: cFood,
        category_name: "Ăn uống",
        limit_minor: 400_000,
        spent_minor: 350_000,
        remaining_minor: 50_000,
        percent_used: 87.5,
        status: "warning",
      });

      // E7: So sánh với tháng trước
      const comp = await comparePeriodByCategory(db, "2026-12");
      const foodComp = comp.find((c) => c.category_id === cFood);
      expect(foodComp).toMatchObject({
        current_minor: 300_000,
        previous_minor: 200_000,
        percent_change: 50,
      });

      // E8: Top 5 + cursor pagination + projection + outbox summary
      const top = await getTopExpenses(db, "2026-12-01", "2027-01-01", 5);
      expect(top.map((t) => t.amount_minor)).toEqual([300_000, 150_000, 50_000]);

      const page1 = await listTransactionsPage(db, { limit: 3 });
      expect(page1.items).toHaveLength(3);
      expect(page1.hasMore).toBe(true);
      expect(page1.items[0]?.occurred_local_date).toBe("2027-01-01");

      const page2 = await listTransactionsPage(db, { limit: 3, cursor: page1.nextCursor });
      expect(page2.items.length).toBeGreaterThanOrEqual(3);
      const allIds = [...page1.items, ...page2.items].map((i) => i.id);
      expect(new Set(allIds).size).toBe(allIds.length);

      const searched = await listTransactionsPage(db, { search: "giao thừa", limit: 20 });
      expect(searched.items).toHaveLength(1);
      expect(searched.items[0]?.amount_minor).toBe(50_000);

      const projection = await getMonthlyProjection(db, "2026-12", 10);
      expect(projection.spent_so_far_minor).toBe(500_000);
      expect(projection.avg_per_day_minor).toBe(50_000);
      expect(projection.projected_minor).toBe(1_550_000);

      const outbox = await getOutboxSummary(db);
      expect(outbox.pending).toBeGreaterThan(0);
      expect(outbox.sending).toBe(0);
      expect(outbox.failed).toBe(0);
    } finally {
      db.close();
    }
  });

  it("restores effective parent-child hierarchy after out-of-order paginated pulls (ADR-0003 Test 3)", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      const clock = createClock("dev-pull-order", () => 1_796_500_000_000);
      const hlc = clock.tick();
      const parentId = "01950000-0000-7000-8000-000000000101";
      const childId = "01950000-0000-7000-8000-000000000102";
      const walletId = "01950000-0000-7000-8000-000000000100";
      const txId = "01950000-0000-7000-8000-000000000103";

      // Trang 1: ví + giao dịch + danh mục CON đến trước khi CHA được kéo về
      await applyPullBatch(
        db,
        clock,
        [
          {
            entity: "wallet",
            record: {
              id: walletId,
              name: "Tiền mặt",
              currency: "VND",
              opening_balance_minor: 0,
              archived: false,
              deleted_at: null,
              created_at: "2026-12-06T00:00:00.000Z",
              updated_at: "2026-12-06T00:00:00.000Z",
              field_clock: { name: hlc, currency: hlc, opening_balance_minor: hlc, archived: hlc },
              server_version: 1,
            },
          },
          {
            entity: "category",
            record: {
              id: childId,
              parent_id: parentId,
              name: "Cà phê",
              type: "expense",
              icon: "cafe",
              color: "#F97316",
              deleted_at: null,
              created_at: "2026-12-06T00:00:00.000Z",
              updated_at: "2026-12-06T00:00:00.000Z",
              field_clock: { parent_id: hlc, name: hlc, type: hlc, icon: hlc, color: hlc },
              server_version: 2,
            },
          },
          {
            entity: "transaction",
            record: {
              id: txId,
              wallet_id: walletId,
              to_wallet_id: null,
              category_id: childId,
              type: "expense",
              amount_minor: 75_000,
              occurred_at: "2026-12-10T03:00:00.000Z",
              occurred_local_date: "2026-12-10",
              note: "Latte",
              deleted_at: null,
              created_at: "2026-12-06T00:00:00.000Z",
              updated_at: "2026-12-06T00:00:00.000Z",
              field_clock: {
                wallet_id: hlc,
                to_wallet_id: hlc,
                category_id: hlc,
                type: hlc,
                amount_minor: hlc,
                occurred_at: hlc,
                occurred_local_date: hlc,
                note: hlc,
              },
              server_version: 3,
            },
          },
        ],
        3,
      );

      // Khi cha chưa tới: đọc tạm coi con là cấp 1, nhưng parent_id gốc trong SQLite KHÔNG bị ghi đè null
      const page1Cats = await listCategories(db, "expense");
      expect(page1Cats.find((c) => c.id === childId)?.parent_id).toBeNull();
      const rawChildRow = await db.getFirstAsync<{ parent_id: string | null }>(
        "SELECT parent_id FROM categories WHERE id = ?",
        childId,
      );
      expect(rawChildRow?.parent_id).toBe(parentId);

      // Trang 2: kéo về danh mục CHA muộn -> đọc tự khôi phục đúng quan hệ cha-con & gộp chi tiêu
      await applyPullBatch(
        db,
        clock,
        [
          {
            entity: "category",
            record: {
              id: parentId,
              parent_id: null,
              name: "Ăn uống",
              type: "expense",
              icon: "restaurant",
              color: "#E11D48",
              deleted_at: null,
              created_at: "2026-12-06T00:00:00.000Z",
              updated_at: "2026-12-06T00:00:00.000Z",
              field_clock: { parent_id: hlc, name: hlc, type: hlc, icon: hlc, color: hlc },
              server_version: 4,
            },
          },
        ],
        4,
      );

      const page2Cats = await listCategories(db, "expense");
      expect(page2Cats.find((c) => c.id === childId)?.parent_id).toBe(parentId);
      const grouped = await getExpenseByCategory(db, "2026-12-01", "2027-01-01", {
        groupByParent: true,
      });
      expect(grouped).toEqual([
        {
          category_id: parentId,
          category_name: "Ăn uống",
          color: "#E11D48",
          total_minor: 75_000,
          percent: 100,
        },
      ]);
    } finally {
      db.close();
    }
  });
});
