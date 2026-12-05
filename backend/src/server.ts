import "dotenv/config";
import app from "./app.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { startStatementWorker, stopStatementWorker } from "./modules/documents/statement-queue.js";

const PORT = Number(process.env.PORT) || 5000;
let httpServer: ReturnType<typeof app.listen> | null = null;
let shuttingDown = false;

async function startServer(): Promise<void> {
  try {
    await connectDatabase();
    if (process.env.STATEMENT_WORKER_ENABLED !== "false") {
      await startStatementWorker();
    }

    httpServer = app.listen(PORT, () => {
      console.log(`SmartSpend API running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start SmartSpend server:", error);
    await stopStatementWorker().catch(() => undefined);
    await disconnectDatabase().catch(() => undefined);
    process.exit(1);
  }
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; shutting down SmartSpend gracefully.`);

  if (httpServer) {
    await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
  }
  await stopStatementWorker().catch((error) => console.error("Worker shutdown failed:", error));
  await disconnectDatabase().catch((error) => console.error("Database shutdown failed:", error));
  process.exit(0);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

void startServer();
