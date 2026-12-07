# SmartSpend

**SmartSpend** is a personal finance management and statement-analysis application. It helps users bring bank and credit-card activity into one place, review imported transactions, organize spending, reconcile transfers and refunds, and understand their financial activity through dashboards and reports.

> **Project type:** Full-stack hiring assignment
> **Frontend:** React, TypeScript, Vite
> **Backend:** Node.js, Express, TypeScript
> **Database:** PostgreSQL with Prisma ORM

---

## Table of contents

- [The problem](#the-problem)
- [How SmartSpend solves it](#how-smartspend-solves-it)
- [Main features](#main-features)
- [Statement-import workflow](#statement-import-workflow)
- [Financial correctness and safeguards](#financial-correctness-and-safeguards)
- [Architecture](#architecture)
- [Technology stack](#technology-stack)
- [Repository structure](#repository-structure)
- [Run locally](#run-locally)
- [Environment variables](#environment-variables)
- [Database setup](#database-setup)
- [Tests and production builds](#tests-and-production-builds)
- [Deployment overview](#deployment-overview)
- [API overview](#api-overview)
- [Security and privacy](#security-and-privacy)
- [Current limitations and production considerations](#current-limitations-and-production-considerations)

---

## The problem

Personal financial information is often spread across multiple bank accounts, credit cards and statement files. Each institution may use a different document layout and terminology.

For example, one statement may contain separate **Withdrawal** and **Deposit** columns, another may use **Debit Amount** and **Credit Amount**, while a third may provide a single amount with a **Dr/Cr** indicator. Dates, descriptions, account identifiers and balance conventions can also vary.

Combining these files manually creates several risks:

1. **Inconsistent formats:** CSV, Excel and PDF statements do not share one standard structure.
2. **Incorrect extraction:** Wrapped PDF rows, blank rows, headers and summary lines can be mistaken for transactions.
3. **Ambiguous dates:** A value such as `03/04/2026` can mean different dates depending on the source format.
4. **Wrong account mapping:** A statement can be associated with the wrong saved account if institution or account details are assumed.
5. **Duplicate transactions:** The same activity may appear in repeated uploads or across different account statements.
6. **Incorrect categorization:** Merchant descriptions are inconsistent, incomplete or unfamiliar.
7. **Double-counted spending:** A credit-card purchase and the bank transfer used to pay that card bill can be counted twice.
8. **Misleading totals:** Refunds, reversals and internal transfers need different treatment from ordinary income and expenses.

The central engineering problem is therefore not simply reading files. It is converting heterogeneous financial documents into a consistent, reviewable and trustworthy transaction ledger.

## How SmartSpend solves it

SmartSpend uses a staged ingestion workflow:

**Upload → Detect → Extract → Normalize → Validate → Review → Categorize and reconcile → Import → Analyze**

- Each uploaded statement is handled independently.
- Source-specific extraction produces a common transaction representation.
- Original row data is retained for review and traceability.
- Ambiguous account/date details and uncertain classifications are surfaced instead of silently guessed.
- Duplicate candidates, transfers, refunds and reversals receive separate handling.
- Only eligible, accepted rows are imported into the transaction ledger.
- Dashboard and report calculations use the imported financial records with transfer/refund rules applied.

This separation keeps document parsing, financial rules, user review and analytics from becoming one tightly coupled operation.

## Main features

### 1. User authentication
- Account registration and sign-in.
- Password visibility and password-strength feedback in the authentication UI.
- Authenticated API routes use bearer access tokens.

### 2. Accounts
- Manage financial accounts and credit-card accounts.
- Store institution name, account type, currency and optional last-four account identifier.
- Associate statements and transactions with the relevant account.

### 3. Multi-file statement upload
- Upload supported CSV, XLS, XLSX and PDF statements.
- Upload multiple files in one workflow.
- Detect institution/provider, masked account suffix and date format independently for each file where possible.
- Match detected institution/account hints against saved accounts.
- Ask for confirmation when the system cannot safely determine the correct account or date format.

### 4. Transaction extraction and review
- Extract transaction rows from supported statement formats.
- Normalize dates, descriptions, amounts and transaction direction.
- Keep raw source row data for audit and correction.
- Review pending, accepted, rejected and duplicate rows.
- Correct supported row fields before import.
- Track statement processing status and errors.

### 5. Categorization
- Apply deterministic merchant/category rules.
- Support user-defined category keywords.
- Keep unknown or uncertain merchant classifications pending review rather than silently assigning an unreliable category.

### 6. Duplicate detection
- Detect repeated statement uploads for the same user using a file hash.
- Fingerprint normalized transaction rows to protect imports against duplicate records.
- Surface possible cross-account duplicates for a user decision.
- Allow the user to confirm a duplicate or explicitly keep both transactions.

### 7. Reconciliation and balance checks
- Check statement running balances when the source provides usable balance information.
- Recalculate balance checks after supported row corrections.
- Block import when a balance mismatch requires acknowledgement.
- Suggest possible cross-account transfers without automatically confirming them.
- Preserve user decisions for reconciliation.

### 8. Financial analytics
- Dashboard and reports for income and expenses.
- Refund-aware net expense calculations.
- Transfer-aware totals to avoid treating internal movement as spending.
- Transaction, account, category and notification areas in the application.

---

## Statement-import workflow

### Step 1 — Upload

The frontend sends each statement file to the backend. The backend validates the upload, stores the file using a generated identifier and records its SHA-256 hash.

A repeated file for the same user is rejected using the unique user/file-hash constraint.

### Step 2 — Detect the statement context

The system inspects each file independently for:
- Institution/provider clues.
- Masked account suffix.
- Date format.
- Recognizable transaction table structure.

Detected details are compared with the user's saved accounts. A provided account fallback is not allowed to override a conflicting detected institution.

### Step 3 — Queue processing

Statement processing is dispatched through a PostgreSQL-backed **pg-boss** job queue. The upload/process API can return HTTP 202 while parsing continues outside the original HTTP request lifecycle.

The UI can read statement status and staged rows while processing progresses.

### Step 4 — Extract and normalize rows

CSV, Excel and PDF inputs are parsed into staged import rows. The original source cells are retained in `rawData`; normalized fields include date, amount, transaction type, description and available balance.

### Step 5 — Validate and classify

Rows are checked for supported date/amount semantics, duplicate fingerprints, balance consistency and category suggestions. Unknown merchants and ambiguous credits remain pending where a safe classification cannot be made.

### Step 6 — Review

The user can inspect staged rows, correct supported fields, resolve possible duplicate decisions and acknowledge a balance mismatch with a reason when required.

### Step 7 — Import

Only validated rows marked `ACCEPTED` are imported. The import operation is transactional and uses transaction fingerprints to protect against duplicate imports.

For the detailed endpoint contract and processing rules, see [backend/STATEMENT_IMPORT.md](backend/STATEMENT_IMPORT.md).

---

## Financial correctness and safeguards

Financial data should not be silently reinterpreted just to make automation appear successful.

### Transfers are not purchases

Suppose a user buys goods worth ₹10,000 using a credit card and later pays the ₹10,000 card bill from a bank account.

- The card purchases are expenses.
- The bank debit used to pay the card bill is a transfer/settlement, not another purchase.
- The corresponding card-side payment is the other side of the movement.

Counting both the purchases and bill payment as expenses would overstate spending. SmartSpend classifies card bill payments as transfers and keeps transfer movement separate from expense totals.

### Refunds and reversals

Refunds and reversals are represented separately from ordinary income. Analytics can show gross expenses, refund totals and net expenses, so a refund reduces net spending without being misrepresented as salary or other regular income.

### Uncertain credits

A bank credit may be income, a refund, a reimbursement, a transfer or an adjustment. Ambiguous credits are held for review rather than automatically treated as income.

### Duplicate decisions

Matching only on date and amount is unsafe: two genuine purchases can have the same value on the same day. SmartSpend uses additional context and surfaces possible cross-account matches for review.

### Running balances

Where statement rows contain usable running balances, checks are performed using integer paise arithmetic with a one-paise tolerance. Inferred opening/closing values are not treated as independently extracted statement-summary values.

### Credit-card balances

Credit-card running-balance arithmetic is not guessed because statement balances can represent outstanding amounts, available credit or unbilled balances.

---

## Architecture

```text
┌─────────────────────────────────────────────────────────────┐
│                    React + TypeScript UI                    │
│ Login · Dashboard · Accounts · Statements · Transactions    │
│ Reports · Categories · Notifications · Settings             │
└──────────────────────────────┬──────────────────────────────┘
                               │ HTTP / JSON / Bearer token
                               ▼
┌─────────────────────────────────────────────────────────────┐
│                 Express + TypeScript API                    │
│ Auth · Accounts · Transactions · Statements · Analytics     │
│ Categories · Notifications · Validation                     │
└───────────────┬─────────────────────────────┬───────────────┘
                │                             │
                ▼                             ▼
┌──────────────────────────────┐  ┌────────────────────────────┐
│ PostgreSQL + Prisma          │  │ Statement processing       │
│ Users, accounts, statements  │  │ pg-boss queue + worker     │
│ staged rows, transactions    │  │ CSV / XLS(X) / PDF / OCR   │
│ categories, reconciliation   │  │ extract → validate → stage │
└──────────────────────────────┘  └────────────────────────────┘
                │                             │
                └──────────────┬──────────────┘
                               ▼
                 Review, import and analytics
```

### Backend modules

- `auth` — registration and authentication.
- `accounts` — user financial accounts.
- `transactions` — transaction operations and reconciliation endpoints.
- `documents` — statement upload, processing, staging, review and import.
- `analytics` — dashboard/report aggregates.
- `categories` — categories and merchant rules.
- `notifications` — user notifications.

### Data model overview

The Prisma schema includes the following core models:

| Model | Responsibility |
|---|---|
| `User` | User identity and ownership |
| `Account` | Bank, credit-card and other financial accounts |
| `Category` | Income and expense categories |
| `CategoryRule` | User-defined merchant/keyword rules |
| `Statement` | Uploaded file metadata, detection and processing status |
| `StatementImportRow` | Staged raw and normalized statement rows |
| `Transaction` | Imported financial ledger entries |
| `Reconciliation` | Suggested/confirmed/rejected transaction matches |
| `Notification` | User notifications |

Database schema and migrations are maintained under `backend/prisma/`.

---

## Technology stack

| Area | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite |
| Routing | React Router |
| UI notifications | Sonner |
| Icons | Lucide React |
| Backend runtime | Node.js |
| API framework | Express 5 |
| Backend language | TypeScript |
| Database | PostgreSQL |
| ORM and migrations | Prisma |
| Background processing | pg-boss |
| CSV parsing | csv-parse |
| Excel parsing | SheetJS (xlsx) |
| PDF extraction | pdfjs-dist |
| OCR fallback | Tesseract.js |
| File inspection | file-type |
| Validation | Zod |
| Authentication | JSON Web Tokens and bcryptjs |
| Frontend hosting configuration | Vercel |
| Backend hosting configuration | Render |
| Database hosting option | PostgreSQL-compatible managed database (e.g. Neon) |

---

## Repository structure

```text
SmartSpend/
├── backend/
│   ├── prisma/
│   │   ├── migrations/
│   │   ├── schema.prisma
│   │   └── seed.ts
│   ├── src/
│   │   ├── config/
│   │   ├── modules/
│   │   │   ├── accounts/
│   │   │   ├── analytics/
│   │   │   ├── auth/
│   │   │   ├── categories/
│   │   │   ├── documents/
│   │   │   ├── notifications/
│   │   │   └── transactions/
│   │   ├── generated/
│   │   ├── app.ts
│   │   ├── server.ts
│   │   └── worker.ts
│   ├── tests/
│   ├── .env.example
│   ├── STATEMENT_IMPORT.md
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── pages/
│   │   ├── components/
│   │   └── ...
│   └── package.json
├── render.yaml
├── vercel.json
└── README.md
```

---

## Run locally

### Prerequisites

- Node.js 22 or a compatible supported Node.js release.
- npm.
- PostgreSQL database.
- Git.

### 1. Clone the repository

```bash
git clone https://github.com/cs-Deepak/SmartSpent-Assignment.git
cd SmartSpent-Assignment
```

### 2. Configure the backend

```bash
cd backend
npm ci
```

Copy `.env.example` to `.env` and set values for your local PostgreSQL database and application.

### 3. Generate Prisma client and apply migrations

```bash
npx prisma generate
npx prisma migrate deploy
npm run db:seed
```

For local schema development only, use the migration workflow documented by Prisma; do not use production databases for experimental schema changes.

### 4. Start the backend

```bash
npm run dev
```

The default API port is **5000**. Health check:

```text
GET http://localhost:5000/api/health
```

By default the server starts the statement worker unless `STATEMENT_WORKER_ENABLED=false`.

### 5. Configure and start the frontend

Open a second terminal:

```bash
cd frontend
npm ci
npm run dev
```

The frontend reads `VITE_API_BASE_URL` and defaults to `/api`. For local development, set it to `http://localhost:5000/api` in `frontend/.env` so requests reach the local backend.

---

## Environment variables

Backend template: [backend/.env.example](backend/.env.example)

| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` (frontend) | API base URL; defaults to `/api` when unset |
| `PORT` | API listening port (defaults to 5000) |
| `DATABASE_URL` | PostgreSQL connection string |
| `JWT_SECRET` | Secret used to sign access tokens; use a long random secret |
| `FRONTEND_URL` | Allowed frontend origin(s), comma-separated if multiple |
| `STATEMENT_WORKER_ENABLED` | Enables statement worker in the API process unless set to `false` |
| `STATEMENT_UPLOAD_DIR` | Directory used for uploaded statement files |
| `TESSERACT_LANG_PATH` | Location of Tesseract trained-data files |
| `TESSERACT_CACHE_PATH` | OCR cache directory |

Never commit real credentials. Use hosting-provider secret/environment settings for deployed services.

---

## Database setup

- PostgreSQL is the database provider.
- Prisma schema is in `backend/prisma/schema.prisma`.
- Migration files are in `backend/prisma/migrations/`.
- Default categories are seeded by `backend/prisma/seed.ts`.
- The Render blueprint runs `prisma migrate deploy` and the category seed in its pre-deploy command.

The schema uses relational constraints, indexes and unique keys for ownership, statement file identity, import-row identity and transaction fingerprints. Review the actual Prisma schema and migrations when changing data structures.

---

## Tests and production builds

Run backend unit tests:

```bash
cd backend
npm test
```

Build the backend:

```bash
npm run build
```

Build the frontend:

```bash
cd frontend
npm run build
```

Run the isolated statement-import end-to-end suite from `backend/`:

```bash
npm run test:e2e:bootstrap
npm run test:e2e:statements
```

The E2E bootstrap is designed to refuse non-local database hosts and uses a dedicated test database with synthetic fixtures. Read the scripts and [backend/STATEMENT_IMPORT.md](backend/STATEMENT_IMPORT.md) before running tests. Never point test scripts at a production database.

Test coverage should be expanded whenever a parser, financial rule, migration or import workflow changes. A passing build proves compilation, not financial correctness; keep unit and end-to-end tests in the submission verification process.

---

## Deployment overview

The repository includes deployment configuration for:

### Frontend — Vercel
- Root directory: `frontend`.
- Build command: `npm run build`.
- Output directory: `dist`.
- Configure the frontend API base URL to the deployed backend origin.

### Backend — Render
The root `render.yaml` defines:
- Backend root directory: `backend`.
- Install/build command including Prisma client generation and TypeScript build.
- Pre-deploy database migrations and default-category seed.
- API health-check path: `/api/health`.
- Persistent disk mounted at `/var/data` for statement uploads and OCR cache.
- Environment variables for database connection, frontend origin and worker configuration.

The persistent volume is important because uploaded financial documents must not be stored only on an ephemeral application filesystem.

### Database
Use a managed PostgreSQL database and configure its connection string as `DATABASE_URL` in the backend hosting environment.

> Deployment files describe the intended deployment setup. Verify the live service settings, environment variables, migrations and health checks in the hosting dashboards before treating a deployment as production-ready.

---

## API overview

All application API routes are mounted under `/api`.

| Base path | Purpose |
|---|---|
| `/api/health` | Service health check |
| `/api/auth` | Registration and authentication |
| `/api/accounts` | Account management |
| `/api/transactions` | Transaction operations and reconciliation |
| `/api/statements` | Statement upload, processing, review and import |
| `/api/analytics` | Dashboard and report data |
| `/api/categories` | Categories and categorization rules |
| `/api/notifications` | User notifications |

Statement processing endpoints and payloads are documented in [backend/STATEMENT_IMPORT.md](backend/STATEMENT_IMPORT.md). Protected endpoints require a Bearer access token.

---

## Security and privacy

Financial statements contain sensitive personal information. Treat uploaded documents and extracted rows as private data.

- Never commit `.env` files, JWT secrets, database credentials or API tokens.
- Never commit real bank statements, customer data, database dumps or production logs.
- Keep uploads in a private, access-controlled persistent storage location.
- Enforce user ownership checks on account, statement and transaction access.
- Validate uploaded file type, size and processing state on the backend.
- Avoid logging full account numbers, credentials or unnecessary financial details.
- Use HTTPS for deployed frontend/API traffic.
- Protect database backups and persistent storage.
- Review retention and deletion requirements before handling real customer data.

---

## Current limitations and production considerations

- PDF table extraction and OCR are layout-sensitive. Low-confidence or unsupported documents may need manual handling.
- Institution detection depends on recognizable document text and supported patterns. Validate bank-specific templates using anonymized samples before claiming universal bank support.
- Scanned PDF OCR fallback is English-oriented in the current documented pipeline.
- Ambiguous dates and uncertain transaction classifications intentionally require review.
- Cross-account transfer matches are suggestions until the user confirms them.
- Credit-card running-balance arithmetic is not inferred where statement semantics are unclear.
- Production deployment should include monitoring, backups, rate limiting, upload malware scanning, alerting and a documented data-retention policy.

These safeguards are intentional: a financial application should prefer a visible review requirement over silently importing incorrect financial data.

---

## Assignment focus

The project addresses the main engineering areas of a statement-analysis and personal-finance workflow:

- Document parsing accuracy.
- Data normalization and database design.
- Transaction categorization.
- Spend analysis and dashboard calculations.
- Duplicate detection and reconciliation.
- API and backend architecture.
- UI/UX and usability.
- Code quality, testing and documentation.

The most important design goal is **financial correctness with traceability**: every imported transaction should be reviewable against its source, and uncertain data should not silently distort the user's financial picture.
