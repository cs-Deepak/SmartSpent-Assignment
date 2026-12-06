import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/database.js";
import { requireAuth } from "../../middleware/auth.middleware.js";

const accountsRouter = Router();

const accountTypes = ["BANK", "CREDIT_CARD", "CASH", "WALLET", "OTHER"] as const;

const createAccountSchema = z.object({
  name: z.string().trim().min(2).max(80),
  institutionName: z.string().trim().max(100).optional(),
  accountType: z.enum(accountTypes),
  accountNumberLast4: z.string().regex(/^\d{4}$/).optional(),
  currency: z.string().trim().length(3).default("INR"),
  openingBalance: z.coerce.number().finite().min(-999999999999).max(999999999999).default(0),
});

const updateAccountSchema = createAccountSchema.partial();

accountsRouter.use(requireAuth);

accountsRouter.post("/", async (req, res) => {
  const parsed = createAccountSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Invalid account details.", errors: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    const account = await prisma.account.create({
      data: {
        ...parsed.data,
        userId: req.authUserId!,
      },
    });
    res.status(201).json({ success: true, message: "Account created successfully.", data: { account } });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      res.status(409).json({ success: false, message: "An account with this name already exists." });
      return;
    }
    console.error("Creating account failed:", error);
    res.status(500).json({ success: false, message: "Unable to create account right now." });
  }
});

accountsRouter.get("/", async (req, res) => {
  try {
    const activeOnly = req.query.activeOnly !== "false";
    const accounts = await prisma.account.findMany({
      where: { userId: req.authUserId!, ...(activeOnly ? { isActive: true } : {}) },
      orderBy: { createdAt: "desc" },
    });
    const transactions = accounts.length ? await prisma.transaction.findMany({
      where: { userId: req.authUserId!, accountId: { in: accounts.map((account) => account.id) } },
      select: { accountId: true, type: true, amount: true, description: true },
    }) : [];
    const balances = new Map(accounts.map((account) => [account.id, Number(account.openingBalance.toString())]));
    for (const transaction of transactions) {
      const amount = Number(transaction.amount.toString());
      const current = balances.get(transaction.accountId) ?? 0;
      if (transaction.type === "INCOME" || transaction.type === "REFUND" || transaction.type === "REVERSAL") balances.set(transaction.accountId, current + amount);
      if (transaction.type === "EXPENSE") balances.set(transaction.accountId, current - amount);
      if (transaction.type === "TRANSFER") {
        if (transaction.description.endsWith("(Transfer out)")) balances.set(transaction.accountId, current - amount);
        if (transaction.description.endsWith("(Transfer in)")) balances.set(transaction.accountId, current + amount);
      }
    }
    const accountsWithBalance = accounts.map((account) => ({
      ...account,
      trackedBalance: balances.get(account.id) ?? Number(account.openingBalance.toString()),
    }));
    res.status(200).json({ success: true, data: { accounts: accountsWithBalance, count: accounts.length } });
  } catch (error) {
    console.error("Fetching accounts failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch accounts." });
  }
});

accountsRouter.get("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid account ID." });
    return;
  }

  try {
    const account = await prisma.account.findFirst({
      where: { id: id.data, userId: req.authUserId! },
    });
    if (!account) {
      res.status(404).json({ success: false, message: "Account not found." });
      return;
    }
    res.status(200).json({ success: true, data: { account } });
  } catch (error) {
    console.error("Fetching account failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch account." });
  }
});

accountsRouter.patch("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = updateAccountSchema.safeParse(req.body);
  if (!id.success || !parsed.success || Object.keys(parsed.success ? parsed.data : {}).length === 0) {
    res.status(400).json({ success: false, message: "Provide a valid account ID and at least one valid field to update.", errors: parsed.success ? undefined : parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    const existing = await prisma.account.findFirst({
      where: { id: id.data, userId: req.authUserId! },
    });
    if (!existing) {
      res.status(404).json({ success: false, message: "Account not found." });
      return;
    }

    const account = await prisma.account.update({
      where: { id: id.data },
      data: parsed.data,
    });
    res.status(200).json({ success: true, message: "Account updated successfully.", data: { account } });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      res.status(409).json({ success: false, message: "An account with this name already exists." });
      return;
    }
    console.error("Updating account failed:", error);
    res.status(500).json({ success: false, message: "Unable to update account." });
  }
});

accountsRouter.post("/:id/activate", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid account ID." });
    return;
  }

  try {
    const existing = await prisma.account.findFirst({
      where: { id: id.data, userId: req.authUserId! },
    });
    if (!existing) {
      res.status(404).json({ success: false, message: "Account not found." });
      return;
    }

    const account = await prisma.account.update({
      where: { id: id.data },
      data: { isActive: true },
    });
    res.status(200).json({ success: true, message: "Account activated successfully.", data: { account } });
  } catch (error) {
    console.error("Activating account failed:", error);
    res.status(500).json({ success: false, message: "Unable to activate account." });
  }
});

accountsRouter.delete("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid account ID." });
    return;
  }

  try {
    const existing = await prisma.account.findFirst({
      where: { id: id.data, userId: req.authUserId! },
    });
    if (!existing) {
      res.status(404).json({ success: false, message: "Account not found." });
      return;
    }

    // Soft delete: keep historical statements and transactions intact.
    await prisma.account.update({
      where: { id: id.data },
      data: { isActive: false },
    });
    res.status(200).json({ success: true, message: "Account deactivated successfully." });
  } catch (error) {
    console.error("Deactivating account failed:", error);
    res.status(500).json({ success: false, message: "Unable to deactivate account." });
  }
});

export default accountsRouter;
