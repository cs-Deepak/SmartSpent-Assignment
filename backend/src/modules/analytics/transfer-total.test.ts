import test from "node:test";
import assert from "node:assert/strict";
import { calculateUniqueTransferTotal } from "./transfer-total.js";

test("counts a linked transfer pair only once", () => {
  const total = calculateUniqueTransferTotal([
    { id: "out", transferGroupId: "pair-1", amount: "1000.00" },
    { id: "in", transferGroupId: "pair-1", amount: "1000.00" },
  ]);
  assert.equal(total, 1000);
});

test("counts independent and unpaired transfer rows once each", () => {
  const total = calculateUniqueTransferTotal([
    { id: "pair-out", transferGroupId: "pair-1", amount: "1000.00" },
    { id: "pair-in", transferGroupId: "pair-1", amount: "1000.00" },
    { id: "legacy-single", transferGroupId: null, amount: "250.00" },
    { id: "another-single", transferGroupId: null, amount: "75.00" },
  ]);
  assert.equal(total, 1325);
});
