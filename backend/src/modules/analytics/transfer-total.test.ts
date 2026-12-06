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

test("counts only outgoing sides of direction-tagged statement transfers", () => {
  const total = calculateUniqueTransferTotal([
    { id: "card-payment-out", transferGroupId: null, amount: "11583.00", description: "SBI CARD PAYMENT (Transfer out)" },
    { id: "card-payment-in", transferGroupId: null, amount: "11583.00", description: "PAYMENT RECEIVED (Transfer in)" },
    { id: "self-transfer-out", transferGroupId: null, amount: "15000.00", description: "TRANSFER TO ICICI (Transfer out)" },
    { id: "self-transfer-in", transferGroupId: null, amount: "15000.00", description: "HDFC SELF TRANSFER (Transfer in)" },
  ]);
  assert.equal(total, 26583);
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
