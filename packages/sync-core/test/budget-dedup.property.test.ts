import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { resolveEffectiveLiveBudgets, type LiveBudgetCandidate } from "../src/budgets";

function shuffled<T>(arr: readonly T[], scores: readonly number[]): T[] {
  return arr
    .map((item, idx) => ({ item, score: scores[idx] ?? idx }))
    .sort((a, b) => a.score - b.score)
    .map((entry) => entry.item);
}

const arbitraryBudgets = fc.array(
  fc.record<LiveBudgetCandidate>({
    id: fc.uuid({ version: 7 }),
    category_id: fc.constantFrom(
      "01950000-0000-7000-8000-0000000000c1",
      "01950000-0000-7000-8000-0000000000c2",
    ),
    period: fc.constantFrom("2026-11", "2026-12"),
    deleted_at: fc.oneof(fc.constant(null), fc.constant("2026-12-06T00:00:00.000Z")),
  }),
  { minLength: 0, maxLength: 16 },
);

describe("ADR-0013 resolveEffectiveLiveBudgets", () => {
  it("picks the lexicographically smallest id per (category_id, period) and ignores soft-deleted budgets", () => {
    const rows: LiveBudgetCandidate[] = [
      {
        id: "01950000-0000-7000-8000-0000000000b1",
        category_id: "c-food",
        period: "2026-12",
        deleted_at: "2026-12-06T00:00:00.000Z",
      },
      {
        id: "01950000-0000-7000-8000-0000000000b3",
        category_id: "c-food",
        period: "2026-12",
        deleted_at: null,
      },
      {
        id: "01950000-0000-7000-8000-0000000000b2",
        category_id: "c-food",
        period: "2026-12",
        deleted_at: null,
      },
      {
        id: "01950000-0000-7000-8000-0000000000b9",
        category_id: "c-rent",
        period: "2026-12",
        deleted_at: null,
      },
    ];

    const effective = resolveEffectiveLiveBudgets(rows);
    expect(effective.map((b) => b.id)).toEqual([
      "01950000-0000-7000-8000-0000000000b2",
      "01950000-0000-7000-8000-0000000000b9",
    ]);
  });

  it("is permutation-deterministic, idempotent, and returns at most one live budget per (category_id, period)", () => {
    fc.assert(
      fc.property(
        arbitraryBudgets,
        fc.array(fc.integer({ min: 0, max: 100_000 }), { minLength: 16, maxLength: 16 }),
        (rows, scores) => {
          const forward = resolveEffectiveLiveBudgets(rows);
          const permuted = resolveEffectiveLiveBudgets(shuffled(rows, scores));
          const reversed = resolveEffectiveLiveBudgets([...rows].reverse());

          expect(permuted).toEqual(forward);
          expect(reversed).toEqual(forward);

          const keys = new Set<string>();
          for (const b of forward) {
            expect(b.deleted_at).toBeNull();
            const key = `${b.category_id}\0${b.period}`;
            expect(keys.has(key)).toBe(false);
            keys.add(key);
          }

          // Idempotent
          expect(resolveEffectiveLiveBudgets(forward)).toEqual(forward);
        },
      ),
      { numRuns: 200 },
    );
  });
});
