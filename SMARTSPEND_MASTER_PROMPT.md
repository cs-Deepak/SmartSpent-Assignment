# SMARTSPEND – MASTER PROMPT (paste this whole file to the AI)

You are a senior full-stack engineer. Your job is to make **SmartSpend** work correctly end to end: a web application that ingests bank statements, credit-card statements and payment-gateway exports (CSV, XLS/XLSX, PDF), converts them into one consistent, auditable transaction ledger, prevents double counting, and shows a spend dashboard and an editable transaction tracker.

**Priority order: financial correctness → traceability → safe handling of uncertainty → working end-to-end flow → UI polish.** A beautiful dashboard with a wrong number is a failure. Every number on screen must be explainable down to the source file and row.

---

## 0. Existing project (do NOT blindly rewrite)

A monorepo already exists. Inspect it first.

```
SmartSpend/
├── backend/   Node.js + TypeScript, Prisma (prisma.config.ts, generated client), src/, tests/, uploads/,
│              tesseract eng.traineddata (OCR), STATEMENT_IMPORT.md, package.json
└── frontend/  Vite + React + TypeScript, src/, public/
```

**Keep the existing stack** (Node, TypeScript, Prisma, PostgreSQL, React, Vite). Do not switch frameworks or downgrade Prisma. Read `package.json`, `prisma/schema.prisma`, `prisma.config.ts`, `.env.example`, `STATEMENT_IMPORT.md`, `src/` and `tests/` before changing anything.

### Phase 0 – Audit (mandatory, do this first, before writing features)
1. Install, build and run backend and frontend. Run the existing tests. Record exactly what fails and why.
2. Upload the six fixture files from Section 15 and record what actually happens.
3. Produce a short **gap report**: for each requirement in this prompt mark ✅ works / ⚠️ partly / ❌ missing or wrong, with the file and function responsible.
4. Fix in this order: (a) data model and idempotency, (b) parsing and normalization, (c) reconciliation, (d) analytics numbers, (e) API contract, (f) frontend flows, (g) polish.
5. Keep what already works. Replace only what is wrong. Explain every replacement in one line.

Never claim something works unless you ran it. After each phase, run the tests and show the result.

---

## 1. Non-negotiable principles

1. **Money is never a float.** Store integer minor units (paise) as `BigInt` in the database. Parse with a decimal-safe routine. Serialize amounts to the API as **strings** (`"1299.00"`) or minor-unit strings. Format only at the UI edge. `0.1 + 0.2` bugs are unacceptable.
2. **Amount is stored positive; `direction` (`DEBIT`/`CREDIT`) carries the sign.** One convention everywhere. Document it.
3. **Never lose or overwrite source data.** Keep the original file, every raw row (as read), the original narration, the original date text and the source reference (file + sheet/page + row). User edits go to a `Correction` audit table with old and new value.
4. **Never silently delete or merge.** Duplicates, transfers and refunds are *linked*, not removed. Uncertain matches are shown to a human.
5. **Idempotent everywhere.** Re-uploading the same file, retrying a job, or uploading an overlapping statement must not create duplicate transactions.
6. **Deterministic first.** Parsing, normalization, reconciliation and categorization are rule-based. AI/LLM is optional and may only suggest a merchant or category. It must **never** create, change or infer an amount, date or direction.
7. **Dashboard counts only `APPROVED` transactions**, and excludes transfers. Pending/rejected rows never enter totals. The UI shows the calculation rules in plain words.
8. **Fail loudly and specifically.** Every failure has a stored, human-readable reason attached to the document or row. No empty catch blocks, no "something went wrong".

---

## 2. Architecture

Separate **ingestion/parsing** from **transaction management APIs**.

```
backend/src/
  config/            env validation (zod): DATABASE_URL, UPLOAD_DIR, MAX_UPLOAD_MB, OCR_ENABLED
  db/                prisma client singleton
  modules/
    documents/       upload controller, document service, status machine
    ingestion/
      readers/       csvReader, xlsxReader, pdfReader, ocrReader  -> RawTable { rows[], preamble, refs }
      formats/       *.json or *.ts layout configs (one per bank/card/gateway) + generic fallback
      detector.ts    header-row + layout detection
      parseRows.ts   RawRow -> NormalizedCandidate
      normalize/     date.ts, amount.ts, merchant.ts, account.ts
      pipeline.ts    orchestration inside ONE database transaction
    categorization/  rules, aliases, keyword list, learning
    reconciliation/  duplicates, transfers, refunds
    transactions/    list/filter/search/edit/bulk/export/review
    analytics/       summary queries
    matches/         list + resolve
  jobs/              job runner (DB-backed queue or BullMQ), retry with backoff
  middleware/        error handler, request id, validation
  tests/             unit + integration + fixtures
```

Processing is **asynchronous**: the upload endpoint registers files and returns `202` immediately; a worker processes them; the UI polls document status. Jobs are retry-safe (Section 7).

**Extensibility test (must pass):** adding a fourth statement format means adding **one config file** (header aliases + amount mode + date hints). No change to the transaction, analytics, API or UI code.

---

## 3. Data model (Prisma, PostgreSQL)

Adapt to the existing schema; keep names if they exist, but every constraint below must exist.

```prisma
enum DocStatus { UPLOADED QUEUED PROCESSING PARSED FAILED }
enum DocType { BANK_STATEMENT CREDIT_CARD_STATEMENT PAYMENT_EXPORT UNKNOWN }
enum Direction { DEBIT CREDIT }
enum TxnType { DEBIT CREDIT TRANSFER REFUND }          // derived classification
enum ReviewStatus { PENDING APPROVED REJECTED }
enum RowStatus { TRANSACTION SKIPPED ERROR }
enum MatchKind { TRANSFER REFUND DUPLICATE }
enum MatchStatus { AUTO SUGGESTED CONFIRMED REJECTED }

model Document {
  id            String   @id @default(uuid())
  filename      String
  sha256        String   @unique          // same bytes can never be registered twice
  storedPath    String
  mimeType      String
  sizeBytes     Int
  docType       DocType  @default(UNKNOWN) // user may override
  formatName    String?                   // detected layout
  accountName   String?                   // MASKED, e.g. "HDFC Bank ••3317"
  status        DocStatus @default(UPLOADED)
  error         String?
  attempts      Int      @default(0)
  createdAt     DateTime @default(now())
  rows          RawRow[]
  transactions  Transaction[]
}

model RawRow {
  id          Int      @id @default(autoincrement())
  documentId  String
  rowRef      String                      // "row 12" | "Transactions!row 7" | "p2:t1:r5"
  page        Int?
  rowNumber   Int
  cells       Json                        // exactly as read
  status      RowStatus
  note        String?                     // why skipped / errored
  document    Document @relation(fields: [documentId], references: [id], onDelete: Cascade)
  @@unique([documentId, rowRef])
}

model Transaction {
  id              Int      @id @default(autoincrement())
  publicId        String   @unique @default(uuid())   // stable external id
  fingerprint     String   @unique                    // idempotency key (Section 7)
  documentId      String
  rawRowId        Int
  sourceRef       String                              // "file.pdf · p2:t1:r5"
  txnDate         DateTime? @db.Date                  // null if unparseable (flag for review)
  dateText        String                              // original text, ALWAYS kept
  description     String                              // original narration, never edited
  merchant        String?
  amountMinor     BigInt                              // > 0
  direction       Direction
  currency        String   @default("INR")
  txnType         TxnType
  typeLocked      Boolean  @default(false)
  category        String?
  categorySource  String?                             // user|learned|transfer|merchant|keyword|none
  paymentMethod   String                              // bank_account|credit_card|payment_gateway
  accountName     String
  referenceNumber String?
  confidence      Float    @default(0)
  reviewStatus    ReviewStatus @default(PENDING)
  reviewLocked    Boolean  @default(false)            // a human decided; never auto-change
  needsReview     Boolean  @default(true)
  flags           Json     @default("[]")
  createdAt       DateTime @default(now())
  @@index([txnDate]) @@index([category]) @@index([accountName]) @@index([reviewStatus])
  // CHECK amountMinor > 0 via raw SQL migration
}

model Match {
  id        Int @id @default(autoincrement())
  kind      MatchKind
  txnAId    Int       // debit side / original purchase / earlier row
  txnBId    Int       // credit side / refund / later row
  status    MatchStatus
  score     Float
  reason    String
  @@unique([kind, txnAId, txnBId])
}

model CategoryRule { id Int @id @default(autoincrement()) key String @unique category String createdAt DateTime @default(now()) }
model Correction   { id Int @id @default(autoincrement()) txnId Int field String oldValue String? newValue String? at DateTime @default(now()) @@index([txnId]) }
```

Add the `CHECK (amount_minor > 0)` constraint in a SQL migration. Provide migrations (`prisma migrate`), and a seed script that loads the category list.

**Categories:** Food & Dining, Travel & Transportation, Shopping, Entertainment, Utilities & Bills, Healthcare, Subscriptions, Rent & Housing, Financial Charges, Cash Withdrawals, Transfers, Income, Others. Users may add custom categories.

---

## 4. Upload workflow (state machine and screens)

```
UPLOADED → QUEUED → PROCESSING → PARSED
                              ↘ FAILED (reason stored, retry button)
```

1. **Upload.** `POST /documents` (multipart, many files). For each file: validate extension and MIME (csv, tsv, txt, xls, xlsx, pdf), enforce a size limit, compute **SHA-256**. If the hash exists → return the existing document with `duplicate: true` and **do not** reprocess. Otherwise store the file under `UPLOAD_DIR` with a sanitized name (no path traversal), create a `Document`, enqueue a job, return `202`.
2. **Identify.** Detect document type and layout (Section 5). The user may override `docType` in the UI.
3. **Extract.** Read rows/tables. Persist **every** row as `RawRow` with status `TRANSACTION`, `SKIPPED` (with reason) or `ERROR` (with reason).
4. **Normalize.** Map each transaction row to the common model (Section 6).
5. **Preview before commit.** The user can open a document and see the extracted rows and the transactions it produced, with parse errors and row-level validation issues, before anything affects the dashboard. Default behaviour: confident, unflagged rows are auto-approved; everything else waits in the review queue. Provide a setting/endpoint for **strict preview mode** (all rows stay `PENDING` until `POST /documents/:id/commit`).
6. **Reconcile + categorize** (Sections 8, 9). Runs after every document, over the whole ledger.
7. **Review.** Human resolves low-confidence categories, suspected duplicates, weak refund/transfer matches, unparseable dates.
8. **Analyze.** Dashboard and tracker read only approved data.

The UI must show per document: filename, detected layout, masked account, status badge, counts (`transactions / skipped / errors`), the failure reason, and buttons: *Preview transactions*, *View skipped/errors*, *Retry/Reprocess*.

---

## 5. Parsing (schema-agnostic ingestion)

### 5.1 Readers (file → rows of text cells + a source reference)
- **CSV/TSV/TXT:** detect encoding (UTF-8 with BOM, then cp1252/latin-1). Detect the delimiter by counting which of `, ; \t |` splits the most lines into 3+ fields, **ignoring preamble lines** that contain no delimiter. Handle quoted fields and quoted thousands separators (`"18,000.00"`).
- **XLS/XLSX:** read **all worksheets**; keep sheet name in the row reference. Handle real Excel dates and numeric cells (do not stringify numbers through float formatting; use the cell's decimal representation). Ignore empty rows. Cover/summary sheets must not produce transactions.
- **PDF (text layer):** extract text items with coordinates (`pdfjs-dist`) and rebuild tables by clustering x-positions into columns and y-positions into rows; join wrapped narration lines into the previous row. Keep `page`, table and row index in the reference (`p2:t1:r5`). Capture page-1 free text as `preamble` (used for the account number).
- **PDF (scanned) / OCR fallback:** only if no text layer is found, rasterize pages and run Tesseract (`eng.traineddata` is already in the repo). Mark every OCR-derived transaction `confidence ≤ 0.5` and `needsReview = true`. Never auto-approve OCR rows.
- Unsupported or corrupt file → document `FAILED` with a specific message.

### 5.2 Layout detection
- Scan the first ~30 rows for a header row. For each format config, score by how many canonical fields (`date, description, debit, credit, amount, drcr, reference`) match header aliases (normalize: lower-case, collapse spaces, allow suffix like `(INR )`). Highest score wins; ties go to the more specific config; a **generic fallback** config has broad aliases.
- Required to accept a layout: `date` + `description` + (`amount` or both `debit` and `credit`).
- If nothing matches: `FAILED` with "No known statement layout found. Add a format config." (Never guess columns by position.)

Example config (one file per layout):
```json
{ "name": "hdfc_bank", "docType": "BANK_STATEMENT", "paymentMethod": "bank_account", "currency": "INR",
  "accountDefault": "HDFC Bank",
  "columns": { "date": ["date"], "description": ["narration"], "debit": ["withdrawal amt"],
               "credit": ["deposit amt"], "reference": ["chq/ref no"] },
  "creditValues": ["cr","credit","refund"], "negativeIs": "debit" }
```
Ship configs for: HDFC Bank (separate Withdrawal/Deposit), ICICI Bank (`Transaction Remarks`, `Withdrawal Amount (INR )`), SBI Card (`Amount (Rs.)` with `D`/`C` suffix), Axis Bank (`Tran Date | PARTICULARS | DR | CR`), a payment gateway (`Created At | Notes | Amount | Type | Payment ID`), plus the generic fallback covering these three required shapes:

| Statement A | `Date | Description | Withdrawal | Deposit` |
|---|---|---|
| Statement B | `Transaction Date | Narration | Debit Amount | Credit Amount` |
| Statement C | `Txn Date | Particulars | Amount | Dr/Cr` |

### 5.3 Row interpretation rules
- **Amount modes:** (a) separate debit/credit columns — a `0.00` in the unused column is *not* an amount; (b) single `Amount` + `Dr/Cr` column (map values via `creditValues`); (c) suffix `Cr`/`Dr`/`C`/`D` on the amount (`1,299.00 D`, `500.00C`); (d) signed amount using `negativeIs`; (e) parentheses `(99.99)` = negative.
- **Number formats:** `1,25,000.00` (Indian grouping), `125,000.00`, `₹`, `Rs.`, `INR`, trailing minus. Convert via a decimal-safe parser to paise. Reject (row `ERROR`) anything that cannot be parsed; never coerce to 0.
- **Dates:** support `dd/mm/yy`, `dd/mm/yyyy`, `dd-mm-yyyy`, `dd-Mon-yy`, `yyyy-mm-dd`, ISO timestamps, Excel date serials/objects. **Day-first** for numeric dates (state this assumption). Validate calendar correctness (`31/02` is invalid). If a date cannot be parsed, keep `dateText`, set `txnDate = null`, flag the row, and send it to review. Do not drop it.
- **Non-transaction rows** are `SKIPPED` with a reason, not errors: opening/closing balance, brought/carried forward, total, previous balance, total/minimum amount due, payment due, statement summary, repeated header rows on later pages, blank rows.
- **Account masking:** find the account/card number in the preamble (`Account No: XXXXXXXX3317`, `Account: 0987XXXX5521`, `Card No: XXXX XXXX XXXX 7733`) and store **only the last 4 digits** as `"<Bank> ••3317"`. Never store or display full numbers.
- **Reference number:** from the reference column when present.
- **Currency:** from config or a currency column/symbol; stored per transaction. If multiple currencies appear, never add them together without explicit exchange-rate handling (optional bonus; otherwise show per-currency totals).

---

## 6. Normalized transaction (what the UI and API see)

`transaction_id (publicId), transaction_date (+ original date text), description (original), merchant (normalized), amount (decimal string), direction, currency, transaction_type (debit/credit/refund/transfer), category (nullable until classified), payment_method, account_name (masked), reference_number, source_document (document id + row/page reference), confidence_score, review_status, flags[]`.

`merchant` is derived: alias table first (`AMZN`, `AMAZON PAY`, `AMAZON.IN` → `Amazon`), otherwise a cleaned version of the first meaningful words of the narration after stripping channel prefixes (`UPI/`, `POS/`, `ACH/`, `NEFT`, `IMPS`, `REV/`). The original narration stays untouched.

---

## 7. Idempotency (three layers, all required)

1. **File level:** `Document.sha256 UNIQUE`. Same bytes → same document, nothing reprocessed. Handle two concurrent identical uploads (catch unique violation, return the existing one).
2. **Row level:** `Transaction.fingerprint UNIQUE` = `sha256(accountName | isoDate-or-dateText | direction | amountMinor | normalizedDescription | occurrenceIndex)`. `occurrenceIndex` counts identical rows **within the same document** so two real identical purchases on one day stay as two transactions, while an *overlapping statement* (same account, different file) adds nothing. A skipped overlap row is stored as `RawRow` with note "already in ledger".
3. **Job level:** the entire pipeline for a document runs in **one database transaction**. A failure rolls back everything and marks the document `FAILED`; a retry starts from a clean state. `Reprocess` purges that document's transactions/raw rows/matches and runs again safely. Workers must tolerate being killed and restarted.

---

## 8. Reconciliation (the critical requirement)

> Example: the bank statement has a ₹11,583 credit-card bill payment; the card statement contains purchases that net to ₹11,583. The bill payment must **not** be counted as an additional expense.

Run after every document over all non-rejected transactions. Delete only previous `AUTO`/`SUGGESTED` matches before recomputing; **`CONFIRMED`/`REJECTED` human decisions are permanent and respected.** Rows are never deleted.

1. **Classify type.** If the narration matches transfer patterns (`credit card payment`, `card payment`, `payment received`, `self transfer`, `transfer to`, `own a/c`, `settlement`, …) → `TRANSFER`; else `DEBIT`/`CREDIT` from direction (unless `typeLocked`).
2. **Transfers / card bill payments.** Pair a `DEBIT` transfer with a `CREDIT` transfer when: different documents, same amount, dates within 5 days. If exactly one candidate → `AUTO`; several candidates → `SUGGESTED` (closest date first) and flag both for review. Both rows remain; both are excluded from income and expenses. An unmatched transfer gets a visible flag "counterpart not found yet (upload the other statement)" but stays excluded.
3. **Refunds / reversals.** A credit whose narration matches `refund|return|reversal|reversed|^REV/` is typed `REFUND` and linked to an earlier `DEBIT` with the same amount, date on/before the refund, not already refunded. Same merchant → `AUTO` and inherit the original's category; different merchant → `SUGGESTED` (review); none → flagged "refund with no matching original" (review). Refunds **reduce expenses** in the month of the refund.
4. **Duplicates across documents.** Same amount, same direction, dates within 1 day, **different documents**, narration/merchant similarity ≥ 0.4, neither a transfer → create a `DUPLICATE` match as `SUGGESTED`; hold the *later-uploaded* row as `PENDING` with flag "Possible duplicate of <source>". Resolution: *Confirm duplicate* → later row `REJECTED` (kept for audit, excluded from totals); *Keep both* → both approved.
5. **Explainability.** Every match stores `reason` and `score`. The UI shows both sides of every link and a *Reconciliation proof* panel, e.g. "Card purchases net of refunds ₹11,583.00 counted once; card bill payments ₹11,583.00 excluded ✔".

Optional bonus: partial/aggregated bill payments (one payment ↔ many purchases), recurring subscription detection, anomaly flags with an explanation.

---

## 9. Categorization (deterministic, with learning)

Order of precedence → each result carries `category`, `confidence`, `categorySource`:
1. **User-learned rule** (key = normalized merchant, else normalized narration) → 0.95
2. **Transfer pattern** → `Transfers` 0.90
3. **Merchant alias table** (SWIGGY/ZOMATO/BIGBASKET → Food & Dining; UBER/INDIAN OIL/MAKEMYTRIP → Travel & Transportation; AMAZON/MYNTRA → Shopping; NETFLIX → Subscriptions; PVR → Entertainment; JIO/BESCOM → Utilities & Bills; APOLLO → Healthcare) → 0.90
4. **Keyword rules** (salary/freelance/interest → Income; rent → Rent & Housing; ATM/WDL → Cash Withdrawals; finance charge/late fee/GST → Financial Charges; electricity/recharge/broadband → Utilities & Bills; pharmacy/hospital → Healthcare; flight/fuel/cab → Travel) → 0.80
5. Otherwise `Others` at 0.30.

**Threshold 0.75:** anything below goes to the review queue. Unknown merchants are never silently approved.

**Learning:** when a user changes a category, store a `CategoryRule` for that merchant key, apply it to all look-alike transactions that were **not** manually edited, log a `Correction`, and re-run reconciliation/commit. Support single edit, **bulk recategorize**, and custom rules/categories. The response tells the user how many other rows the rule changed.

Document the approach (rules vs ML vs LLM) in the README. If an LLM is used at all, it only proposes a category for rows below threshold; its output is clearly marked and still reviewable.

---

## 10. Review status semantics

- `PENDING`: staged/needs a decision. Excluded from totals.
- `APPROVED`: counted in analytics.
- `REJECTED`: kept for audit, excluded from totals and from matching.
- `needsReview = true` when confidence < 0.75, date unparseable, OCR-derived, in a `SUGGESTED` match, or flagged.
- `reviewLocked = true` after any human approve/reject; the system never overrides it.
- After any edit, re-run reconcile + commit so statuses stay consistent.

---

## 11. Analytics (exact formulas; all done in SQL over approved rows)

```
income   = Σ amount where status=APPROVED and type=CREDIT                 (not transfer, not refund)
expenses = Σ amount where status=APPROVED and type=DEBIT
           − Σ amount where status=APPROVED and type=REFUND
transfers_excluded = Σ amount where APPROVED, type=TRANSFER, direction=DEBIT   (shown for transparency)
net      = income − expenses
```
`GET /analytics/summary?date_from&date_to&account&payment_method&category` returns: totals, `approved_count`, `pending_count` and `pending_value`, `transfers_excluded`, `by_category`, `by_payment_method`, `by_account`, `by_merchant` (top 15), `monthly[{month, income, expenses}]` (group by `date_trunc('month')`, ignore null dates), and the textual **rules**. Category spend is net of refunds. Totals must equal the sum of what the tracker shows for the same filters.

---

## 12. API (REST, JSON, validated with zod, consistent error shape `{error:{code,message,details}}`)

| Method & path | Behaviour |
|---|---|
| `POST /documents` | multipart `files[]`, optional `docType`; `202` + per-file `{id,status,duplicate}` |
| `GET /documents`, `GET /documents/:id` | status, format, account, `rows:{transaction,skipped,error}`, error |
| `GET /documents/:id/rows?status=` | raw rows with parse status and notes (preview/audit) |
| `POST /documents/:id/reprocess` · `POST /documents/:id/commit` | idempotent re-run · approve confident rows |
| `GET /transactions` | filters `q, date_from, date_to, category, account, payment_method, transaction_type, review_status, document_id`; **server-side pagination** `limit/offset` + `total`; sorting |
| `GET /transactions/:id` | detail + raw row + corrections |
| `PATCH /transactions/:id` | `category`, `merchant`, `transactionType`, `reviewStatus` (never `description`/`amount`) |
| `POST /transactions/bulk-category` | `{ids[], category}` |
| `GET /transactions/export.csv` (and `.xlsx`) | same filters; signed amount, source ref |
| `GET /review-queue` | pending items with flags and linked match |
| `GET /matches`, `POST /matches/:id/resolve` | `{decision: confirm|reject}` |
| `GET /analytics/summary` | Section 11 |
| `GET /rules`, `POST /rules` · `GET /meta` | learned/custom rules · categories, formats, accounts, payment methods |

Use proper status codes, request validation, structured logging with a request id, and a single error-handling middleware.

---

## 13. Frontend (React + TypeScript + Vite)

Four screens, all with loading, empty and error states, keyboard accessible, responsive.

1. **Upload** – drag-and-drop + file picker, multi-file, per-file progress, live status polling (stop when nothing is processing), duplicate notice ("already uploaded, not processed again"), per-document counts, error reason, *Preview*, *Skipped/errors*, *Retry*, docType override.
2. **Review queue** – card per pending item: original narration, amount with direction, date, account, source ref, suggested category + confidence + why, flags, and the other side of any match. Actions: change category, Approve/Reject, or for matches *Confirm duplicate/match* vs *Keep both/Not a match*. Bulk "Approve all confident". Badge count in the nav.
3. **Tracker** – search (merchant/description), filters (date range, category, account/card, type, status, document), server-side pagination, inline category select and editable merchant, row-expand showing raw source row, original date text and corrections history, multi-select + bulk recategorize, **Export filtered CSV/Excel**, a visible "rule saved, applied to N others" message.
4. **Dashboard** – KPI cards (income, expenses, net, approved count, pending count and value, transfers excluded), the written calculation rules, charts (category spend, monthly income vs expenses, by payment method, by account/card, top merchants), filters (date range, account, payment method, category), and a **Reconciliation proof** panel listing linked transfers and refunds. Clicking a chart bar drills into the tracker with that filter applied.

Rules: money comes from the API as strings; format with `Intl.NumberFormat('en-IN', {style:'currency',currency:'INR'})`; never do arithmetic on floats in the browser for totals (use API values). Show debits in one colour and credits in another **and** with a sign (not colour alone). Use a data layer (React Query/SWR) with cache invalidation after edits so Review/Tracker/Dashboard stay consistent.

---

## 14. Quality bar

- **Validation & errors:** zod on every input; typed errors; no unhandled promise rejections; user-facing messages explain what to do next.
- **Security:** limit upload size/type; sanitize file names; store uploads outside the web root; never serve raw files without auth; never log full account numbers or full narrations at info level; `.env` not committed; CORS restricted.
- **Logging:** structured logs for each pipeline stage (document id, counts, durations).
- **Performance:** batch inserts, indexes as in the schema, paginate everything, process large files without loading all rows in the UI.
- **Code quality:** small modules, no giant files, no copy-pasted bank-specific `if` chains, shared types between frontend and backend where practical, ESLint + Prettier, strict TypeScript.

---

## 15. Test pack and acceptance criteria

Create `backend/tests/fixtures/` with six synthetic files (the user will supply them): `1_hdfc_bank_dec_2026.pdf` (2 pages, repeated header, opening/closing rows, Indian number format), `2_icici_bank_dec_2026.xlsx` (cover sheet + Transactions sheet, real dates/numbers, two identical Zomato rows on one day), `3_sbi_card_dec_2026.pdf` (amount with `D`/`C` suffix, summary table, total/minimum due rows), `4_axis_bank_dec_2026.csv` (semicolon delimiter, `03-Dec-26`, `Amount + Dr/Cr`, preamble), `5_payment_gateway_dec_2026.csv` (ISO timestamps, payment/refund/settlement), `6_icici_bank_overlap_15dec_to_15jan.csv` (overlapping export of file 2).

**Upload them in order 1→6. The system must produce exactly:**

| Check | Expected |
|---|---|
| All six documents | `PARSED`; layouts: hdfc_bank, icici_bank, sbi_card, generic (Axis, account `••8840`), payment_gateway, icici_bank |
| Transactions created | **61** (24 + 13 + 10 + 8 + 4 + 2) |
| Skipped rows | file 1 → 3 (opening, closing, repeated header) · file 3 → 2 (total/minimum due) · file 6 → 8 (already in ledger) |
| Approved / Pending | **55 / 6** |
| Total expenses | **₹80,475.00** |
| Total income | **₹1,29,540.00** |
| Transfers excluded (debit side) | **₹34,583.00** (11,583 card bill + 15,000 self transfer + 8,000 gateway settlement) |
| Monthly expenses | 2026-12 → ₹79,495.00 · 2027-01 → ₹980.00 |
| Matches | TRANSFER ×3 `AUTO`, REFUND ×4 `AUTO` (Amazon 3,499 · Myntra 3,899 · Axis PVR 1,350 · Decathlon 3,250), DUPLICATE ×1 `SUGGESTED` (Uber 275, ICICI vs gateway) |
| Review queue (6) | QX TRADERS 1,999 · SPOTIFY 119 · SPLITWISE credit 2,000 · Uber 275 (possible duplicate) · DECATHLON SPORTS 3,250 and its RETURN 3,250 |
| Card proof | SBI purchases ₹15,482 − refund ₹3,899 = **₹11,583** = bank bill payment; spend counted once |
| Category totals | Rent 22,000 · Travel 15,970 · Food 14,030.40 · Cash 13,000 · Shopping 4,999 · Healthcare 4,190 · Utilities 3,338 · Entertainment 2,100 · Subscriptions 649 · Financial Charges 198.60 |

**Behavioural acceptance tests (write them as automated tests):**
1. Upload the same file twice (and a renamed copy) → `duplicate:true`, no new transactions.
2. Reprocess a document twice → transaction count unchanged.
3. Upload file 6 before file 2 → same totals (only which rows are skipped changes).
4. Upload gateway (5) before ICICI (2) → same totals (only which Uber row is pending changes).
5. Confirm the Uber duplicate → totals unchanged; "Keep both" → expenses +₹275.
6. Recategorize QX TRADERS to Shopping → leaves the review queue, expenses +₹1,999, rule saved, a second QX row (if any) updated.
7. Approve Splitwise credit → income +₹2,000.
8. Add one JSON config for an unseen layout (`Posting Dt | Remarks | Money Out | Money In`) → file fails before the config and parses after, with zero code changes.
9. Corrupt/empty/unsupported file → `FAILED` with a clear message, no partial transactions left behind.
10. Unit tests: amount parser (`1,25,000.50`, `(99.99)`, `₹ 10.10 Cr`, `1,299.00 D`, `500.00C`, `0.30`), date parser (all formats, `31/02` invalid), delimiter sniffing with preamble, repeated-header skip, fingerprint occurrence logic, analytics formulas, reconciliation edge cases.

---

## 16. Common mistakes to avoid (these usually break this kind of project)

- Using JavaScript `number` for money, or `parseFloat` on amounts.
- Counting card bill payments, self-transfers or gateway settlements as expenses; counting refunds as income.
- Dashboard including `PENDING`/`REJECTED` rows, or numbers that differ from the tracker.
- Treating `0.00` in the unused debit/credit column as a real amount, or treating `D`/`C` suffixes as part of the number.
- Reading only the first worksheet, or parsing cover/summary sheets as transactions.
- Delimiter detection thrown off by a preamble line; ignoring quoted thousands separators.
- Parsing balance/total/due rows as transactions; failing on repeated page headers in PDFs.
- Deleting duplicates instead of linking them; auto-approving unknown merchants or OCR rows.
- Deduping on date+amount alone (drops genuine repeat purchases) or not deduping overlapping statements.
- Non-idempotent jobs: retry after a crash creating a second copy.
- Overwriting the original narration/date when a user edits; no audit trail.
- Frontend that never refreshes after an edit, polls forever, or hides the failure reason.
- Silent `catch {}` blocks, and "done" claims without running the tests.

---

## 17. Deliverables

1. Working backend + frontend that pass every acceptance test above.
2. Prisma schema, migrations (including the CHECK constraint) and seed.
3. `README.md`: setup, `.env` configuration, how to run (dev + tests), architecture diagram (Mermaid), key design decisions, sign convention, day-first date assumption.
4. API reference (OpenAPI/Swagger or a concise table).
5. Explanation of duplicate detection, reconciliation and categorization logic (Sections 8–9), including how double counting is prevented while preserving both sides of a transfer.
6. Sample input files and the resulting normalized output (CSV/JSON export).
7. **Known limitations and assumptions**, and a list of any third-party services/AI used (none required).

## 18. How you must work

1. Start with the **Phase 0 audit** and show the gap report. Then propose a short ordered plan.
2. Implement in small steps; after each step run the build and tests and report real output.
3. Prefer fixing/refactoring existing modules over rewriting; justify any replacement.
4. If a requirement is ambiguous, choose the safest financial interpretation, state the assumption in the README, and continue. Ask me only if you are truly blocked.
5. Finish with a **Definition of Done** checklist: every item in Sections 1–15 marked pass/fail with evidence (test names, screenshots or API responses). Do not mark anything done that you did not run.

---

### Appendix – if something still does not work, send the AI this

> "Here is the failing behaviour: [what I did → what I expected → what happened]. Here are the backend logs, browser console errors, the `Document.error` value, and the `RawRow` records for that file. Find the root cause (not just the symptom), fix it, add a regression test, and re-run the full acceptance suite."
