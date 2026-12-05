import express from "express";
import authRouter from "./modules/auth/auth.routes.js";
import accountsRouter from "./modules/accounts/accounts.routes.js";
import transactionsRouter from "./modules/transactions/transactions.routes.js";
import documentsRouter from "./modules/documents/documents.routes.js";
import analyticsRouter from "./modules/analytics/analytics.routes.js";
import categoriesRouter from "./modules/categories/categories.routes.js";
import notificationsRouter from "./modules/notifications/notifications.routes.js";

const app = express();

const allowedOrigins = (process.env.FRONTEND_URL ?? "")
  .split(",")
  .map((origin) => origin.trim().replace(/\/$/, ""))
  .filter(Boolean);

app.use((req, res, next) => {
  const requestOrigin = req.headers.origin?.replace(/\/$/, "");
  const isLocalDevelopment = process.env.NODE_ENV !== "production"
    && /^http:\/\/localhost:\d+$/.test(requestOrigin ?? "");

  if (requestOrigin && (allowedOrigins.includes(requestOrigin) || isLocalDevelopment)) {
    res.setHeader("Access-Control-Allow-Origin", requestOrigin);
    res.setHeader("Vary", "Origin");
  }

  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");

  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

app.use(express.json());
app.use("/api/auth", authRouter);
app.use("/api/accounts", accountsRouter);
app.use("/api/transactions", transactionsRouter);
app.use("/api/statements", documentsRouter);
app.use("/api/analytics", analyticsRouter);
app.use("/api/categories", categoriesRouter);
app.use("/api/notifications", notificationsRouter);

app.get("/api/health", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "SmartSpend API is running successfully",
    timestamp: new Date().toISOString(),
  });
});

export default app;
