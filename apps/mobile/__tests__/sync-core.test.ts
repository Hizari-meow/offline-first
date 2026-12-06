import { ENTITY_NAMES, MERGEABLE_FIELDS, SYNC_CORE_VERSION, isEntityName } from "sync-core";

describe("mobile sync-core integration", () => {
  it("imports and runs sync-core contracts inside jest-expo", () => {
    expect(SYNC_CORE_VERSION).toBe("0.1.0");
    expect(ENTITY_NAMES).toEqual(["transaction", "wallet", "category", "budget"]);
    expect(MERGEABLE_FIELDS.transaction).toContain("occurred_local_date");
    expect(isEntityName("transaction")).toBe(true);
    expect(isEntityName("invalid")).toBe(false);
  });
});
