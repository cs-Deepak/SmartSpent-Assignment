import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { prisma } from "../../config/database.js";
import { requireAuth } from "../../middleware/auth.middleware.js";

const authRouter = Router();

const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(255),
  password: z.string().min(8).max(72),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255),
  password: z.string().min(1).max(72),
});

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters.");
  }
  return secret;
}

function createToken(userId: string): string {
  return jwt.sign({ userId }, getJwtSecret(), { expiresIn: "7d" });
}

authRouter.post("/register", async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      message: "Please provide a valid name, email, and password (minimum 8 characters).",
      errors: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const name = parsed.data.name;
  const email = parsed.data.email.toLowerCase();

  try {
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      res.status(409).json({ success: false, message: "An account with this email already exists." });
      return;
    }

    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const user = await prisma.user.create({
      data: { name, email, passwordHash },
      select: { id: true, name: true, email: true, createdAt: true },
    });

    const token = createToken(user.id);
    res.status(201).json({
      success: true,
      message: "Account created successfully.",
      data: { user, token },
    });
  } catch (error) {
    console.error("Registration failed:", error);
    res.status(500).json({ success: false, message: "Unable to create account right now." });
  }
});

authRouter.post("/login", async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      message: "Please provide a valid email and password.",
      errors: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const user = await prisma.user.findUnique({
      where: { email: parsed.data.email.toLowerCase() },
    });

    if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) {
      res.status(401).json({ success: false, message: "Invalid email or password." });
      return;
    }

    const token = createToken(user.id);
    res.status(200).json({
      success: true,
      message: "Login successful.",
      data: {
        user: { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt },
        token,
      },
    });
  } catch (error) {
    console.error("Login failed:", error);
    res.status(500).json({ success: false, message: "Unable to log in right now." });
  }
});

authRouter.get("/me", requireAuth, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.authUserId },
      select: { id: true, name: true, email: true, createdAt: true },
    });

    if (!user) {
      res.status(404).json({ success: false, message: "User account not found." });
      return;
    }

    res.status(200).json({ success: true, data: { user } });
  } catch (error) {
    console.error("Fetching current user failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch account details." });
  }
});


const profileSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(255),
});
const passwordSchema = z.object({
  currentPassword: z.string().min(1).max(72),
  newPassword: z.string().min(8).max(72),
});

authRouter.patch("/me", requireAuth, async (req, res) => {
  const parsed = profileSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ success: false, message: "Enter a valid name and email." }); return; }
  try {
    const email = parsed.data.email.toLowerCase();
    const duplicate = await prisma.user.findFirst({ where: { email, NOT: { id: req.authUserId! } }, select: { id: true } });
    if (duplicate) { res.status(409).json({ success: false, message: "This email is already used by another account." }); return; }
    const user = await prisma.user.update({ where: { id: req.authUserId! }, data: { name: parsed.data.name, email }, select: { id: true, name: true, email: true, createdAt: true } });
    res.status(200).json({ success: true, message: "Profile updated.", data: { user } });
  } catch (error) {
    console.error("Updating profile failed:", error);
    res.status(500).json({ success: false, message: "Unable to update profile." });
  }
});

authRouter.patch("/password", requireAuth, async (req, res) => {
  const parsed = passwordSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ success: false, message: "New password must contain at least 8 characters." }); return; }
  if (parsed.data.currentPassword === parsed.data.newPassword) { res.status(400).json({ success: false, message: "Choose a different new password." }); return; }
  try {
    const user = await prisma.user.findUnique({ where: { id: req.authUserId! } });
    if (!user || !(await bcrypt.compare(parsed.data.currentPassword, user.passwordHash))) {
      res.status(400).json({ success: false, message: "Current password is incorrect." }); return;
    }
    const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
    res.status(200).json({ success: true, message: "Password changed successfully." });
  } catch (error) {
    console.error("Changing password failed:", error);
    res.status(500).json({ success: false, message: "Unable to change password." });
  }
});

export default authRouter;
