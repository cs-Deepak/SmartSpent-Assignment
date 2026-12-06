import test from "node:test";
import assert from "node:assert/strict";
import { inferTransferDirection, normalizeStatementRows } from "./statement-normalizer.js";
import { reconcileRunningBalances } from "./balance-reconciliation.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { extractStatement } from "./statement-parser.js";
import { detectDateFormat, detectStatement } from "./statement-detection.service.js";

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

test("normalizes month-name dates used by SBI-style PDF statements", () => {
  const [row] = normalizeStatementRows(
    [{ Date: "01 Sep 2026", Description: "SWIGGY", Debit: "977.00" }],
    context,
  );
  assert.equal(row.transactionDate?.toISOString().slice(0, 10), "2026-09-01");
  assert.equal(row.amount, "977.00");
  assert.equal(row.transactionType, "EXPENSE");
});

test("uses a separate DR/CR Type column to classify positive PDF amounts", () => {
  const [debit, credit] = normalizeStatementRows([
    { Date: "01 Sep 2026", Description: "SWIGGY", Amount: "977.00", Type: "DR" },
    { Date: "02 Sep 2026", Description: "SALARY", Amount: "5000.00", Type: "CR" },
  ], context);
  assert.equal(debit.amount, "977.00");
  assert.equal(debit.transactionType, "EXPENSE");
  assert.equal(credit.amount, "5000.00");
  assert.equal(credit.transactionType, "INCOME");
});

test("keeps credit-card statement DR entries as expenses and ambiguous CR entries for review", () => {
  const [debit, credit] = normalizeStatementRows([
    { Date: "01 Sep 2026", Description: "SWIGGY", Amount: "977.00", Type: "DR" },
    { Date: "02 Sep 2026", Description: "UNKNOWN CARD CREDIT", Amount: "5000.00", Type: "CR" },
  ], { ...context, accountType: "CREDIT_CARD" });
  assert.equal(debit.transactionType, "EXPENSE");
  assert.equal(credit.transactionType, null);
  assert.equal(credit.status, "PENDING");
});

test("classifies credit-card payment received rows as transfers, not refunds", () => {
  const [row] = normalizeStatementRows(
    [{ Date: "20/12/2026", Description: "PAYMENT RECEIVED - THANK YOU", Amount: "11583.00 C" }],
    { ...context, accountType: "CREDIT_CARD" },
  );
  assert.equal(row.transactionType, "TRANSFER");
  assert.equal(row.status, "ACCEPTED");
});

test("classifies bank credit-card bill payments as transfers, not expenses", () => {
  const [row] = normalizeStatementRows(
    [{ Date: "05/12/2026", Description: "Credit Card Bill Payment", Debit: "5000" }],
    context,
  );
  assert.equal(row.transactionType, "TRANSFER");
});

test("infers outgoing and incoming directions for imported transfers", () => {
  const [bankOut, bankIn, cardIn, gatewayOut] = normalizeStatementRows([
    { Date: "20/12/2026", Description: "SBI CARD PAYMENT BILLDESK", Debit: "11583.00" },
    { Date: "20/12/2026", Description: "NEFT CR-HDFC SELF TRANSFER", Credit: "15000.00" },
    { Date: "20/12/2026", Description: "PAYMENT RECEIVED - THANK YOU", Amount: "11583.00 C" },
    { "Created At": "2026-12-31T14:22:08", Notes: "SETTLEMENT TO BANK", Amount: "8000.00", Type: "settlement" },
  ], context);
  assert.equal(inferTransferDirection(bankOut), "OUT");
  assert.equal(inferTransferDirection(bankIn), "IN");
  assert.equal(inferTransferDirection(cardIn), "IN");
  assert.equal(inferTransferDirection(gatewayOut), "OUT");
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
    [{ Date: "05/12/2026", Description: "Unknown card adjustment", Credit: "5000" }],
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

test("detects ISO timestamps as year-month-day dates", () => {
  assert.deepEqual(detectDateFormat([
    { "Created At": "2026-12-17T11:22:08" },
    { "Created At": "2026-12-22T12:22:08" },
  ]), { format: "YMD", confidence: 0.99 });
});

test("recognizes native Excel date values as unambiguous", () => {
  assert.deepEqual(detectDateFormat([
    { "Transaction Date": 46358 },
    { "Transaction Date": 46360 },
  ]), { format: "DMY", confidence: 0.9 });
});

test("does not guess when every numeric date is ambiguous", () => {
  assert.deepEqual(detectDateFormat([
    { Date: "01/02/2026" },
    { Date: "02/03/2026" },
    { Date: "04/05/2026" },
  ]), { format: null, confidence: 0 });
});

test("does not let a few unambiguous dates override mostly ambiguous rows", () => {
  assert.deepEqual(detectDateFormat([
    { Date: "17/02/2026" },
    { Date: "01/02/2026" },
    { Date: "02/03/2026" },
    { Date: "04/05/2026" },
  ]), { format: null, confidence: 0 });
});

test("detects short month-name dates used in bank CSV exports", () => {
  assert.deepEqual(detectDateFormat([
    { "Transaction Date": "03-Dec-26" },
    { "Transaction Date": "04-Dec-26" },
  ]), { format: "DMY", confidence: 0.99 });
});

test("parses ISO timestamps when YMD is explicitly selected", () => {
  const [row] = normalizeStatementRows([
    { "Created At": "2026-12-17T11:22:08", Notes: "UBER INDIA", Amount: "275.00", Type: "payment" },
  ], { ...context, accountType: "OTHER", dateFormat: "YMD" });
  assert.equal(row.status, "ACCEPTED");
  assert.equal(row.transactionDate?.toISOString().slice(0, 10), "2026-12-17");
});

test("keeps unknown bank credits in review and recognizes salary and transfers", () => {
  const [salary, selfTransfer, unknownCredit, transferOut] = normalizeStatementRows([
    { Date: "02/12/2026", Description: "NEFT CR-SALARY", Credit: "82000.00" },
    { Date: "03/12/2026", Description: "NEFT CR-HDFC SELF TRANSFER", Credit: "15000.00" },
    { Date: "04/12/2026", Description: "UPI SPLITWISE", Credit: "2000.00" },
    { Date: "05/12/2026", Description: "TRANSFER TO ICICI", Amount: "15000.00", Type: "Dr" },
  ], context);
  assert.equal(salary.status, "ACCEPTED");
  assert.equal(salary.transactionType, "INCOME");
  assert.equal(selfTransfer.transactionType, "TRANSFER");
  assert.equal(unknownCredit.status, "PENDING");
  assert.equal(unknownCredit.errorCode, "BANK_CREDIT_REVIEW");
  assert.equal(transferOut.transactionType, "TRANSFER");
});

test("detects bank identity from normalized filenames and masked account numbers", async () => {
  const hdfcId = "00000000-0000-4000-8000-000000000011";
  const iciciId = "00000000-0000-4000-8000-000000000012";
  const accounts = [
    { id: hdfcId, name: "HDFC Savings", institutionName: "HDFC Bank", accountType: "BANK" as const, accountNumberLast4: "3317" },
    { id: iciciId, name: "ICICI Savings", institutionName: "ICICI Bank", accountType: "BANK" as const, accountNumberLast4: "5521" },
  ];
  const hdfc = await detectStatement(path.resolve(process.cwd(), "tests/fixtures/1_hdfc_bank_dec_2026.pdf"), accounts, "1_hdfc_bank_dec_2026.pdf");
  assert.equal(hdfc.institution, "HDFC Bank");
  assert.equal(hdfc.accountId, hdfcId);
  assert.equal(hdfc.dateFormat, "DMY");
  assert.equal(hdfc.status, "AUTO_MATCHED");

  const spacedHdfc = await detectStatement(path.resolve(process.cwd(), "tests/fixtures/1_hdfc_bank_dec_2026.pdf"), accounts, "statement_H D F C.pdf");
  assert.equal(spacedHdfc.institution, "HDFC Bank");
  assert.equal(spacedHdfc.accountId, hdfcId);

  const uniqueBankWithSuffixWarning = await detectStatement(
    path.resolve(process.cwd(), "tests/fixtures/1_hdfc_bank_dec_2026.pdf"),
    [{ ...accounts[0]!, accountNumberLast4: "9999" }],
    "1_hdfc_bank_dec_2026.pdf",
  );
  assert.equal(uniqueBankWithSuffixWarning.accountId, hdfcId);
  assert.equal(uniqueBankWithSuffixWarning.status, "AUTO_MATCHED");
  assert.ok(uniqueBankWithSuffixWarning.reasons.some((reason) => reason.includes("suffix does not match")));

  const overlap = await detectStatement(path.resolve(process.cwd(), "tests/fixtures/6_icici_bank_overlap_15dec_to_15jan.csv"), accounts, "6_icici_bank_overlap_15dec_to_15jan.csv");
  assert.equal(overlap.institution, "ICICI Bank");
  assert.equal(overlap.accountId, iciciId);
  assert.equal(overlap.dateFormat, "DMY");
  assert.equal(overlap.status, "AUTO_MATCHED");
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

test("supports D and C suffixes in credit-card statement amounts", () => {
  const [debit, refund, ambiguousCredit] = normalizeStatementRows([
    { Date: "02/12/2026", Description: "NETFLIX SUBSCRIPTION", Amount: "649.00 D" },
    { Date: "03/12/2026", Description: "AMAZON RETURN", Amount: "3,899.00 C" },
    { Date: "04/12/2026", Description: "UNKNOWN CARD CREDIT", Amount: "5,000.00 C" },
  ], { ...context, accountType: "CREDIT_CARD" });
  assert.equal(debit.transactionType, "EXPENSE");
  assert.equal(debit.amount, "649.00");
  assert.equal(refund.transactionType, "REFUND");
  assert.equal(refund.status, "ACCEPTED");
  assert.equal(ambiguousCredit.status, "PENDING");
});

test("normalizes bank exports with Transaction Remarks and INR-suffixed amount headers", () => {
  const [row] = normalizeStatementRows([{
    "Transaction Date": "15-12-2026",
    "Transaction Remarks": "UPI/UBER INDIA/275",
    "Withdrawal Amount (INR )": "275.00",
    "Deposit Amount (INR )": "0.00",
    "Balance (INR )": "",
  }], context);
  assert.equal(row.status, "ACCEPTED");
  assert.equal(row.transactionDate?.toISOString().slice(0, 10), "2026-12-15");
  assert.equal(row.description, "UPI/UBER INDIA/275");
  assert.equal(row.transactionType, "EXPENSE");
  assert.equal(row.amount, "275.00");
});

test("parses the ICICI XLSX fixture with currency-suffixed columns and Excel dates", async () => {
  const filePath = path.resolve(process.cwd(), "tests", "fixtures", "2_icici_bank_dec_2026.xlsx");
  const extracted = await extractStatement(filePath);
  const rows = normalizeStatementRows(extracted.rows, { ...context, accountId: "synthetic-icici" });
  assert.equal(extracted.rows.length, 13);
  assert.equal(rows.filter((row) => row.status === "ACCEPTED").length, 13);
  assert.equal(rows[0]?.transactionDate?.toISOString().slice(0, 10), "2026-12-02");
  assert.equal(rows[0]?.description, "NEFT-FREELANCE-ACME EXPORTS INV 1184");
});

test("parses the SBI Card PDF fixture and treats card payment as a transfer", async () => {
  const filePath = path.resolve(process.cwd(), "tests", "fixtures", "3_sbi_card_dec_2026.pdf");
  const extracted = await extractStatement(filePath);
  const rows = normalizeStatementRows(extracted.rows, { ...context, accountType: "CREDIT_CARD" });
  assert.equal(extracted.rows.length, 10);
  assert.equal(rows.filter((row) => row.status === "ACCEPTED").length, 10);
  assert.equal(rows.at(-1)?.transactionType, "TRANSFER");
});

test("parses the payment gateway CSV fixture", async () => {
  const filePath = path.resolve(process.cwd(), "tests", "fixtures", "5_payment_gateway_dec_2026.csv");
  const extracted = await extractStatement(filePath);
  const rows = normalizeStatementRows(extracted.rows, { ...context, accountType: "OTHER" });
  assert.equal(extracted.rows.length, 4);
  assert.equal(rows.filter((row) => row.status === "ACCEPTED").length, 4);
  assert.deepEqual(rows.map((row) => row.transactionType), ["EXPENSE", "EXPENSE", "REFUND", "TRANSFER"]);
});

test("supports payment gateway Created At timestamps and payment/refund/settlement types", () => {
  const rows = normalizeStatementRows([
    { "Created At": "2026-12-17T11:22:08", Notes: "UBER INDIA", Amount: "275.00", Type: "payment" },
    { "Created At": "2026-12-24T13:22:08", Notes: "DECATHLON RETURN", Amount: "3250.00", Type: "refund" },
    { "Created At": "2026-12-31T14:22:08", Notes: "SETTLEMENT TO BANK", Amount: "8000.00", Type: "settlement" },
  ], { ...context, accountType: "OTHER", dateFormat: "YMD" });
  assert.equal(rows[0].transactionDate?.toISOString().slice(0, 10), "2026-12-17");
  assert.equal(rows[0].transactionType, "EXPENSE");
  assert.equal(rows[1].transactionType, "REFUND");
  assert.equal(rows[2].transactionType, "TRANSFER");
});
