import test from "node:test";
import assert from "node:assert/strict";
import { normalizeStatementRows } from "./statement-normalizer.js";
import { reconcileRunningBalances } from "./balance-reconciliation.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { extractStatement } from "./statement-parser.js";

const context = {
  userId: "00000000-0000-4000-8000-000000000001",
  accountId: "00000000-0000-4000-8000-000000000002",
  accountType: "BANK" as const,
};

test("normalizes Indian DMY dates and debit/credit suffix amounts", () => {
  const [debit, credit] = normalizeStatementRows([
    { Date: "05/12/2026", Description: "ATM cash", Amount: "1,250.50 Dr" },
    { Date: "06/12/2026", Description: "Interest", Amount: "45.25 Cr" },
  ], context);

  assert.equal(debit.transactionDate?.toISOString().slice(0, 10), "2026-12-05");
  assert.equal(debit.amount, "1250.50");
  assert.equal(debit.transactionType, "EXPENSE");
  assert.equal(credit.transactionType, "INCOME");
  assert.equal(credit.amount, "45.25");
});

test("supports explicit US month-first date format", () => {
  const [row] = normalizeStatementRows(
    [{ Date: "05/12/2026", Description: "Purchase", Debit: "10.00" }],
    { ...context, dateFormat: "MDY" },
  );
  assert.equal(row.transactionDate?.toISOString().slice(0, 10), "2026-05-12");
});

test("classifies bank credit-card bill payments as transfers, not expenses", () => {
  const [row] = normalizeStatementRows(
    [{ Date: "05/12/2026", Description: "Credit Card Bill Payment", Debit: "5000" }],
    context,
  );
  assert.equal(row.transactionType, "TRANSFER");
});

test("holds OCR-extracted rows for manual verification", () => {
  const [row] = normalizeStatementRows(
    [{ Date: "05/12/2026", Description: "Grocery Store", Debit: "450.00", _requiresManualReview: true }],
    context,
  );
  assert.equal(row.status, "PENDING");
  assert.equal(row.transactionType, null);
  assert.equal(row.errorCode, "OCR_REVIEW_REQUIRED");
});

test("keeps ambiguous credit-card credits pending for human review", () => {
  const [row] = normalizeStatementRows(
    [{ Date: "05/12/2026", Description: "Payment received", Credit: "5000" }],
    { ...context, accountType: "CREDIT_CARD" },
  );
  assert.equal(row.status, "PENDING");
  assert.equal(row.errorCode, "CARD_CREDIT_REVIEW");
});

function balanceRow(index: number, amount: string, type: "EXPENSE" | "INCOME", balance: string) {
  return {
    rowNumber: index,
    rawData: {},
    transactionDate: new Date(Date.UTC(2026, 11, index)),
    amount,
    transactionType: type,
    description: "Test transaction",
    balance,
    balanceStatus: "UNVERIFIABLE" as const,
    balanceDifference: null,
    fingerprint: null,
    status: "ACCEPTED" as const,
    errorCode: null,
    errorMessage: null,
  };
}

test("reconciles running balances in ascending and descending statement order", () => {
  const ascending = [
    balanceRow(1, "100.00", "EXPENSE", "900.00"),
    balanceRow(2, "500.00", "INCOME", "1400.00"),
    balanceRow(3, "200.00", "EXPENSE", "1200.00"),
  ];
  assert.equal(reconcileRunningBalances(ascending, "BANK").status, "MATCHED");
  assert.equal(reconcileRunningBalances([...ascending].reverse(), "BANK").direction, "DESCENDING");
});

test("detects a running-balance mismatch", () => {
  const rows = [
    balanceRow(1, "100.00", "EXPENSE", "900.00"),
    balanceRow(2, "500.00", "INCOME", "1450.00"),
  ];
  const result = reconcileRunningBalances(rows, "BANK");
  assert.equal(result.status, "MISMATCH");
  assert.equal(result.mismatchCount, 1);
  assert.equal(rows[1].balanceStatus, "MISMATCH");
});

test("does not guess credit-card balance sign conventions", () => {
  const rows = [
    balanceRow(1, "100.00", "EXPENSE", "900.00"),
    balanceRow(2, "500.00", "INCOME", "1400.00"),
  ];
  assert.equal(reconcileRunningBalances(rows, "CREDIT_CARD").status, "NOT_CHECKED");
});

test("reports inferred opening and calculated closing balances", () => {
  const rows = [
    balanceRow(1, "100.00", "EXPENSE", "900.00"),
    balanceRow(2, "500.00", "INCOME", "1400.00"),
    balanceRow(3, "200.00", "EXPENSE", "1200.00"),
  ];
  const result = reconcileRunningBalances(rows, "BANK");
  assert.equal(result.openingBalance, "1000.00");
  assert.equal(result.closingBalance, "1200.00");
  assert.equal(result.netMovement, "200.00");
  assert.equal(result.calculatedClosingBalance, "1200.00");
  assert.equal(result.statementDifference, "0.00");
});

test("parses semicolon-delimited UTF-16LE CSV exports", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "smartspend-csv-"));
  const filePath = path.join(directory, "statement.csv");
  try {
    const csv = "Date;Description;Debit;Credit;Balance\r\n05/12/2026;Groceries;250.00;;9750.00\r\n";
    const bom = Buffer.from([0xff, 0xfe]);
    await writeFile(filePath, Buffer.concat([bom, Buffer.from(csv, "utf16le")]));
    const extracted = await extractStatement(filePath);
    assert.equal(extracted.rows.length, 1);
    assert.equal(extracted.rows[0].Description, "Groceries");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
