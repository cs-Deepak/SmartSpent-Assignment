import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/database.js";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { calculateUniqueTransferTotal } from "./transfer-total.js";

const analyticsRouter = Router();
analyticsRouter.use(requireAuth);

const money = (value: { toString(): string } | number) => Number(value.toString());

analyticsRouter.get("/dashboard", async (req, res) => {
  const query = z.object({
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  }).safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid dashboard date range." });
    return;
  }

  const now = new Date();
  const from = query.data.from ?? new Date(now.getFullYear(), now.getMonth(), 1);
  const to = query.data.to ?? new Date(now.getFullYear(), now.getMonth() + 1, 1);
  if (from >= to) {
    res.status(400).json({ success: false, message: "Dashboard start date must be before end date." });
    return;
  }

  try {
    const userId = req.authUserId!;
    const [accounts, periodTransactions, recentTransactions, allTransactions] = await Promise.all([
      prisma.account.findMany({
        where: { userId, isActive: true },
        select: { id: true, name: true, accountType: true, currency: true, openingBalance: true },
        orderBy: { createdAt: "asc" },
      }),
      prisma.transaction.findMany({
        where: { userId, transactionDate: { gte: from, lt: to } },
        include: { category: { select: { id: true, name: true, type: true } } },
        orderBy: { transactionDate: "asc" },
      }),
      prisma.transaction.findMany({
        where: { userId },
        include: {
          account: { select: { id: true, name: true, accountType: true } },
          category: { select: { id: true, name: true, type: true } },
        },
        orderBy: { transactionDate: "desc" },
        take: 6,
      }),
      prisma.transaction.findMany({
        where: { userId },
        select: { accountId: true, type: true, amount: true, description: true, id: true, transferGroupId: true },
      }),
    ]);

    const totals = periodTransactions.reduce((acc, item) => {
      const amount = money(item.amount);
      if (item.type === "INCOME") acc.income += amount;
      if (item.type === "EXPENSE") acc.expense += amount;
      if (item.type === "REFUND" || item.type === "REVERSAL") acc.refunds += amount;
      return acc;
    }, { income: 0, expense: 0, refunds: 0 });

    const accountBalances = new Map(accounts.map((account) => [account.id, money(account.openingBalance)]));
    for (const item of allTransactions) {
      const amount = money(item.amount);
      const current = accountBalances.get(item.accountId) ?? 0;
      if (item.type === "INCOME" || item.type === "REFUND" || item.type === "REVERSAL") accountBalances.set(item.accountId, current + amount);
      if (item.type === "EXPENSE") accountBalances.set(item.accountId, current - amount);
      if (item.type === "TRANSFER") {
        if (item.description.endsWith("(Transfer out)")) accountBalances.set(item.accountId, current - amount);
        if (item.description.endsWith("(Transfer in)")) accountBalances.set(item.accountId, current + amount);
      }
    }
    const accountsWithBalance = accounts.map((account) => ({
      ...account,
      trackedBalance: accountBalances.get(account.id) ?? money(account.openingBalance),
    }));
    const balance = accountsWithBalance.reduce((sum, account) => sum + account.trackedBalance, 0);

    const categoryMap = new Map<string, { categoryId: string | null; name: string; amount: number }>();
    for (const item of periodTransactions) {
      if (!["EXPENSE", "REFUND", "REVERSAL"].includes(item.type)) continue;
      const key = item.category?.id ?? "uncategorized";
      const current = categoryMap.get(key) ?? {
        categoryId: item.category?.id ?? null,
        name: item.category?.name ?? "Uncategorized",
        amount: 0,
      };
      current.amount += item.type === "EXPENSE" ? money(item.amount) : -money(item.amount);
      categoryMap.set(key, current);
    }
    const spendingByCategory = [...categoryMap.values()].sort((a, b) => b.amount - a.amount).slice(0, 6);

    const trend = Array.from({ length: 6 }, (_, index) => {
      const monthStart = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1);
      return { month: monthStart.toLocaleString("en-IN", { month: "short" }), income: 0, expense: 0, _start: monthStart };
    });
    const trendTransactions = await prisma.transaction.findMany({
      where: { userId, transactionDate: { gte: trend[0]._start, lt: new Date(now.getFullYear(), now.getMonth() + 1, 1) }, type: { in: ["INCOME", "EXPENSE", "REFUND", "REVERSAL"] } },
      select: { type: true, amount: true, transactionDate: true },
    });
    for (const item of trendTransactions) {
      const monthIndex = (item.transactionDate.getFullYear() - trend[0]._start.getFullYear()) * 12
        + item.transactionDate.getMonth() - trend[0]._start.getMonth();
      if (monthIndex >= 0 && monthIndex < trend.length) {
        if (item.type === "INCOME") trend[monthIndex].income += money(item.amount);
        if (item.type === "EXPENSE") trend[monthIndex].expense += money(item.amount);
        if (item.type === "REFUND" || item.type === "REVERSAL") trend[monthIndex].expense -= money(item.amount);
      }
    }

    res.status(200).json({
      success: true,
      data: {
        period: { from, to },
        summary: {
          totalBalance: balance,
          monthlyIncome: totals.income,
          monthlyExpense: totals.expense - totals.refunds,
          grossMonthlyExpense: totals.expense,
          netSavings: totals.income - totals.expense + totals.refunds,
          refundAndReversalTotal: totals.refunds,
          transfers: calculateUniqueTransferTotal(periodTransactions.filter((item) => item.type === "TRANSFER")),
          accountCount: accounts.length,
          transactionCount: periodTransactions.length,
        },
        accounts: accountsWithBalance,
        spendingByCategory,
        monthlyTrend: trend.map(({ month, income, expense }) => ({ month, income, expense })),
        recentTransactions,
      },
    });
  } catch (error) {
    console.error("Fetching dashboard analytics failed:", error);
    res.status(500).json({ success: false, message: "Unable to load dashboard analytics." });
  }
});


analyticsRouter.get("/reports", async (req, res) => {
  const parsed = z.object({
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  }).safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Invalid report date range." });
    return;
  }
  const now = new Date();
  const from = parsed.data.from ?? new Date(now.getFullYear(), now.getMonth() - 11, 1);
  const to = parsed.data.to ?? new Date(now.getFullYear(), now.getMonth() + 1, 1);
  if (from >= to) {
    res.status(400).json({ success: false, message: "Report start date must be before end date." });
    return;
  }
  try {
    const userId = req.authUserId!;
    const transactions = await prisma.transaction.findMany({
      where: { userId, transactionDate: { gte: from, lt: to } },
      include: {
        category: { select: { id: true, name: true, type: true } },
        account: { select: { id: true, name: true, accountType: true } },
      },
      orderBy: { transactionDate: "asc" },
    });
    const totals = transactions.reduce((acc, item) => {
      const amount = money(item.amount);
      if (item.type === "INCOME") acc.income += amount;
      if (item.type === "EXPENSE") acc.expense += amount;
      if (item.type === "REFUND" || item.type === "REVERSAL") acc.refunds += amount;
      return acc;
    }, { income: 0, expense: 0, refunds: 0 });

    const monthMap = new Map<string, { month: string; income: number; expense: number; refunds: number }>();
    const cursor = new Date(from.getFullYear(), from.getMonth(), 1);
    const last = new Date(to.getFullYear(), to.getMonth(), 1);
    while (cursor <= last && monthMap.size < 24) {
      const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}`;
      monthMap.set(key, { month: cursor.toLocaleString("en-IN", { month: "short", year: "2-digit" }), income: 0, expense: 0, refunds: 0 });
      cursor.setMonth(cursor.getMonth() + 1);
    }
    const categoryMap = new Map<string, { categoryId: string | null; name: string; amount: number }>();
    const accountMap = new Map<string, { accountId: string; name: string; income: number; expense: number }>();
    for (const item of transactions) {
      const amount = money(item.amount);
      const key = `${item.transactionDate.getFullYear()}-${String(item.transactionDate.getMonth() + 1).padStart(2, "0")}`;
      const month = monthMap.get(key);
      if (month) {
        if (item.type === "INCOME") month.income += amount;
        if (item.type === "EXPENSE") month.expense += amount;
        if (item.type === "REFUND" || item.type === "REVERSAL") { month.refunds += amount; month.expense -= amount; }
      }
      if (item.type === "EXPENSE" || item.type === "REFUND" || item.type === "REVERSAL") {
        const categoryKey = item.category?.id ?? "uncategorized";
        const current = categoryMap.get(categoryKey) ?? { categoryId: item.category?.id ?? null, name: item.category?.name ?? "Uncategorized", amount: 0 };
        current.amount += item.type === "EXPENSE" ? amount : -amount;
        categoryMap.set(categoryKey, current);
      }
      const account = accountMap.get(item.accountId) ?? { accountId: item.accountId, name: item.account.name, income: 0, expense: 0 };
      if (item.type === "INCOME") account.income += amount;
      if (item.type === "EXPENSE") account.expense += amount;
      if (item.type === "REFUND" || item.type === "REVERSAL") account.expense -= amount;
      accountMap.set(item.accountId, account);
    }
    res.status(200).json({
      success: true,
      data: {
        period: { from, to },
        summary: {
          income: totals.income,
          expenses: totals.expense - totals.refunds,
          grossExpenses: totals.expense,
          refunds: totals.refunds,
          netSavings: totals.income - totals.expense + totals.refunds,
          transfers: calculateUniqueTransferTotal(transactions.filter((item) => item.type === "TRANSFER")),
          transactionCount: transactions.length,
        },
        monthlyTrend: [...monthMap.values()],
        spendingByCategory: [...categoryMap.values()].sort((a, b) => b.amount - a.amount),
        accountBreakdown: [...accountMap.values()].sort((a, b) => (b.income + b.expense) - (a.income + a.expense)),
      },
    });
  } catch (error) {
    console.error("Fetching financial reports failed:", error);
    res.status(500).json({ success: false, message: "Unable to load financial reports." });
  }
});

export default analyticsRouter;
