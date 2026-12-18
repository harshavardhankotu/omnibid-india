# OmniBid India — Operations, Migrations & Financial Compliance Runbook

> **Compliance Notice (Professional Review Required):** Automated tax, TDS, GST invoicing, and accounting ledger outputs in OmniBid India implement standard Indian statutory rules as software defaults and **must be reviewed with a qualified Chartered Accountant (CA) / tax counsel** before production filing (GSTR-1/3B, Form 26Q, Form 16A).

---

## 1. Fail-Closed Database & Environment Configuration

- **Production Guarantee:** When `NODE_ENV=production`:
  - `DATABASE_URL` is strictly required at startup (`server/src/index.ts`). Missing/invalid configuration terminates process startup rather than starting on ephemeral state.
  - `ALLOW_MOCK_DB=true` is rejected at module initialization and health checks.
  - `GET /health` and `GET /healthz` execute live `SELECT 1` probes across both `@omnibid/db` and `server/src/db/connection.ts` and return **HTTP `503`** (`{ status: "unhealthy" }`) whenever PostgreSQL or required production keys are unavailable.
- **Local Development / Automated Tests:**
  - Set `ALLOW_MOCK_DB=true` explicitly in non-production environments when running tests without a live PostgreSQL server.
  - Never set `ALLOW_MOCK_DB=true` in staging/production `.env` or container manifests.

---

## 2. Canonical Schema & Database Migrations

`@omnibid/db` (`drizzle/src/schema/*`) is the single source of truth; `server/src/db/schema.ts` re-exports canonical tables and contains zero duplicate `pgTable` DDL. CI enforces parity via `npm run schema:check`.

### Deployment Migration Sequence

1. Take a snapshot / backup of the PostgreSQL / Supabase database before applying DDL.
2. Apply migrations in strict numerical order:
   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f drizzle/migrations/0001_canonical_schema.sql
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f drizzle/migrations/0002_payouts_ledger_security.sql
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f drizzle/migrations/rls_policies.sql
   ```
3. Verify schema integrity and RLS policies:
   ```bash
   npm run schema:check
   ```
   Confirm `users` has no `anon`/`authenticated` `SELECT` policy exposing `password_hash`, and confirm `milestone_payouts` and `ledger_entries` exist with unique constraints `uq_milestone_payouts_escrow_milestone`, `uq_milestone_payouts_payment_milestone`, `uq_milestone_payouts_idempotency_key`, and `uq_ledger_entries_idempotency_line`.

### Rollback Guidance

- Before rolling back code, keep additive tables (`milestone_payouts`, `ledger_entries`) intact so historical payout states and journal audit trails are preserved.
- Only revert DDL in isolated pre-launch environments if no production payout rows exist.

---

## 3. Milestone Payout Idempotency & Reconciliation Runbook

Milestone disbursements use PostgreSQL (`milestone_payouts`) — never process-local caches or in-memory locks:

1. **Atomic Pre-Call Claim:** Before calling Razorpay `payments.transfer(...)`, the server transactionally claims a row for `(escrow_id / payment_id, milestone_number)` in `pending` state, verifies total authorized payout minus already committed/succeeded amounts (`amount_paise <= remaining_authorized_paise`), and computes a deterministic `idempotency_key`.
2. **Concurrent Multi-Instance Safety:** Duplicate concurrent calls hit PostgreSQL unique constraints:
   - Already `succeeded` -> returns idempotent success (`idempotentReplay: true`) without sending another transfer.
   - Currently `pending` / `submitted` -> reconciles against Razorpay first, or fails closed (`409` / `503`) if transfer state is indeterminate.
   - Previously `failed` (deterministic `4xx` / validation error) -> atomically increments `attempt_count` and reclaims to `pending`.
3. **Timeout / Crash Recovery (`reconciliation_required`):**
   - If the Razorpay request times out, resets, or crashes after setting `submitted`, the payout transitions to `reconciliation_required`.
   - Before any retry issues a new transfer, `claimAndExecuteDurableMilestonePayout` queries Razorpay `payments.fetchTransfers(paymentId)` / `transfers.fetch(providerTransferId)` matched by `notes.idempotencyKey` (or unique tranche reference).
   - If Razorpay already created the transfer -> reconciles row to `succeeded`, updates `released_milestones` / `milestones_completed`, and commits the balanced `ledger_entries` journal without duplicate transfer.
   - **Manual Operator Recovery:** Query rows stuck in `reconciliation_required`:
     ```sql
     SELECT id, escrow_id, payment_id, milestone_number, amount_paise, idempotency_key,
            provider_transfer_id, razorpay_payment_id, last_error, updated_at
     FROM milestone_payouts
     WHERE status IN ('reconciliation_required', 'submitted')
     ORDER BY updated_at ASC;
     ```
     Cross-check `provider_transfer_id` or `notes.idempotencyKey` inside Razorpay Dashboard -> Transfers before triggering a retry or marking `failed`.

---

## 4. VAPID & Scheduled Cron Secret Management

### Web Push VAPID Keys (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`)

- **No Static Seed:** Production startup (`validateVapidConfigForStartup`) rejects missing, placeholder, or non-P-256 keys (must decode to uncompressed 65-byte `0x04 || X || Y` public key and 32-byte EC P-256 private scalar).
- **Generate New Keypair:**
  ```bash
  npx web-push generate-vapid-keys
  ```
- **Rotation Procedure:**
  1. Generate a new P-256 keypair out-of-band (never commit to Git or log output).
  2. Update `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in the deployment secret manager and restart instances.
  3. Existing browser `PushSubscription` endpoints tied to the old public key will be re-subscribed automatically on next client visit (`subscribeToPush`).
  4. Never expose or log `VAPID_PRIVATE_KEY`.

### Scheduled Affiliate Job Authentication (`AFFILIATE_CRON_SECRET`)

- `POST /api/affiliate/autonomous-cycle` requires either an admin JWT (`requireAdmin`) OR a configured `AFFILIATE_CRON_SECRET` (`>= 24` chars) verified via `X-Cron-Timestamp` + `X-Cron-Signature` (HMAC-SHA256 over `${timestamp}:POST:/api/affiliate/autonomous-cycle`, 5-minute replay window) or timing-safe Bearer token.
- **Rotation Procedure:**
  1. Generate a 32+ byte random secret (`openssl rand -hex 32`).
  2. Update `AFFILIATE_CRON_SECRET` in both the backend host and GitHub Actions repository secrets simultaneously.
  3. Verify `.github/workflows/revenue-cron.yml` via `workflow_dispatch`.

---

## 5. Tax & Ledger Engine Rules (`shared/gstin-tds.ts`)

- **Integer-Paise Arithmetic:** All monetary computations convert INR to integer `paise` (`BigInt`) using deterministic half-up rounding (`roundHalfUpBigInt`) with zero floating-point drift.
- **GST Place of Supply:**
  - Same `stateCode` in Union Territories (`04` Chandigarh, `25` DNH&DD historical, `26` DNH&DD, `31` Lakshadweep, `35` A&N Islands, `38` Ladakh, `97` Other Territory) -> `CGST_UTGST` (9% + 9%).
  - Same non-UT `stateCode` -> `CGST_SGST` (9% + 9%).
  - Different state codes -> `IGST` (18%).
- **TDS Rules (Default Statutory Table — Configurable via `TaxRulesConfig`):**
  - Exempt below threshold (`<= ₹30,000` single contract threshold when exemption not overridden).
  - Section `194C`: `1%` Individual/HUF, `2%` Company/LLP/Firm.
  - Section `194J`: `2%` Technical/IT services, `10%` Professional/Legal consultancy.
  - Section `206AA`: `20%` escalation when `enforceSec206aa=true` and valid PAN is unavailable.
- **Balanced Double-Entry Ledger (`ledger_entries`):** Every escrow hold, milestone payout release, and refund/dispute reversal records balanced journal rows (`SUM(DEBIT) === SUM(CREDIT)` in paise) keyed by unique `idempotency_key + line_number`.
