CREATE TABLE IF NOT EXISTS "category_rules" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "categoryId" UUID NOT NULL,
    "keyword" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "category_rules_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "category_rules_userId_keyword_key"
ON "category_rules"("userId", "keyword");

CREATE INDEX IF NOT EXISTS "category_rules_userId_categoryId_idx"
ON "category_rules"("userId", "categoryId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'category_rules_userId_fkey'
          AND conrelid = 'public.category_rules'::regclass
    ) THEN
        ALTER TABLE "category_rules"
        ADD CONSTRAINT "category_rules_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "users"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'category_rules_categoryId_fkey'
          AND conrelid = 'public.category_rules'::regclass
    ) THEN
        ALTER TABLE "category_rules"
        ADD CONSTRAINT "category_rules_categoryId_fkey"
        FOREIGN KEY ("categoryId") REFERENCES "categories"("id")
        ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
