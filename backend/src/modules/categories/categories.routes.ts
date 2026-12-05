import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/database.js";
import { requireAuth } from "../../middleware/auth.middleware.js";

const categoriesRouter = Router();
categoriesRouter.use(requireAuth);
const categorySchema = z.object({
  name: z.string().trim().min(2).max(40),
  type: z.enum(["INCOME", "EXPENSE"]),
});

categoriesRouter.get("/", async (req, res) => {
  const parsed = z.object({ type: z.enum(["INCOME", "EXPENSE"]).optional() }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ success: false, message: "Invalid category filter." }); return; }
  try {
    const categories = await prisma.category.findMany({
      where: { OR: [{ userId: null }, { userId: req.authUserId! }], ...(parsed.data.type ? { type: parsed.data.type } : {}) },
      orderBy: [{ isDefault: "desc" }, { name: "asc" }],
      include: { _count: { select: { transactions: true } } },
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

export default categoriesRouter;
