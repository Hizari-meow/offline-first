import { describe, expect, it } from "vitest";
import {
  ENTITY_NAMES,
  MERGEABLE_FIELDS,
  SYNC_CORE_VERSION,
  isEntityName,
} from "../src";

describe("sync-core bootstrap contract", () => {
  it("exports version and canonical entity definitions", () => {
    expect(SYNC_CORE_VERSION).toBe("0.1.0");
    expect(ENTITY_NAMES).toEqual([
      "transaction",
      "wallet",
      "category",
      "budget",
    ]);
    expect(MERGEABLE_FIELDS.transaction).toContain("amount_minor");
    expect(MERGEABLE_FIELDS.transaction).toContain("occurred_local_date");
  });

  it("validates entity names safely without prototype false positives", () => {
    expect(isEntityName("transaction")).toBe(true);
    expect(isEntityName("wallet")).toBe(true);
    expect(isEntityName("unknown")).toBe(false);
    expect(isEntityName("toString")).toBe(false);
  });
});
