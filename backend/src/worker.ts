import "dotenv/config";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { startStatementWorker, stopStatementWorker } from "./modules/documents/statement-queue.js";

let shuttingDown = false;

async function startWorkerProcess(): Promise<void> {
  await connectDatabase();
  await startStatementWorker();
  console.log("SmartSpend statement worker process is ready.");
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}; stopping statement worker.`);
  await stopStatementWorker().catch((error) => console.error("Worker shutdown failed:", error));
  await disconnectDatabase().catch((error) => console.error("Database shutdown failed:", error));
  process.exit(0);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

void startWorkerProcess().catch(async (error) => {
  console.error("Failed to start SmartSpend statement worker:", error);
  await stopStatementWorker().catch(() => undefined);
  await disconnectDatabase().catch(() => undefined);
  process.exit(1);
});
