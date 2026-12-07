import {
  MAX_MONEY_MINOR,
  assertAmountMinor,
  computeBudgetStatus,
  computePercentChange,
  formatBudgetRemainingLabel,
  formatMoney,
  monthBounds,
  parseMoneyInput,
  SEED_HLC,
  seedEntityId,
  shiftPeriod,
  summarizeBudgetAlerts,
  toLocalDate,
  trailingDaysRange,
  uuidv5,
  validateBudgetInput,
  validateCategoryPlacement,
  validateTransactionInput,
  yearBounds,
  type CategoryNode,
} from "../src/domain";

describe("domain/money", () => {
  it("validates positive safe integer minor amounts within MAX_MONEY_MINOR", () => {
    expect(assertAmountMinor(50000)).toBe(50000);
    expect(assertAmountMinor(MAX_MONEY_MINOR)).toBe(MAX_MONEY_MINOR);
    expect(() => assertAmountMinor(0)).toThrow();
    expect(() => assertAmountMinor(-100)).toThrow();
    expect(() => assertAmountMinor(12.5)).toThrow();
    expect(() => assertAmountMinor(MAX_MONEY_MINOR + 1)).toThrow();
    expect(() => assertAmountMinor(Number.MAX_SAFE_INTEGER + 1)).toThrow();
  });

  it("parses VND and USD inputs purely via string splitting without float rounding bugs", () => {
    expect(parseMoneyInput("45000", "VND")).toBe(45000);
    expect(parseMoneyInput("45.000", "VND")).toBe(45000);
    expect(parseMoneyInput("1,250,000", "VND")).toBe(1250000);
    expect(() => parseMoneyInput("45.5", "VND")).toThrow();
    expect(() => parseMoneyInput("0", "VND")).toThrow();
    expect(() => parseMoneyInput("-500", "VND")).toThrow();

    expect(parseMoneyInput("19.99", "USD")).toBe(1999);
    expect(parseMoneyInput("1,234.5", "USD")).toBe(123450);
    expect(parseMoneyInput("100", "USD")).toBe(10000);
    expect(parseMoneyInput("0.10", "USD")).toBe(10);
    expect(() => parseMoneyInput("1.999", "USD")).toThrow();
    expect(() => parseMoneyInput("abc", "USD")).toThrow();
  });

  it("formats VND and USD deterministically", () => {
    expect(formatMoney(45000, "VND")).toBe("45.000 ₫");
    expect(formatMoney(-45000, "VND")).toBe("-45.000 ₫");
    expect(formatMoney(0, "VND")).toBe("0 ₫");
    expect(formatMoney(1999, "USD")).toBe("$19.99");
    expect(formatMoney(-505, "USD")).toBe("-$5.05");
  });
});

describe("domain/dates", () => {
  it("computes occurred_local_date accurately around midnight boundaries", () => {
    // 2026-12-31T16:30:00.000Z is 23:30 on 2026-12-31 in Asia/Ho_Chi_Minh (UTC+7)
    expect(toLocalDate(new Date("2026-12-31T16:30:00.000Z"), "Asia/Ho_Chi_Minh")).toBe(
      "2026-12-31",
    );
    // 2026-12-31T17:30:00.000Z is 00:30 on 2027-01-01 in Asia/Ho_Chi_Minh (UTC+7)
    expect(toLocalDate(new Date("2026-12-31T17:30:00.000Z"), "Asia/Ho_Chi_Minh")).toBe(
      "2027-01-01",
    );
    // 2027-01-01T04:30:00.000Z is 23:30 on 2026-12-31 in America/New_York (UTC-5)
    expect(toLocalDate(new Date("2027-01-01T04:30:00.000Z"), "America/New_York")).toBe(
      "2026-12-31",
    );
  });

  it("computes monthBounds, shiftPeriod, yearBounds, and trailingDaysRange", () => {
    expect(monthBounds("2026-12")).toEqual({
      period: "2026-12",
      monthStart: "2026-12-01",
      nextMonthStart: "2027-01-01",
      daysInMonth: 31,
    });
    expect(monthBounds("2024-02").daysInMonth).toBe(29);
    expect(() => monthBounds("2026-13")).toThrow();

    expect(shiftPeriod("2026-01", -1)).toBe("2025-12");
    expect(shiftPeriod("2026-12", 1)).toBe("2027-01");
    expect(yearBounds(2026)).toEqual({
      yearStart: "2026-01-01",
      nextYearStart: "2027-01-01",
    });
    expect(trailingDaysRange("2026-12-31", 30)).toEqual({
      from: "2026-12-02",
      to: "2026-12-31",
    });
  });
});

describe("domain/uuid5", () => {
  it("matches RFC 4122 Appendix B DNS test vector and generates deterministic seed IDs", () => {
    // Official RFC 4122 DNS namespace + "www.example.com" -> 2ed6657d-e927-568b-95e1-2665a8aea6a2
    expect(uuidv5("www.example.com", "6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe(
      "2ed6657d-e927-568b-95e1-2665a8aea6a2",
    );
    const id1 = seedEntityId("default:category:food");
    const id2 = seedEntityId("default:category:food");
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id1).not.toBe(seedEntityId("default:category:transport"));
    expect(SEED_HLC).toBe("000000000000001-0000-seed");
  });
});

describe("domain/category-rules", () => {
  const categories: CategoryNode[] = [
    { id: "cat-root", parent_id: null, type: "expense", deleted_at: null },
    { id: "cat-child", parent_id: "cat-root", type: "expense", deleted_at: null },
    { id: "cat-income", parent_id: null, type: "income", deleted_at: null },
    { id: "cat-deleted", parent_id: null, type: "expense", deleted_at: "2026-12-01T00:00:00.000Z" },
  ];

  it("allows level-1 and valid level-2 categories", () => {
    expect(() =>
      validateCategoryPlacement(
        { id: "cat-new", parent_id: "cat-root", type: "expense" },
        categories,
      ),
    ).not.toThrow();
    expect(() =>
      validateCategoryPlacement({ id: "cat-new", parent_id: null, type: "income" }, categories),
    ).not.toThrow();
  });

  it("rejects 3-level nesting, moving parent-with-children under another category, self-parenting, deleted parent, and type mismatch", () => {
    expect(() =>
      validateCategoryPlacement(
        { id: "cat-grandchild", parent_id: "cat-child", type: "expense" },
        categories,
      ),
    ).toThrow();
    expect(() =>
      validateCategoryPlacement({ id: "cat-root", parent_id: "cat-other", type: "expense" }, [
        ...categories,
        { id: "cat-other", parent_id: null, type: "expense", deleted_at: null },
      ]),
    ).toThrow();
    expect(() =>
      validateCategoryPlacement(
        { id: "cat-root", parent_id: "cat-root", type: "expense" },
        categories,
      ),
    ).toThrow();
    expect(() =>
      validateCategoryPlacement(
        { id: "cat-new", parent_id: "cat-deleted", type: "expense" },
        categories,
      ),
    ).toThrow();
    expect(() =>
      validateCategoryPlacement(
        { id: "cat-new", parent_id: "cat-income", type: "expense" },
        categories,
      ),
    ).toThrow();
  });
});

describe("domain/transaction-rules", () => {
  const wallets = [
    { id: "w-cash", currency: "VND", deleted_at: null },
    { id: "w-bank", currency: "VND", deleted_at: null },
    { id: "w-usd", currency: "USD", deleted_at: null },
  ];
  const categories = [
    { id: "c-food", type: "expense" as const, deleted_at: null },
    { id: "c-salary", type: "income" as const, deleted_at: null },
  ];

  it("validates income, expense, and same-currency transfer shapes", () => {
    expect(() =>
      validateTransactionInput(
        {
          wallet_id: "w-cash",
          to_wallet_id: null,
          category_id: "c-food",
          type: "expense",
          amount_minor: 50000,
          occurred_local_date: "2026-12-31",
          note: "Bún bò",
        },
        wallets,
        categories,
      ),
    ).not.toThrow();

    expect(() =>
      validateTransactionInput(
        {
          wallet_id: "w-cash",
          to_wallet_id: "w-bank",
          category_id: null,
          type: "transfer",
          amount_minor: 100000,
          occurred_local_date: "2026-12-31",
          note: null,
        },
        wallets,
        categories,
      ),
    ).not.toThrow();
  });

  it("rejects invalid transfer shape, cross-currency transfer, and mismatched category type", () => {
    // Transfer to self
    expect(() =>
      validateTransactionInput(
        {
          wallet_id: "w-cash",
          to_wallet_id: "w-cash",
          category_id: null,
          type: "transfer",
          amount_minor: 1000,
          occurred_local_date: "2026-12-31",
          note: null,
        },
        wallets,
        categories,
      ),
    ).toThrow();
    // Transfer with category_id
    expect(() =>
      validateTransactionInput(
        {
          wallet_id: "w-cash",
          to_wallet_id: "w-bank",
          category_id: "c-food",
          type: "transfer",
          amount_minor: 1000,
          occurred_local_date: "2026-12-31",
          note: null,
        },
        wallets,
        categories,
      ),
    ).toThrow();
    // Cross-currency transfer
    expect(() =>
      validateTransactionInput(
        {
          wallet_id: "w-cash",
          to_wallet_id: "w-usd",
          category_id: null,
          type: "transfer",
          amount_minor: 1000,
          occurred_local_date: "2026-12-31",
          note: null,
        },
        wallets,
        categories,
      ),
    ).toThrow();
    // Expense with income category
    expect(() =>
      validateTransactionInput(
        {
          wallet_id: "w-cash",
          to_wallet_id: null,
          category_id: "c-salary",
          type: "expense",
          amount_minor: 1000,
          occurred_local_date: "2026-12-31",
          note: null,
        },
        wallets,
        categories,
      ),
    ).toThrow();
  });
});

describe("domain/budget-rules (ADR-0014)", () => {
  it("evaluates ok/warning/over strictly via integer multiplication across all exact boundary cases", () => {
    // 1) Dưới 80% đúng 1 đồng: spent*5 = 3_999_995 < limit*4 = 4_000_000 -> vẫn ok dù percentUsed làm tròn 80
    expect(computeBudgetStatus(799_999, 1_000_000)).toEqual({
      percentUsed: 80,
      remainingMinor: 200_001,
      status: "ok",
    });

    // 2) Đúng bằng 80% (spent*5 == limit*4): warning
    expect(computeBudgetStatus(800_000, 1_000_000)).toEqual({
      percentUsed: 80,
      remainingMinor: 200_000,
      status: "warning",
    });

    // 3) Dưới giới hạn 1 đồng (limit - 1): warning
    expect(computeBudgetStatus(999_999, 1_000_000)).toEqual({
      percentUsed: 100,
      remainingMinor: 1,
      status: "warning",
    });

    // 4) Ca làm tròn 99.96% (hiện 100% nhưng vẫn là warning, không phải over)
    expect(computeBudgetStatus(9_996, 10_000)).toEqual({
      percentUsed: 100,
      remainingMinor: 4,
      status: "warning",
    });

    // 5) Đúng bằng giới hạn (spent === limit): vẫn warning, remaining = 0 -> nhãn UI "Đã dùng hết"
    const exactLimit = computeBudgetStatus(1_000_000, 1_000_000);
    expect(exactLimit).toEqual({
      percentUsed: 100,
      remainingMinor: 0,
      status: "warning",
    });
    expect(formatBudgetRemainingLabel(exactLimit.remainingMinor, "VND")).toBe("Đã dùng hết");
    expect(formatBudgetRemainingLabel(4, "VND")).toBe("Còn 4 ₫");

    // 6) Vượt giới hạn 1 đồng (spent = limit + 1): over -> nhãn UI "Vượt 1 ₫"
    const overByOne = computeBudgetStatus(1_000_001, 1_000_000);
    expect(overByOne).toEqual({
      percentUsed: 100,
      remainingMinor: -1,
      status: "over",
    });
    expect(formatBudgetRemainingLabel(overByOne.remainingMinor, "VND")).toBe("Vượt 1 ₫");

    const summary = summarizeBudgetAlerts([
      { status: "ok" },
      { status: "warning" },
      { status: "over" },
    ]);
    expect(summary.overItems).toHaveLength(1);
    expect(summary.warningItems).toHaveLength(1);
  });

  it("handles zero previous period safely in computePercentChange and validates budget inputs", () => {
    expect(computePercentChange(50000, 0)).toBeNull();
    expect(computePercentChange(150000, 100000)).toBe(50);

    expect(() =>
      validateBudgetInput(
        { category_id: "c-food", period: "2026-12", limit_minor: 500000 },
        { id: "c-food", type: "expense", deleted_at: null },
      ),
    ).not.toThrow();

    expect(() =>
      validateBudgetInput(
        { category_id: "c-salary", period: "2026-12", limit_minor: 500000 },
        { id: "c-salary", type: "income", deleted_at: null },
      ),
    ).toThrow();
  });
});
