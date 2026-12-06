import path from "node:path";
import { fileTypeFromFile } from "file-type";
import { prisma } from "../../config/database.js";
import { extractStatement } from "./statement-parser.js";
import { normalizeStatementRows } from "./statement-normalizer.js";
import { reconcileRunningBalances } from "./balance-reconciliation.js";
import { createNotification } from "../notifications/notification.service.js";
import { identifyKnownMerchant, suggestMerchantCategory } from "../categories/merchant-categorization.js";

const uploadDirectory = path.resolve(process.env.STATEMENT_UPLOAD_DIR ?? path.join(process.cwd(), "uploads", "statements"));

export interface ProcessStatementJob {
  statementId: string;
  userId: string;
  accountId: string;
  dateFormat: "DMY" | "MDY" | "YMD";
}

export async function processStatementJob(job: ProcessStatementJob): Promise<void> {
  const { statementId, userId, accountId } = job;
  try {
    const statement = await prisma.statement.findFirst({
      where: { id: statementId, userId },
    });
    if (!statement) throw new Error("Statement not found for this processing job.");
    if (statement.status === "REVIEW_REQUIRED" || statement.status === "COMPLETED") return;
    if (statement.status !== "PROCESSING" && statement.status !== "FAILED") {
      throw new Error("Statement is not in a processable state.");
    }

    const account = await prisma.account.findFirst({
      where: { id: accountId, userId, isActive: true },
      select: { id: true, accountType: true, currency: true },
    });
    if (!account) throw new Error("Selected account is inactive or not accessible.");

    const absolutePath = path.resolve(process.cwd(), statement.storedPath);
    const relativePath = path.relative(uploadDirectory, absolutePath);
    if (!relativePath || relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      throw new Error("Stored statement path failed the security validation.");
    }

    const claimed = await prisma.statement.updateMany({
      where: { id: statementId, userId, status: { in: ["PROCESSING", "FAILED"] } },
      data: {
        status: "PROCESSING",
        processingStartedAt: new Date(),
        errorMessage: null,
      },
    });
    if (claimed.count !== 1) return;

    const extension = path.extname(absolutePath).toLowerCase();
    const detected = await fileTypeFromFile(absolutePath);
    const validSignature =
      (extension === ".pdf" && detected?.mime === "application/pdf") ||
      (extension === ".xlsx" && (detected?.mime === "application/zip" || detected?.mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")) ||
      (extension === ".xls" && (detected?.mime === "application/x-cfb" || detected?.mime === "application/vnd.ms-excel"));

    if (extension !== ".csv" && !validSignature) {
      throw new Error("The file content does not match its extension. Please upload a genuine statement file.");
    }

    const extracted = await extractStatement(absolutePath);
    const userRules = await prisma.categoryRule.findMany({
      where: { userId },
      include: { category: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    });
    const customRules = userRules.map((rule) => ({ categoryName: rule.category.name, aliases: [rule.keyword] }));
    const normalized = normalizeStatementRows(extracted.rows, {
      userId,
      accountId: account.id,
      accountType: account.accountType,
      dateFormat: job.dateFormat,
    });

    // Do not silently import unknown merchants without a defensible category suggestion.
    for (const row of normalized) {
      if (row.status !== "ACCEPTED" || !["EXPENSE", "REFUND", "REVERSAL"].includes(row.transactionType ?? "")) continue;
      if (!suggestMerchantCategory(row.description ?? "", customRules)) {
        row.status = "PENDING";
        row.fingerprint = null;
        row.errorCode = "CATEGORY_REVIEW_REQUIRED";
        row.errorMessage = "No confident category rule matches this merchant. Review the transaction before importing it.";
      }
    }

    // A same-day, same-amount, same-known-merchant charge on another account is a possible
    // cross-account duplicate, not an automatic duplicate. Keep it pending for the user.
    const possibleDuplicateRows = normalized.filter((row) =>
      row.status === "ACCEPTED" && row.transactionDate && row.amount && row.transactionType === "EXPENSE" &&
      identifyKnownMerchant(row.description ?? "") !== null,
    );
    if (possibleDuplicateRows.length) {
      const dates = possibleDuplicateRows.map((row) => row.transactionDate!.getTime());
      const start = new Date(Math.min(...dates));
      start.setUTCHours(0, 0, 0, 0);
      const end = new Date(Math.max(...dates));
      end.setUTCHours(24, 0, 0, 0);
      const amounts = [...new Set(possibleDuplicateRows.map((row) => row.amount!))];
      const candidates = await prisma.transaction.findMany({
        where: {
          userId,
          accountId: { not: account.id },
          type: "EXPENSE",
          amount: { in: amounts },
          transactionDate: { gte: start, lt: end },
        },
        select: { amount: true, transactionDate: true, description: true },
      });
      for (const row of possibleDuplicateRows) {
        const merchant = identifyKnownMerchant(row.description ?? "");
        const dateKey = row.transactionDate!.toISOString().slice(0, 10);
        const match = candidates.some((candidate) =>
          Number(candidate.amount.toString()) === Number(row.amount) &&
          candidate.transactionDate.toISOString().slice(0, 10) === dateKey &&
          identifyKnownMerchant(candidate.description) === merchant,
        );
        if (match) {
          row.status = "PENDING";
          row.fingerprint = null;
          row.errorCode = "POSSIBLE_DUPLICATE";
          row.errorMessage = "The same known merchant, amount and date already appear on another account. Confirm whether this is a duplicate or a separate payment.";
        }
      }
    }

    const balanceReconciliation = reconcileRunningBalances(normalized, account.accountType);

    // Clear any partial staging data from an interrupted previous attempt.
    await prisma.statementImportRow.deleteMany({ where: { statementId } });

    const fingerprints = [...new Set(normalized.flatMap((row) => row.fingerprint ? [row.fingerprint] : []))];
    const existing = fingerprints.length
      ? await prisma.transaction.findMany({
          where: { userId, fingerprint: { in: fingerprints } },
          select: { fingerprint: true },
        })
      : [];
    const existingFingerprints = new Set(existing.flatMap((item) => item.fingerprint ? [item.fingerprint] : []));
    const seenFingerprints = new Set<string>();

    for (const row of normalized) {
      if (row.status !== "ACCEPTED" || !row.fingerprint) continue;
      if (existingFingerprints.has(row.fingerprint) || seenFingerprints.has(row.fingerprint)) {
        row.status = "DUPLICATE";
        row.errorCode = "DUPLICATE_TRANSACTION";
        row.errorMessage = "This transaction already exists in this account's imported history.";
      } else {
        seenFingerprints.add(row.fingerprint);
      }
    }

    for (let start = 0; start < normalized.length; start += 500) {
      const chunk = normalized.slice(start, start + 500);
      await prisma.statementImportRow.createMany({
        data: chunk.map((row) => ({
          statementId,
          rowNumber: row.rowNumber,
          rawData: JSON.parse(JSON.stringify(row.rawData)),
          normalizedDate: row.transactionDate,
          amount: row.amount,
          transactionType: row.transactionType,
          description: row.description,
          balance: row.balance,
          balanceStatus: row.balanceStatus,
          balanceDifference: row.balanceDifference,
          fingerprint: row.fingerprint,
          status: row.status,
          errorCode: row.errorCode,
          errorMessage: row.errorMessage,
        })),
      });
    }

    const acceptedRows = normalized.filter((row) => row.status === "ACCEPTED").length;
    const rejectedRows = normalized.filter((row) => row.status === "REJECTED").length;
    const duplicateRows = normalized.filter((row) => row.status === "DUPLICATE").length;
    const pendingRows = normalized.filter((row) => row.status === "PENDING").length;
    const finalStatus = acceptedRows > 0 || rejectedRows > 0 || pendingRows > 0 ? "REVIEW_REQUIRED" : "COMPLETED";

    await prisma.statement.update({
      where: { id: statementId },
      data: {
        status: finalStatus,
        totalRows: normalized.length,
        acceptedRows,
        rejectedRows,
        duplicateRows,
        balanceReconciliationStatus: balanceReconciliation.status,
        balanceMismatchCount: balanceReconciliation.mismatchCount,
        balanceCheckDetails: JSON.parse(JSON.stringify(balanceReconciliation)),
        processedAt: finalStatus === "COMPLETED" ? new Date() : null,
        processingStartedAt: null,
        errorMessage: null,
      },
    });
    await createNotification({
      userId,
      type: finalStatus === "REVIEW_REQUIRED" ? "STATEMENT_REVIEW" : "STATEMENT_PROCESSED",
      title: finalStatus === "REVIEW_REQUIRED" ? "Statement ready for review" : "Statement processed",
      message: finalStatus === "REVIEW_REQUIRED"
        ? `Your statement has ${normalized.length} rows ready for review. Please verify them before importing.`
        : "Your statement has been processed successfully.",
      link: "/statements",
      idempotencyKey: `statement:${statementId}:${finalStatus}`,
    }).catch((error) => console.error("Could not create statement notification:", error));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Statement processing failed.";
    await prisma.statement.updateMany({
      where: { id: statementId, userId },
      data: {
        status: "FAILED",
        errorMessage: message.slice(0, 1000),
        processingStartedAt: null,
        processedAt: new Date(),
      },
    }).catch(() => undefined);
    await createNotification({
      userId,
      type: "STATEMENT_FAILED",
      title: "Statement processing failed",
      message: `Statement processing failed: ${message.slice(0, 300)}. Open Statements to review the details and retry.`,
      link: "/statements",
      idempotencyKey: `statement:${statementId}:FAILED`,
    }).catch((notificationError) => console.error("Could not create failure notification:", notificationError));
    throw error;
  }
}
