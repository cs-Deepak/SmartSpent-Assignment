# SmartSpend statement import pipeline

## Architecture

1. Uploads are stored under `uploads/statements` with a UUID filename. The API records a SHA-256 hash and rejects duplicate files for the same user.
2. Processing requests are placed on the PostgreSQL-backed `pg-boss` queue (`smartspend-statement-processing`). The API responds with HTTP 202; the worker processes the file outside the HTTP request lifecycle.
3. CSV/XLS/XLSX/PDF content is extracted and normalized into staging rows in `statement_import_rows`. Original source cells are retained in `rawData` for audit and review.
4. Rows are validated and fingerprinted. Duplicate transactions are staged as duplicates rather than silently imported.
5. Running balances are reconciled in integer paise, in either ascending or descending statement order. A one-paise tolerance is used. When every row has a usable movement and the first/last running balances are present, the opening balance is inferred from the first row and a calculated closing balance is compared with the final displayed balance; these are inferred values, not independently read statement-summary totals.
6. Rows are reviewed and corrected before import. Import is transactional and uses a unique transaction fingerprint to protect against duplicate imports.
7. Cross-account transfer candidates are suggested, never automatically confirmed. A user must confirm the pair before the two transactions receive a shared `transferGroupId`.

## API workflow

All endpoints require a Bearer access token.

### Upload
`POST /api/statements/upload`

Multipart fields:
- `statement`: one CSV, XLS, XLSX or PDF file (maximum 15 MB)
- `accountId`: optional account UUID

### Process
`POST /api/statements/:id/process`

JSON:
```json
{
  "accountId": "optional-account-uuid",
  "dateFormat": "DMY"
}
```

`dateFormat` accepts `DMY`, `MDY` or `YMD`; defaults to `DMY` for Indian bank exports. Response is HTTP 202. Poll `GET /api/statements/:id` for status and `GET /api/statements/:id/rows` for staged rows. Failed jobs can be retried by calling the process endpoint again.

### Review rows
- `GET /api/statements/:id/rows?page=1&limit=50&status=ACCEPTED`
- `PATCH /api/statements/:id/rows/:rowId`

The row PATCH accepts `transactionDate`, `amount`, `transactionType`, and `description`. Balance checks are recalculated after a correction.

### Acknowledge balance mismatch
`POST /api/statements/:id/confirm-balance`

JSON:
```json
{
  "acknowledgeMismatch": true,
  "reason": "Reviewed the bank statement and verified the displayed discrepancy."
}
```

A mismatch blocks import until a user explicitly acknowledges it. The user ID, timestamp and reason are retained in the statement's balance audit JSON.

### Import
`POST /api/statements/:id/import`

Only validated `ACCEPTED` rows are imported. Rows marked pending or rejected remain in staging and do not affect financial totals.

### Transfer suggestions
- `GET /api/transactions/reconciliations?status=SUGGESTED`
- `PATCH /api/transactions/reconciliations/:id` with `{"status":"CONFIRMED"}` or `{"status":"REJECTED"}`

Candidates require exact amount/currency, different accounts and a date gap of no more than five days. Suggestions are not auto-confirmed.

## Financial safeguards

- Bank credit-card bill payments are classified as `TRANSFER`, not expenses.
- Ambiguous credit-card statement credits are held as `PENDING` until reviewed (they may be refunds, card payments or adjustments).
- A transfer is excluded from income/expense totals. Confirming a cross-account match links both rows as one transfer group.
- Credit-card running-balance arithmetic is intentionally not guessed because statements may show outstanding amount, available credit or unbilled balance.
- Amount arithmetic and running-balance comparisons use integer paise to avoid floating-point rounding drift.

## Supported inputs and limits

- CSV: UTF-8, UTF-16LE and UTF-16BE; comma, semicolon, tab or pipe delimiters.
- XLS/XLSX: first ten worksheets are inspected for a recognizable transaction table.
- Text PDF: selectable-text table extraction.
- Scanned PDF: English OCR fallback, maximum 30 pages per file, with a minimum confidence threshold. Tesseract language data is cached under `uploads/ocr-cache`. Set `TESSERACT_LANG_PATH` to a pre-provisioned trained-data directory in restricted/offline deployments.
- Maximum 50,000 transaction rows and 250 PDF pages for text extraction.
- OCR and PDF table extraction remain layout-sensitive. Low-confidence or unsupported layouts fail for manual handling rather than guessing transaction values.

## Deployment notes

- Use a persistent, access-controlled volume for `uploads/`; it contains sensitive financial documents.
- Restrict filesystem access and backups, encrypt storage volumes and database backups, and configure a malware scanning step before processing uploaded files.
- Keep `DATABASE_URL` private. pg-boss creates and maintains its own `pgboss` schema in the configured PostgreSQL database.
- For local development, `npm run dev` starts the API and worker in the same process by default. For production, run the API with `STATEMENT_WORKER_ENABLED=false` and run a separate worker process using `npm run worker`. Multiple worker replicas are supported; pg-boss coordinates job claiming.
- Monitor failed pg-boss jobs and statement records in `FAILED`. The process endpoint supports retry.
- For a public production deployment, configure HTTPS, request rate limits, authentication throttling, centralized logs, backups and alerting.
- Real bank-specific PDF templates should be validated against anonymized statements from each institution before claiming support for that bank.
