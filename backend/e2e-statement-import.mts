import "dotenv/config";
import { readFile, unlink } from "node:fs/promises";
import path from "node:path";
import jwt from "jsonwebtoken";

const originalUrl = new URL(process.env.DATABASE_URL ?? "");
if (!["localhost", "127.0.0.1", "::1"].includes(originalUrl.hostname)) throw new Error("E2E only runs against a local database.");
originalUrl.pathname = "/smartspend_e2e_20261206_v2";
process.env.DATABASE_URL = originalUrl.toString();
process.env.STATEMENT_WORKER_ENABLED = "true";
process.env.NODE_ENV = "test";
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error("A valid local JWT_SECRET is required.");

const [{ default: app }, { prisma, connectDatabase, disconnectDatabase }, { startStatementWorker, stopStatementWorker }] = await Promise.all([
  import("./src/app.js"),
  import("./src/config/database.js"),
  import("./src/modules/documents/statement-queue.js"),
]);
const userId = crypto.randomUUID();
const otherUserId = crypto.randomUUID();
const email = "e2e-" + userId + "@smartspend.test";
const fixtureDir = path.resolve("tests/fixtures");
const uploadDir = path.resolve(process.env.STATEMENT_UPLOAD_DIR ?? path.join(process.cwd(), "uploads", "statements"));
const accounts = new Map();
const uploadedPaths = [];
let server;
const results = [];
const statementIds = new Map();
const assert = (condition, message) => { if (!condition) throw new Error("ASSERTION FAILED: " + message); };
const request = async (base, route, token, init = {}) => fetch(base + route, { ...init, headers: { ...(init.headers ?? {}), Authorization: "Bearer " + token } });

try {
  await connectDatabase();
  const queueTable = await prisma.$queryRaw`SELECT to_regclass('pgboss.job')::text AS table_name`;
  if (queueTable[0]?.table_name) {
    const staleJobs = await prisma.$executeRawUnsafe(
      "DELETE FROM pgboss.job WHERE name = 'smartspend-statement-processing' AND state IN ('created', 'retry')",
    );
    if (staleJobs) console.log("Cleared stale retry/queued jobs from the isolated E2E database:", staleJobs);
  }
  await startStatementWorker();

  await prisma.user.create({ data: { id: userId, name: "Synthetic E2E User", email, passwordHash: "not-a-real-password-hash" } });
  await prisma.user.create({ data: { id: otherUserId, name: "Synthetic Other User", email: "other-" + otherUserId + "@smartspend.test", passwordHash: "not-a-real-password-hash" } });

  const accountSpecs = [
    ["HDFC Bank", "HDFC Bank", "BANK", "3317"],
    ["ICICI Bank", "ICICI Bank", "BANK", "5521"],
    ["SBI Card", "SBI Card", "CREDIT_CARD", "7788"],
    ["Axis Bank", "Axis Bank", "BANK", "4455"],
    ["Payment Gateway", "Payment Gateway", "OTHER", "9900"],
  ];
  for (const [name, institutionName, accountType, last4] of accountSpecs) {
    const account = await prisma.account.create({ data: { userId, name, institutionName, accountType, accountNumberLast4: last4, currency: "INR", openingBalance: "0" } });
    accounts.set(name, account);
  }

  const categoryNames = ["Food & Dining","Groceries","Shopping","Transportation","Fuel","Rent","Cash","Utilities","Subscriptions","Financial Charges","Others","Bills & Utilities","Healthcare","Education","Entertainment","Travel","Personal Care","Home & Maintenance","Insurance","Salary","Business Income","Freelance","Interest","Cashback & Rewards","Rental Income","Other Income"];
  for (const name of categoryNames) {
    const type = name === "Salary" || name === "Business Income" || name === "Freelance" || name === "Interest" || name === "Cashback & Rewards" || name === "Rental Income" || name === "Other Income" ? "INCOME" : "EXPENSE";
    const existing = await prisma.category.findFirst({ where: { userId: null, name, type, isDefault: true } });
    if (!existing) await prisma.category.create({ data: { userId: null, name, type, isDefault: true } });
  }

  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const token = jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: "1h" });
  const otherToken = jwt.sign({ userId: otherUserId }, process.env.JWT_SECRET, { expiresIn: "1h" });

  const cases = [
    { file: "1_hdfc_bank_dec_2026.pdf", account: "HDFC Bank", dateFormat: "DMY" },
    { file: "2_icici_bank_dec_2026.xlsx", account: "ICICI Bank", dateFormat: "DMY" },
    { file: "3_sbi_card_dec_2026.pdf", account: "SBI Card", dateFormat: "DMY" },
    { file: "4_axis_bank_dec_2026.csv", account: "Axis Bank", dateFormat: "DMY" },
    { file: "5_payment_gateway_dec_2026.csv", account: "Payment Gateway", dateFormat: "YMD" },
    { file: "6_icici_bank_overlap_15dec_to_15jan.csv", account: "ICICI Bank", dateFormat: "DMY" },
  ];

  for (const item of cases) {
    const bytes = await readFile(path.join(fixtureDir, item.file));
    const form = new FormData();
    form.append("statement", new Blob([new Uint8Array(bytes)], { type: item.file.endsWith(".pdf") ? "application/pdf" : item.file.endsWith(".xlsx") ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv" }), item.file);
    if (item.file === "2_icici_bank_dec_2026.xlsx") form.append("accountId", accounts.get("HDFC Bank").id);
    const uploadResponse = await request(base, "/api/statements/upload", token, { method: "POST", body: form });
    const uploadBody = await uploadResponse.json();
    assert(uploadResponse.status === 201, item.file + " upload failed: " + JSON.stringify(uploadBody));
    if (item.file === "2_icici_bank_dec_2026.xlsx") assert(uploadBody.data.statement.accountId === null, "An HDFC fallback account must not be attached to a detected ICICI statement.");
    const statementId = uploadBody.data.statement.id;
    statementIds.set(item.file, statementId);

    const processResponse = await request(base, "/api/statements/" + statementId + "/process", token, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: accounts.get(item.account).id, dateFormat: item.dateFormat }),
    });
    assert(processResponse.status === 202, item.file + " processing did not queue: " + await processResponse.text());

    let statement;
    for (let attempt = 0; attempt < 80; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      const statusResponse = await request(base, "/api/statements/" + statementId, token);
      const statusBody = await statusResponse.json();
      statement = statusBody.data?.statement;
      if (statement?.status === "REVIEW_REQUIRED" || statement?.status === "COMPLETED" || statement?.status === "FAILED") break;
    }
    assert(statement, item.file + " did not return a statement status.");
    assert(statement.status !== "FAILED", item.file + " worker failed: " + statement.errorMessage);
    assert(statement.status === "REVIEW_REQUIRED" || statement.status === "COMPLETED", item.file + " did not reach review state.");

    const rowsResponse = await request(base, "/api/statements/" + statementId + "/rows?limit=200", token);
    const rowsBody = await rowsResponse.json();
    assert(rowsResponse.status === 200, item.file + " rows endpoint failed.");
    const rows = rowsBody.data.rows;
    const rowCounts = Object.fromEntries(["ACCEPTED","PENDING","REJECTED","DUPLICATE","IMPORTED"].map((status) => [status, rows.filter((row) => row.status === status).length]));

    if (statement.balanceReconciliationStatus === "MISMATCH") {
      const confirmResponse = await request(base, "/api/statements/" + statementId + "/confirm-balance", token, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acknowledgeMismatch: true, reason: "Synthetic fixture E2E validation only." }),
      });
      assert(confirmResponse.status === 200, item.file + " balance mismatch acknowledgement failed: " + await confirmResponse.text());
    }

    let importResult = { importedCount: 0, duplicateCount: 0, remainingRows: rows.length };
    if (rowCounts.ACCEPTED > 0) {
      const importResponse = await request(base, "/api/statements/" + statementId + "/import", token, { method: "POST" });
      const importBody = await importResponse.json();
      assert(importResponse.status === 200, item.file + " import failed: " + JSON.stringify(importBody));
      importResult = importBody.data;
    }

    const afterImportRowsResponse = await request(base, "/api/statements/" + statementId + "/rows?limit=200", token);
    const afterImportRows = (await afterImportRowsResponse.json()).data.rows;
    const importedRows = afterImportRows.filter((row) => row.status === "IMPORTED").length;
    assert(importedRows === importResult.importedCount, item.file + " imported row status count mismatch.");

    const transactionCountBeforeRetry = await prisma.transaction.count({ where: { userId } });
    const repeatImportResponse = await request(base, "/api/statements/" + statementId + "/import", token, { method: "POST" });
    assert([400, 409].includes(repeatImportResponse.status), item.file + " second import should have no importable rows.");
    const transactionCountAfterRetry = await prisma.transaction.count({ where: { userId } });
    assert(transactionCountAfterRetry === transactionCountBeforeRetry, item.file + " second import created duplicate transactions.");
    console.log("Validated", item.file, JSON.stringify({ rows: rows.length, staged: rowCounts, imported: importResult.importedCount, duplicateOnImport: importResult.duplicateCount, retryStatus: repeatImportResponse.status }));

    const otherUserRead = await request(base, "/api/statements/" + statementId, otherToken);
    assert(otherUserRead.status === 404, "Cross-user statement access was not blocked.");

    const stored = await prisma.statement.findUnique({ where: { id: statementId }, select: { storedPath: true } });
    if (stored?.storedPath) uploadedPaths.push(path.resolve(process.cwd(), stored.storedPath));

    results.push({
      file: item.file,
      detectedInstitution: uploadBody.data.statement.detectedInstitution,
      detectedDateFormat: uploadBody.data.statement.detectedDateFormat,
      detectionStatus: uploadBody.data.statement.detectionStatus,
      rows: rows.length,
      staged: rowCounts,
      imported: importResult.importedCount,
      duplicateOnImport: importResult.duplicateCount,
      balance: statement.balanceReconciliationStatus,
    });
  }

  const stagedAuditRows = await prisma.statementImportRow.findMany({
    where: { statement: { userId } },
    select: { transactionType: true, status: true, errorCode: true },
  });
  const refundRowsRecognized = stagedAuditRows.filter((row) => (row.transactionType === "REFUND" || row.transactionType === "REVERSAL") && row.status !== "DUPLICATE").length;
  const transferMatchesCreated = await prisma.reconciliation.count({
    where: { status: "SUGGESTED", sourceTransaction: { userId }, targetTransaction: { userId } },
  });
  const possibleDuplicateRows = stagedAuditRows.filter((row) => row.errorCode === "POSSIBLE_DUPLICATE" && row.status === "PENDING").length;
  assert(refundRowsRecognized === 4, "Expected four refund/reversal rows to be recognized; received " + refundRowsRecognized);
  assert(transferMatchesCreated === 3, "Expected three cross-account transfer suggestions; received " + transferMatchesCreated);
  assert(possibleDuplicateRows === 1, "Expected one possible cross-account duplicate; received " + possibleDuplicateRows);

  const transferSuggestionsResponse = await request(base, "/api/transactions/reconciliations?status=SUGGESTED", token);
  const transferSuggestionsBody = await transferSuggestionsResponse.json();
  assert(transferSuggestionsResponse.status === 200 && transferSuggestionsBody.data.reconciliations.length === 3, "Three transfer suggestions should be available for review.");
  const transferSuggestion = transferSuggestionsBody.data.reconciliations[0];
  const confirmTransfer = await request(base, "/api/transactions/reconciliations/" + transferSuggestion.id, token, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "CONFIRMED" }),
  });
  assert(confirmTransfer.status === 200, "Confirming a suggested transfer pair failed: " + await confirmTransfer.text());
  const linkedTransferRows = await prisma.transaction.findMany({
    where: { id: { in: [transferSuggestion.sourceTransactionId, transferSuggestion.targetTransactionId] } },
    select: { transferGroupId: true },
  });
  assert(linkedTransferRows.length === 2 && linkedTransferRows[0].transferGroupId && linkedTransferRows[0].transferGroupId === linkedTransferRows[1].transferGroupId, "Confirmed transfer rows were not linked as one group.");

  const ambiguousCsv = "Date,Description,Amount,Type\n01/02/2026,UPI/UBER INDIA,100.00,DEBIT\n02/03/2026,UPI/ZOMATO,200.00,DEBIT\n";
  const ambiguousForm = new FormData();
  ambiguousForm.append("statement", new Blob([ambiguousCsv], { type: "text/csv" }), "ambiguous_dates.csv");
  const ambiguousUpload = await request(base, "/api/statements/upload", token, { method: "POST", body: ambiguousForm });
  const ambiguousUploadBody = await ambiguousUpload.json();
  assert(ambiguousUpload.status === 201, "Ambiguous-date statement upload failed.");
  assert(ambiguousUploadBody.data.statement.detectedDateFormat === null, "Ambiguous dates must not be guessed during upload.");
  const ambiguousId = ambiguousUploadBody.data.statement.id;
  const noDateFormat = await request(base, "/api/statements/" + ambiguousId + "/process", token, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accountId: accounts.get("HDFC Bank").id }),
  });
  assert(noDateFormat.status === 400, "Processing must require a date format when detection is ambiguous.");
  const explicitDateFormat = await request(base, "/api/statements/" + ambiguousId + "/process", token, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accountId: accounts.get("HDFC Bank").id, dateFormat: "DMY" }),
  });
  assert(explicitDateFormat.status === 202, "Explicit DMY selection should allow processing.");
  let ambiguousStatement;
  for (let attempt = 0; attempt < 80; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    const statusBody = await (await request(base, "/api/statements/" + ambiguousId, token)).json();
    ambiguousStatement = statusBody.data?.statement;
    if (ambiguousStatement?.status === "REVIEW_REQUIRED" || ambiguousStatement?.status === "FAILED") break;
  }
  assert(ambiguousStatement?.status === "REVIEW_REQUIRED", "Explicitly selected date format did not process: " + JSON.stringify(ambiguousStatement));
  const ambiguousRows = (await (await request(base, "/api/statements/" + ambiguousId + "/rows?limit=20", token)).json()).data.rows;
  assert(ambiguousRows[0]?.normalizedDate?.startsWith("2026-02-01"), "Explicit DMY date selection was not respected.");

  const dashboardResponse = await request(base, "/api/analytics/dashboard?from=2026-12-01T00:00:00.000Z&to=2027-02-01T00:00:00.000Z", token);
  const dashboardBody = await dashboardResponse.json();
  assert(dashboardResponse.status === 200, "Dashboard API failed: " + JSON.stringify(dashboardBody));
  const dbTransactions = await prisma.transaction.findMany({ where: { userId }, select: { type: true, amount: true, transactionDate: true, category: { select: { name: true } } } });
  const expectedGrossExpense = dbTransactions.filter((row) => row.type === "EXPENSE").reduce((sum, row) => sum + Number(row.amount), 0);
  const expectedRefunds = dbTransactions.filter((row) => row.type === "REFUND" || row.type === "REVERSAL").reduce((sum, row) => sum + Number(row.amount), 0);
  const expectedNetExpense = expectedGrossExpense - expectedRefunds;
  const expectedIncome = dbTransactions.filter((row) => row.type === "INCOME").reduce((sum, row) => sum + Number(row.amount), 0);
  const pendingRows = results.reduce((sum, item) => sum + item.staged.PENDING, 0);
  const summary = dashboardBody.data.summary;
  assert(summary.transactionCount === dbTransactions.length, "Dashboard transaction count differs from imported ledger.");
  assert(Math.abs(summary.monthlyExpense - expectedNetExpense) < 0.005, "Dashboard net expense total differs from imported ledger.");
  assert(Math.abs(summary.grossMonthlyExpense - expectedGrossExpense) < 0.005, "Dashboard gross expense total differs from imported ledger.");
  assert(Math.abs(summary.monthlyIncome - expectedIncome) < 0.005, "Dashboard income total differs from imported ledger.");
  assert(dbTransactions.length === 55, "Expected 55 approved transactions after duplicate and review exclusions; received " + dbTransactions.length);
  assert(pendingRows === 6, "Expected six review rows; received " + pendingRows);
  assert(Math.abs(expectedNetExpense - 80475) < 0.005, "Expected net expense of ₹80,475; received " + expectedNetExpense);
  assert(Math.abs(expectedIncome - 129540) < 0.005, "Expected income of ₹1,29,540; received " + expectedIncome);
  assert(Math.abs(summary.transfers - 34583) < 0.005, "Expected outgoing transfers of ₹34,583; received " + summary.transfers);

  const expenseByMonth = {};
  for (const row of dbTransactions) {
    const key = row.transactionDate.toISOString().slice(0, 7);
    const sign = row.type === "EXPENSE" ? 1 : row.type === "REFUND" || row.type === "REVERSAL" ? -1 : 0;
    if (sign) expenseByMonth[key] = (expenseByMonth[key] ?? 0) + sign * Number(row.amount);
  }
  assert(Math.abs((expenseByMonth["2026-12"] ?? 0) - 79495) < 0.005, "December net expense total is incorrect.");
  assert(Math.abs((expenseByMonth["2027-01"] ?? 0) - 980) < 0.005, "January net expense total is incorrect.");

  const reportsResponse = await request(base, "/api/analytics/reports?from=2026-12-01T00:00:00.000Z&to=2027-02-01T00:00:00.000Z", token);
  const reportsBody = await reportsResponse.json();
  assert(reportsResponse.status === 200, "Reports API failed.");
  assert(Math.abs(reportsBody.data.summary.expenses - 80475) < 0.005, "Reports net expense total is incorrect.");
  assert(Math.abs(reportsBody.data.spendingByCategory.reduce((sum, item) => sum + item.amount, 0) - 80475) < 0.005, "Category totals do not reconcile to net expenses.");
  const originalFile = await readFile(path.join(fixtureDir, cases[0].file));
  const duplicateForm = new FormData();
  duplicateForm.append("statement", new Blob([new Uint8Array(originalFile)], { type: "application/pdf" }), cases[0].file);
  const sameFileUpload = await request(base, "/api/statements/upload", token, { method: "POST", body: duplicateForm });
  assert(sameFileUpload.status === 409, "Re-uploading identical file content must be rejected by file hash.");

  const hdfcStatementId = statementIds.get("1_hdfc_bank_dec_2026.pdf");
  const iciciStatementId = statementIds.get("2_icici_bank_dec_2026.xlsx");
  const axisStatementId = statementIds.get("4_axis_bank_dec_2026.csv");
  const shoppingCategory = await prisma.category.findFirst({ where: { userId: null, name: "Shopping", type: "EXPENSE" }, select: { id: true } });
  assert(shoppingCategory, "Shopping category is required for the custom rule test.");

  const hdfcRowsBeforeRule = (await (await request(base, "/api/statements/" + hdfcStatementId + "/rows?limit=200", token)).json()).data.rows;
  const qxRow = hdfcRowsBeforeRule.find((row) => row.errorCode === "CATEGORY_REVIEW_REQUIRED" && /QX TRADERS/i.test(row.description ?? ""));
  assert(qxRow, "Unknown QX merchant should be held for category review.");
  const ruleResponse = await request(base, "/api/categories/rules", token, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categoryId: shoppingCategory.id, keyword: "QX TRADERS" }),
  });
  const ruleBody = await ruleResponse.json();
  assert(ruleResponse.status === 201 && ruleBody.data.reviewedRowsCount === 1, "Learning QX Traders should approve its matching pending row.");
  const qxImportResponse = await request(base, "/api/statements/" + hdfcStatementId + "/import", token, { method: "POST" });
  const qxImportBody = await qxImportResponse.json();
  assert(qxImportResponse.status === 200 && qxImportBody.data.importedCount === 1, "QX Traders row was not imported after learning the rule.");
  const qxTransaction = await prisma.transaction.findFirst({ where: { userId, description: { contains: "QX TRADERS" } }, include: { category: true } });
  assert(qxTransaction?.category?.name === "Shopping", "QX Traders did not receive the learned Shopping category.");

  const iciciRowsBeforeApproval = (await (await request(base, "/api/statements/" + iciciStatementId + "/rows?limit=200", token)).json()).data.rows;
  const spotifyRow = iciciRowsBeforeApproval.find((row) => row.errorCode === "CATEGORY_REVIEW_REQUIRED" && /SPOTIFY/i.test(row.description ?? ""));
  assert(spotifyRow, "Unknown Spotify merchant should be held for review.");
  const spotifyEdit = await request(base, "/api/statements/" + iciciStatementId + "/rows/" + spotifyRow.id, token, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transactionDate: spotifyRow.normalizedDate, amount: spotifyRow.amount, transactionType: "EXPENSE", description: spotifyRow.description }),
  });
  assert(spotifyEdit.status === 200, "Manual Spotify approval failed: " + await spotifyEdit.text());
  let iciciAfterEdit = (await (await request(base, "/api/statements/" + iciciStatementId, token)).json()).data.statement;
  if (iciciAfterEdit.balanceReconciliationStatus === "MISMATCH") {
    const ack = await request(base, "/api/statements/" + iciciStatementId + "/confirm-balance", token, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ acknowledgeMismatch: true, reason: "Synthetic fixture manual-review validation." }),
    });
    assert(ack.status === 200, "Could not acknowledge ICICI balance review after row correction.");
  }
  const spotifyImport = await request(base, "/api/statements/" + iciciStatementId + "/import", token, { method: "POST" });
  const spotifyImportBody = await spotifyImport.json();
  assert(spotifyImport.status === 200 && spotifyImportBody.data.importedCount === 1, "Manually approved Spotify row was not imported.");
  const spotifyTransaction = await prisma.transaction.findFirst({ where: { userId, description: { contains: "SPOTIFY" } }, include: { category: true } });
  assert(spotifyTransaction?.category?.name === "Others", "Manually approved unknown merchant should use the Others category.");

  const axisRowsBeforeApproval = (await (await request(base, "/api/statements/" + axisStatementId + "/rows?limit=200", token)).json()).data.rows;
  const splitwiseRow = axisRowsBeforeApproval.find((row) => row.errorCode === "BANK_CREDIT_REVIEW" && /SPLITWISE/i.test(row.description ?? ""));
  assert(splitwiseRow, "Unrecognized Splitwise bank credit should be held for review.");
  const splitwiseEdit = await request(base, "/api/statements/" + axisStatementId + "/rows/" + splitwiseRow.id, token, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transactionDate: splitwiseRow.normalizedDate, amount: splitwiseRow.amount, transactionType: "INCOME", description: splitwiseRow.description }),
  });
  assert(splitwiseEdit.status === 200, "Manual Splitwise credit approval failed: " + await splitwiseEdit.text());
  const axisAfterEdit = (await (await request(base, "/api/statements/" + axisStatementId, token)).json()).data.statement;
  if (axisAfterEdit.balanceReconciliationStatus === "MISMATCH") {
    const ack = await request(base, "/api/statements/" + axisStatementId + "/confirm-balance", token, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ acknowledgeMismatch: true, reason: "Synthetic fixture manual-review validation." }),
    });
    assert(ack.status === 200, "Could not acknowledge Axis balance review after row correction.");
  }
  const splitwiseImport = await request(base, "/api/statements/" + axisStatementId + "/import", token, { method: "POST" });
  const splitwiseImportBody = await splitwiseImport.json();
  assert(splitwiseImport.status === 200 && splitwiseImportBody.data.importedCount === 1, "Manually approved Splitwise credit was not imported.");
  const splitwiseTransaction = await prisma.transaction.findFirst({ where: { userId, description: { contains: "SPLITWISE" } }, include: { category: true } });
  assert(splitwiseTransaction?.type === "INCOME" && splitwiseTransaction.category?.name === "Other Income", "Splitwise credit was not categorized as Other Income.");

  const manualDashboard = await (await request(base, "/api/analytics/dashboard?from=2026-12-01T00:00:00.000Z&to=2027-02-01T00:00:00.000Z", token)).json();
  assert(Math.abs(manualDashboard.data.summary.monthlyExpense - (summary.monthlyExpense + 2118)) < 0.005, "Manual QX and Spotify approvals did not update net expenses.");
  assert(Math.abs(manualDashboard.data.summary.monthlyIncome - (summary.monthlyIncome + 2000)) < 0.005, "Manual Splitwise approval did not update income.");
  const manualTransactionCount = await prisma.transaction.count({ where: { userId } });
  assert(manualTransactionCount === dbTransactions.length + 3, "Expected QX, Spotify and Splitwise approvals to add three transactions.");

  const gatewayStatementId = statementIds.get("5_payment_gateway_dec_2026.csv");
  const gatewayRowsBody = await (await request(base, "/api/statements/" + gatewayStatementId + "/rows?limit=200", token)).json();
  const originalPossibleDuplicate = gatewayRowsBody.data.rows.find((row) => row.errorCode === "POSSIBLE_DUPLICATE");
  assert(originalPossibleDuplicate, "Gateway Uber row should be flagged as a possible cross-account duplicate.");
  const countBeforeDuplicateDecision = await prisma.transaction.count({ where: { userId } });
  const confirmDuplicateResponse = await request(base, "/api/statements/" + gatewayStatementId + "/rows/" + originalPossibleDuplicate.id + "/resolve-duplicate", token, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision: "DUPLICATE" }),
  });
  assert(confirmDuplicateResponse.status === 200, "Confirm duplicate action failed: " + await confirmDuplicateResponse.text());
  assert(await prisma.transaction.count({ where: { userId } }) === countBeforeDuplicateDecision, "Confirming a duplicate changed the transaction ledger.");

  // Re-upload the same synthetic gateway rows with a UTF-8 BOM so the content hash differs.
  // This exercises the explicit Keep both path without touching any production data.
  const gatewayBytes = await readFile(path.join(fixtureDir, "5_payment_gateway_dec_2026.csv"));
  const copyBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), gatewayBytes]);
  const copyForm = new FormData();
  copyForm.append("statement", new Blob([new Uint8Array(copyBytes)], { type: "text/csv" }), "payment_gateway_e2e_copy.csv");
  const copyUploadResponse = await request(base, "/api/statements/upload", token, { method: "POST", body: copyForm });
  const copyUploadBody = await copyUploadResponse.json();
  assert(copyUploadResponse.status === 201, "Modified gateway copy upload failed: " + JSON.stringify(copyUploadBody));
  const copyStatementId = copyUploadBody.data.statement.id;
  const copyProcessResponse = await request(base, "/api/statements/" + copyStatementId + "/process", token, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accountId: accounts.get("Payment Gateway").id, dateFormat: "YMD" }),
  });
  assert(copyProcessResponse.status === 202, "Modified gateway copy did not queue.");
  let copyStatement;
  for (let attempt = 0; attempt < 80; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    const statusBody = await (await request(base, "/api/statements/" + copyStatementId, token)).json();
    copyStatement = statusBody.data?.statement;
    if (copyStatement?.status === "REVIEW_REQUIRED" || copyStatement?.status === "COMPLETED" || copyStatement?.status === "FAILED") break;
  }
  assert(copyStatement?.status === "REVIEW_REQUIRED", "Modified gateway copy did not reach review.");
  const copyRowsBody = await (await request(base, "/api/statements/" + copyStatementId + "/rows?limit=200", token)).json();
  const keepBothRow = copyRowsBody.data.rows.find((row) => row.errorCode === "POSSIBLE_DUPLICATE");
  assert(keepBothRow, "Copy statement should also flag the cross-account Uber duplicate.");
  const keepBothResponse = await request(base, "/api/statements/" + copyStatementId + "/rows/" + keepBothRow.id + "/resolve-duplicate", token, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision: "KEEP" }),
  });
  assert(keepBothResponse.status === 200, "Keep both action failed: " + await keepBothResponse.text());
  const keepImportResponse = await request(base, "/api/statements/" + copyStatementId + "/import", token, { method: "POST" });
  const keepImportBody = await keepImportResponse.json();
  assert(keepImportResponse.status === 200 && keepImportBody.data.importedCount === 1, "Keep both row was not imported exactly once.");
  assert(await prisma.transaction.count({ where: { userId } }) === manualTransactionCount + 1, "Keep both should add exactly one transaction.");

  // Wait until all queue handlers have completed their notification writes before cleanup.
  let notificationCount = 0;
  for (let attempt = 0; attempt < 50; attempt++) {
    notificationCount = await prisma.notification.count({ where: { userId } });
    if (notificationCount >= 8) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert(notificationCount >= 8, "Background processing notifications did not finish before cleanup.");

  const dashboardAfterResolution = await (await request(base, "/api/analytics/dashboard?from=2026-12-01T00:00:00.000Z&to=2027-02-01T00:00:00.000Z", token)).json();
  assert(Math.abs(dashboardAfterResolution.data.summary.monthlyExpense - (manualDashboard.data.summary.monthlyExpense + 275)) < 0.005, "Dashboard did not reflect the explicit Keep both decision.");

  console.log(JSON.stringify({
    result: "PASS",
    database: "isolated local E2E database",
    statements: results,
    ledger: { transactions: dbTransactions.length, grossExpenses: expectedGrossExpense, refunds: expectedRefunds, netExpenses: expectedNetExpense, income: expectedIncome, pendingRows, expenseByMonth },
    review: { refundRowsRecognized, transferMatchesCreated, possibleDuplicateRows },
    manualApprovals: { transactions: manualTransactionCount, netExpenses: manualDashboard.data.summary.monthlyExpense, income: manualDashboard.data.summary.monthlyIncome },
    dashboard: { transactionCount: summary.transactionCount, monthlyExpense: summary.monthlyExpense, monthlyIncome: summary.monthlyIncome, transfers: summary.transfers },
    checks: ["independent multi-file detection", "mismatched fallback account blocked", "ambiguous date confirmation", "background queue worker", "process and review", "approved-row import", "idempotent re-import", "overlapping statement deduplication", "file hash duplicate", "cross-user isolation", "custom merchant rule applies to pending rows", "manual unknown-merchant and bank-credit approval", "cross-account transfer suggestions and confirmation", "cross-account duplicate confirm/keep-both", "dashboard and report reconciliation"],
  }, null, 2));
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  await stopStatementWorker().catch(() => undefined);
  const userStatements = await prisma.statement.findMany({ where: { userId }, select: { storedPath: true } }).catch(() => []);
  const allUploadPaths = [...uploadedPaths, ...userStatements.map((item) => path.resolve(process.cwd(), item.storedPath))];
  if (allUploadPaths.length) await Promise.all(allUploadPaths.map((file) => unlink(file).catch(() => undefined)));
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } }).catch(() => undefined);
  await disconnectDatabase().catch(() => undefined);
}
