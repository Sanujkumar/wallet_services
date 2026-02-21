# 🏦 Dino Ventures — Internal Wallet Service

A production-grade, double-entry ledger wallet service built with **Node.js · Express · PostgreSQL · Prisma ORM · Docker**.

---

## Table of Contents

1. [Quick Start (Docker)](#1-quick-start-docker)
2. [Local Setup (No Docker)](#2-local-setup-no-docker)
3. [Technology Choices & Rationale](#3-technology-choices--rationale)
4. [Concurrency Strategy](#4-concurrency-strategy)
5. [Idempotency](#5-idempotency)
6. [Double-Entry Ledger Architecture](#6-double-entry-ledger-architecture)
7. [Database Schema](#7-database-schema)
8. [API Reference](#8-api-reference)
9. [Example Flows (curl)](#9-example-flows-curl)

---

## 1. Quick Start (Docker)

> **Prerequisites:** Docker + Docker Compose installed.

```bash
# Clone / unzip the project
cd wallet-service

# Build + start everything (DB, migrations, seed, API)
docker compose up --build

# Service is ready at:
# http://localhost:3000/health
```

`docker compose up` does the following automatically:
1. Starts a PostgreSQL 16 container
2. Waits for DB to be healthy
3. Runs `prisma migrate deploy` (applies all migrations)
4. Runs `node scripts/seed.js` (inserts asset types, system accounts, user accounts with balances)
5. Starts the API server on port **3000**

To tear everything down (including volume):
```bash
docker compose down -v
```

---

## 2. Local Setup (No Docker)

**Prerequisites:** Node.js ≥ 18, npm, a running PostgreSQL instance.

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env and set DATABASE_URL to your Postgres connection string

# 3. Run all setup steps at once
chmod +x setup.sh && ./setup.sh

# ── OR manually step-by-step ──

# 3a. Generate Prisma client
npx prisma generate

# 3b. Apply migrations
npx prisma migrate deploy

# 3c. Seed the database
node scripts/seed.js

# 3d. Start the server
npm start          # production
npm run dev        # development (auto-reload via nodemon)
```

The server starts at `http://localhost:3000`.

### Prisma Studio (GUI for the DB)

```bash
npx prisma studio   # opens http://localhost:5555
```

---

## 3. Technology Choices & Rationale

| Layer | Choice | Why |
|-------|--------|-----|
| **Runtime** | Node.js 20 LTS | Mature ecosystem, excellent PostgreSQL drivers, widely deployed |
| **Framework** | Express.js | Minimal, flexible, huge middleware ecosystem; no magic |
| **ORM** | Prisma | Type-safe, excellent migration tooling, easy raw SQL escape hatches, great DX |
| **Database** | PostgreSQL 16 | Best-in-class ACID transactions, `SELECT FOR UPDATE`, serializable isolation, robust and battle-tested at scale |
| **Containerisation** | Docker + Compose | One-command setup, reproducible environments, production-parity locally |
| **Logger** | winston | Structured JSON logs, configurable levels, easy to forward to ELK/Datadog |

**Why PostgreSQL over MySQL / SQLite?**  
- `SELECT ... FOR UPDATE` with explicit row-level locking is essential for our concurrency model  
- Serializable isolation level is well-implemented and performant  
- `DECIMAL(20,8)` gives us precision for financial arithmetic without floating-point rounding  
- `JSONB` metadata column for flexible transaction attributes  

---

## 4. Concurrency Strategy

The wallet service must handle concurrent requests correctly — e.g. two spend requests arriving simultaneously must not both succeed if only enough funds exist for one.

### Problem: Race Condition (TOCTOU)

```
Thread A: reads balance = 100  ← checks: 100 >= 50 ✓
Thread B: reads balance = 100  ← checks: 100 >= 80 ✓
Thread A: deducts 50 → balance = 50
Thread B: deducts 80 → balance = -30  ← 💥 goes negative!
```

### Solution: Pessimistic Row-Level Locking + Serializable Transactions

Every balance-mutating operation uses a PostgreSQL transaction with `Serializable` isolation and `SELECT ... FOR UPDATE` to acquire exclusive row locks *before* reading balances:

```sql
-- Lock both wallets atomically in sorted ID order
SELECT id FROM wallets
WHERE id IN ($1::uuid, $2::uuid)
ORDER BY id
FOR UPDATE;
```

After the lock is acquired, balances are re-read inside the transaction (the "safe read"). No other transaction can modify these rows until the current transaction commits or rolls back.

### Deadlock Avoidance 🌟

A classic deadlock scenario:

```
Tx A: locks wallet-1, then tries to lock wallet-2
Tx B: locks wallet-2, then tries to lock wallet-1
→ circular wait = deadlock
```

**Solution: always lock wallets in the same globally-consistent order** (ascending UUID string sort). Since all transactions agree on the locking order, circular waits are impossible:

```js
// In wallet.service.js — lockWalletPair()
const [first, second] = [idA, idB].sort();  // deterministic order
await tx.$executeRaw`
  SELECT id FROM wallets WHERE id IN (${first}::uuid, ${second}::uuid)
  ORDER BY id FOR UPDATE
`;
```

### Transaction Settings

```js
prisma.$transaction(fn, {
  isolationLevel: 'Serializable',  // PostgreSQL prevents all anomalies
  maxWait: 5000,                   // wait up to 5s for a connection
  timeout: 10000,                  // entire tx must complete in 10s
})
```

---

## 5. Idempotency

Every write endpoint requires an `idempotencyKey` in the request body. This is a client-supplied UUID (or any unique string) that the client generates once and reuses on retries.

**How it works:**

1. Before opening the database transaction, check if a transaction with this `idempotencyKey` already exists  
2. If yes → return the original result immediately (HTTP 200)  
3. If no → proceed; the `idempotencyKey` has a `UNIQUE` constraint in the DB, so if two concurrent requests with the same key race through step 1, only one will succeed in step 3 (the other gets a unique violation, caught and returned as idempotent 200)

This guarantees **exactly-once** processing even under retries from unstable networks or load balancers.

---

## 6. Double-Entry Ledger Architecture 🌟

Instead of simply `UPDATE wallets SET balance = balance + X`, every credit is recorded as a pair of ledger entries:

```
Every transaction creates a LedgerEntry with:
  debit_wallet_id   (money leaves here)
  credit_wallet_id  (money arrives here)
  amount
  balance_before    (credit wallet's balance before)
  balance_after     (credit wallet's balance after)
```

**Benefits:**
- Complete audit trail — every cent is traceable from source to destination
- Balance can be independently verified: `SUM(credits) - SUM(debits)` on ledger entries must equal the wallet's balance column
- Immutable: ledger entries are never updated or deleted
- Supports forensic analysis, disputes, and regulatory compliance

**Three transaction flows:**

| Flow | Debit (from) | Credit (to) | Note |
|------|-------------|-------------|------|
| `TOP_UP` | Treasury wallet | User wallet | Purchase with real money |
| `BONUS` | Bonus Pool wallet | User wallet | Free credit grant |
| `SPEND` | User wallet | Treasury wallet | In-app purchase |

---

## 7. Database Schema

```
asset_types          accounts
───────────          ────────
id (PK)              id (PK)
name (unique)        username (unique)
symbol (unique)      email (unique)
description          accountType (USER | SYSTEM)
isActive             isActive

        wallets
        ───────
        id (PK)
        accountId  → accounts.id
        assetTypeId → asset_types.id
        balance (DECIMAL 20,8)
        version (optimistic lock counter)
        ← unique(accountId, assetTypeId)

transactions          ledger_entries
────────────          ──────────────
id (PK)               id (PK)
idempotencyKey (uniq) transactionId → transactions.id
type (TOP_UP|BONUS|   assetTypeId  → asset_types.id
      SPEND)          debitWalletId  → wallets.id
status                creditWalletId → wallets.id
description           amount
metadata (JSONB)      balanceBefore
completedAt           balanceAfter
```

---

## 8. API Reference

### Health

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | DB connectivity check |

### Accounts

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/accounts` | List all user accounts with wallet balances |
| GET | `/api/v1/accounts/asset-types` | List asset types |
| GET | `/api/v1/accounts/:accountId` | Get a single account |
| GET | `/api/v1/accounts/:accountId/wallets` | Get all wallets for an account |

### Wallets

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/v1/wallets/:walletId/balance` | Get current balance |
| GET | `/api/v1/wallets/:walletId/ledger` | Paginated ledger history (`?page=1&limit=20`) |
| POST | `/api/v1/wallets/:walletId/top-up` | Credit wallet (purchase flow) |
| POST | `/api/v1/wallets/:walletId/bonus` | Credit wallet (bonus/incentive flow) |
| POST | `/api/v1/wallets/:walletId/spend` | Debit wallet (spend flow) |

### Request body for write endpoints

```jsonc
{
  "idempotencyKey": "uuid-or-any-unique-string",  // required
  "assetTypeId":    "<uuid of the asset type>",    // required
  "amount":         100,                           // required, positive number
  "description":    "Optional human-readable note",
  "metadata":       { "orderId": "ORD-123" }       // optional JSON
}
```

---

## 9. Example Flows (curl)

### Step 0 — Get seeded data

```bash
# List all accounts and their wallet IDs
curl http://localhost:3000/api/v1/accounts | jq .

# List asset types
curl http://localhost:3000/api/v1/accounts/asset-types | jq .
```

Copy an `accountId` from the response, then get that account's wallet IDs:

```bash
curl http://localhost:3000/api/v1/accounts/<accountId>/wallets | jq .
```

### Step 1 — Top-Up (purchase flow)

```bash
curl -s -X POST http://localhost:3000/api/v1/wallets/<walletId>/top-up \
  -H "Content-Type: application/json" \
  -d '{
    "idempotencyKey": "topup-alice-001",
    "assetTypeId": "<goldCoinsAssetTypeId>",
    "amount": 500,
    "description": "Purchased 500 Gold Coins",
    "metadata": { "paymentRef": "pay_abc123" }
  }' | jq .
```

### Step 2 — Bonus (incentive flow)

```bash
curl -s -X POST http://localhost:3000/api/v1/wallets/<walletId>/bonus \
  -H "Content-Type: application/json" \
  -d '{
    "idempotencyKey": "bonus-alice-referral-001",
    "assetTypeId": "<goldCoinsAssetTypeId>",
    "amount": 100,
    "description": "Referral bonus"
  }' | jq .
```

### Step 3 — Spend (purchase/spend flow)

```bash
curl -s -X POST http://localhost:3000/api/v1/wallets/<walletId>/spend \
  -H "Content-Type: application/json" \
  -d '{
    "idempotencyKey": "spend-alice-sword-001",
    "assetTypeId": "<goldCoinsAssetTypeId>",
    "amount": 200,
    "description": "Bought Enchanted Sword"
  }' | jq .
```

### Step 4 — Check Balance & Ledger

```bash
# Balance
curl http://localhost:3000/api/v1/wallets/<walletId>/balance | jq .

# Full ledger history
curl "http://localhost:3000/api/v1/wallets/<walletId>/ledger?page=1&limit=10" | jq .
```

### Step 5 — Idempotency (retry the same request)

```bash
# Sending the SAME request twice returns HTTP 200 with idempotent: true
# and does NOT double-credit
curl -s -X POST http://localhost:3000/api/v1/wallets/<walletId>/top-up \
  -H "Content-Type: application/json" \
  -d '{ "idempotencyKey": "topup-alice-001", "assetTypeId": "...", "amount": 500 }' \
  | jq '.idempotent'
# → true
```

---

## Brownie-Point Features Implemented

| Feature | Status | Details |
|---------|--------|---------|
| 🌟 Deadlock Avoidance | ✅ | Wallets locked in sorted UUID order in `lockWalletPair()` |
| 🌟 Double-Entry Ledger | ✅ | Every transaction creates a `LedgerEntry` with debit/credit/balanceBefore/After |
| 🌟 Containerisation | ✅ | `Dockerfile` (multi-stage) + `docker-compose.yml` (auto-migrate + seed) |
| Concurrency safety | ✅ | `SELECT FOR UPDATE` + `Serializable` isolation |
| Idempotency | ✅ | Unique `idempotencyKey` constraint + pre-flight check |
