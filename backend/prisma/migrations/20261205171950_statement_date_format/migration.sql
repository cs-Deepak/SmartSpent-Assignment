-- CreateEnum
CREATE TYPE "StatementDateFormat" AS ENUM ('DMY', 'MDY', 'YMD');

-- AlterTable
ALTER TABLE "statements" ADD COLUMN     "dateFormat" "StatementDateFormat" NOT NULL DEFAULT 'DMY';
