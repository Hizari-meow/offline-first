import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { resolveEffectiveCategoryParents, type CategoryHierarchyNode } from "../src/categories";

function shuffled<T>(arr: readonly T[], orderScores: readonly number[]): T[] {
  return arr
    .map((item, idx) => ({ item, score: orderScores[idx] ?? idx }))
    .sort((a, b) => a.score - b.score)
    .map((entry) => entry.item);
}

const arbitraryCategories = fc.integer({ min: 1, max: 14 }).chain((count) => {
  const ids = Array.from(
    { length: count },
    (_, i) => `01950000-0000-7000-8000-${String(i + 1).padStart(12, "0")}`,
  );
  return fc.tuple(
    ...ids.map((id) =>
      fc.record<CategoryHierarchyNode>({
        id: fc.constant(id),
        parent_id: fc.oneof(fc.constant(null), fc.constantFrom(...ids), fc.constant("missing-id")),
        type: fc.constantFrom("expense" as const, "income" as const),
        deleted_at: fc.oneof(fc.constant(null), fc.constant("2026-12-06T00:00:00.000Z")),
      }),
    ),
  );
});

describe("ADR-0003 §3 resolveEffectiveCategoryParents", () => {
  it("breaks cycles by lexicographically smallest id, flattens depth > 2, and cuts cross-type links", () => {
    const cats: CategoryHierarchyNode[] = [
      // Chu trình A <-> B (A < B): cắt A -> B => A làm gốc, B là con A
      { id: "0195-a", parent_id: "0195-b", type: "expense", deleted_at: null },
      { id: "0195-b", parent_id: "0195-a", type: "expense", deleted_at: null },
      // Tự tham chiếu C -> C: cắt C -> null
      { id: "0195-c", parent_id: "0195-c", type: "expense", deleted_at: null },
      // Chuỗi 3 cấp R <- M <- L: L nâng thẳng lên gốc R
      { id: "0195-r", parent_id: null, type: "expense", deleted_at: null },
      { id: "0195-m", parent_id: "0195-r", type: "expense", deleted_at: null },
      { id: "0195-l", parent_id: "0195-m", type: "expense", deleted_at: null },
      // Lệch type: X (income) trỏ vào R (expense) -> cắt về null
      { id: "0195-x", parent_id: "0195-r", type: "income", deleted_at: null },
      // Cha đã xóa mềm
      { id: "0195-dead", parent_id: null, type: "expense", deleted_at: "2026-12-06T00:00:00.000Z" },
      { id: "0195-orphan", parent_id: "0195-dead", type: "expense", deleted_at: null },
    ];

    const resolved = resolveEffectiveCategoryParents(cats);
    expect(resolved.has("0195-dead")).toBe(false);
    expect(resolved.get("0195-a")).toBeNull();
    expect(resolved.get("0195-b")).toBe("0195-a");
    expect(resolved.get("0195-c")).toBeNull();
    expect(resolved.get("0195-r")).toBeNull();
    expect(resolved.get("0195-m")).toBe("0195-r");
    expect(resolved.get("0195-l")).toBe("0195-r");
    expect(resolved.get("0195-x")).toBeNull();
    expect(resolved.get("0195-orphan")).toBeNull();
  });

  it("preserves valid same-type link u(income)->p(income) when p points to cross-type root r(expense) (ADR-0003 §3 type-first)", () => {
    const cats: CategoryHierarchyNode[] = [
      { id: "0195-r", parent_id: null, type: "expense", deleted_at: null },
      { id: "0195-p", parent_id: "0195-r", type: "income", deleted_at: null },
      { id: "0195-u", parent_id: "0195-p", type: "income", deleted_at: null },
    ];

    const resolved = resolveEffectiveCategoryParents(cats);
    expect(resolved.get("0195-r")).toBeNull();
    expect(resolved.get("0195-p")).toBeNull();
    expect(resolved.get("0195-u")).toBe("0195-p");
  });

  it("is permutation-deterministic across any input order of categories (ADR-0003 Test 1)", () => {
    fc.assert(
      fc.property(
        arbitraryCategories,
        fc.array(fc.integer({ min: 0, max: 100_000 }), { minLength: 14, maxLength: 14 }),
        (cats, scores) => {
          const forward = resolveEffectiveCategoryParents(cats);
          const permuted = resolveEffectiveCategoryParents(shuffled(cats, scores));
          const reversed = resolveEffectiveCategoryParents([...cats].reverse());

          expect(Array.from(permuted.entries()).sort()).toEqual(
            Array.from(forward.entries()).sort(),
          );
          expect(Array.from(reversed.entries()).sort()).toEqual(
            Array.from(forward.entries()).sort(),
          );
        },
      ),
      { numRuns: 250 },
    );
  });

  it("is idempotent and always produces a valid 2-level same-type forest (ADR-0003 Test 2)", () => {
    fc.assert(
      fc.property(arbitraryCategories, (cats) => {
        const first = resolveEffectiveCategoryParents(cats);
        const byId = new Map(cats.filter((c) => c.deleted_at === null).map((c) => [c.id, c]));

        for (const [id, effParent] of first) {
          if (effParent === null) continue;
          // Không tự tham chiếu, cha phải sống, cùng type, và cha phải là gốc cấp 1 (effective parent == null)
          expect(effParent).not.toBe(id);
          const parentNode = byId.get(effParent);
          expect(parentNode).toBeDefined();
          expect(parentNode?.type).toBe(byId.get(id)?.type);
          expect(first.get(effParent)).toBeNull();
        }

        const normalized: CategoryHierarchyNode[] = cats.map((c) =>
          c.deleted_at === null ? { ...c, parent_id: first.get(c.id) ?? null } : c,
        );
        const second = resolveEffectiveCategoryParents(normalized);
        expect(Array.from(second.entries()).sort()).toEqual(Array.from(first.entries()).sort());
      }),
      { numRuns: 250 },
    );
  });
});
