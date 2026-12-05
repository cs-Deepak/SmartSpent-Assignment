type TransferRow = { id: string; transferGroupId: string | null; amount: { toString(): string } | number };

export function calculateUniqueTransferTotal(rows: TransferRow[]): number {
  const seen = new Set<string>();
  let total = 0;
  for (const row of rows) {
    const key = row.transferGroupId ?? row.id;
    if (seen.has(key)) continue;
    seen.add(key);
    total += Number(row.amount.toString());
  }
  return total;
}
