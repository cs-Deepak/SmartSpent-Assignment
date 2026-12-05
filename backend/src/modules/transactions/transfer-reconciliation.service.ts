import { prisma } from "../../config/database.js";

const MATCH_WINDOW_DAYS = 5;

export async function suggestTransferMatchesForStatement(userId: string, statementId: string) {
  const importedTransfers = await prisma.transaction.findMany({
    where: { userId, statementId, type: "TRANSFER", transferGroupId: null },
    select: { id: true, accountId: true, amount: true, currency: true, transactionDate: true, description: true },
  });
  if (importedTransfers.length === 0) return { suggestionsCreated: 0 };

  const suggestions: Array<{
    sourceTransactionId: string;
    targetTransactionId: string;
    status: "SUGGESTED";
    confidence: string;
    reason: string;
  }> = [];

  for (const transfer of importedTransfers) {
    const start = new Date(transfer.transactionDate);
    start.setDate(start.getDate() - MATCH_WINDOW_DAYS);
    const end = new Date(transfer.transactionDate);
    end.setDate(end.getDate() + MATCH_WINDOW_DAYS);

    const candidates = await prisma.transaction.findMany({
      where: {
        userId,
        accountId: { not: transfer.accountId },
        type: "TRANSFER",
        transferGroupId: null,
        currency: transfer.currency,
        amount: transfer.amount,
        transactionDate: { gte: start, lte: end },
        id: { not: transfer.id },
      },
      select: { id: true, transactionDate: true, description: true },
      take: 20,
    });

    for (const candidate of candidates) {
      const [sourceTransactionId, targetTransactionId] = [transfer.id, candidate.id].sort();
      const daysApart = Math.abs(transfer.transactionDate.getTime() - candidate.transactionDate.getTime()) / 86_400_000;
      const confidence = Math.max(70, 95 - daysApart * 5);
      suggestions.push({
        sourceTransactionId,
        targetTransactionId,
        status: "SUGGESTED",
        confidence: confidence.toFixed(2),
        reason: `Same amount and currency across different accounts, ${daysApart.toFixed(1)} day(s) apart. Confirm that these are the two sides of the same transfer.`,
      });
    }
  }

  if (suggestions.length === 0) return { suggestionsCreated: 0 };
  const unique = [...new Map(suggestions.map((item) => [
    `${item.sourceTransactionId}:${item.targetTransactionId}`,
    item,
  ])).values()];

  const result = await prisma.reconciliation.createMany({
    data: unique,
    skipDuplicates: true,
  });
  return { suggestionsCreated: result.count };
}
