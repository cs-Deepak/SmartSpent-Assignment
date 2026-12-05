-- CreateEnum
CREATE TYPE "BalanceReconciliationStatus" AS ENUM ('NOT_CHECKED', 'MATCHED', 'MISMATCH', 'OVERRIDDEN');

-- CreateEnum
CREATE TYPE "RowBalanceStatus" AS ENUM ('NOT_AVAILABLE', 'MATCHED', 'MISMATCH', 'UNVERIFIABLE');

-- AlterTable
ALTER TABLE "statement_import_rows" ADD COLUMN     "balanceDifference" DECIMAL(14,2),
ADD COLUMN     "balanceStatus" "RowBalanceStatus" NOT NULL DEFAULT 'NOT_AVAILABLE';

-- AlterTable
ALTER TABLE "statements" ADD COLUMN     "balanceCheckDetails" JSONB,
ADD COLUMN     "balanceMismatchCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "balanceReconciliationStatus" "BalanceReconciliationStatus" NOT NULL DEFAULT 'NOT_CHECKED';
