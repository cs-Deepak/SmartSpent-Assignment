import { PgBoss } from "pg-boss";
import { processStatementJob, type ProcessStatementJob } from "./statement-processing.service.js";

const queueName = "smartspend-statement-processing";
let boss: PgBoss | null = null;

function getConnectionString(): string {
  const value = process.env.DATABASE_URL;
  if (!value) throw new Error("DATABASE_URL is required to start the statement worker.");
  return value;
}

export async function startStatementWorker(): Promise<void> {
  if (boss) return;

  const worker = new PgBoss({
    connectionString: getConnectionString(),
    schema: "pgboss",
    application_name: "smartspend-statement-worker",
    max: 5,
  });

  worker.on("error", (error: Error) => {
    console.error("Statement queue error:", error);
  });

  await worker.start();
  await worker.createQueue(queueName, {
    retryLimit: 3,
    retryDelay: 30,
    retryBackoff: true,
    expireInSeconds: 60 * 60,
    deleteAfterSeconds: 7 * 24 * 60 * 60,
  });

  await worker.work<ProcessStatementJob>(queueName, { batchSize: 1 }, async (jobs) => {
    const job = jobs[0];
    if (!job) return;
    await processStatementJob(job.data);
  });

  boss = worker;
  console.log("Statement background worker started");
}

export async function enqueueStatementProcessing(payload: ProcessStatementJob): Promise<string | null> {
  if (!boss) throw new Error("Statement background worker is not running.");
  return boss.send(queueName, payload, {
    singletonKey: payload.statementId,
    singletonSeconds: 60,
    retryLimit: 3,
    retryDelay: 30,
    retryBackoff: true,
    expireInSeconds: 60 * 60,
  });
}

export async function stopStatementWorker(): Promise<void> {
  if (!boss) return;
  const worker = boss;
  boss = null;
  await worker.stop({ graceful: true, timeout: 30_000 });
}
