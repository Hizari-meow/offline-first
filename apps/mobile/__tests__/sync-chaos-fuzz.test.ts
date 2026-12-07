import { resolveEffectiveCategoryParents, type EntityName } from "sync-core";
import { listWalletBalances, summarizeBalancesByCurrency } from "../src/db/queries/balances";
import { findCategoryCascadeIds, listCategories } from "../src/db/queries/categories";
import { findLiveBudgetByCategoryPeriod, listBudgetProgress } from "../src/db/queries/budgets";
import { isPushAllowed } from "../src/sync/sync-state";
import { mutate, mutateBatch } from "../src/sync/mutate";
import { createReferenceSyncServer, createSimulatedDevice } from "./helpers/sync-sim-harness";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

async function runChaosSeed(seed: number): Promise<void> {
  const rng = mulberry32(seed);
  let baseNow = 1_765_000_000_000;
  const server = createReferenceSyncServer(() => baseNow);

  const devices = await Promise.all([
    createSimulatedDevice(server, {
      deviceId: "01950000-0000-7000-8000-0000000000d1",
      baseNowMs: baseNow,
      offsetMs: Math.trunc((rng() - 0.5) * 16 * 3_600_000),
      pushBatchSize: 2,
      pullPageSize: 2,
    }),
    createSimulatedDevice(server, {
      deviceId: "01950000-0000-7000-8000-0000000000d2",
      baseNowMs: baseNow,
      offsetMs: Math.trunc((rng() - 0.5) * 16 * 3_600_000),
      pushBatchSize: 3,
      pullPageSize: 1,
    }),
    createSimulatedDevice(server, {
      deviceId: "01950000-0000-7000-8000-0000000000d3",
      baseNowMs: baseNow,
      offsetMs: Math.trunc((rng() - 0.5) * 16 * 3_600_000),
      pushBatchSize: 2,
      pullPageSize: 3,
    }),
  ]);

  try {
    // Khởi tạo 1 ví & 2 danh mục ban đầu đồng bộ sẵn để chaos xoay quanh đủ entity
    const d0 = devices[0]!;
    await mutate(d0.db, d0.clock, "wallet", {
      name: "Ví gốc",
      currency: "VND",
      opening_balance_minor: 1_000_000,
      archived: false,
    });
    await mutate(d0.db, d0.clock, "category", {
      name: "Chi tiêu",
      type: "expense",
      parent_id: null,
      icon: null,
      color: null,
    });
    await mutate(d0.db, d0.clock, "category", {
      name: "Thu nhập",
      type: "income",
      parent_id: null,
      icon: null,
      color: null,
    });
    // Tạm đưa clock offset về 0 để bootstrap đồng đều, rồi bật lại lệch ngẫu nhiên
    for (const dev of devices) {
      dev.setNowOffsetMs(0);
      await dev.engine.syncNow();
      dev.setNowOffsetMs(Math.trunc((rng() - 0.5) * 16 * 3_600_000));
    }

    const totalSteps = 55;
    for (let step = 0; step < totalSteps; step += 1) {
      baseNow += Math.trunc(1000 + rng() * 120_000);
      for (const d of devices) d.setBaseNowMs(baseNow);

      const dev = pick(rng, devices);
      const action = rng();

      if (action < 0.08) {
        // Bật / tắt mạng ngẫu nhiên
        dev.setOnline(rng() > 0.35);
      } else if (action < 0.14) {
        // Thay đổi đồng hồ trong biên ±18h (< 24h)
        dev.setNowOffsetMs(Math.trunc((rng() - 0.5) * 36 * 3_600_000));
      } else if (action < 0.25) {
        // Tạo hoặc lưu trữ / mở lưu trữ ví
        const wallets = await dev.db.getAllAsync<{ id: string; archived: number }>(
          "SELECT id, archived FROM wallets WHERE deleted_at IS NULL",
        );
        if (wallets.length === 0 || rng() < 0.45) {
          await mutate(dev.db, dev.clock, "wallet", {
            name: `Ví-${step}`,
            currency: "VND",
            opening_balance_minor: Math.trunc(rng() * 500_000),
            archived: false,
          });
        } else {
          const w = pick(rng, wallets);
          await mutate(dev.db, dev.clock, "wallet", {
            id: w.id,
            name: `Ví-${step}-edit`,
            archived: w.archived ? false : rng() < 0.5,
          });
        }
      } else if (action < 0.42) {
        // Danh mục: tạo mới, reparent, đổi type, hoặc xóa cascade
        const cats = await dev.db.getAllAsync<{
          id: string;
          parent_id: string | null;
          type: "income" | "expense";
        }>("SELECT id, parent_id, type FROM categories WHERE deleted_at IS NULL");
        const rollCat = rng();
        if (cats.length < 3 || rollCat < 0.4) {
          const catType = rng() < 0.75 ? "expense" : "income";
          const roots = cats.filter((c) => c.parent_id === null && c.type === catType);
          const parentId = roots.length > 0 && rng() < 0.5 ? pick(rng, roots).id : null;
          await mutate(dev.db, dev.clock, "category", {
            name: `Cat-${step}`,
            type: catType,
            parent_id: parentId,
            icon: null,
            color: null,
          });
        } else if (rollCat < 0.85) {
          const c = pick(rng, cats);
          const candidateParents = cats.filter((p) => p.id !== c.id && p.type === c.type);
          const nextParent =
            candidateParents.length > 0 && rng() < 0.5 ? pick(rng, candidateParents).id : null;
          await mutate(dev.db, dev.clock, "category", {
            id: c.id,
            name: `Cat-${step}-u`,
            parent_id: nextParent,
          });
        } else {
          const c = pick(rng, cats);
          const cascade = await findCategoryCascadeIds(dev.db, c.id);
          await mutateBatch(dev.db, dev.clock, [
            { entity: "category", patch: { id: c.id }, remove: true },
            ...cascade.childCategoryIds.map((childId) => ({
              entity: "category" as const,
              patch: { id: childId, parent_id: null },
              origin: "cascade" as const,
            })),
            ...cascade.transactionIds.map((txId) => ({
              entity: "transaction" as const,
              patch: { id: txId, category_id: null },
              origin: "cascade" as const,
            })),
            ...cascade.budgetIds.map((bId) => ({
              entity: "budget" as const,
              patch: { id: bId },
              remove: true,
              origin: "cascade" as const,
            })),
          ]);
        }
      } else if (action < 0.68) {
        // Giao dịch: thêm, sửa amount/note/category, hoặc xóa mềm
        const wallets = await dev.db.getAllAsync<{ id: string }>(
          "SELECT id FROM wallets WHERE deleted_at IS NULL",
        );
        const cats = await dev.db.getAllAsync<{ id: string; type: "income" | "expense" }>(
          "SELECT id, type FROM categories WHERE deleted_at IS NULL",
        );
        const txs = await dev.db.getAllAsync<{ id: string; deleted_at: string | null }>(
          "SELECT id, deleted_at FROM transactions WHERE deleted_at IS NULL",
        );
        if (wallets.length > 0 && (txs.length === 0 || rng() < 0.55)) {
          const kind = rng() < 0.7 ? "expense" : rng() < 0.85 ? "income" : "transfer";
          const w1 = pick(rng, wallets).id;
          const otherWallets = wallets.filter((w) => w.id !== w1);
          const w2 =
            kind === "transfer" && otherWallets.length > 0 ? pick(rng, otherWallets).id : null;
          const effectiveKind = kind === "transfer" && !w2 ? "expense" : kind;
          const matchingCats = cats.filter((c) => c.type === effectiveKind);
          const catId =
            effectiveKind !== "transfer" && matchingCats.length > 0 && rng() < 0.75
              ? pick(rng, matchingCats).id
              : null;
          await mutate(dev.db, dev.clock, "transaction", {
            wallet_id: w1,
            to_wallet_id: effectiveKind === "transfer" ? w2 : null,
            category_id: catId,
            type: effectiveKind,
            amount_minor: 1_000 + Math.trunc(rng() * 200_000),
            occurred_at: new Date(baseNow).toISOString(),
            occurred_local_date: "2026-12-06",
            note: `Tx-${step}`,
          });
        } else if (txs.length > 0) {
          const tx = pick(rng, txs);
          if (rng() < 0.25) {
            await mutate(dev.db, dev.clock, "transaction", { id: tx.id }, { remove: true });
          } else if (rng() < 0.6) {
            await mutate(dev.db, dev.clock, "transaction", {
              id: tx.id,
              amount_minor: 2_000 + Math.trunc(rng() * 300_000),
            });
          } else {
            await mutate(dev.db, dev.clock, "transaction", {
              id: tx.id,
              note: `Note-${step}`,
            });
          }
        }
      } else if (action < 0.82) {
        // Ngân sách: upsert hoặc xóa mềm (dễ gây đụng độ (category_id, period) đa thiết bị!)
        const expenseCats = await dev.db.getAllAsync<{ id: string }>(
          "SELECT id FROM categories WHERE deleted_at IS NULL AND type = 'expense'",
        );
        if (expenseCats.length > 0) {
          const catId = pick(rng, expenseCats).id;
          const existing = await findLiveBudgetByCategoryPeriod(dev.db, catId, "2026-12");
          if (existing && rng() < 0.25) {
            await mutate(dev.db, dev.clock, "budget", { id: existing.id }, { remove: true });
          } else {
            await mutate(dev.db, dev.clock, "budget", {
              ...(existing ? { id: existing.id } : {}),
              category_id: catId,
              period: "2026-12",
              limit_minor: 500_000 + Math.trunc(rng() * 1_000_000),
            });
          }
        }
      } else {
        // Kích hoạt sync kèm bơm lỗi mạng trước hoặc NGAY SAU khi server đã commit
        dev.setOnline(true);
        const fault = rng();
        if (fault < 0.2) dev.failNextPushBeforeServer();
        else if (fault < 0.45) dev.dropNextPushResponseAfterCommit();

        try {
          await dev.engine.syncNow();
        } catch {
          // Lỗi mô phỏng đã được xử lý trong SyncEngine
        }
      }
    }

    // Pha hồi phục (Heal phase): bật mạng tất cả thiết bị, xóa lỗi mô phỏng còn sót, chỉnh đồng hồ về chuẩn, sync lặp cho tới khi hội tụ
    baseNow += 5_000;
    for (const dev of devices) {
      dev.clearFaults();
      dev.setOnline(true);
      dev.setBaseNowMs(baseNow);
      dev.setNowOffsetMs(0);
    }

    for (let round = 0; round < 6; round += 1) {
      for (const dev of devices) {
        await dev.engine.syncNow();
      }
    }

    // Kiểm tra mọi bất biến với FUZZ_SEED=<seed> nếu lệch
    const serverState = server.dumpNormalizedState();
    const expectedBalances = await listWalletBalances(devices[0]!.db, { includeArchived: true });
    const expectedSummary = summarizeBalancesByCurrency(expectedBalances);

    for (let i = 0; i < devices.length; i += 1) {
      const dev = devices[i]!;
      const outboxLeft = await dev.db.getFirstAsync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM outbox WHERE status IN ('pending', 'sending')",
      );
      if ((outboxLeft?.n ?? 0) !== 0) {
        throw new Error(
          `FUZZ_SEED=${seed}: device ${i} still has ${outboxLeft?.n} pending/sending outbox ops`,
        );
      }

      const pushAllowed = await isPushAllowed(dev.db, baseNow);
      if (!pushAllowed) {
        throw new Error(`FUZZ_SEED=${seed}: device ${i} still stuck in drift_active`);
      }

      const devState = await dev.dumpNormalizedState();
      expect({ fuzzSeed: seed, device: i, state: devState }).toEqual({
        fuzzSeed: seed,
        device: i,
        state: serverState,
      });

      const balances = await listWalletBalances(dev.db, { includeArchived: true });
      expect({ fuzzSeed: seed, device: i, balances }).toEqual({
        fuzzSeed: seed,
        device: i,
        balances: expectedBalances,
      });
      expect({
        fuzzSeed: seed,
        device: i,
        summary: summarizeBalancesByCurrency(balances),
      }).toEqual({
        fuzzSeed: seed,
        device: i,
        summary: expectedSummary,
      });

      // Bất biến ADR-0003 §3: tầng đọc danh mục luôn trả về rừng 2 cấp hợp lệ, cùng type
      const effectiveCats = await listCategories(dev.db);
      const effectiveMap = resolveEffectiveCategoryParents(
        await dev.db.getAllAsync(
          "SELECT id, parent_id, type, deleted_at FROM categories WHERE deleted_at IS NULL",
        ),
      );
      const catById = new Map(effectiveCats.map((c) => [c.id, c]));
      for (const cat of effectiveCats) {
        if (cat.parent_id !== null) {
          const parent = catById.get(cat.parent_id);
          if (!parent || parent.parent_id !== null || parent.type !== cat.type) {
            throw new Error(
              `FUZZ_SEED=${seed}: device ${i} invalid 2-level category hierarchy for ${cat.id}: effective=${JSON.stringify(Array.from(effectiveMap.entries()))}`,
            );
          }
        }
      }

      // Bất biến ADR-0013: tầng đọc chỉ trả tối đa 1 ngân sách/category, khớp nhau giữa mọi thiết bị,
      // và tuyệt đối không còn sentinel "9999-" trong SQLite hoặc outbox.
      const effectiveBudgets = await listBudgetProgress(dev.db, "2026-12");
      const seenBudgetCats = new Set<string>();
      for (const b of effectiveBudgets) {
        if (seenBudgetCats.has(b.category_id)) {
          throw new Error(
            `FUZZ_SEED=${seed}: device ${i} read duplicate budget for ${b.category_id}`,
          );
        }
        seenBudgetCats.add(b.category_id);
      }
      if (i === 0) {
        // Lưu tham chiếu so chéo ở vòng kế tiếp nếu muốn, đồng thời kiểm tra khớp với device 0 bên dưới
      } else {
        const expectedBudgets = await listBudgetProgress(devices[0]!.db, "2026-12");
        expect({ fuzzSeed: seed, device: i, budgets: effectiveBudgets }).toEqual({
          fuzzSeed: seed,
          device: i,
          budgets: expectedBudgets,
        });
      }

      const sentinelLeak = await dev.db.getFirstAsync<{ n: number }>(
        `SELECT
           (SELECT COUNT(*) FROM budgets WHERE deleted_at LIKE '9999-%') +
           (SELECT COUNT(*) FROM outbox WHERE payload LIKE '%9999-12-31T23:59:59%') AS n`,
      );
      if ((sentinelLeak?.n ?? 0) > 0) {
        throw new Error(`FUZZ_SEED=${seed}: device ${i} leaked 9999 sentinel`);
      }

      // Không có giao dịch sống nào trỏ vào ví không tồn tại
      const orphanTx = await dev.db.getFirstAsync<{ n: number }>(
        `SELECT COUNT(*) AS n FROM transactions t
         WHERE t.deleted_at IS NULL
           AND (
             NOT EXISTS (SELECT 1 FROM wallets w WHERE w.id = t.wallet_id AND w.deleted_at IS NULL)
             OR (t.to_wallet_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM wallets w2 WHERE w2.id = t.to_wallet_id AND w2.deleted_at IS NULL))
           )`,
      );
      if ((orphanTx?.n ?? 0) > 0) {
        throw new Error(
          `FUZZ_SEED=${seed}: device ${i} has transaction pointing to missing/deleted wallet`,
        );
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes(`FUZZ_SEED=${seed}`)) {
      throw new Error(`FUZZ_SEED=${seed}: ${msg}`, { cause: err });
    }
    throw err;
  } finally {
    for (const dev of devices) {
      dev.close();
    }
  }
}

// Giữ cố định 201293 và 185403 làm test hồi quy vĩnh viễn (ADR-0013)
const FIXED_SEEDS = [101, 2026, 4242, 9001, 314159, 201293, 185403];

describe("Seeded Model-Based Sync Chaos / Fuzz convergence", () => {
  const singleSeedRaw = process.env.FUZZ_SEED;
  if (singleSeedRaw) {
    const seed = Number(singleSeedRaw);
    it(`reproduces FUZZ_SEED=${seed}`, async () => {
      await runChaosSeed(seed);
    });
  } else {
    it.each(FIXED_SEEDS)(
      "converges 3 SQLite devices + reference server for FUZZ_SEED=%i",
      async (seed) => {
        await runChaosSeed(seed);
      },
    );

    const extraCount = Number(process.env.FUZZ_RANDOM_COUNT ?? "0");
    if (Number.isFinite(extraCount) && extraCount > 0) {
      const randomSeeds = Array.from(
        { length: Math.trunc(extraCount) },
        (_, i) => 50_000 + i * 7919 + (Date.now() % 1000),
      );
      it.each(randomSeeds)(
        "converges for nightly/stress random FUZZ_SEED=%i",
        async (seed) => {
          await runChaosSeed(seed);
        },
        30_000,
      );
    }
  }
});

// Để typescript lint không báo biến unused khi cần debug nhanh
export type _FuzzEntities = EntityName;
