import { Router } from "express";
import { z } from "zod";
import { prisma } from "../../config/database.js";
import { requireAuth } from "../../middleware/auth.middleware.js";

const router = Router();
router.use(requireAuth);

router.get("/", async (req, res) => {
  const query = z.object({
    unreadOnly: z.enum(["true", "false"]).default("false"),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  }).safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ success: false, message: "Invalid notification filters." });
    return;
  }
  try {
    const { unreadOnly, page, limit } = query.data;
    const where = { userId: req.authUserId!, ...(unreadOnly === "true" ? { readAt: null } : {}) };
    const [notifications, total, unreadCount] = await prisma.$transaction([
      prisma.notification.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * limit, take: limit }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId: req.authUserId!, readAt: null } }),
    ]);
    res.json({ success: true, data: { notifications, unreadCount, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } } });
  } catch (error) {
    console.error("Fetch notifications failed:", error);
    res.status(500).json({ success: false, message: "Unable to load notifications." });
  }
});

router.patch("/read-all", async (req, res) => {
  try {
    const result = await prisma.notification.updateMany({ where: { userId: req.authUserId!, readAt: null }, data: { readAt: new Date() } });
    res.json({ success: true, message: "All notifications marked as read.", data: { updatedCount: result.count } });
  } catch (error) {
    console.error("Mark all notifications read failed:", error);
    res.status(500).json({ success: false, message: "Unable to update notifications." });
  }
});

router.patch("/:id/read", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ success: false, message: "Invalid notification ID." }); return; }
  try {
    const result = await prisma.notification.updateMany({ where: { id: id.data, userId: req.authUserId! }, data: { readAt: new Date() } });
    if (!result.count) { res.status(404).json({ success: false, message: "Notification not found." }); return; }
    res.json({ success: true, message: "Notification marked as read." });
  } catch (error) {
    console.error("Mark notification read failed:", error);
    res.status(500).json({ success: false, message: "Unable to update notification." });
  }
});

router.delete("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ success: false, message: "Invalid notification ID." }); return; }
  try {
    const result = await prisma.notification.deleteMany({ where: { id: id.data, userId: req.authUserId! } });
    if (!result.count) { res.status(404).json({ success: false, message: "Notification not found." }); return; }
    res.json({ success: true, message: "Notification deleted." });
  } catch (error) {
    console.error("Delete notification failed:", error);
    res.status(500).json({ success: false, message: "Unable to delete notification." });
  }
});

export default router;
