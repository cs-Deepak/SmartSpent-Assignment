ALTER TABLE "statements"
  ADD COLUMN "detectedInstitution" TEXT,
  ADD COLUMN "detectedAccountLast4" TEXT,
  ADD COLUMN "detectedDateFormat" "StatementDateFormat",
  ADD COLUMN "detectionConfidence" DECIMAL(5,4),
  ADD COLUMN "detectionStatus" TEXT NOT NULL DEFAULT 'NEEDS_CONFIRMATION',
  ADD COLUMN "detectionDetails" JSONB;
