import { randomUUID } from "node:crypto";
import { Router } from "express";
import * as XLSX from "xlsx";
import { z } from "zod";
import { prisma } from "../../config/database.js";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { calculateUniqueTransferTotal } from "../analytics/transfer-total.js";
import { suggestMerchantCategory } from "../categories/merchant-categorization.js";

const transactionsRouter = Router();
const transactionTypes = ["INCOME", "EXPENSE", "TRANSFER", "REFUND", "REVERSAL"] as const;

const createSchema = z.object({
  accountId: z.string().uuid(),
  destinationAccountId: z.string().uuid().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  statementId: z.string().uuid().nullable().optional(),
  type: z.enum(transactionTypes),
  amount: z.coerce.number().finite().positive().max(999999999999),
  currency: z.string().trim().length(3).default("INR"),
  description: z.string().trim().min(1).max(500),
  merchant: z.string().trim().max(150).nullable().optional(),
  referenceNumber: z.string().trim().max(150).nullable().optional(),
  transactionDate: z.coerce.date(),
  notes: z.string().trim().max(2000).nullable().optional(),
}).superRefine((value, ctx) => {
  if (value.type === "TRANSFER" && !value.destinationAccountId) {
    ctx.addIssue({ code: "custom", path: ["destinationAccountId"], message: "Destination account is required for a transfer." });
  }
  if (value.type !== "TRANSFER" && value.destinationAccountId) {
    ctx.addIssue({ code: "custom", path: ["destinationAccountId"], message: "Destination account is only allowed for transfers." });
  }
  if (value.destinationAccountId && value.destinationAccountId === value.accountId) {
    ctx.addIssue({ code: "custom", path: ["destinationAccountId"], message: "Source and destination accounts must be different." });
  }
});

const updateSchema = z.object({
  categoryId: z.string().uuid().nullable().optional(),
  amount: z.coerce.number().finite().positive().max(999999999999).optional(),
  description: z.string().trim().min(1).max(500).optional(),
  merchant: z.string().trim().max(150).nullable().optional(),
  referenceNumber: z.string().trim().max(150).nullable().optional(),
  transactionDate: z.coerce.date().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

transactionsRouter.use(requireAuth);

transactionsRouter.post("/", async (req, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Invalid transaction details.", errors: parsed.error.flatten().fieldErrors });
    return;
  }

  const data = parsed.data;
  try {
    const accountIds = [data.accountId, ...(data.destinationAccountId ? [data.destinationAccountId] : [])];
    const accounts = await prisma.account.findMany({
      where: { id: { in: accountIds }, userId: req.authUserId!, isActive: true },
      select: { id: true, name: true, currency: true },
    });
    if (accounts.length !== accountIds.length) {
      res.status(400).json({ success: false, message: "One or more accounts are invalid, inactive, or not accessible." });
      return;
    }

    if (data.categoryId) {
      const category = await prisma.category.findFirst({
        where: { id: data.categoryId, OR: [{ userId: req.authUserId }, { userId: null }] },
      });
      if (!category) {
        res.status(400).json({ success: false, message: "Category not found or not accessible." });
        return;
      }
    }

    if (data.statementId) {
      const statement = await prisma.statement.findFirst({
        where: { id: data.statementId, userId: req.authUserId },
        select: { id: true },
      });
      if (!statement) {
        res.status(400).json({ success: false, message: "Statement not found or not accessible." });
        return;
      }
    }

    let resolvedCategoryId = data.categoryId ?? null;
    if (!resolvedCategoryId && data.type === "EXPENSE") {
      const suggestedName = suggestMerchantCategory(data.description);
      if (suggestedName) {
        const suggestedCategory = await prisma.category.findFirst({
          where: {
            name: suggestedName,
            type: "EXPENSE",
            OR: [{ userId: req.authUserId }, { userId: null }],
          },
          orderBy: { isDefault: "asc" },
          select: { id: true },
        });
        resolvedCategoryId = suggestedCategory?.id ?? null;
      }
    }

    const sourceAccount = accounts.find((account) => account.id === data.accountId)!;
    if (sourceAccount.currency !== data.currency.toUpperCase()) {
      res.status(400).json({ success: false, message: "Transaction currency must match the source account currency." });
      return;
    }

    if (data.type === "TRANSFER") {
      const destination = accounts.find((account) => account.id === data.destinationAccountId)!;
      if (destination.currency !== data.currency.toUpperCase()) {
        res.status(400).json({ success: false, message: "Both accounts must use the same currency for a transfer." });
        return;
      }

      const transferGroupId = randomUUID();
      const created = await prisma.$transaction([
        prisma.transaction.create({
          data: {
            userId: req.authUserId!, accountId: sourceAccount.id, type: "TRANSFER",
            amount: data.amount, currency: data.currency.toUpperCase(),
            description: data.description.trim() + " (Transfer out)",
            merchant: data.merchant, referenceNumber: data.referenceNumber,
            transactionDate: data.transactionDate, notes: data.notes,
            transferGroupId, fingerprint: null,
          },
        }),
        prisma.transaction.create({
          data: {
            userId: req.authUserId!, accountId: destination.id, type: "TRANSFER",
            amount: data.amount, currency: data.currency.toUpperCase(),
            description: data.description.trim() + " (Transfer in)",
            merchant: data.merchant, referenceNumber: data.referenceNumber,
            transactionDate: data.transactionDate, notes: data.notes,
            transferGroupId, fingerprint: null,
          },
        }),
      ]);
      res.status(201).json({
        success: true,
        message: "Internal transfer recorded. It is linked as one transfer and should not count as income or expense.",
        data: { transferGroupId, transactions: created },
      });
      return;
    }

    const transaction = await prisma.transaction.create({
      data: {
        userId: req.authUserId!, accountId: data.accountId, categoryId: resolvedCategoryId,
        statementId: data.statementId, type: data.type, amount: data.amount,
        currency: data.currency.toUpperCase(), description: data.description,
        merchant: data.merchant, referenceNumber: data.referenceNumber,
        transactionDate: data.transactionDate, notes: data.notes,
      },
    });
    res.status(201).json({ success: true, message: "Transaction created successfully.", data: { transaction } });
  } catch (error) {
    console.error("Creating transaction failed:", error);
    res.status(500).json({ success: false, message: "Unable to create transaction." });
  }
});

const filterQuerySchema = z.object({
  accountId: z.string().uuid().optional(),
  categoryId: z.union([z.string().uuid(), z.literal("UNCATEGORIZED")]).optional(),
  type: z.enum(transactionTypes).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  search: z.string().trim().max(200).optional(),
});

function buildTransactionWhere(userId: string, filters: z.infer<typeof filterQuerySchema>) {
  const term = filters.search?.trim();
  return {
    userId,
    ...(filters.accountId ? { accountId: filters.accountId } : {}),
    ...(filters.categoryId === "UNCATEGORIZED"
      ? { categoryId: null }
      : filters.categoryId
        ? { categoryId: filters.categoryId }
        : {}),
    ...(filters.type ? { type: filters.type } : {}),
    ...(filters.from || filters.to
      ? { transactionDate: { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) } }
      : {}),
    ...(term
      ? {
          OR: [
            { description: { contains: term, mode: "insensitive" as const } },
            { merchant: { contains: term, mode: "insensitive" as const } },
            { account: { name: { contains: term, mode: "insensitive" as const } } },
            { category: { name: { contains: term, mode: "insensitive" as const } } },
          ],
        }
      : {}),
  };
}

transactionsRouter.get("/", async (req, res) => {
  const querySchema = filterQuerySchema.extend({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  });
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Invalid transaction filters.", errors: parsed.error.flatten().fieldErrors });
    return;
  }
  const { from, to, page, limit } = parsed.data;
  if (from && to && from > to) {
    res.status(400).json({ success: false, message: "'from' date must be before 'to' date." });
    return;
  }

  try {
    const where = buildTransactionWhere(req.authUserId!, parsed.data);
    const [transactions, total, transferRows] = await prisma.$transaction([
      prisma.transaction.findMany({
        where, include: { account: { select: { id: true, name: true, accountType: true } }, category: true },
        orderBy: { transactionDate: "desc" }, skip: (page - 1) * limit, take: limit,
      }),
      prisma.transaction.count({ where }),
      prisma.transaction.findMany({
        where: { ...where, type: "TRANSFER" },
        select: { id: true, transferGroupId: true, amount: true, description: true },
      }),
    ]);
    const transferTotal = calculateUniqueTransferTotal(transferRows);
    res.status(200).json({ success: true, data: { transactions, summary: { transferTotal }, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
  } catch (error) {
    console.error("Fetching transactions failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch transactions." });
  }
});

transactionsRouter.get("/export", async (req, res) => {
  const querySchema = filterQuerySchema.extend({
    format: z.enum(["csv", "xlsx"]).default("csv"),
  });
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Invalid export filters." });
    return;
  }
  if (parsed.data.from && parsed.data.to && parsed.data.from > parsed.data.to) {
    res.status(400).json({ success: false, message: "'from' date must be before 'to' date." });
    return;
  }

  try {
    const where = buildTransactionWhere(req.authUserId!, parsed.data);
    const rows = await prisma.transaction.findMany({
      where,
      include: {
        account: { select: { name: true } },
        category: { select: { name: true } },
      },
      orderBy: { transactionDate: "desc" },
      take: 10000,
    });

    const exportRows = rows.map((row) => ({
      Date: row.transactionDate.toISOString().slice(0, 10),
      Type: row.type,
      Description: row.description,
      Merchant: row.merchant ?? "",
      Category: row.category?.name ?? (row.type === "TRANSFER" ? "Internal transfer" : "Uncategorized"),
      Account: row.account.name,
      Amount: Number(row.amount),
      Currency: row.currency,
      Reference: row.referenceNumber ?? "",
      Notes: row.notes ?? "",
    }));

    const worksheet = XLSX.utils.json_to_sheet(exportRows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Transactions");

    if (parsed.data.format === "xlsx") {
      const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
      res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      res.setHeader("Content-Disposition", 'attachment; filename="smartspend-transactions.xlsx"');
      res.status(200).send(buffer);
      return;
    }

    const csv = XLSX.utils.sheet_to_csv(worksheet);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="smartspend-transactions.csv"');
    res.status(200).send(csv);
  } catch (error) {
    console.error("Exporting transactions failed:", error);
    res.status(500).json({ success: false, message: "Unable to export transactions." });
  }
});

transactionsRouter.get("/reconciliations", async (req, res) => {
  const query = z.object({
    status: z.enum(["SUGGESTED", "CONFIRMED", "REJECTED"]).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  }).safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid reconciliation filters." });
    return;
  }
  try {
    const { status, page, limit } = query.data;
    const where = {
      ...(status ? { status } : {}),
      sourceTransaction: { userId: req.authUserId! },
      targetTransaction: { userId: req.authUserId! },
    };
    const [items, total] = await prisma.$transaction([
      prisma.reconciliation.findMany({
        where,
        include: {
          sourceTransaction: { include: { account: { select: { id: true, name: true, accountType: true } } } },
          targetTransaction: { include: { account: { select: { id: true, name: true, accountType: true } } } },
        },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.reconciliation.count({ where }),
    ]);
    res.status(200).json({
      success: true,
      data: { reconciliations: items, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } },
    });
  } catch (error) {
    console.error("Fetching transfer reconciliations failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch transfer reconciliation suggestions." });
  }
});

transactionsRouter.get("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid transaction ID." });
    return;
  }
  try {
    const transaction = await prisma.transaction.findFirst({
      where: { id: id.data, userId: req.authUserId! },
      include: { account: { select: { id: true, name: true, accountType: true } }, category: true },
    });
    if (!transaction) {
      res.status(404).json({ success: false, message: "Transaction not found." });
      return;
    }
    res.status(200).json({ success: true, data: { transaction } });
  } catch (error) {
    console.error("Fetching transaction failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch transaction." });
  }
});

transactionsRouter.patch("/bulk-category", async (req, res) => {
  const bulkSchema = z.object({
    transactionIds: z.array(z.string().uuid()).min(1).max(200),
    categoryId: z.string().uuid().nullable(),
  });
  const parsed = bulkSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Select at least one transaction and a valid category." });
    return;
  }

  try {
    if (parsed.data.categoryId) {
      const category = await prisma.category.findFirst({
        where: { id: parsed.data.categoryId, OR: [{ userId: req.authUserId! }, { userId: null }] },
        select: { id: true },
      });
      if (!category) {
        res.status(400).json({ success: false, message: "Category not found or not accessible." });
        return;
      }
    }

    const updated = await prisma.transaction.updateMany({
      where: {
        id: { in: parsed.data.transactionIds },
        userId: req.authUserId!,
        type: { not: "TRANSFER" },
      },
      data: { categoryId: parsed.data.categoryId },
    });

    res.status(200).json({
      success: true,
      message: `Updated category for ${updated.count} transaction(s).`,
      data: { updatedCount: updated.count },
    });
  } catch (error) {
    console.error("Bulk recategorize failed:", error);
    res.status(500).json({ success: false, message: "Unable to update categories in bulk." });
  }
});

transactionsRouter.patch("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = updateSchema.safeParse(req.body);
  if (!id.success || !parsed.success || Object.keys(parsed.success ? parsed.data : {}).length === 0) {
    res.status(400).json({ success: false, message: "Provide a valid transaction ID and at least one valid field.", errors: parsed.success ? undefined : parsed.error.flatten().fieldErrors });
    return;
  }
  try {
    const existing = await prisma.transaction.findFirst({ where: { id: id.data, userId: req.authUserId! } });
    if (!existing) {
      res.status(404).json({ success: false, message: "Transaction not found." });
      return;
    }
    if (existing.type === "TRANSFER") {
      res.status(400).json({ success: false, message: "Transfer entries cannot be edited individually. Update the transfer workflow together to preserve matching." });
      return;
    }
    if (parsed.data.categoryId) {
      const category = await prisma.category.findFirst({
        where: { id: parsed.data.categoryId, OR: [{ userId: req.authUserId }, { userId: null }] },
      });
      if (!category) {
        res.status(400).json({ success: false, message: "Category not found or not accessible." });
        return;
      }
    }
    const transaction = await prisma.transaction.update({ where: { id: id.data }, data: parsed.data });
    res.status(200).json({ success: true, message: "Transaction updated successfully.", data: { transaction } });
  } catch (error) {
    console.error("Updating transaction failed:", error);
    res.status(500).json({ success: false, message: "Unable to update transaction." });
  }
});

transactionsRouter.patch("/reconciliations/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const body = z.object({ status: z.enum(["CONFIRMED", "REJECTED"]) }).safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ success: false, message: "A valid reconciliation ID and CONFIRMED or REJECTED status are required." });
    return;
  }
  try {
    const reconciliation = await prisma.reconciliation.findFirst({
      where: {
        id: id.data,
        sourceTransaction: { userId: req.authUserId! },
        targetTransaction: { userId: req.authUserId! },
      },
      include: { sourceTransaction: true, targetTransaction: true },
    });
    if (!reconciliation) {
      res.status(404).json({ success: false, message: "Transfer reconciliation suggestion not found." });
      return;
    }
    if (reconciliation.status !== "SUGGESTED") {
      res.status(409).json({ success: false, message: "This reconciliation has already been reviewed." });
      return;
    }

    if (body.data.status === "CONFIRMED") {
      const source = reconciliation.sourceTransaction;
      const target = reconciliation.targetTransaction;
      if (
        source.type !== "TRANSFER" || target.type !== "TRANSFER" ||
        source.accountId === target.accountId ||
        source.currency !== target.currency ||
        source.amount.toString() !== target.amount.toString()
      ) {
        res.status(409).json({ success: false, message: "These transactions no longer satisfy the transfer matching rules." });
        return;
      }
      if (source.transferGroupId || target.transferGroupId) {
        res.status(409).json({ success: false, message: "One of these transactions is already linked to another transfer." });
        return;
      }

      const transferGroupId = randomUUID();
      await prisma.$transaction(async (tx) => {
        const linked = await tx.transaction.updateMany({
          where: { id: { in: [source.id, target.id] }, userId: req.authUserId!, transferGroupId: null },
          data: { transferGroupId },
        });
        if (linked.count !== 2) {
          throw new Error("One of these transactions was linked by another request. Refresh the suggestions and try again.");
        }
        await tx.reconciliation.update({
          where: { id: reconciliation.id, status: "SUGGESTED" },
          data: { status: "CONFIRMED", reason: "User confirmed that these are the two sides of the same transfer." },
        });
        await tx.reconciliation.updateMany({
          where: {
            id: { not: reconciliation.id },
            status: "SUGGESTED",
            OR: [
              { sourceTransactionId: { in: [source.id, target.id] } },
              { targetTransactionId: { in: [source.id, target.id] } },
            ],
          },
          data: { status: "REJECTED", reason: "A transaction in this suggestion was already linked to another confirmed transfer." },
        });
      });
    } else {
      await prisma.reconciliation.update({
        where: { id: reconciliation.id },
        data: { status: "REJECTED", reason: "User rejected this suggested transfer match." },
      });
    }

    res.status(200).json({ success: true, message: body.data.status === "CONFIRMED" ? "Transfer pair confirmed and linked." : "Transfer suggestion rejected." });
  } catch (error) {
    if (error instanceof Error && error.message.includes("linked by another request")) {
      res.status(409).json({ success: false, message: error.message });
      return;
    }
    console.error("Updating transfer reconciliation failed:", error);
    res.status(500).json({ success: false, message: "Unable to update transfer reconciliation." });
  }
});

transactionsRouter.delete("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid transaction ID." });
    return;
  }
  try {
    const existing = await prisma.transaction.findFirst({ where: { id: id.data, userId: req.authUserId! } });
    if (!existing) {
      res.status(404).json({ success: false, message: "Transaction not found." });
      return;
    }
    if (existing.type === "TRANSFER" && existing.transferGroupId) {
      await prisma.transaction.deleteMany({
        where: { userId: req.authUserId!, transferGroupId: existing.transferGroupId },
      });
    } else {
      await prisma.transaction.delete({ where: { id: id.data } });
    }
    res.status(200).json({ success: true, message: "Transaction deleted successfully." });
  } catch (error) {
    console.error("Deleting transaction failed:", error);
    res.status(500).json({ success: false, message: "Unable to delete transaction." });
  }
});

export default transactionsRouter;
