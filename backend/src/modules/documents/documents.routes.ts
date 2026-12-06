import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, createReadStream } from "node:fs";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { prisma } from "../../config/database.js";
import { requireAuth } from "../../middleware/auth.middleware.js";
import { createTransactionFingerprint, inferTransferDirection, type NormalizedImportRow } from "./statement-normalizer.js";
import { reconcileRunningBalances } from "./balance-reconciliation.js";
import { enqueueStatementProcessing } from "./statement-queue.js";
import { suggestTransferMatchesForStatement } from "../transactions/transfer-reconciliation.service.js";
import { suggestMerchantCategory } from "../categories/merchant-categorization.js";
import { detectStatement } from "./statement-detection.service.js";

const documentsRouter = Router();
const uploadDirectory = path.resolve(process.env.STATEMENT_UPLOAD_DIR ?? path.join(process.cwd(), "uploads", "statements"));
mkdirSync(uploadDirectory, { recursive: true });

const allowedFiles = new Map<string, string>([
  [".csv", "text/csv"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".xls", "application/vnd.ms-excel"],
  [".pdf", "application/pdf"],
]);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, uploadDirectory),
    filename: (_req, file, callback) => {
      callback(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`);
    },
  }),
  limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 5, fieldSize: 8 * 1024, parts: 6 },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const expectedMime = allowedFiles.get(extension);
    const allowedCsvMimeTypes = ["text/csv", "application/csv", "application/vnd.ms-excel", "text/plain"];
    const mimeIsAllowed = extension === ".csv"
      ? allowedCsvMimeTypes.includes(file.mimetype)
      : file.mimetype === expectedMime;
    if (!expectedMime || !mimeIsAllowed) {
      callback(new Error("Only CSV, XLS, XLSX, and PDF statement files are allowed."));
      return;
    }
    callback(null, true);
  },
});

function calculateFileHash(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk: Buffer) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

documentsRouter.use(requireAuth);

documentsRouter.post("/upload", upload.single("statement"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ success: false, message: "Please attach a statement file using the 'statement' field." });
    return;
  }

  const accountIdResult = req.body.accountId
    ? z.string().uuid().safeParse(req.body.accountId)
    : { success: true as const, data: undefined };

  if (!accountIdResult.success) {
    await unlink(req.file.path).catch(() => undefined);
    res.status(400).json({ success: false, message: "Invalid account ID." });
    return;
  }

  try {
    if (accountIdResult.data) {
      const account = await prisma.account.findFirst({
        where: { id: accountIdResult.data, userId: req.authUserId!, isActive: true },
        select: { id: true },
      });
      if (!account) {
        await unlink(req.file.path).catch(() => undefined);
        res.status(400).json({ success: false, message: "Account not found, inactive, or not accessible." });
        return;
      }
    }

    const fileHash = await calculateFileHash(req.file.path);
    const accounts = await prisma.account.findMany({ where: { userId: req.authUserId!, isActive: true }, select: { id: true, name: true, institutionName: true, accountType: true, accountNumberLast4: true } });
    let detection;
    try { detection = await detectStatement(req.file.path, accounts, req.file.originalname); }
    catch (detectionError) { detection = { institution: null, accountId: null, accountLast4: null, dateFormat: null, confidence: 0, status: "UNRECOGNIZED" as const, reasons: [detectionError instanceof Error ? detectionError.message : "Statement content could not be inspected."] }; }
    const fallbackAccount = accountIdResult.data ? accounts.find((account) => account.id === accountIdResult.data) : null;
    const detectedInstitutionKey = detection.institution?.toLocaleLowerCase("en-IN").replace(/\s+(?:bank|limited|ltd\.?)$/g, "").trim() ?? "";
    const fallbackInstitutionLabel = fallbackAccount
      ? `${fallbackAccount.institutionName ?? ""} ${fallbackAccount.name}`.toLocaleLowerCase("en-IN")
      : "";
    const fallbackMatchesInstitution = !detection.institution || (
      detectedInstitutionKey.length > 0 &&
      (fallbackInstitutionLabel.includes(detection.institution.toLocaleLowerCase("en-IN")) ||
        fallbackInstitutionLabel.includes(detectedInstitutionKey))
    );
    const selectedAccountId = detection.accountId ?? (fallbackMatchesInstitution ? accountIdResult.data : null);
    const statement = await prisma.statement.create({
      data: {
        userId: req.authUserId!, accountId: selectedAccountId,
        ...(detection.dateFormat ? { dateFormat: detection.dateFormat, detectedDateFormat: detection.dateFormat } : {}),
        detectedInstitution: detection.institution, detectedAccountLast4: detection.accountLast4,
        detectionConfidence: detection.confidence.toFixed(4), detectionStatus: detection.status,
        detectionDetails: { reasons: detection.reasons },
        originalName: path.basename(req.file.originalname), storedPath: path.relative(process.cwd(), req.file.path),
        mimeType: req.file.mimetype, fileSize: BigInt(req.file.size), fileHash,
      },
      select: { id: true, originalName: true, mimeType: true, fileSize: true, status: true, uploadedAt: true, accountId: true,
        detectedInstitution: true, detectedAccountLast4: true, detectedDateFormat: true, detectionConfidence: true, detectionStatus: true, detectionDetails: true },
    });    res.status(201).json({
      success: true,
      message: "Statement uploaded successfully. Transaction parsing will be performed in the processing step.",
      data: { statement: { ...statement, fileSize: statement.fileSize.toString(), detection } },
    });
  } catch (error) {
    await unlink(req.file.path).catch(() => undefined);
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      res.status(409).json({ success: false, message: "This statement file has already been uploaded." });
      return;
    }
    console.error("Uploading statement failed:", error);
    res.status(500).json({ success: false, message: "Unable to upload statement." });
  }
});

documentsRouter.post("/:id/process", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const body = z.object({
    accountId: z.string().uuid().optional(),
    dateFormat: z.enum(["DMY", "MDY", "YMD"]).optional(),
  }).safeParse(req.body ?? {});
  if (!id.success || !body.success) {
    res.status(400).json({ success: false, message: "Invalid statement ID or processing details." });
    return;
  }

  try {
    const statement = await prisma.statement.findFirst({
      where: { id: id.data, userId: req.authUserId! },
    });
    if (!statement) {
      res.status(404).json({ success: false, message: "Statement not found." });
      return;
    }

    const accountId = body.data.accountId ?? statement.accountId;
    if (!accountId) {
      res.status(400).json({ success: false, message: "Select the bank or credit-card account before processing this statement." });
      return;
    }
    const dateFormat = body.data.dateFormat ?? statement.detectedDateFormat;
    if (!dateFormat) {
      res.status(400).json({ success: false, message: "Confirm the statement date format before processing. Automatic detection was not confident enough to choose one." });
      return;
    }
    const account = await prisma.account.findFirst({
      where: { id: accountId, userId: req.authUserId!, isActive: true },
      select: { id: true, name: true, institutionName: true },
    });
    if (!account) {
      res.status(400).json({ success: false, message: "Account not found, inactive, or not accessible." });
      return;
    }
    const institutionAliases: Record<string, string[]> = {
      "HDFC Bank": ["hdfc"],
      "ICICI Bank": ["icici"],
      "SBI Card": ["sbi card"],
      "State Bank of India": ["state bank of india", "sbi"],
      "Axis Bank": ["axis"],
      "Kotak Mahindra Bank": ["kotak"],
      "Punjab National Bank": ["punjab national bank", "pnb"],
    };
    const expectedAliases = statement.detectedInstitution ? institutionAliases[statement.detectedInstitution] : undefined;
    if (expectedAliases?.length) {
      const accountIdentity = `${account.institutionName ?? ""} ${account.name}`.toLocaleLowerCase("en-IN");
      if (!expectedAliases.some((alias) => accountIdentity.includes(alias))) {
        res.status(400).json({
          success: false,
          message: `The selected account does not match the detected provider (${statement.detectedInstitution}). Choose the correct saved account before processing.`,
        });
        return;
      }
    }

    const staleProcessingBefore = new Date(Date.now() - 10 * 60 * 1000);
    const claimed = await prisma.statement.updateMany({
      where: {
        id: statement.id,
        userId: req.authUserId!,
        OR: [
          { status: { in: ["UPLOADED", "FAILED"] } },
          { status: "PROCESSING", processingStartedAt: { lt: staleProcessingBefore } },
        ],
      },
      data: {
        status: "PROCESSING",
        errorMessage: null,
        accountId,
        dateFormat,
        processingStartedAt: new Date(),
        processingAttempts: { increment: 1 },
      },
    });
    if (claimed.count !== 1) {
      res.status(409).json({ success: false, message: "This statement is already processing, awaiting review, or has already been imported." });
      return;
    }

    try {
      const jobId = await enqueueStatementProcessing({
        statementId: statement.id,
        userId: req.authUserId!,
        accountId,
        dateFormat,
      });
      if (!jobId) {
        res.status(202).json({ success: true, message: "Statement processing is already queued.", data: { statementId: statement.id, status: "PROCESSING" } });
        return;
      }
      res.status(202).json({
        success: true,
        message: "Statement accepted for background processing. Check the statement status endpoint for progress.",
        data: { statementId: statement.id, jobId, status: "PROCESSING" },
      });
    } catch (queueError) {
      await prisma.statement.updateMany({
        where: { id: statement.id, userId: req.authUserId!, status: "PROCESSING" },
        data: { status: "FAILED", processingStartedAt: null, errorMessage: "Unable to enqueue statement processing. Please retry." },
      });
      throw queueError;
    }
  } catch (error) {
    console.error("Queueing statement processing failed:", error);
    res.status(503).json({ success: false, message: "Statement processing service is temporarily unavailable. Please retry." });
  }
});

documentsRouter.get("/:id/rows", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const query = z.object({
    status: z.enum(["PENDING", "ACCEPTED", "REJECTED", "DUPLICATE", "IMPORTED"]).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }).safeParse(req.query);
  if (!id.success || !query.success) {
    res.status(400).json({ success: false, message: "Invalid statement row filters." });
    return;
  }
  try {
    const statement = await prisma.statement.findFirst({
      where: { id: id.data, userId: req.authUserId! },
      select: { id: true },
    });
    if (!statement) {
      res.status(404).json({ success: false, message: "Statement not found." });
      return;
    }
    const { page, limit, status } = query.data;
    const where = { statementId: statement.id, ...(status ? { status } : {}) };
    const [rows, total] = await prisma.$transaction([
      prisma.statementImportRow.findMany({
        where,
        orderBy: { rowNumber: "asc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.statementImportRow.count({ where }),
    ]);
    res.status(200).json({
      success: true,
      data: { rows, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } },
    });
  } catch (error) {
    console.error("Fetching statement rows failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch statement rows." });
  }
});

documentsRouter.patch("/:id/rows/:rowId", async (req, res) => {
  const ids = z.object({ id: z.string().uuid(), rowId: z.string().uuid() }).safeParse(req.params);
  const body = z.object({
    transactionDate: z.coerce.date(),
    amount: z.coerce.number().finite().positive().max(999999999999),
    transactionType: z.enum(["INCOME", "EXPENSE", "TRANSFER", "REFUND", "REVERSAL"]),
    description: z.string().trim().min(1).max(500),
  }).safeParse(req.body);
  if (!ids.success || !body.success) {
    res.status(400).json({ success: false, message: "Provide a valid row ID, date, amount, type and description.", errors: body.success ? undefined : body.error.flatten().fieldErrors });
    return;
  }

  try {
    const statement = await prisma.statement.findFirst({
      where: { id: ids.data.id, userId: req.authUserId! },
      select: {
        id: true,
        accountId: true,
        status: true,
        account: { select: { accountType: true } },
      },
    });
    if (!statement || !statement.accountId || !statement.account) {
      res.status(404).json({ success: false, message: "Statement or linked account not found." });
      return;
    }
    if (statement.status !== "REVIEW_REQUIRED") {
      res.status(409).json({ success: false, message: "Only rows in a statement awaiting review can be edited." });
      return;
    }
    const row = await prisma.statementImportRow.findFirst({
      where: {
        id: ids.data.rowId,
        statementId: statement.id,
        status: { in: ["PENDING", "REJECTED", "ACCEPTED"] },
      },
    });
    if (!row) {
      res.status(404).json({ success: false, message: "Editable import row not found." });
      return;
    }

    const amountText = body.data.amount.toFixed(2);
    const fingerprint = createTransactionFingerprint({
      userId: req.authUserId!,
      accountId: statement.accountId,
      date: body.data.transactionDate,
      amount: amountText,
      type: body.data.transactionType,
      description: body.data.description,
    });
    const [duplicateTransaction, duplicateStagedRow] = await Promise.all([
      prisma.transaction.findFirst({
        where: { userId: req.authUserId!, fingerprint },
        select: { id: true },
      }),
      prisma.statementImportRow.findFirst({
        where: {
          statementId: statement.id,
          id: { not: row.id },
          fingerprint,
          status: { in: ["ACCEPTED", "IMPORTED"] },
        },
        select: { id: true },
      }),
    ]);
    const duplicate = Boolean(duplicateTransaction || duplicateStagedRow);

    const updated = await prisma.statementImportRow.update({
      where: { id: row.id },
      data: {
        normalizedDate: body.data.transactionDate,
        amount: amountText,
        transactionType: body.data.transactionType,
        description: body.data.description,
        fingerprint: duplicate ? null : fingerprint,
        status: duplicate ? "DUPLICATE" : "ACCEPTED",
        errorCode: duplicate ? "DUPLICATE_TRANSACTION" : null,
        errorMessage: duplicate ? "An identical transaction already exists in imported history." : null,
      },
    });

    const allStagedRows = await prisma.statementImportRow.findMany({
      where: { statementId: statement.id },
      orderBy: { rowNumber: "asc" },
    });
    const balanceRows = allStagedRows.map((item) => ({
      rowNumber: item.rowNumber,
      rawData: item.rawData as Record<string, unknown>,
      transactionDate: item.normalizedDate,
      amount: item.amount?.toString() ?? null,
      transactionType: item.transactionType,
      description: item.description,
      balance: item.balance?.toString() ?? null,
      balanceStatus: item.balanceStatus,
      balanceDifference: item.balanceDifference?.toString() ?? null,
      fingerprint: item.fingerprint,
      status: item.status,
      errorCode: item.errorCode,
      errorMessage: item.errorMessage,
    })) as NormalizedImportRow[];
    const balanceReconciliation = reconcileRunningBalances(balanceRows, statement.account.accountType);
    const balanceUpdates = allStagedRows.flatMap((item, index) => {
      const recalculated = balanceRows[index];
      if (item.balanceStatus === recalculated.balanceStatus &&
          (item.balanceDifference?.toString() ?? null) === recalculated.balanceDifference) return [];
      return [prisma.statementImportRow.update({
        where: { id: item.id },
        data: {
          balanceStatus: recalculated.balanceStatus,
          balanceDifference: recalculated.balanceDifference,
        },
      })];
    });
    for (let index = 0; index < balanceUpdates.length; index += 100) {
      await prisma.$transaction(balanceUpdates.slice(index, index + 100));
    }

    const [acceptedRows, rejectedRows, duplicateRows] = await Promise.all([
      prisma.statementImportRow.count({ where: { statementId: statement.id, status: "ACCEPTED" } }),
      prisma.statementImportRow.count({ where: { statementId: statement.id, status: "REJECTED" } }),
      prisma.statementImportRow.count({ where: { statementId: statement.id, status: "DUPLICATE" } }),
    ]);
    await prisma.statement.update({
      where: { id: statement.id },
      data: {
        acceptedRows,
        rejectedRows,
        duplicateRows,
        status: "REVIEW_REQUIRED",
        balanceReconciliationStatus: balanceReconciliation.status,
        balanceMismatchCount: balanceReconciliation.mismatchCount,
        balanceCheckDetails: JSON.parse(JSON.stringify(balanceReconciliation)),
      },
    });
    const refreshedRow = await prisma.statementImportRow.findUnique({ where: { id: row.id } });

    res.status(200).json({
      success: true,
      message: duplicate ? "The row matches an existing transaction and was marked as duplicate." : "Import row corrected and approved.",
      data: { row: refreshedRow ?? updated, balanceReconciliation },
    });
  } catch (error) {
    console.error("Updating statement import row failed:", error);
    res.status(500).json({ success: false, message: "Unable to update the import row." });
  }
});

documentsRouter.patch("/:id/rows/:rowId/resolve-duplicate", async (req, res) => {
  const ids = z.object({ id: z.string().uuid(), rowId: z.string().uuid() }).safeParse(req.params);
  const body = z.object({ decision: z.enum(["DUPLICATE", "KEEP"]) }).safeParse(req.body);
  if (!ids.success || !body.success) {
    res.status(400).json({ success: false, message: "Provide a valid statement, row and duplicate decision." });
    return;
  }

  try {
    const statement = await prisma.statement.findFirst({
      where: { id: ids.data.id, userId: req.authUserId! },
      select: { id: true, accountId: true, status: true },
    });
    if (!statement || !statement.accountId) {
      res.status(404).json({ success: false, message: "Statement or linked account not found." });
      return;
    }
    if (statement.status !== "REVIEW_REQUIRED") {
      res.status(409).json({ success: false, message: "Only statements awaiting review can resolve possible duplicates." });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const row = await tx.statementImportRow.findFirst({
        where: {
          id: ids.data.rowId,
          statementId: statement.id,
          status: "PENDING",
          errorCode: "POSSIBLE_DUPLICATE",
        },
      });
      if (!row || !row.normalizedDate || !row.amount || !row.transactionType || !row.description) {
        throw new Error("POSSIBLE_DUPLICATE_ROW_NOT_FOUND");
      }

      let fingerprint: string | null = null;
      if (body.data.decision === "KEEP") {
        fingerprint = createTransactionFingerprint({
          userId: req.authUserId!,
          accountId: statement.accountId!,
          date: row.normalizedDate,
          amount: row.amount.toString(),
          type: row.transactionType,
          description: row.description,
        });
        const [existingTransaction, existingStagedRow] = await Promise.all([
          tx.transaction.findFirst({ where: { userId: req.authUserId!, fingerprint }, select: { id: true } }),
          tx.statementImportRow.findFirst({
            where: { statementId: statement.id, id: { not: row.id }, fingerprint, status: { in: ["ACCEPTED", "IMPORTED"] } },
            select: { id: true },
          }),
        ]);
        if (existingTransaction || existingStagedRow) throw new Error("TRANSACTION_ALREADY_EXISTS");
      }

      const updatedRow = await tx.statementImportRow.update({
        where: { id: row.id },
        data: body.data.decision === "DUPLICATE"
          ? {
              status: "DUPLICATE",
              fingerprint: null,
              errorCode: "POSSIBLE_DUPLICATE_CONFIRMED",
              errorMessage: "You confirmed that this row duplicates a transaction on another account.",
            }
          : { status: "ACCEPTED", fingerprint, errorCode: null, errorMessage: null },
      });
      const [acceptedRows, rejectedRows, duplicateRows] = await Promise.all([
        tx.statementImportRow.count({ where: { statementId: statement.id, status: "ACCEPTED" } }),
        tx.statementImportRow.count({ where: { statementId: statement.id, status: "REJECTED" } }),
        tx.statementImportRow.count({ where: { statementId: statement.id, status: "DUPLICATE" } }),
      ]);
      await tx.statement.update({
        where: { id: statement.id },
        data: { acceptedRows, rejectedRows, duplicateRows },
      });
      return { row: updatedRow, acceptedRows, rejectedRows, duplicateRows };
    });

    res.status(200).json({
      success: true,
      message: body.data.decision === "DUPLICATE" ? "Possible duplicate confirmed. This row will not be imported." : "Separate payment confirmed. This row is approved for import.",
      data: result,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "POSSIBLE_DUPLICATE_ROW_NOT_FOUND") {
      res.status(404).json({ success: false, message: "Possible duplicate row not found or already reviewed." });
      return;
    }
    if (error instanceof Error && error.message === "TRANSACTION_ALREADY_EXISTS") {
      res.status(409).json({ success: false, message: "An identical transaction already exists in this account. It cannot be kept twice." });
      return;
    }
    console.error("Resolving possible statement duplicate failed:", error);
    res.status(500).json({ success: false, message: "Unable to resolve the possible duplicate." });
  }
});

documentsRouter.post("/:id/confirm-balance", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const body = z.object({
    acknowledgeMismatch: z.literal(true),
    reason: z.string().trim().min(10).max(500),
  }).safeParse(req.body);
  if (!id.success || !body.success) {
    res.status(400).json({ success: false, message: "Explicit acknowledgement and a reason of at least 10 characters are required." });
    return;
  }

  try {
    const statement = await prisma.statement.findFirst({
      where: { id: id.data, userId: req.authUserId! },
      select: { id: true, status: true, balanceReconciliationStatus: true, balanceCheckDetails: true },
    });
    if (!statement) {
      res.status(404).json({ success: false, message: "Statement not found." });
      return;
    }
    if (statement.status !== "REVIEW_REQUIRED" || statement.balanceReconciliationStatus !== "MISMATCH") {
      res.status(409).json({ success: false, message: "This statement does not have a pending balance mismatch to acknowledge." });
      return;
    }

    const details = statement.balanceCheckDetails && typeof statement.balanceCheckDetails === "object"
      ? statement.balanceCheckDetails as Record<string, unknown>
      : {};
    const audit = {
      ...details,
      override: {
        acknowledgedBy: req.authUserId!,
        acknowledgedAt: new Date().toISOString(),
        reason: body.data.reason,
      },
    };

    await prisma.statement.update({
      where: { id: statement.id },
      data: { balanceReconciliationStatus: "OVERRIDDEN", balanceCheckDetails: audit },
    });

    res.status(200).json({
      success: true,
      message: "Balance mismatch acknowledgement recorded. The statement can now be imported, with the mismatch retained in its audit details.",
    });
  } catch (error) {
    console.error("Confirming statement balance mismatch failed:", error);
    res.status(500).json({ success: false, message: "Unable to record balance mismatch acknowledgement." });
  }
});

documentsRouter.post("/:id/import", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid statement ID." });
    return;
  }
  try {
    const statement = await prisma.statement.findFirst({
      where: { id: id.data, userId: req.authUserId! },
      include: { account: { select: { id: true, currency: true } } },
    });
    if (!statement || !statement.account) {
      res.status(404).json({ success: false, message: "Statement or linked account not found." });
      return;
    }
    if (statement.status !== "REVIEW_REQUIRED") {
      res.status(409).json({ success: false, message: "Only statements awaiting review can be imported." });
      return;
    }
    if (statement.balanceReconciliationStatus === "MISMATCH") {
      res.status(409).json({
        success: false,
        code: "BALANCE_MISMATCH_ACKNOWLEDGEMENT_REQUIRED",
        message: "Running balances do not reconcile. Review the rows and explicitly acknowledge the mismatch before importing.",
      });
      return;
    }

    const stagedRows = await prisma.statementImportRow.findMany({
      where: { statementId: statement.id, status: "ACCEPTED", fingerprint: { not: null } },
      orderBy: { rowNumber: "asc" },
    });
    if (stagedRows.length === 0) {
      res.status(400).json({ success: false, message: "There are no validated rows ready to import." });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const fingerprints = stagedRows.flatMap((row) => row.fingerprint ? [row.fingerprint] : []);
      const alreadyImported = await tx.transaction.findMany({
        where: { userId: req.authUserId!, fingerprint: { in: fingerprints } },
        select: { fingerprint: true },
      });
      const existingSet = new Set(alreadyImported.flatMap((row) => row.fingerprint ? [row.fingerprint] : []));
      const freshRows = stagedRows.filter((row) => row.fingerprint && !existingSet.has(row.fingerprint));
      const duplicateIds = stagedRows.filter((row) => row.fingerprint && existingSet.has(row.fingerprint)).map((row) => row.id);

      if (duplicateIds.length) {
        await tx.statementImportRow.updateMany({
          where: { id: { in: duplicateIds } },
          data: { status: "DUPLICATE", errorCode: "DUPLICATE_TRANSACTION", errorMessage: "Transaction already exists in imported history." },
        });
      }

      const [expenseCategories, userRules] = await Promise.all([
        tx.category.findMany({
          where: {
            type: { in: ["EXPENSE", "INCOME"] },
            OR: [{ userId: null }, { userId: req.authUserId! }],
          },
          orderBy: { isDefault: "asc" },
          select: { id: true, name: true },
        }),
        tx.categoryRule.findMany({
          where: { userId: req.authUserId! },
          include: { category: { select: { name: true } } },
          orderBy: { createdAt: "desc" },
        }),
      ]);
      const customRules = userRules.map((rule) => ({ categoryName: rule.category.name, aliases: [rule.keyword] }));
      const categoryIdsByName = new Map<string, string>();
      for (const category of expenseCategories) {
        const key = category.name.trim().toLocaleLowerCase("en-IN");
        if (!categoryIdsByName.has(key)) categoryIdsByName.set(key, category.id);
      }

      const inserted = freshRows.length
        ? await tx.transaction.createMany({
            data: freshRows.map((row) => {
              const suggestedName = ["EXPENSE", "REFUND", "REVERSAL"].includes(row.transactionType ?? "")
                ? suggestMerchantCategory(row.description ?? "", customRules) ?? "Others"
                : row.transactionType === "INCOME" ? "Other Income" : null;
              const categoryId = suggestedName
                ? categoryIdsByName.get(suggestedName.toLocaleLowerCase("en-IN")) ?? null
                : null;
              const transferDirection = inferTransferDirection({
                rawData: row.rawData as Record<string, unknown>,
                description: row.description,
                transactionType: row.transactionType,
              });
              const description = transferDirection
                ? `${row.description} (Transfer ${transferDirection === "OUT" ? "out" : "in"})`
                : row.description!;
              return {
                userId: req.authUserId!,
                accountId: statement.accountId!,
                statementId: statement.id,
                categoryId,
                type: row.transactionType!,
                amount: row.amount!,
                currency: statement.account!.currency,
                description,
                transactionDate: row.normalizedDate!,
                fingerprint: row.fingerprint!,
              };
            }),
            skipDuplicates: true,
          })
        : { count: 0 };

      const freshFingerprints = freshRows.flatMap((row) => row.fingerprint ? [row.fingerprint] : []);
      const statementTransactions = freshFingerprints.length
        ? await tx.transaction.findMany({
            where: { userId: req.authUserId!, statementId: statement.id, fingerprint: { in: freshFingerprints } },
            select: { fingerprint: true },
          })
        : [];
      const importedFingerprintSet = new Set(statementTransactions.flatMap((row) => row.fingerprint ? [row.fingerprint] : []));
      const successfullyImportedRows = freshRows.filter((row) => row.fingerprint && importedFingerprintSet.has(row.fingerprint));
      const concurrentDuplicateRows = freshRows.filter((row) => row.fingerprint && !importedFingerprintSet.has(row.fingerprint));

      if (successfullyImportedRows.length) {
        await tx.statementImportRow.updateMany({
          where: { id: { in: successfullyImportedRows.map((row) => row.id) } },
          data: { status: "IMPORTED" },
        });
      }
      if (concurrentDuplicateRows.length) {
        await tx.statementImportRow.updateMany({
          where: { id: { in: concurrentDuplicateRows.map((row) => row.id) } },
          data: {
            status: "DUPLICATE",
            errorCode: "DUPLICATE_TRANSACTION",
            errorMessage: "A concurrent import inserted this transaction first.",
          },
        });
      }

      const remaining = await tx.statementImportRow.count({
        where: { statementId: statement.id, status: { in: ["PENDING", "REJECTED", "ACCEPTED"] } },
      });
      await tx.statement.update({
        where: { id: statement.id },
        data: {
          status: remaining > 0 ? "REVIEW_REQUIRED" : "COMPLETED",
          processedAt: remaining > 0 ? null : new Date(),
        },
      });

      return {
        importedCount: inserted.count,
        duplicateCount: duplicateIds.length + concurrentDuplicateRows.length,
        remainingRows: remaining,
      };
    });
    const transferSuggestions = await suggestTransferMatchesForStatement(req.authUserId!, statement.id)
      .catch((error) => {
        console.error("Creating transfer suggestions failed:", error);
        return { suggestionsCreated: 0 };
      });

    res.status(200).json({
      success: true,
      message: "Validated transactions have been imported. Rows needing review remain separate from your transaction history.",
      data: { ...result, transferSuggestions },
    });
  } catch (error) {
    console.error("Importing statement rows failed:", error);
    res.status(500).json({ success: false, message: "Unable to import statement rows." });
  }
});

documentsRouter.get("/", async (req, res) => {
  const parsed = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum(["UPLOADED", "PROCESSING", "REVIEW_REQUIRED", "COMPLETED", "FAILED"]).optional(),
  }).safeParse(req.query);

  if (!parsed.success) {
    res.status(400).json({ success: false, message: "Invalid statement filters.", errors: parsed.error.flatten().fieldErrors });
    return;
  }

  try {
    const { page, limit, status } = parsed.data;
    const where = { userId: req.authUserId!, ...(status ? { status } : {}) };
    const [statements, total] = await prisma.$transaction([
      prisma.statement.findMany({
        where,
        select: {
          id: true, originalName: true, mimeType: true, fileSize: true, dateFormat: true, detectedInstitution: true, detectedAccountLast4: true, detectedDateFormat: true, detectionConfidence: true, detectionStatus: true, detectionDetails: true,
          status: true, errorMessage: true, uploadedAt: true, processedAt: true,
          totalRows: true, acceptedRows: true, rejectedRows: true, duplicateRows: true,
          balanceReconciliationStatus: true, balanceMismatchCount: true, balanceCheckDetails: true,
          account: { select: { id: true, name: true, accountType: true } },
        },
        orderBy: { uploadedAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.statement.count({ where }),
    ]);
    res.status(200).json({
      success: true,
      data: {
        statements: statements.map((statement) => ({ ...statement, fileSize: statement.fileSize.toString() })),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      },
    });
  } catch (error) {
    console.error("Fetching statements failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch statements." });
  }
});

documentsRouter.get("/:id", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json({ success: false, message: "Invalid statement ID." });
    return;
  }

  try {
    const statement = await prisma.statement.findFirst({
      where: { id: id.data, userId: req.authUserId! },
      select: {
        id: true, originalName: true, mimeType: true, fileSize: true, dateFormat: true, detectedInstitution: true, detectedAccountLast4: true, detectedDateFormat: true, detectionConfidence: true, detectionStatus: true, detectionDetails: true,
        status: true, errorMessage: true, uploadedAt: true, processedAt: true,
        totalRows: true, acceptedRows: true, rejectedRows: true, duplicateRows: true,
        processingAttempts: true,
        balanceReconciliationStatus: true, balanceMismatchCount: true, balanceCheckDetails: true,
        account: { select: { id: true, name: true, accountType: true } },
      },
    });
    if (!statement) {
      res.status(404).json({ success: false, message: "Statement not found." });
      return;
    }
    res.status(200).json({ success: true, data: { statement: { ...statement, fileSize: statement.fileSize.toString() } } });
  } catch (error) {
    console.error("Fetching statement failed:", error);
    res.status(500).json({ success: false, message: "Unable to fetch statement." });
  }
});

documentsRouter.use((error: unknown, _req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) => {
  if (error instanceof multer.MulterError) {
    res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
      success: false,
      message: error.code === "LIMIT_FILE_SIZE" ? "File size must not exceed 15 MB." : "Unable to accept this upload.",
    });
    return;
  }
  if (error instanceof Error && error.message.startsWith("Only CSV")) {
    res.status(415).json({ success: false, message: error.message });
    return;
  }
  next(error);
});

export default documentsRouter;




