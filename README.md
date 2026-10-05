# JHUB Africa Vault

Full-stack Angular and Express application for JHUB Africa asset tracking, inventory control, and component requests.

## Structure

```text
JHUB AFRICA VAULT/
├── frontend/      Angular 21, PrimeNG, Tailwind, NgRx Signal Store
├── backend/       Express, TypeScript, Prisma, PostgreSQL API
├── docker-compose.yml
└── README.md
```

## Frontend

```powershell
cd frontend
npm install
npm start
npm run build
```

The Angular app runs at `http://localhost:4300` and calls the backend through `/api`.

## Backend

```powershell
cd backend
npm install
npm run build
npm run dev
```

The API runs at `http://localhost:3000/api`.

## Database

Start the existing PostgreSQL service:

```powershell
docker compose up -d postgres
cd backend
npx prisma generate
npx prisma migrate deploy
npm run seed
```

Do not run `prisma migrate reset`, delete migrations, or create another baseline migration. Use `prisma migrate dev --name <change>` only when intentionally creating a new additive schema change during development.

Architecture: Angular frontend -> Express API -> JWT authentication -> Prisma ORM -> PostgreSQL.

## Environment variables

Set these in `backend/.env` for local development. Never commit this file or real credentials.

- `DATABASE_URL`: PostgreSQL connection string
- `JWT_SECRET`: long random signing secret
- `JWT_EXPIRES_IN`: token lifetime, such as `1d`
- `CLIENT_URL`: frontend origin, such as `http://localhost:4300`
- `PORT`: API port, normally `3000`
- Optional mail and media variables are documented by the backend environment template.

## Requests and roles

Innovators can browse assets, build a request cart, submit requests, and track request status. Administrators can manage assets and move requests through `PENDING`, `APPROVED`, `CHECKED_OUT`, `RETURNED`, or `REJECTED` using protected API endpoints.

## Tests and validation

```powershell
cd backend
npm test
npm run build
npx prisma validate
npx prisma generate
npx prisma migrate status

cd ..\frontend
npm run build
```

The development seed creates local admin and innovator accounts. Change seed credentials before using any non-development environment.

Cloudinary and mail integrations remain environment-driven and are outside the request workflow.
