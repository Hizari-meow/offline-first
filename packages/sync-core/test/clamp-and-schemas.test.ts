import { describe, expect, it } from "vitest";
import { assertClocksSane } from "../src/clamp";
import { MAX_DRIFT_MS, formatHlc } from "../src/hlc";
import {
  MAX_MONEY_MINOR,
  hlcSchema,
  outboxOpSchema,
  pullQuerySchema,
  pushRequestSchema,
  recordSchemas,
  transactionSchema,
} from "../src/schemas";

const VALID_ID_1 = "01950000-0000-7000-8000-000000000001";
const VALID_ID_2 = "01950000-0000-7000-8000-000000000002";
const VALID_ID_3 = "01950000-0000-7000-8000-000000000003";
const SEED_UUID_V5 = "8438f73f-13bc-50f9-9d5f-7dc782c6f455";
const SEED_HLC = "000000000000001-0000-seed";
const NOW_HLC = "001765000000000-0000-dev1";

describe("assertClocksSane", () => {
  it("accepts past, seed, current, and future clocks up to +24h", () => {
    const serverNow = 1_765_000_000_000;
    const edgeAllowed = formatHlc({
      wall: serverNow + MAX_DRIFT_MS,
      counter: 5,
      nodeId: "dev-1",
    });

    expect(() =>
      assertClocksSane(
        {
          field_clock: {
            name: SEED_HLC,
            amount_minor: edgeAllowed,
          },
        },
        serverNow,
      ),
    ).not.toThrow();
  });

  it("throws CLOCK_TOO_FAR_AHEAD:<field> when any clock exceeds +24h", () => {
    const serverNow = 1_765_000_000_000;
    const ahead = formatHlc({
      wall: serverNow + MAX_DRIFT_MS + 1,
      counter: 0,
      nodeId: "dev-future",
    });

    expect(() =>
      assertClocksSane(
        {
          field_clock: {
            note: NOW_HLC,
            amount_minor: ahead,
          },
        },
        serverNow,
      ),
    ).toThrow("CLOCK_TOO_FAR_AHEAD:amount_minor");
  });
});

describe("Zod payload schemas", () => {
  it("validates HLC format and all four entity records including deterministic v5 seed ids", () => {
    expect(hlcSchema.safeParse(SEED_HLC).success).toBe(true);
    expect(hlcSchema.safeParse("bad-hlc").success).toBe(false);

    expect(
      recordSchemas.wallet.parse({
        id: SEED_UUID_V5,
        name: "Tiền mặt",
        currency: "VND",
        opening_balance_minor: 0,
        archived: false,
        deleted_at: null,
        created_at: "2000-01-01T00:00:00.000Z",
        updated_at: "2026-12-06T00:00:00+07:00",
        field_clock: {
          name: SEED_HLC,
          currency: SEED_HLC,
        },
      }).currency,
    ).toBe("VND");

    expect(
      recordSchemas.category.parse({
        id: SEED_UUID_V5,
        parent_id: null,
        name: "Ăn uống",
        type: "expense",
        icon: "food",
        color: "#FF6B6B",
        deleted_at: null,
        created_at: "2000-01-01T00:00:00.000Z",
        updated_at: "2000-01-01T00:00:00.000Z",
        field_clock: { name: SEED_HLC },
      }).type,
    ).toBe("expense");

    expect(
      recordSchemas.budget.parse({
        id: VALID_ID_1,
        category_id: SEED_UUID_V5,
        period: "2026-12",
        limit_minor: 5_000_000,
        deleted_at: null,
        created_at: "2026-12-01T00:00:00.000Z",
        updated_at: "2026-12-01T00:00:00.000Z",
        field_clock: { limit_minor: NOW_HLC },
      }).period,
    ).toBe("2026-12");

    expect(
      transactionSchema.parse({
        id: VALID_ID_1,
        wallet_id: VALID_ID_2,
        to_wallet_id: VALID_ID_3,
        category_id: null,
        type: "transfer",
        amount_minor: 250_000,
        occurred_at: "2026-12-06T03:00:00.000Z",
        occurred_local_date: "2026-12-06",
        note: "Chuyển sang tiết kiệm",
        deleted_at: null,
        created_at: "2026-12-06T03:00:00.000Z",
        updated_at: "2026-12-06T03:00:00.000Z",
        field_clock: { amount_minor: NOW_HLC },
      }).type,
    ).toBe("transfer");
  });

  it("rejects float/non-positive money, invalid dates, and broken transfer_shape invariants", () => {
    const baseTx = {
      id: VALID_ID_1,
      wallet_id: VALID_ID_2,
      to_wallet_id: null,
      category_id: VALID_ID_3,
      type: "expense" as const,
      amount_minor: 1000,
      occurred_at: "2026-12-06T10:00:00.000Z",
      occurred_local_date: "2026-12-06",
      note: null,
      deleted_at: null,
      created_at: "2026-12-06T10:00:00.000Z",
      updated_at: "2026-12-06T10:00:00.000Z",
      field_clock: { amount_minor: NOW_HLC },
    };

    expect(transactionSchema.safeParse({ ...baseTx, amount_minor: 12.5 }).success).toBe(false);
    expect(transactionSchema.safeParse({ ...baseTx, amount_minor: 0 }).success).toBe(false);
    expect(
      transactionSchema.safeParse({ ...baseTx, occurred_local_date: "2026-02-30" }).success,
    ).toBe(false);

    // Non-transfer must not set to_wallet_id
    expect(transactionSchema.safeParse({ ...baseTx, to_wallet_id: VALID_ID_3 }).success).toBe(
      false,
    );

    // Transfer must have distinct to_wallet_id and category_id === null
    expect(
      transactionSchema.safeParse({
        ...baseTx,
        type: "transfer",
        to_wallet_id: VALID_ID_2, // self-transfer
        category_id: null,
      }).success,
    ).toBe(false);
    expect(
      transactionSchema.safeParse({
        ...baseTx,
        type: "transfer",
        to_wallet_id: VALID_ID_3,
        category_id: VALID_ID_3, // transfer cannot have category
      }).success,
    ).toBe(false);
    expect(
      transactionSchema.safeParse({
        ...baseTx,
        type: "transfer",
        to_wallet_id: null, // missing destination wallet
        category_id: null,
      }).success,
    ).toBe(false);
  });

  it("validates pushRequestSchema matching entity to payload schema", () => {
    const validPush = pushRequestSchema.safeParse({
      deviceId: "dev-iphone-1",
      ops: [
        {
          opId: VALID_ID_1,
          entity: "wallet",
          payload: {
            id: VALID_ID_2,
            name: "Ngân hàng",
            currency: "VND",
            opening_balance_minor: 500_000,
            archived: false,
            deleted_at: null,
            created_at: "2026-12-06T00:00:00.000Z",
            updated_at: "2026-12-06T00:00:00.000Z",
            field_clock: { name: NOW_HLC },
          },
        },
      ],
    });
    expect(validPush.success).toBe(true);

    const mismatchedEntity = outboxOpSchema.safeParse({
      opId: VALID_ID_1,
      entity: "budget",
      payload: {
        id: VALID_ID_2,
        name: "Ví chứ không phải budget",
        currency: "VND",
        opening_balance_minor: 0,
        archived: false,
        deleted_at: null,
        created_at: "2026-12-06T00:00:00.000Z",
        updated_at: "2026-12-06T00:00:00.000Z",
        field_clock: {},
      },
    });
    expect(mismatchedEntity.success).toBe(false);
  });

  it("validates and defaults pullQuerySchema safely", () => {
    expect(pullQuerySchema.parse({})).toEqual({ since: 0, limit: 200 });
    expect(pullQuerySchema.parse({ since: "42", limit: "50" })).toEqual({ since: 42, limit: 50 });
    expect(pullQuerySchema.safeParse({ since: -1 }).success).toBe(false);
    expect(pullQuerySchema.safeParse({ limit: 501 }).success).toBe(false);
  });

  it("enforces MAX_MONEY_MINOR ceiling to avoid safe-integer overflow on budget multipliers (ADR-0014)", () => {
    const tooLargeTx = transactionSchema.safeParse({
      id: VALID_ID_1,
      wallet_id: VALID_ID_2,
      to_wallet_id: null,
      category_id: null,
      type: "expense",
      amount_minor: MAX_MONEY_MINOR + 1,
      occurred_at: "2026-12-06T00:00:00.000Z",
      occurred_local_date: "2026-12-06",
      note: null,
      deleted_at: null,
      created_at: "2026-12-06T00:00:00.000Z",
      updated_at: "2026-12-06T00:00:00.000Z",
      field_clock: {},
    });
    expect(tooLargeTx.success).toBe(false);

    const tooLargeBudget = recordSchemas.budget.safeParse({
      id: VALID_ID_1,
      category_id: VALID_ID_2,
      period: "2026-12",
      limit_minor: MAX_MONEY_MINOR + 1,
      deleted_at: null,
      created_at: "2026-12-06T00:00:00.000Z",
      updated_at: "2026-12-06T00:00:00.000Z",
      field_clock: {},
    });
    expect(tooLargeBudget.success).toBe(false);
  });
});
