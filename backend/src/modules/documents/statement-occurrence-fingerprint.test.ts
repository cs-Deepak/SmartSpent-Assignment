import test from "node:test";
import assert from "node:assert/strict";
import { normalizeStatementRows } from "./statement-normalizer.js";

const context = {
  userId: "00000000-0000-4000-8000-000000000001",
  accountId: "00000000-0000-4000-8000-000000000002",
  accountType: "BANK" as const,
};

const identical = {
  Date: "15/12/2026",
  Description: "UPI-LOCAL STORE",
  Debit: "250.00",
};

test("occurrence-index fingerprints preserve identical same-statement rows", () => {
  const rows = normalizeStatementRows([identical, identical], context);
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].fingerprint, rows[1].fingerprint);
});

test("occurrence-index fingerprints remain stable for overlapping statement rows", () => {
  const firstStatement = normalizeStatementRows([identical, identical], context);
  const overlappingStatement = normalizeStatementRows([identical], context);
  assert.equal(overlappingStatement[0].fingerprint, firstStatement[0].fingerprint);
  assert.notEqual(overlappingStatement[0].fingerprint, firstStatement[1].fingerprint);
});
