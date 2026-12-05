import type { NormalizedImportRow } from "./statement-normalizer.js";

export interface BalanceReconciliationResult {
  status: "MATCHED" | "MISMATCH" | "NOT_CHECKED";
  mismatchCount: number;
  comparedPairs: number;
  direction: "ASCENDING" | "DESCENDING" | "UNKNOWN";
  tolerance: string;
  openingBalance: string | null;
  closingBalance: string | null;
  netMovement: string | null;
  calculatedClosingBalance: string | null;
  statementDifference: string | null;
  summary: string;
}

function toCents(value: string | null): number | null {
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : null;
}

function movementCents(row: NormalizedImportRow): number | null {
  const amount = toCents(row.amount);
  if (amount === null || row.transactionType === null) return null;
  switch (row.transactionType) {
    case "INCOME":
    case "REFUND":
      return amount;
    case "EXPENSE":
    case "TRANSFER":
      return -amount;
    case "REVERSAL":
      return null;
  }
}

function evaluateDirection(rows: NormalizedImportRow[], descending: boolean, toleranceCents: number) {
  const checks: Array<{ rowIndex: number; difference: number | null; matched: boolean | null }> = [];
  let mismatches = 0;
  let compared = 0;

  for (let index = 1; index < rows.length; index += 1) {
    const previousIndex = descending ? index : index - 1;
    const currentIndex = descending ? index - 1 : index;
    const previousBalance = toCents(rows[previousIndex].balance);
    const currentBalance = toCents(rows[currentIndex].balance);
    const movement = movementCents(rows[currentIndex]);

    if (previousBalance === null || currentBalance === null || movement === null) {
      checks.push({ rowIndex: currentIndex, difference: null, matched: null });
      continue;
    }

    const expectedMovement = movement;
    const actualMovement = currentBalance - previousBalance;
    const difference = actualMovement - expectedMovement;
    const matched = Math.abs(difference) <= toleranceCents;
    compared += 1;
    if (!matched) mismatches += 1;
    checks.push({ rowIndex: currentIndex, difference, matched });
  }

  return { checks, mismatches, compared };
}

/**
 * Checks adjacent running balances using integer paise arithmetic.
 * It tests both row orders because many Indian bank statements are newest-first.
 * A one-paise tolerance accommodates rounding/formatting differences.
 */
export function reconcileRunningBalances(
  rows: NormalizedImportRow[],
  accountType: "BANK" | "CREDIT_CARD" | "CASH" | "WALLET" | "OTHER",
): BalanceReconciliationResult {
  if (accountType === "CREDIT_CARD") {
    for (const row of rows) row.balanceStatus = row.balance === null ? "NOT_AVAILABLE" : "UNVERIFIABLE";
    return {
      status: "NOT_CHECKED",
      mismatchCount: 0,
      comparedPairs: 0,
      direction: "UNKNOWN",
      tolerance: "0.01",
      openingBalance: null,
      closingBalance: null,
      netMovement: null,
      calculatedClosingBalance: null,
      statementDifference: null,
      summary: "Credit-card statements may show amount due, available credit or unbilled balance. Automatic balance arithmetic is disabled until the balance convention is explicitly configured.",
    };
  }

  const rowsWithBalances = rows.filter((row) => row.balance !== null);
  if (rowsWithBalances.length < 2) {
    for (const row of rows) row.balanceStatus = row.balance === null ? "NOT_AVAILABLE" : "UNVERIFIABLE";
    return {
      status: "NOT_CHECKED",
      mismatchCount: 0,
      comparedPairs: 0,
      direction: "UNKNOWN",
      tolerance: "0.01",
      openingBalance: null,
      closingBalance: null,
      netMovement: null,
      calculatedClosingBalance: null,
      statementDifference: null,
      summary: "At least two transaction running balances are required for reconciliation.",
    };
  }

  const toleranceCents = 1;
  const ascending = evaluateDirection(rows, false, toleranceCents);
  const descending = evaluateDirection(rows, true, toleranceCents);
  const useDescending = descending.mismatches < ascending.mismatches ||
    (descending.mismatches === ascending.mismatches && descending.compared > ascending.compared);
  const selected = useDescending ? descending : ascending;

  for (const row of rows) row.balanceStatus = row.balance === null ? "NOT_AVAILABLE" : "UNVERIFIABLE";
  for (const check of selected.checks) {
    if (check.matched === null) continue;
    rows[check.rowIndex].balanceStatus = check.matched ? "MATCHED" : "MISMATCH";
    rows[check.rowIndex].balanceDifference = check.difference === null ? null : (check.difference / 100).toFixed(2);
  }

  const status = selected.compared === 0 ? "NOT_CHECKED" : selected.mismatches > 0 ? "MISMATCH" : "MATCHED";
  const chronologicalRows = useDescending ? [...rows].reverse() : rows;
  const firstRow = chronologicalRows[0];
  const lastRow = chronologicalRows[chronologicalRows.length - 1];
  const firstBalance = firstRow ? toCents(firstRow.balance) : null;
  const lastBalance = lastRow ? toCents(lastRow.balance) : null;
  const firstMovement = firstRow ? movementCents(firstRow) : null;
  const movements = chronologicalRows.map(movementCents);
  const canCalculateStatementTotals = firstBalance !== null && lastBalance !== null &&
    firstMovement !== null && movements.every((movement) => movement !== null);
  const openingCents = canCalculateStatementTotals ? firstBalance - firstMovement : null;
  const netMovementCents = canCalculateStatementTotals
    ? movements.reduce<number>((total, movement) => total + (movement ?? 0), 0)
    : null;
  const calculatedClosingCents = openingCents !== null && netMovementCents !== null
    ? openingCents + netMovementCents
    : null;
  const statementDifferenceCents = lastBalance !== null && calculatedClosingCents !== null
    ? lastBalance - calculatedClosingCents
    : null;
  const money = (cents: number | null) => cents === null ? null : (cents / 100).toFixed(2);

  return {
    status,
    mismatchCount: selected.mismatches,
    comparedPairs: selected.compared,
    direction: selected.compared === 0 ? "UNKNOWN" : useDescending ? "DESCENDING" : "ASCENDING",
    tolerance: "0.01",
    openingBalance: money(openingCents),
    closingBalance: money(lastBalance),
    netMovement: money(netMovementCents),
    calculatedClosingBalance: money(calculatedClosingCents),
    statementDifference: money(statementDifferenceCents),
    summary: selected.compared === 0
      ? "Running balances were present but could not be compared with recognized transaction movements."
      : selected.mismatches > 0
        ? `${selected.mismatches} of ${selected.compared} running-balance checks do not match the transaction movements.`
        : `All ${selected.compared} adjacent running-balance checks matched within 0.01 currency units.${canCalculateStatementTotals ? ` Inferred opening ${money(openingCents)}, closing ${money(lastBalance)}, net movement ${money(netMovementCents)}.` : " Statement-level opening/closing totals could not be independently derived from every row."}`, 
  };
}
