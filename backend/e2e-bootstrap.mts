import "dotenv/config";
import { Client } from "pg";
import { execSync } from "node:child_process";

const source = process.env.DATABASE_URL;
if (!source) throw new Error("DATABASE_URL is missing.");
const sourceUrl = new URL(source);
if (!["localhost", "127.0.0.1", "::1"].includes(sourceUrl.hostname)) {
  throw new Error("Refusing E2E setup: configured database is not local.");
}

const databaseName = "smartspend_e2e_20261206_v2";
const adminUrl = new URL(source);
adminUrl.pathname = "/postgres";
const admin = new Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
  const existing = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [databaseName]);
  if (!existing.rowCount) {
    await admin.query('CREATE DATABASE "' + databaseName + '"');
    console.log("Created isolated local E2E database:", databaseName);
  } else {
    console.log("Using existing isolated local E2E database:", databaseName);
  }
} finally {
  await admin.end();
}

const testUrl = new URL(source);
testUrl.pathname = "/" + databaseName;
execSync("npx prisma migrate deploy", {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: testUrl.toString() },
});
console.log("All Prisma migrations applied to isolated E2E database.");
