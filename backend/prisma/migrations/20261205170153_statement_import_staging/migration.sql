-- CreateEnum
CREATE TYPE "ImportRowStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'DUPLICATE', 'IMPORTED');

-- AlterEnum
ALTER TYPE "StatementStatus" ADD VALUE 'REVIEW_REQUIRED';

-- AlterTable
ALTER TABLE "statements" ADD COLUMN     "acceptedRows" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "duplicateRows" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "rejectedRows" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "totalRows" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "statement_import_rows" (
    "id" UUID NOT NULL,
    "statementId" UUID NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "rawData" JSONB NOT NULL,
    "normalizedDate" TIMESTAMP(3),
    "amount" DECIMAL(14,2),
    "transactionType" "TransactionType",
    "description" TEXT,
    "balance" DECIMAL(14,2),
    "fingerprint" TEXT,
    "status" "ImportRowStatus" NOT NULL DEFAULT 'PENDING',
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "statement_import_rows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "statement_import_rows_statementId_status_idx" ON "statement_import_rows"("statementId", "status");

-- CreateIndex
CREATE INDEX "statement_import_rows_fingerprint_idx" ON "statement_import_rows"("fingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "statement_import_rows_statementId_rowNumber_key" ON "statement_import_rows"("statementId", "rowNumber");

-- AddForeignKey
ALTER TABLE "statement_import_rows" ADD CONSTRAINT "statement_import_rows_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "statements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
