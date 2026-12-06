import { createHash } from "node:crypto";
import type { AccountType, TransactionType } from "../../generated/prisma/client.js";
import type { RawStatementRow } from "./statement-parser.js";

export interface NormalizedImportRow {
  rowNumber: number;
  rawData: Record<string, unknown>;
  transactionDate: Date | null;
  amount: string | null;
  transactionType: TransactionType | null;
  description: string | null;
  balance: string | null;
  balanceStatus: "NOT_AVAILABLE" | "MATCHED" | "MISMATCH" | "UNVERIFIABLE";
  balanceDifference: string | null;
  fingerprint: string | null;
  status: "ACCEPTED" | "REJECTED" | "DUPLICATE" | "PENDING" | "IMPORTED";
  errorCode: string | null;
  errorMessage: string | null;
}

const DATE_KEYS = ["date", "transaction date", "txn date", "posting date", "value date", "trans date", "created at"];
const DESCRIPTION_KEYS = ["description", "narration", "particulars", "details", "transaction details", "transaction remarks", "remarks", "notes"];
const DEBIT_KEYS = ["debit", "debit amount", "debit amt", "withdrawal", "withdrawal amount", "withdrawal amt", "withdrawals", "dr", "paid out", "money out"];
const CREDIT_KEYS = ["credit", "credit amount", "credit amt", "deposit", "deposit amount", "deposit amt", "deposits", "cr", "paid in", "money in"];
const AMOUNT_KEYS = ["amount", "transaction amount", "txn amount"];
const DIRECTION_KEYS = ["type", "transaction type", "dr cr", "debit credit", "direction"];
const BALANCE_KEYS = ["balance", "closing balance", "running balance", "available balance"];

function keyOf(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ").replace(/\s+(?:inr|rs|rupees?)$/, "");
}

function findValue(row: RawStatementRow, aliases: string[]): unknown {
  for (const [key, value] of Object.entries(row)) {
    if (aliases.includes(keyOf(key)) && value !== null && value !== undefined && String(value).trim() !== "") {
      return value;
    }
  }
  return undefined;
}

function parseAmount(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  const negativeByBrackets = /^\(.*\)$/.test(text);
  const suffix = /\b(DR|CR|D|C)\.?$/i.exec(text)?.[1]?.toUpperCase();
  const cleaned = text
    .replace(/[₹$€£,\s]/g, "")
    .replace(/^(INR|USD|EUR|RS\.?)/i, "")
    .replace(/(DR|CR|D|C)\.?$/i, "")
    .replace(/[A-Za-z]/g, "");
  if (!cleaned || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) return null;
  if (negativeByBrackets || suffix === "DR" || suffix === "D") return -Math.abs(parsed);
  if (suffix === "CR" || suffix === "C") return Math.abs(parsed);
  return parsed;
}

function parseDate(value: unknown, dateFormat: "DMY" | "MDY" | "YMD"): Date | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()));
  }
  if (typeof value === "number" && value > 20_000 && value < 80_000) {
    const excelEpoch = new Date(Date.UTC(1899, 11, 30));
    const date = new Date(excelEpoch.getTime() + value * 86_400_000);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const text = String(value ?? "").trim();
  if (!text) return null;

  let match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(text);
  if (match) {
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]) ? date : null;
  }

  match = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(text);
  if (match) {
    if (dateFormat === "YMD") return null;
    const first = Number(match[1]);
    const second = Number(match[2]);
    const day = dateFormat === "MDY" ? second : first;
    const month = dateFormat === "MDY" ? first : second;
    let year = Number(match[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
  }

  if (dateFormat === "YMD") return null;
  const timestamp = Date.parse(text);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
}

export function inferTransferDirection(row: Pick<NormalizedImportRow, "rawData" | "description" | "transactionType">): "OUT" | "IN" | null {
  if (row.transactionType !== "TRANSFER") return null;
  const debit = parseAmount(findValue(row.rawData, DEBIT_KEYS));
  const credit = parseAmount(findValue(row.rawData, CREDIT_KEYS));
  if (debit !== null && Math.abs(debit) > 0 && !(credit !== null && Math.abs(credit) > 0)) return "OUT";
  if (credit !== null && Math.abs(credit) > 0 && !(debit !== null && Math.abs(debit) > 0)) return "IN";

  const direction = String(findValue(row.rawData, DIRECTION_KEYS) ?? "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (/^(DR|DEBIT|WITHDRAWAL|OUT|PAYMENT)$/.test(direction)) return "OUT";
  if (/^(CR|CREDIT|DEPOSIT|IN)$/.test(direction)) return "IN";

  const description = row.description ?? "";
  if (/transfer to|card payment|settlement to bank/i.test(description)) return "OUT";
  if (/payment received|self transfer|razorpay settlement/i.test(description)) return "IN";
  return null;
}

export function createTransactionFingerprint(input: {
  userId: string;
  accountId: string;
  date: Date;
  amount: string;
  type: TransactionType;
  description: string;
  occurrenceIndex?: number;
}): string {
  const normalizedDescription = input.description.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
  const canonical = [
    input.userId,
    input.accountId,
    input.date.toISOString().slice(0, 10),
    input.amount,
    input.type,
    normalizedDescription,
    `occurrence:${input.occurrenceIndex ?? 0}`,
  ].join("|");
  return createHash("sha256").update(canonical).digest("hex");
}

export function normalizeStatementRows(
  rows: RawStatementRow[],
  context: { userId: string; accountId: string; accountType: AccountType; dateFormat?: "DMY" | "MDY" | "YMD" },
): NormalizedImportRow[] {
  const occurrenceCounts = new Map<string, number>();
  return rows.map((rawData, index) => {
    const rowNumber = index + 1;
    const rawDate = findValue(rawData, DATE_KEYS);
    const rawDescription = findValue(rawData, DESCRIPTION_KEYS);
    const rawDebit = findValue(rawData, DEBIT_KEYS);
    const rawCredit = findValue(rawData, CREDIT_KEYS);
    const rawAmount = findValue(rawData, AMOUNT_KEYS);
    const rawDirection = findValue(rawData, DIRECTION_KEYS);
    const rawBalance = findValue(rawData, BALANCE_KEYS);
    const directionText = String(rawDirection ?? "").trim().toUpperCase().replace(/[^A-Z]/g, "");
    const explicitDirection = /^(DR|DEBIT|WITHDRAWAL|OUT|PAYMENT)$/.test(directionText)
      ? "DEBIT"
       : /^(CR|CREDIT|DEPOSIT|IN|REFUND|RETURN|REVERSAL|REV)$/.test(directionText)
        ? "CREDIT"
        : null;

    const explicitTransfer = /^(SETTLEMENT|TRANSFER|PAYOUT|BANKSETTLEMENT)$/.test(directionText);
    const transactionDate = parseDate(rawDate, context.dateFormat ?? "DMY");
    const description = String(rawDescription ?? "").trim().slice(0, 500);
    const debit = parseAmount(rawDebit);
    const credit = parseAmount(rawCredit);
    const signedAmount = rawAmount !== undefined ? parseAmount(rawAmount) : null;
    const balanceValue = rawBalance !== undefined ? parseAmount(rawBalance) : null;

    const reject = (errorCode: string, errorMessage: string): NormalizedImportRow => ({
      rowNumber, rawData, transactionDate, amount: null, transactionType: null,
      description: description || null, balance: balanceValue === null ? null : balanceValue.toFixed(2),
      balanceStatus: balanceValue === null ? "NOT_AVAILABLE" : "UNVERIFIABLE",
      balanceDifference: null,
      fingerprint: null, status: "REJECTED", errorCode, errorMessage,
    });

    if (!transactionDate) return reject("INVALID_DATE", "Transaction date is missing or has an unsupported format.");
    if (!description) return reject("MISSING_DESCRIPTION", "Transaction description is required.");

    let amount: number;
    let type: TransactionType;

    if (rawDebit !== undefined || rawCredit !== undefined) {
      if (debit !== null && credit !== null && Math.abs(debit) > 0 && Math.abs(credit) > 0) {
        return reject("AMBIGUOUS_DIRECTION", "Both debit and credit contain amounts. This row needs manual review.");
      }
      if (debit !== null && Math.abs(debit) > 0) {
        amount = Math.abs(debit);
        type = "EXPENSE";
      } else if (credit !== null && Math.abs(credit) > 0) {
        amount = Math.abs(credit);
        type = context.accountType === "CREDIT_CARD" ? "REFUND" : "INCOME";
      } else {
        return reject("MISSING_AMOUNT", "Debit and credit columns do not contain a valid non-zero amount.");
      }
    } else if (signedAmount !== null && signedAmount !== 0) {
      amount = Math.abs(signedAmount);
      if (explicitTransfer) {
        type = "TRANSFER";
      } else if (explicitDirection === "DEBIT") {
        type = "EXPENSE";
      } else if (explicitDirection === "CREDIT") {
        type = context.accountType === "CREDIT_CARD" ? "REFUND" : "INCOME";
      } else {
        type = signedAmount < 0 ? "EXPENSE" : (context.accountType === "CREDIT_CARD" ? "REFUND" : "INCOME");
      }
    } else {
      return reject("MISSING_AMOUNT", "A valid debit, credit or signed amount is required.");
    }

    const isExplicitRefund = /refund|return|reversal|REV|cashback|chargeback|credit adjustment/i.test(description) || /^(REFUND|RETURN|REVERSAL|REV)$/.test(directionText);
    const isCreditCardBillPayment = /credit card|\bcc\b|card bill|card payment/i.test(description);

    if (context.accountType === "CREDIT_CARD" && type === "REFUND" && /payment received|thank you|bill payment|card payment/i.test(description)) {
      type = "TRANSFER";
    }
    if (context.accountType === "BANK" && ((type === "EXPENSE" && isCreditCardBillPayment) || /\btransfer\b|settlement|payment received/i.test(description))) {
      // Keep card-bill payments out of expense totals; matching the card-side credit is a later reconciliation step.
      type = "TRANSFER";
    }
    if (type === "INCOME" && isExplicitRefund) {
      type = "REFUND";
    }

    const isRecognizedIncome = /\b(salary|payroll|freelance|interest|int[. ]?pd|dividend|rent(?:al)? income|cashback|reward|business income|commission|invoice payment)\b/i.test(description);
    if (context.accountType === "BANK" && type === "INCOME" && !isRecognizedIncome) {
      return {
        rowNumber, rawData, transactionDate, amount: amount.toFixed(2), transactionType: null,
        description, balance: balanceValue === null ? null : balanceValue.toFixed(2),
        balanceStatus: balanceValue === null ? "NOT_AVAILABLE" : "UNVERIFIABLE",
        balanceDifference: null,
        fingerprint: null, status: "PENDING", errorCode: "BANK_CREDIT_REVIEW",
        errorMessage: "Unrecognized bank credit may be income, reimbursement or transfer. Confirm its source before importing.",
      };
    }

    if (rawData._requiresManualReview === true) {
      return {
        rowNumber,
        rawData,
        transactionDate,
        amount: amount.toFixed(2),
        transactionType: null,
        description,
        balance: balanceValue === null ? null : balanceValue.toFixed(2),
        balanceStatus: balanceValue === null ? "NOT_AVAILABLE" : "UNVERIFIABLE",
        balanceDifference: null,
        fingerprint: null,
        status: "PENDING",
        errorCode: "OCR_REVIEW_REQUIRED",
        errorMessage: "This row was extracted using OCR. Verify the date, description, debit/credit direction and amount against the scanned statement before approving it.",
      };
    }

    if (context.accountType === "CREDIT_CARD" && type === "REFUND" && !isExplicitRefund) {
      return {
        rowNumber, rawData, transactionDate, amount: amount.toFixed(2), transactionType: null,
        description, balance: balanceValue === null ? null : balanceValue.toFixed(2),
        balanceStatus: balanceValue === null ? "NOT_AVAILABLE" : "UNVERIFIABLE",
        balanceDifference: null,
        fingerprint: null, status: "PENDING", errorCode: "CARD_CREDIT_REVIEW",
        errorMessage: "Credit on a credit-card statement may be a bill payment, refund or adjustment. Confirm its meaning before importing.",
      };
    }

    const amountText = amount.toFixed(2);
    const fingerprintInput = {
      userId: context.userId, accountId: context.accountId, date: transactionDate,
      amount: amountText, type, description,
    };
    const baseFingerprint = createTransactionFingerprint(fingerprintInput);
    const occurrenceIndex = occurrenceCounts.get(baseFingerprint) ?? 0;
    occurrenceCounts.set(baseFingerprint, occurrenceIndex + 1);
    return {
      rowNumber, rawData, transactionDate, amount: amountText, transactionType: type,
      description, balance: balanceValue === null ? null : balanceValue.toFixed(2),
      balanceStatus: balanceValue === null ? "NOT_AVAILABLE" : "UNVERIFIABLE",
      balanceDifference: null,
      fingerprint: createTransactionFingerprint({ ...fingerprintInput, occurrenceIndex }),
      status: "ACCEPTED", errorCode: null, errorMessage: null,
    };
  });
}


