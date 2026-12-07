import { MAX_DRIFT_MS, parseHlc } from "sync-core";
import { clearLocalUserData } from "../src/auth/onboarding-policy";
import { listWalletBalances, summarizeBalancesByCurrency } from "../src/db/queries/balances";
import { listBudgetProgress } from "../src/db/queries/budgets";
import { findCategoryCascadeIds, listCategories } from "../src/db/queries/categories";
import { getExpenseByCategory } from "../src/db/queries/stats";
import { listTransactionsPage } from "../src/db/queries/transactions";
import { mutate, mutateBatch } from "../src/sync/mutate";
import { isPushAllowed } from "../src/sync/sync-state";
import { createReferenceSyncServer, createSimulatedDevice } from "./helpers/sync-sim-harness";

const BASE_NOW = 1_765_000_000_000;
const DEV_A = "01950000-0000-7000-8000-aaaaaaaaaaaa";
const DEV_B = "01950000-0000-7000-8000-bbbbbbbbbbbb";

describe("B8: All 11 multi-device convergence scenarios (with ADR-0003, ADR-0007, ADR-0008)", () => {
  it("#01: offline create -> online sync drains outbox and converges with server", async () => {
    const server = createReferenceSyncServer(() => BASE_NOW);
    const devA = await createSimulatedDevice(server, { deviceId: DEV_A, baseNowMs: BASE_NOW });
    try {
      devA.setOnline(false);
      const wId = await mutate(devA.db, devA.clock, "wallet", {
        name: "Tiền mặt",
        currency: "VND",
        opening_balance_minor: 500_000,
        archived: false,
      });
      await mutate(devA.db, devA.clock, "transaction", {
        wallet_id: wId,
        to_wallet_id: null,
        category_id: null,
        type: "expense",
        amount_minor: 50_000,
        occurred_at: "2026-12-06T03:00:00.000Z",
        occurred_local_date: "2026-12-06",
        note: "Phở",
      });
      await devA.engine.syncNow();
      expect(devA.statuses[devA.statuses.length - 1]).toBe("offline");
      expect(server.lastVersion()).toBe(0);

      devA.setOnline(true);
      await devA.engine.syncNow();
      expect(server.lastVersion()).toBe(2);
      const outboxLeft = await devA.db.getFirstAsync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM outbox",
      );
      expect(outboxLeft?.n).toBe(0);
    } finally {
      devA.close();
    }
  });

  it("#02: A and B edit different fields of same transaction offline -> both fields preserved", async () => {
    let now = BASE_NOW;
    const server = createReferenceSyncServer(() => now);
    const devA = await createSimulatedDevice(server, { deviceId: DEV_A, baseNowMs: now });
    const devB = await createSimulatedDevice(server, { deviceId: DEV_B, baseNowMs: now });
    try {
      const wId = await mutate(devA.db, devA.clock, "wallet", {
        name: "Ví",
        currency: "VND",
        opening_balance_minor: 1_000_000,
        archived: false,
      });
      const txId = await mutate(devA.db, devA.clock, "transaction", {
        wallet_id: wId,
        to_wallet_id: null,
        category_id: null,
        type: "expense",
        amount_minor: 30_000,
        occurred_at: "2026-12-06T03:00:00.000Z",
        occurred_local_date: "2026-12-06",
        note: "Ban đầu",
      });
      await devA.engine.syncNow();
      await devB.engine.syncNow();

      now += 5000;
      devA.setBaseNowMs(now);
      devB.setBaseNowMs(now);
      await mutate(devA.db, devA.clock, "transaction", { id: txId, note: "Sửa từ A" });
      await mutate(devB.db, devB.clock, "transaction", { id: txId, amount_minor: 45_000 });

      await devA.engine.syncNow();
      await devB.engine.syncNow();
      await devA.engine.syncNow();

      expect(await devA.readLocal("transaction", txId)).toMatchObject({
        note: "Sửa từ A",
        amount_minor: 45_000,
      });
      expect(await devB.dumpNormalizedState()).toEqual(await devA.dumpNormalizedState());
    } finally {
      devA.close();
      devB.close();
    }
  });

  it("#03: A and B edit the same field offline -> higher HLC wins on both devices", async () => {
    let now = BASE_NOW;
    const server = createReferenceSyncServer(() => now);
    const devA = await createSimulatedDevice(server, { deviceId: DEV_A, baseNowMs: now });
    const devB = await createSimulatedDevice(server, { deviceId: DEV_B, baseNowMs: now });
    try {
      const wId = await mutate(devA.db, devA.clock, "wallet", {
        name: "Ví",
        currency: "VND",
        opening_balance_minor: 0,
        archived: false,
      });
      const txId = await mutate(devA.db, devA.clock, "transaction", {
        wallet_id: wId,
        to_wallet_id: null,
        category_id: null,
        type: "expense",
        amount_minor: 10_000,
        occurred_at: "2026-12-06T03:00:00.000Z",
        occurred_local_date: "2026-12-06",
        note: "Cũ",
      });
      await devA.engine.syncNow();
      await devB.engine.syncNow();

      devA.setBaseNowMs(now + 10_000);
      await mutate(devA.db, devA.clock, "transaction", { id: txId, note: "Thấp hơn (A)" });

      now += 20_000;
      devB.setBaseNowMs(now);
      await mutate(devB.db, devB.clock, "transaction", { id: txId, note: "Thắng (B)" });

      await devA.engine.syncNow();
      await devB.engine.syncNow();
      await devA.engine.syncNow();

      expect((await devA.readLocal("transaction", txId))?.note).toBe("Thắng (B)");
      expect((await devB.readLocal("transaction", txId))?.note).toBe("Thắng (B)");
    } finally {
      devA.close();
      devB.close();
    }
  });

  it("#04: A soft-deletes (t=20), B edits older (t=10) -> deleted on both and excluded from balance", async () => {
    const server = createReferenceSyncServer(() => BASE_NOW + 30_000);
    const devA = await createSimulatedDevice(server, { deviceId: DEV_A, baseNowMs: BASE_NOW });
    const devB = await createSimulatedDevice(server, { deviceId: DEV_B, baseNowMs: BASE_NOW });
    try {
      const wId = await mutate(devA.db, devA.clock, "wallet", {
        name: "Ví",
        currency: "VND",
        opening_balance_minor: 500_000,
        archived: false,
      });
      const txId = await mutate(devA.db, devA.clock, "transaction", {
        wallet_id: wId,
        to_wallet_id: null,
        category_id: null,
        type: "expense",
        amount_minor: 100_000,
        occurred_at: "2026-12-06T03:00:00.000Z",
        occurred_local_date: "2026-12-06",
        note: "Xóa lúc t20",
      });
      await devA.engine.syncNow();
      await devB.engine.syncNow();

      devB.setBaseNowMs(BASE_NOW + 10_000);
      await mutate(devB.db, devB.clock, "transaction", { id: txId, amount_minor: 200_000 });

      devA.setBaseNowMs(BASE_NOW + 20_000);
      await mutate(devA.db, devA.clock, "transaction", { id: txId }, { remove: true });

      await devA.engine.syncNow();
      await devB.engine.syncNow();
      await devA.engine.syncNow();

      expect((await devA.readLocal("transaction", txId))?.deleted_at).not.toBeNull();
      expect((await devB.readLocal("transaction", txId))?.deleted_at).not.toBeNull();
      expect((await listWalletBalances(devB.db))[0]?.balance_minor).toBe(500_000);
    } finally {
      devA.close();
      devB.close();
    }
  });

  it("#05: A soft-deletes (t=10), B edits newer (t=20) -> tombstone still wins without resurrection", async () => {
    const server = createReferenceSyncServer(() => BASE_NOW + 30_000);
    const devA = await createSimulatedDevice(server, { deviceId: DEV_A, baseNowMs: BASE_NOW });
    const devB = await createSimulatedDevice(server, { deviceId: DEV_B, baseNowMs: BASE_NOW });
    try {
      const wId = await mutate(devA.db, devA.clock, "wallet", {
        name: "Ví",
        currency: "VND",
        opening_balance_minor: 500_000,
        archived: false,
      });
      const txId = await mutate(devA.db, devA.clock, "transaction", {
        wallet_id: wId,
        to_wallet_id: null,
        category_id: null,
        type: "expense",
        amount_minor: 100_000,
        occurred_at: "2026-12-06T03:00:00.000Z",
        occurred_local_date: "2026-12-06",
        note: "Ban đầu",
      });
      await devA.engine.syncNow();
      await devB.engine.syncNow();

      devA.setBaseNowMs(BASE_NOW + 10_000);
      await mutate(devA.db, devA.clock, "transaction", { id: txId }, { remove: true });

      devB.setBaseNowMs(BASE_NOW + 20_000);
      await mutate(devB.db, devB.clock, "transaction", { id: txId, note: "Sửa muộn hơn" });

      await devA.engine.syncNow();
      await devB.engine.syncNow();
      await devA.engine.syncNow();

      const txA = await devA.readLocal("transaction", txId);
      const txB = await devB.readLocal("transaction", txId);
      expect(txA?.deleted_at).not.toBeNull();
      expect(txA?.note).toBe("Sửa muộn hơn");
      expect(txB).toEqual(txA);
      expect((await listTransactionsPage(devA.db)).items).toHaveLength(0);
    } finally {
      devA.close();
      devB.close();
    }
  });

  it("#06: push succeeds on server, response drops -> retry with same op_id is idempotent", async () => {
    const server = createReferenceSyncServer(() => BASE_NOW);
    const devA = await createSimulatedDevice(server, { deviceId: DEV_A, baseNowMs: BASE_NOW });
    try {
      await mutate(devA.db, devA.clock, "wallet", {
        name: "Ví",
        currency: "VND",
        opening_balance_minor: 100_000,
        archived: false,
      });

      devA.dropNextPushResponseAfterCommit();
      await expect(devA.engine.syncNow()).rejects.toThrow(/drop/i);
      const versionAfterDrop = server.lastVersion();
      expect(versionAfterDrop).toBe(1);

      await devA.engine.syncNow();
      expect(server.lastVersion()).toBe(1);
      expect(devA.statuses[devA.statuses.length - 1]).toBe("idle");
      expect(await devA.dumpNormalizedState()).toEqual(server.dumpNormalizedState());
    } finally {
      devA.close();
    }
  });

  it("#07: device clock +3 days ahead -> op rejected as failed while valid sibling op succeeds", async () => {
    const server = createReferenceSyncServer(() => BASE_NOW);
    const devA = await createSimulatedDevice(server, { deviceId: DEV_A, baseNowMs: BASE_NOW });
    const devB = await createSimulatedDevice(server, { deviceId: DEV_B, baseNowMs: BASE_NOW });
    try {
      // Valid op từ B hoặc A lúc đồng hồ chuẩn
      const goodId = await mutate(devA.db, devA.clock, "wallet", {
        name: "Ví chuẩn",
        currency: "VND",
        opening_balance_minor: 50_000,
        archived: false,
      });

      // Bị chỉnh giờ +3 ngày -> tạo ví tương lai
      devA.setNowOffsetMs(3 * 86_400_000);
      await mutate(devA.db, devA.clock, "wallet", {
        name: "Ví tương lai",
        currency: "VND",
        opening_balance_minor: 50_000,
        archived: false,
      });

      await devA.engine.syncNow();
      const failed = await devA.store.listFailedOutboxItems();
      expect(failed).toHaveLength(1);
      expect(failed[0]?.lastError).toContain("CLOCK_TOO_FAR_AHEAD");

      await devB.engine.syncNow();
      expect(await devB.readLocal("wallet", goodId)).not.toBeNull();
    } finally {
      devA.close();
      devB.close();
    }
  });

  it("#08: device clock behind real time (-10 min) -> HLC advances monotonically past remote clocks", async () => {
    const server = createReferenceSyncServer(() => BASE_NOW);
    const devA = await createSimulatedDevice(server, { deviceId: DEV_A, baseNowMs: BASE_NOW });
    const devB = await createSimulatedDevice(server, {
      deviceId: DEV_B,
      baseNowMs: BASE_NOW,
      offsetMs: -10 * 60_000,
    });
    try {
      const wId = await mutate(devA.db, devA.clock, "wallet", {
        name: "Từ A đúng giờ",
        currency: "VND",
        opening_balance_minor: 0,
        archived: false,
      });
      await devA.engine.syncNow();
      await devB.engine.syncNow();

      const remoteWallet = await devB.readLocal("wallet", wId);
      const remoteWall = parseHlc(remoteWallet!.field_clock.name!).wall;
      const nextB = devB.clock.tick();
      expect(parseHlc(nextB).wall).toBeGreaterThanOrEqual(remoteWall);
      expect(nextB > remoteWallet!.field_clock.name!).toBe(true);
      expect(await isPushAllowed(devB.db, BASE_NOW - 10 * 60_000)).toBe(true);
    } finally {
      devA.close();
      devB.close();
    }
  });

  it("#09: account switch clears Account 1 local data cleanly before Account 2 session", async () => {
    const srv1 = createReferenceSyncServer(() => BASE_NOW);
    const srv2 = createReferenceSyncServer(() => BASE_NOW);
    const dev = await createSimulatedDevice(srv1, { deviceId: DEV_A, baseNowMs: BASE_NOW });
    try {
      await mutate(dev.db, dev.clock, "wallet", {
        name: "Ví bí mật User 1",
        currency: "VND",
        opening_balance_minor: 9_000_000,
        archived: false,
      });
      await dev.engine.syncNow();
      expect(srv1.dumpNormalizedState().wallet).toHaveLength(1);

      await clearLocalUserData(dev.db, false);
      expect(srv2.dumpNormalizedState().wallet).toHaveLength(0);
      expect((await dev.dumpNormalizedState()).wallet).toHaveLength(0);
      expect(MAX_DRIFT_MS).toBe(24 * 60 * 60 * 1000);
    } finally {
      dev.close();
    }
  });

  it("#10: multi-device category anomalies (cycle, depth>2, cross-type, out-of-order pull, cascade delete) converge & normalize cleanly", async () => {
    let now = BASE_NOW;
    const server = createReferenceSyncServer(() => now);
    const devA = await createSimulatedDevice(server, {
      deviceId: DEV_A,
      baseNowMs: now,
      pullPageSize: 1, // ép pull qua nhiều trang lẻ để test out-of-order
    });
    const devB = await createSimulatedDevice(server, {
      deviceId: DEV_B,
      baseNowMs: now,
      pullPageSize: 1,
    });
    try {
      const wId = await mutate(devA.db, devA.clock, "wallet", {
        name: "Ví",
        currency: "VND",
        opening_balance_minor: 1_000_000,
        archived: false,
      });
      const catA = await mutate(devA.db, devA.clock, "category", {
        name: "Cat A",
        type: "expense",
        parent_id: null,
        icon: null,
        color: null,
      });
      const catB = await mutate(devA.db, devA.clock, "category", {
        name: "Cat B",
        type: "expense",
        parent_id: null,
        icon: null,
        color: null,
      });
      const catC = await mutate(devA.db, devA.clock, "category", {
        name: "Cat C",
        type: "expense",
        parent_id: null,
        icon: null,
        color: null,
      });
      await devA.engine.syncNow();
      await devB.engine.syncNow();

      // Offline hai máy tạo chu trình Cat A <-> Cat B, đồng thời B gắn Cat C -> Cat B (sẽ thành depth 3 trên rừng sau phá chu trình)
      now += 1000;
      devA.setBaseNowMs(now);
      devB.setBaseNowMs(now);
      await mutate(devA.db, devA.clock, "category", { id: catA, parent_id: catB });
      await mutate(devB.db, devB.clock, "category", { id: catB, parent_id: catA });
      await mutate(devB.db, devB.clock, "category", { id: catC, parent_id: catB });

      await mutate(devA.db, devA.clock, "transaction", {
        wallet_id: wId,
        to_wallet_id: null,
        category_id: catC,
        type: "expense",
        amount_minor: 80_000,
        occurred_at: "2026-12-06T05:00:00.000Z",
        occurred_local_date: "2026-12-06",
        note: "Chi tiêu cấp sâu",
      });
      const budgetRoot = await mutate(devA.db, devA.clock, "budget", {
        category_id: catA < catB ? catA : catB,
        period: "2026-12",
        limit_minor: 200_000,
      });
      expect(budgetRoot).toBeTruthy();

      await devA.engine.syncNow();
      await devB.engine.syncNow();
      await devA.engine.syncNow();

      // Dữ liệu thô 2 máy + server hội tụ giống hệt (kể cả parent_id tạo chu trình chưa bị ghi đè thô)
      const stateA = await devA.dumpNormalizedState();
      const stateB = await devB.dumpNormalizedState();
      expect(stateA).toEqual(server.dumpNormalizedState());
      expect(stateB).toEqual(stateA);

      // Tầng đọc (ADR-0003 §3) tự phá chu trình theo min(id), nâng Cat C lên thẳng gốc, gộp chi tiêu & ngân sách đúng!
      const catsOnB = await listCategories(devB.db, "expense");
      const effRoot = catA < catB ? catA : catB;
      expect(catsOnB.find((c) => c.id === effRoot)?.parent_id).toBeNull();
      expect(catsOnB.find((c) => c.id === catC)?.parent_id).toBe(effRoot);

      const groupedB = await getExpenseByCategory(devB.db, "2026-12-01", "2027-01-01", {
        groupByParent: true,
      });
      expect(groupedB).toHaveLength(1);
      expect(groupedB[0]?.category_id).toBe(effRoot);
      expect(groupedB[0]?.total_minor).toBe(80_000);

      const budgetsB = await listBudgetProgress(devB.db, "2026-12");
      expect(budgetsB[0]?.spent_minor).toBe(80_000);

      // Tiếp tục: A xóa mềm catC -> cascade giao dịch của catC sang "Chưa phân loại" (null) và hội tụ sang B
      now += 2000;
      devA.setBaseNowMs(now);
      const cascade = await findCategoryCascadeIds(devA.db, catC);
      await mutateBatch(devA.db, devA.clock, [
        { entity: "category", patch: { id: catC }, remove: true },
        ...cascade.transactionIds.map((txId) => ({
          entity: "transaction" as const,
          patch: { id: txId, category_id: null },
          origin: "cascade" as const,
        })),
      ]);
      await devA.engine.syncNow();
      await devB.engine.syncNow();

      expect(await devB.dumpNormalizedState()).toEqual(await devA.dumpNormalizedState());
      const afterDeleteGrouped = await getExpenseByCategory(devB.db, "2026-12-01", "2027-01-01", {
        groupByParent: true,
      });
      expect(afterDeleteGrouped[0]?.category_id).toBeNull();
      expect(afterDeleteGrouped[0]?.category_name).toBe("Chưa phân loại");
    } finally {
      devA.close();
      devB.close();
    }
  });

  it("#11: ADR-0007 Option D - A archives wallet while B offline adds tx -> tx & non-zero archived balance converge", async () => {
    let now = BASE_NOW;
    const server = createReferenceSyncServer(() => now);
    const devA = await createSimulatedDevice(server, { deviceId: DEV_A, baseNowMs: now });
    const devB = await createSimulatedDevice(server, { deviceId: DEV_B, baseNowMs: now });
    try {
      const wId = await mutate(devA.db, devA.clock, "wallet", {
        name: "Ví du lịch",
        currency: "VND",
        opening_balance_minor: 500_000,
        archived: false,
      });
      await devA.engine.syncNow();
      await devB.engine.syncNow();

      // Offline: A lưu trữ ví (archived = true), B thêm chi tiêu 120k vào chính ví đó
      now += 3000;
      devA.setBaseNowMs(now);
      devB.setBaseNowMs(now);
      await mutate(devA.db, devA.clock, "wallet", { id: wId, archived: true });
      const txId = await mutate(devB.db, devB.clock, "transaction", {
        wallet_id: wId,
        to_wallet_id: null,
        category_id: null,
        type: "expense",
        amount_minor: 120_000,
        occurred_at: "2026-12-06T07:00:00.000Z",
        occurred_local_date: "2026-12-06",
        note: "Chi lúc ví bị lưu trữ",
      });

      await devA.engine.syncNow();
      await devB.engine.syncNow();
      await devA.engine.syncNow();

      expect((await devA.readLocal("wallet", wId))?.archived).toBe(true);
      expect((await devB.readLocal("wallet", wId))?.archived).toBe(true);
      expect((await devA.readLocal("transaction", txId))?.amount_minor).toBe(120_000);

      // Ví lưu trữ có số dư 380_000 != 0 vẫn hiện trong danh sách số dư & cộng vào tổng tài sản!
      const balancesA = await listWalletBalances(devA.db);
      expect(balancesA.find((w) => w.id === wId)).toMatchObject({
        archived: true,
        balance_minor: 380_000,
      });
      expect(summarizeBalancesByCurrency(balancesA)).toEqual([
        { currency: "VND", total_minor: 380_000 },
      ]);

      // Mở lưu trữ lại (archived = false) qua LWW hoạt động bình thường
      now += 3000;
      devB.setBaseNowMs(now);
      await mutate(devB.db, devB.clock, "wallet", { id: wId, archived: false });
      await devB.engine.syncNow();
      await devA.engine.syncNow();
      expect((await devA.readLocal("wallet", wId))?.archived).toBe(false);
    } finally {
      devA.close();
      devB.close();
    }
  });
});
