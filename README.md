# SmartSpend

SmartSpend is a personal finance management application for tracking accounts, transactions, statement imports, dashboards and financial reports.

## Project structure

- `backend/` — Node.js, Express, TypeScript, Prisma and PostgreSQL API
- `frontend/` — React, TypeScript and Vite web application

## Local development

### Backend

1. Open a terminal in `backend/`.
2. Install dependencies with `npm install`.
3. Create a local `.env` file with the required database and application settings.
4. Run database migrations and seed categories as configured in the backend.
5. Start the API with `npm run dev`.

### Frontend

1. Open a terminal in `frontend/`.
2. Install dependencies with `npm install`.
3. Configure the frontend API base URL for your local backend.
4. Start the app with `npm run dev`.

## Security

Do not commit `.env` files, credentials, database dumps, uploaded bank statements or other private financial data.
