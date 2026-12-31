# HisabPottro Backend

Production-grade REST API for **HisabPottro** built with **Node.js, Express 5, TypeScript (Strict Mode), PostgreSQL (Neon Free Tier), Prisma ORM, Zod, Decimal.js, and Cloudinary Free Tier**.

## Architecture

```text
hisabpottro-backend/
├── prisma/
│   ├── schema.prisma           # 18 PostgreSQL tables (UUID PKs, integer paisa, soft delete)
│   └── seed.ts                 # Idempotent Bangladeshi demo shop & product seed
├── src/
│   ├── config/                 # Fail-fast Zod env loader, Prisma client, Cloudinary SDK
│   ├── common/
│   │   ├── constants/          # 5-role RBAC permission matrix (owner/admin/manager/cashier/staff)
│   │   ├── errors/             # Operational AppError with Bengali user-facing messages
│   │   ├── middleware/         # Request ID, Helmet/RateLimit, JWT auth, RBAC, Zod validators
│   │   └── utils/
│   │       ├── calculations/   # Decimal.js monetary, COGS, WAC, due & stock checks
│   │       ├── apiResponse.ts  # Consistent JSON envelope
│   │       ├── audit.ts        # Database AuditLog writer
│   │       ├── crypto.ts       # bcrypt-12 hashing, SHA-256 refresh tokens, timingSafeEqual
│   │       ├── digits.ts       # Bengali-to-English digit normalization & BD phone parser
│   │       └── pagination.ts
│   ├── modules/
│   │   ├── health/             # DB readiness check
│   │   ├── auth/               # Shop signup, password + PIN login, refresh rotation, logout
│   │   ├── shops/              # Profile, settings, logo cleanup, audit logs
│   │   ├── users/              # Staff CRUD, RBAC role updates, credential rotation
│   │   ├── media/              # Signed Cloudinary upload params scoped to shop folder
│   │   ├── products/           # Categories, brands, products, variants, bulk price, CSV
│   │   ├── inventory/          # Derived stock ledger, low stock, valuation, adjustment
│   │   ├── parties/            # Customers (khata), suppliers (payments), ledger balances
│   │   ├── sales/              # Atomic POS checkout & partial/full sale returns
│   │   ├── purchases/          # Atomic supplier purchases, WAC cost update, returns
│   │   ├── expenses/           # Expense categories & expense cashbook sync
│   │   ├── cashbook/           # Multi-method cash accounts summary & entries
│   │   └── reports/            # Dashboard KPIs, 7-day chart series, P&L breakdown
│   ├── tests/                  # Calculation unit tests & Supertest security suite
│   ├── app.ts                  # Express application factory
│   └── index.ts                # HTTP server with graceful SIGINT/SIGTERM shutdown
└── .env.example
```

## Core Financial & Security Design

1. **Integer Money & Decimal Quantities**: Monetary values are stored as integer `paisa` (`100 paisa = 1 BDT`); quantities use `Decimal(14, 4)` with `Decimal.js` server-authoritative computation. Clients cannot spoof invoice totals, stock costs, or payment status.
2. **Derived Inventory & Party Balances**: Stock is derived strictly from `stock_movements`, and customer dues / supplier payables are derived from `ledger_entries`.
3. **Authentication & Session Security**:
   - Passwords and 4-digit PINs hashed with `bcryptjs` (cost factor 12).
   - 5 failed login/PIN attempts trigger a 15-minute account lock (`423 ACCOUNT_LOCKED`).
   - Short-lived JWT access tokens (`HS256`, `15m`) carry `tokenVersion`; changing credentials or deactivating staff revokes all sessions immediately.
   - Refresh tokens are cryptographically random tokens stored hashed (`SHA-256`) with token-family tracking. Reusing a revoked refresh token revokes the entire family.
4. **Multi-Tenant Isolation & Strict Validation**: Every query filters by `req.auth.shopId` and `deletedAt: null`. All request bodies pass Zod `.strict()` schemas to prevent mass assignment.
5. **Signed Cloudinary Media**: Only server-generated signed parameters scoped to `hisabpottro/<shopId>/<folder>` are issued, and persisted URLs are restricted to `https://res.cloudinary.com/...`.

## Setup Instructions (Neon PostgreSQL + Cloudinary Free)

1. Install dependencies:
   ```bash
   pnpm install
   ```

2. Create environment file:
   ```bash
   copy .env.example .env
   ```

3. Generate two strong independent JWT secrets:
   ```bash
   node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
   ```
   Put distinct values into `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` inside `.env`.

4. Configure Neon PostgreSQL Free Tier:
   - Create a project on Neon (`neon.tech`) and copy:
     - **Pooled connection string** -> `DATABASE_URL`
     - **Direct connection string** -> `DIRECT_URL`

5. Configure Cloudinary Free Tier:
   - Copy Cloud Name, API Key, and API Secret from your Cloudinary dashboard into `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`.

6. Generate Prisma Client, push/migrate database schema, and optionally seed Bangladeshi demo data:
   ```bash
   pnpm run prisma:generate
   pnpm run prisma:migrate
   pnpm run prisma:seed
   ```

7. Run development server or tests:
   ```bash
   pnpm run dev
   pnpm test
   ```

## API Route Map (`/api/v1`)

| Prefix | Purpose |
| --- | --- |
| `/api/v1/health` | Database health check |
| `/api/v1/auth` | `/register-shop`, `/login`, `/login-pin`, `/refresh`, `/logout`, `/me`, `/change-credentials` |
| `/api/v1/shop` | Shop profile, `/settings`, `/audit-logs` |
| `/api/v1/users` | Family/staff accounts & role management |
| `/api/v1/media` | `/upload-signature`, asset delete |
| `/api/v1/products` | Categories, brands, paginated products, variants, bulk pricing, CSV import |
| `/api/v1/inventory` | Stock list, movements, valuation, adjustments |
| `/api/v1/customers` | Customer list, khata ledger, due collection |
| `/api/v1/suppliers` | Supplier list, ledger, supplier payment |
| `/api/v1/sales` | POS sales & return transactions |
| `/api/v1/purchases` | Supplier purchases & return transactions |
| `/api/v1/expenses` | Expense categories & cashbook-synced expenses |
| `/api/v1/cashbook` | Cash balances by payment method & manual entries |
| `/api/v1/reports` | `/dashboard`, `/profit-loss` |
