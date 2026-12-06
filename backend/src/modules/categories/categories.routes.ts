import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/database.js";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { createTransactionFingerprint } from "../documents/statement-normalizer.js";
import { normalizeMerchantDescription, suggestMerchantCategory, type MerchantCategoryRule } from "./merchant-categorization.js";

const categoriesRouter = Router();
categoriesRouter.use(requireAuth);
const categorySchema = z.object({
  name: z.string().trim().min(2).max(40),
  type: z.enum(["INCOME", "EXPENSE"]),
});
const ruleSchema = z.object({
  categoryId: z.string().uuid(),
  keyword: z.string().trim().min(2).max(60),
});

async function loadUserCustomRules(
  db: Pick<typeof prisma, "categoryRule">,
  userId: string
): Promise<MerchantCategoryRule[]> {
  const rules = await db.categoryRule.findMany({
    where: { userId },
    include: { category: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });
  return rules.map((rule) => ({
    categoryName: rule.category.name,
    aliases: [rule.keyword],
  }));
}

categoriesRouter.post("/auto-categorize/preview", async (req, res) => {
  try {
    const userId = req.authUserId!;
    const [transactions, categories, customRules] = await Promise.all([
      prisma.transaction.findMany({
        where: { userId, type: "EXPENSE", categoryId: null },
        select: { id: true, description: true },
        take: 10000,
      }),
      prisma.category.findMany({
        where: { type: "EXPENSE", OR: [{ userId: null }, { userId }] },
        orderBy: { isDefault: "asc" },
        select: { id: true, name: true },
      }),
      loadUserCustomRules(prisma, userId),
    ]);
    const categoryIdsByName = new Map<string, { id: string; name: string }>();
    for (const category of categories) {
      const key = category.name.trim().toLocaleLowerCase("en-IN");
      if (!categoryIdsByName.has(key)) categoryIdsByName.set(key, category);
    }

    const counts = new Map<string, { categoryId: string; categoryName: string; count: number }>();
    let unmatchedCount = 0;
    for (const transaction of transactions) {
      const suggestedName = suggestMerchantCategory(transaction.description, customRules);
      const category = suggestedName ? categoryIdsByName.get(suggestedName.toLocaleLowerCase("en-IN")) : undefined;
      if (!category) { unmatchedCount += 1; continue; }
      const current = counts.get(category.id) ?? { categoryId: category.id, categoryName: category.name, count: 0 };
      current.count += 1;
      counts.set(category.id, current);
    }

    res.status(200).json({
      success: true,
      data: {
        scannedCount: transactions.length,
        eligibleCount: [...counts.values()].reduce((sum, item) => sum + item.count, 0),
        unmatchedCount,
        limitReached: transactions.length === 10000,
        byCategory: [...counts.values()].sort((a, b) => b.count - a.count),
      },
    });
  } catch (error) {
    console.error("Previewing automatic categorization failed:", error);
    res.status(500).json({ success: false, message: "Unable to preview automatic categorization." });
  }
});

categoriesRouter.post("/auto-categorize/apply", async (req, res) => {
  const parsed = z.object({ confirm: z.literal(true) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Explicit confirmation is required before applying categories." });
    return;
  }

  try {
    const userId = req.authUserId!;
    const result = await prisma.$transaction(async (tx) => {
      const [transactions, categories, customRules] = await Promise.all([
        tx.transaction.findMany({
          where: { userId, type: "EXPENSE", categoryId: null },
          select: { id: true, description: true },
          take: 10000,
        }),
        tx.category.findMany({
          where: { type: "EXPENSE", OR: [{ userId: null }, { userId }] },
          orderBy: { isDefault: "asc" },
          select: { id: true, name: true },
        }),
        loadUserCustomRules(tx, userId),
      ]);
      const categoryIdsByName = new Map<string, string>();
      for (const category of categories) {
        const key = category.name.trim().toLocaleLowerCase("en-IN");
        if (!categoryIdsByName.has(key)) categoryIdsByName.set(key, category.id);
      }

      const idsByCategory = new Map<string, string[]>();
      let unmatchedCount = 0;
      for (const transaction of transactions) {
        const suggestedName = suggestMerchantCategory(transaction.description, customRules);
        const categoryId = suggestedName ? categoryIdsByName.get(suggestedName.toLocaleLowerCase("en-IN")) : undefined;
        if (!categoryId) { unmatchedCount += 1; continue; }
        const ids = idsByCategory.get(categoryId) ?? [];
        ids.push(transaction.id);
        idsByCategory.set(categoryId, ids);
      }

      let updatedCount = 0;
      for (const [categoryId, ids] of idsByCategory) {
        const updated = await tx.transaction.updateMany({
          where: { id: { in: ids }, userId, type: "EXPENSE", categoryId: null },
          data: { categoryId },
        });
        updatedCount += updated.count;
      }
      return { updatedCount, unmatchedCount, limitReached: transactions.length === 10000 };
    });

    res.status(200).json({
      success: true,
      message: "Recognized uncategorized expenses have been assigned categories. Unmatched transactions were left unchanged.",
      data: result,
    });
  } catch (error) {
    console.error("Applying automatic categorization failed:", error);
    res.status(500).json({ success: false, message: "Unable to apply automatic categorization." });
  }
});

categoriesRouter.get("/", async (req, res) => {
  const parsed = z.object({ type: z.enum(["INCOME", "EXPENSE"]).optional() }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ success: false, message: "Invalid category filter." }); return; }
  try {
    const categories = await prisma.category.findMany({
      where: { OR: [{ userId: null }, { userId: req.authUserId! }], ...(parsed.data.type ? { type: parsed.data.type } : {}) },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }],
      include: {
        _count: {
          select: {
            transactions: {
              where: { userId: req.authUserId! },
            },
          },
        },
      },
    });
    res.status(200).json({ success: true, data: { categories } });
  } catch (error) {
    console.error("Fetching categories failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch categories." });
  }
});

categoriesRouter.post("/", async (req, res) => {
  const parsed = categorySchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ success: false, message: "Enter a category name (2–40 characters) and valid type." }); return; }
  try {
    const category = await prisma.category.create({ data: { ...parsed.data, userId: req.authUserId!, isDefault: false } });
    res.status(201).json({ success: true, message: "Category created.", data: { category } });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      res.status(409).json({ success: false, message: "A category with this name and type already exists." }); return;
    }
    console.error("Creating category failed:", error);
    res.status(500).json({ success: false, message: "Unable to create category." });
  }
});

categoriesRouter.patch("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = categorySchema.safeParse(req.body);
  if (!id.success || !parsed.success) { res.status(400).json({ success: false, message: "Invalid category details." }); return; }
  try {
    const existing = await prisma.category.findFirst({ where: { id: id.data, userId: req.authUserId!, isDefault: false } });
    if (!existing) { res.status(404).json({ success: false, message: "Custom category not found." }); return; }
    const category = await prisma.category.update({ where: { id: existing.id }, data: parsed.data });
    res.status(200).json({ success: true, message: "Category updated.", data: { category } });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      res.status(409).json({ success: false, message: "A category with this name and type already exists." }); return;
    }
    console.error("Updating category failed:", error);
    res.status(500).json({ success: false, message: "Unable to update category." });
  }
});

categoriesRouter.delete("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ success: false, message: "Invalid category ID." }); return; }
  try {
    const category = await prisma.category.findFirst({ where: { id: id.data, userId: req.authUserId!, isDefault: false } });
    if (!category) { res.status(404).json({ success: false, message: "Custom category not found." }); return; }
    const used = await prisma.transaction.count({ where: { categoryId: category.id, userId: req.authUserId! } });
    if (used > 0) { res.status(409).json({ success: false, message: "This category is used by transactions. It cannot be deleted; rename it instead." }); return; }
    await prisma.category.delete({ where: { id: category.id } });
    res.status(200).json({ success: true, message: "Category deleted." });
  } catch (error) {
    console.error("Deleting category failed:", error);
    res.status(500).json({ success: false, message: "Unable to delete category." });
  }
});

categoriesRouter.get("/rules", async (req, res) => {
  try {
    const rules = await prisma.categoryRule.findMany({
      where: { userId: req.authUserId! },
      include: { category: { select: { id: true, name: true, type: true } } },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, data: { rules } });
  } catch (error) {
    console.error("Fetching category rules failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch category rules." });
  }
});

categoriesRouter.post("/rules", async (req, res) => {
  const parsed = ruleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Select a category and enter a keyword (2–60 characters)." });
    return;
  }
  const normalizedKeyword = normalizeMerchantDescription(parsed.data.keyword);
  if (normalizedKeyword.length < 2) {
    res.status(400).json({ success: false, message: "Keyword must contain at least 2 alphanumeric characters." });
    return;
  }
  try {
    const category = await prisma.category.findFirst({
      where: { id: parsed.data.categoryId, OR: [{ userId: null }, { userId: req.authUserId! }] },
      select: { id: true, name: true, type: true },
    });
    if (!category) {
      res.status(404).json({ success: false, message: "Selected category was not found." });
      return;
    }
    if (category.type !== "EXPENSE") {
      res.status(400).json({ success: false, message: "Merchant categorization rules must target an expense category." });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const rule = await tx.categoryRule.create({
        data: { userId: req.authUserId!, categoryId: category.id, keyword: normalizedKeyword },
        include: { category: { select: { id: true, name: true, type: true } } },
      });
      const pendingRows = await tx.statementImportRow.findMany({
        where: {
          status: "PENDING",
          errorCode: "CATEGORY_REVIEW_REQUIRED",
          statement: { userId: req.authUserId!, status: "REVIEW_REQUIRED" },
        },
        include: { statement: { select: { id: true, accountId: true } } },
      });
      let reviewedRowsCount = 0;
      let duplicateRowsCount = 0;
      const affectedStatementIds = new Set<string>();

      for (const row of pendingRows) {
        if (
          !row.statement.accountId || !row.normalizedDate || !row.amount ||
          !row.transactionType || !row.description ||
          suggestMerchantCategory(row.description, [{ categoryName: category.name, aliases: [normalizedKeyword] }]) !== category.name
        ) continue;

        const fingerprint = createTransactionFingerprint({
          userId: req.authUserId!,
          accountId: row.statement.accountId,
          date: row.normalizedDate,
          amount: row.amount.toString(),
          type: row.transactionType,
          description: row.description,
        });
        const [existingTransaction, existingStagedRow] = await Promise.all([
          tx.transaction.findFirst({ where: { userId: req.authUserId!, fingerprint }, select: { id: true } }),
          tx.statementImportRow.findFirst({
            where: { statementId: row.statementId, id: { not: row.id }, fingerprint, status: { in: ["ACCEPTED", "IMPORTED"] } },
            select: { id: true },
          }),
        ]);
        const duplicate = Boolean(existingTransaction || existingStagedRow);
        await tx.statementImportRow.update({
          where: { id: row.id },
          data: duplicate
            ? { status: "DUPLICATE", fingerprint: null, errorCode: "DUPLICATE_TRANSACTION", errorMessage: "Transaction already exists in imported history." }
            : { status: "ACCEPTED", fingerprint, errorCode: null, errorMessage: null },
        });
        if (duplicate) duplicateRowsCount += 1;
        else reviewedRowsCount += 1;
        affectedStatementIds.add(row.statementId);
      }

      for (const statementId of affectedStatementIds) {
        const [acceptedRows, rejectedRows, duplicateRows] = await Promise.all([
          tx.statementImportRow.count({ where: { statementId, status: "ACCEPTED" } }),
          tx.statementImportRow.count({ where: { statementId, status: "REJECTED" } }),
          tx.statementImportRow.count({ where: { statementId, status: "DUPLICATE" } }),
        ]);
        await tx.statement.update({ where: { id: statementId }, data: { acceptedRows, rejectedRows, duplicateRows } });
      }
      return { rule, reviewedRowsCount, duplicateRowsCount };
    });
    res.status(201).json({
      success: true,
      message: result.reviewedRowsCount
        ? "Categorization rule created and matching pending statement rows approved."
        : "Categorization rule created.",
      data: result,
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      res.status(409).json({ success: false, message: "A rule for this keyword already exists." });
      return;
    }
    console.error("Creating category rule failed:", error);
    res.status(500).json({ success: false, message: "Unable to create category rule." });
  }
});

categoriesRouter.delete("/rules/:ruleId", async (req, res) => {
  const ruleId = z.string().uuid().safeParse(req.params.ruleId);
  if (!ruleId.success) {
    res.status(400).json({ success: false, message: "Invalid rule ID." });
    return;
  }
  try {
    const existing = await prisma.categoryRule.findFirst({
      where: { id: ruleId.data, userId: req.authUserId! },
      select: { id: true },
    });
    if (!existing) {
      res.status(404).json({ success: false, message: "Categorization rule not found." });
      return;
    }
    await prisma.categoryRule.delete({ where: { id: existing.id } });
    res.status(200).json({ success: true, message: "Categorization rule deleted." });
  } catch (error) {
    console.error("Deleting category rule failed:", error);
    res.status(500).json({ success: false, message: "Unable to delete category rule." });
  }
});

export default categoriesRouter;
