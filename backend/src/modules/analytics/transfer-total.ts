type TransferRow = { id: string; transferGroupId: string | null; amount: { toString(): string } | number; description?: string };

export function calculateUniqueTransferTotal(rows: TransferRow[]): number {
  const seen = new Set<string>();
  let total = 0;
  for (const row of rows) {
    // Paired statement imports are stored as two account-side rows. Once direction is
    // known, count only the outgoing side; confirmed manual pairs still use group IDs.
    if (row.description?.endsWith("(Transfer in)")) continue;
    const key = row.transferGroupId ?? row.id;
    if (seen.has(key)) continue;
    seen.add(key);
    total += Number(row.amount.toString());
  }
  return total;
}
