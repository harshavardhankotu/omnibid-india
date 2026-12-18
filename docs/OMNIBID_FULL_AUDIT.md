# OmniBid India — Full Product, Engineering, Security & UI Audit

**Audit Date:** 2026-12-18  
**Target Hypothesis:**  
> *“OmniBid helps buyers turn a real procurement need or BOQ into qualified private quotes, compare offers, award work, and track fulfillment with clear evidence and dispute handling.”*

**Truth-in-Reporting Legend:**
- **VERIFIED**: Directly observed via command output, source inspection, or passing test execution in `/app/applet`.
- **REPORTED**: Previously claimed in prior repo artifacts or external commit logs and reconciled against current workspace code.
- **UNKNOWN / UNVERIFIED**: Live production infrastructure, unpushed GitHub CI execution, live Razorpay Route settlements, and rendered Chromium pixel/layout verification (Playwright/Chromium is not installed in this container).

---

## Section A — Workspace Identification & Remediation Reconciliation

### A.1 Real Workspace, Git & Deployment Status
| Field | Verified Fact | Evidence & Notes |
|---|---|---|
| Workspace Path | `/app/applet` | Monorepo (`client`, `server`, `shared/*`, `drizzle`, `scripts`) |
| `.git` Directory | **Absent locally** | `ls -la .git` returns `No such file or directory`; changes live solely in the AI Studio workspace filesystem |
| Upstream Reference (Reported/Reconciled) | `harshavardhankotu/omnibid-india` @ `6b93635e739476db4861d83acb87d7661251457d` (`2026-12-18T02:43:11Z`) | `PHASE_2_PILOT_READINESS.md` & `AUDIT_REPORT.md` document divergence from GitHub `main` |
| Push / Deployment Status | **UNPUSHED & UNDEPLOYED** | All audit remediations, pilot safeguards, and fixes from this audit exist **only in `/app/applet`** and have **not** been pushed to GitHub `main`, run in GitHub Actions, or deployed to production |
| Runtime Environment Observed | Node dev/test mode (`ALLOW_MOCK_DB` / in-memory Vitest mock DB when `DATABASE_URL` is absent) | `tests/integration/business-logic.test.ts` (4 live Postgres tests) skips cleanly offline |

### A.2 File-by-File Verification of Claimed Remediations

| # | Claimed Fix | Status | Connected Files & Verification Evidence | Gaps Found & Fixed During This Audit |
|---|---|---|---|---|
| 1 | Fail-closed DB startup & unhealthy `/health` | **VERIFIED (Local)** | `drizzle/src/index.ts`, `server/src/db/connection.ts`, `server/src/routes/health.ts`, `server/src/app.ts` (`NODE_ENV=production` rejects `ALLOW_MOCK_DB=true`; `/health` & `/healthz` return HTTP `503` when DB probe fails) | Added real HTTP tests in `tests/api/health.test.ts` (previously an empty stub). Live PostgreSQL fail-over in deployed infra remains **UNVERIFIED**. |
| 2 | Durably idempotent milestone payouts & reconciliation | **VERIFIED (Unit/Mock)** | `drizzle/src/schema/escrow_ledger.ts` (`milestone_payouts` + unique `(escrow_id, milestone_number)`, `(payment_id, milestone_number)`, `idempotency_key`), `drizzle/migrations/0002_payouts_ledger_security.sql`, `server/src/services/escrow.service.ts` (`claimAndExecuteDurableMilestonePayout`, `reconcileRequiringPayouts`), `server/src/routes/payments.ts`, `server/src/routes/escrow.ts` | Fixed race in `payments.ts` `approve-milestone` where concurrent requests could double-increment `milestonesCompleted` (now derived transactionally from approved `work_proofs` count and requires `>= totalMilestones` before completion). Live Razorpay Route API call remains **UNVERIFIED**. |
| 3 | Sealed-bid privacy across routes, streams & aggregates | **VERIFIED (Unit/Mock)** | `server/src/lib/auction-integrity.ts`, `server/src/routes/{bids,requirements,auction,negotiations}.ts`, `server/src/services/{activity-log,requirement-alerts}.service.ts` | **Fixed 4 holes**: (a) `GET /requirements/:id/smart-match` lacked sealed-auction gate (`409` added) & filtered out `envelope_a_approved`; (b) `bids.ts` now parses both array & JSON-string `qualifiedVendorIds`; (c) `POST /auctions/:id/reveal` created/updated missing `auction_configs` rows; (d) `negotiations.ts` now restricts access to buyer/participants (`403`), blocks sealed pre-reveal negotiations (`409`), bounds counter-offers, and updates `bidsTable.bidAmount` transactionally on `"accept"`. |
| 4 | Participant-scoped GPS tracking & stop redaction | **VERIFIED (Unit/Mock)** | `server/src/routes/tracking.ts`, `client/src/pages/tracking.tsx` | Enforced on `POST /tracking/gps`, `POST /tracking/gps/stop`, `GET /tracking/gps/:requirementId`; coordinates/ETA redact on stop. |
| 5 | Shared integer-paise GST/TDS & balanced ledger | **VERIFIED (Unit/Audit)** | `shared/gstin-tds.ts`, `server/src/lib/gstin-tds.ts`, `client/src/lib/gstin-tds.ts`, `server/src/services/ledger.service.ts`, `drizzle/migrations/0002_payouts_ledger_security.sql` | **Fixed drift**: `auction.ts` Draft PO HTML and `requirement-detail.tsx` (`calculateEscrowBreakdown`) now both invoke canonical `calculateUnifiedTaxAndEscrow` (`sector`, `buyerStateCode`, `providerStateCode`, `providerGstinOrPan`) and remove hardcoded `"36ABCDE1234F1Z5"` GSTIN fallback. |
| 6 | Authenticated affiliate cron | **VERIFIED (Local)** | `server/src/middlewares/auth.ts` (`requireAdminOrCronSecret`), `server/src/routes/affiliate.ts`, `.github/workflows/revenue-cron.yml` | Verified via `audit_10_remediations.test.ts`; live GitHub workflow dispatch remains **UNVERIFIED**. |
| 7 | Canonical schema & versioned migrations | **VERIFIED (Local)** | `drizzle/src/schema/*`, `server/src/db/schema.ts` (strict re-export), `drizzle/migrations/{0001_canonical_schema,0002_payouts_ledger_security,rls_policies}.sql`, `scripts/check-schema-sync.ts` (`npm run schema:check`) | Schema sync passes; migrations have **not** been executed against a live staging/prod PostgreSQL database. |
| 8 | Notification ownership enforcement | **VERIFIED (Unit/Mock)** | `server/src/routes/notifications.ts` (`and(eq(userId, ...), inArray(id, ...))` + UUID validation), `drizzle/src/mock-db.ts` | Verified by unit test; prevents cross-user mark-read IDOR. |
| 9 | Production VAPID configuration | **VERIFIED (Local)** | `server/src/services/auto-bootstrap.ts` (EC P-256 validation, rejects missing/seed keys in `NODE_ENV=production`) | Production boot behavior verified in unit tests; live Web Push delivery **UNVERIFIED**. |
| 10 | Pilot safeguards & `PHASE_2_PILOT_READINESS.md` | **VERIFIED & RECONCILED** | `docs/PHASE_2_PILOT_READINESS.md`, `tests/unit/pilot_safeguards.test.ts`, `.github/workflows/production.yml` | Scoped CI dependency audit (`bun audit --prod --audit-level=critical` + warning-only `--prod`), expanded `pilot_safeguards.test.ts` with 4 new E2E safeguard suites, fixed frontend/backend pilot honesty issues, and reconciled pilot doc. |

---

## Section B — Product & Feature Connection Map

### B.1 Core Procurement Loop vs. Adjacent Modules

1. **Core Loop (Hyderabad Pilot Wedge)**:
   - **Intake & BOQ Structuring**: `/hyderabad-civil-works` & `/requirements/new` (`POST /api/ai/boq-draft`, `POST /api/ai/document-analyze`, `POST /api/requirements`) -> `requirementsTable` + `__boqItems` / `__milestones` / `__auctionRules`.
   - **Supplier Onboarding & Compliance**: `/compliance` (`PUT /api/compliance/my`) & `/admin` (`PUT /api/admin/users/:id`) -> `complianceVaultTable` synced to `usersTable` (`panNumber`, `gstNumber`, `stateCode`, `kycStatus`, `aadhaarVerified`).
   - **Private Invite & Quote Submission**: `RfqShareKit` (`/requirements/:id`) -> `/bid/new/:requirementId` (`POST /api/requirements/:id/bids`) enforcing `requireAuth`, `requireCompliance`, `vendorQualificationRequired`, budget floor/ceiling, duplicate-live-bid prevention, min decrement, and `+120s` anti-snipe auto-extend.
   - **Quote Comparison Matrix & Award**: `/requirements/:id` & `/quote-comparison/:requirementId` (`GET /api/requirements/:id/bids`, `GET /api/requirements/:id/stats`, `BoqComparativeMatrix`, `POST /api/requirements/:id/accept-bid`, authenticated `GET /api/auctions/:id/purchase-order`).
   - **Negotiation, Milestones, Proof & Dispute**: `/negotiate/:requirementId`, `/payment/:requirementId`, `/escrow/checkout/:bidId`, `/disputes` (`POST /api/requirements/:id/payment/submit-proof`, `approve-milestone`, `POST /api/escrow/:id/release`, `POST /api/disputes/:id/resolve`).

2. **Secondary / Adjacent Modules (Keep Out of Concierge Pilot Critical Path)**:
   - **Government Tender Aggregator (`government-tenders.service.ts`)**: Scrapes/fetches public tender context; previously forged synthetic GSTINs (`36GOVT...`), now honestly outputs `buyerGstin: ""`, `gstVerified: false`. Logs non-fatal `[GovernmentTenders] Background search grounding deferred after upstream limit/error` when `GEMINI_API_KEY` hits quota or upstream auth limits.
   - **Affiliate / Growth Hub / Subscriptions (`/growth`, `/referral`, `/subscriptions`, `/admin/revenue`)**: Previously displayed hardcoded placeholder revenue (`₹8,50,000`), simulated charts, and `localStorage` Pro overrides. Now defaults cleanly to empty/zero states on error and routes Pro checkout through `RazorpayCheckoutModal`.
   - **QA Harness (`/qa`, `/qa/test-cases`)**: Previously rendered fake `"Passed"` badges, dead links, and non-functional `"Auto Login"`; replaced with live `/health` probe and real routes.

### B.2 Five End-to-End Journeys Traced (UI -> API -> Service -> DB -> Permissions -> Tests)

| Journey | UI Entry | API + Service + DB Path | Permissions Enforced | Test Coverage |
|---|---|---|---|---|
| **J1: BOQ Creation -> Private RFQ -> Qualified Bid** | `/hyderabad-civil-works` or `/requirements/new` -> `/bid/new/:id` | `POST /requirements` -> `POST /requirements/:id/bids` (`bids.ts`, `bidsTable`, `auctionConfigsTable`, `empanelmentTable`) | `requireAuth`, `requireCompliance`, non-self-bid, `qualifiedVendorIds` / active `empanelmentTable` | `pilot_safeguards.test.ts` (Case 1, 2, 6) |
| **J2: Sealed / Two-Envelope Reveal -> Quote Comparison Matrix** | `/quote-comparison/:id` & `/requirements/:id` | `GET /requirements/:id/bids`, `GET /requirements/:id/smart-match`, `POST /auctions/:id/reveal` (`auction-integrity.ts`, `requirementsTable`) | Non-participants & pre-reveal viewers masked; smart-match returns `409` pre-reveal; `sealed_revealed` persisted in DB | `audit_10_remediations.test.ts` (Case 3), `pilot_safeguards.test.ts` (Case 5) |
| **J3: Counter-Offer Negotiation -> Award -> Authenticated Draft PO** | `/negotiate/:id` & `/requirements/:id` | `GET/POST /requirements/:id/negotiations*`, `POST /requirements/:id/accept-bid`, `GET /auctions/:id/purchase-order` (`bidsTable`, `paymentsTable`, `shared/gstin-tds.ts`) | Scoped to buyer or participating bidder (`403` outsiders, `409` sealed pre-reveal); `PO` returns `401`/`403` for non-participants | `pilot_safeguards.test.ts` (Case 3, 7) |
| **J4: Escrow Hold -> Milestone Proof -> Idempotent Payout Release** | `/payment/:id` & `/escrow/checkout/:bidId` | `POST /webhooks/razorpay` (`webhook_events`, `LedgerService`), `submit-proof`, `approve-milestone` (`milestone_payouts`, `EscrowService`) | Replay idempotency on webhooks; `milestone_payouts` unique constraints; transactional `milestonesCompleted` derived from approved `work_proofs` | `audit_10_remediations.test.ts` (Case 2, 5), `pilot_safeguards.test.ts` (Case 9) |
| **J5: Dispute Freeze -> Durable Mutual Settlement Proposal -> Resolution** | `/payment/:id` & `/disputes` | `POST /requirements/:id/dispute`, `POST /disputes/:id/resolve` (`disputesTable.resolutionNote` proposal encoding, `payments`, `escrow_payments`) | Participant-only dispute initiation/proposal; dispute freezes payouts (`409`); proposal survives process reset; refund flags `manual_gateway_refund_required` | `pilot_safeguards.test.ts` (Case 8), `master-audit.ts` (UC-09) |

### B.3 Canonical State Transitions Verified
- **Requirement**: `open` -> `accepted` (conditional transaction in `accept-bid`) -> `in_progress` (escrow funded) -> `completed` | `cancelled` | `expired`.
- **Bid**: `active` (or `envelope_a_pending` -> `envelope_a_approved` / `envelope_a_rejected`) -> `accepted` | `rejected` | `withdrawn`.
- **Escrow / Payment**: `pending` (`pending_manual_verification` for UTR) -> `held` -> `in_progress` -> `released` | `disputed` -> `refunded` (frozen across both `payments` and `escrow_payments`).
- **Milestone Payout (`milestone_payouts`)**: `pending` -> `submitted` -> `succeeded` | `failed` | `reconciliation_required`.

---

## Section C — UI Code & HTTP Audit

> **Visual Verification Notice:** **Rendered Chromium / pixel-level browser testing is UNVERIFIED** in this environment because Playwright/Chromium binaries are absent. All UI checks below are verified by static TSX inspection, TypeScript compilation, Vite production bundling, and live HTTP curl checks against `http://127.0.0.1:3000`.

| Area / Route | Finding Before Audit | Remediation Applied | Verification State |
|---|---|---|---|
| `layout.tsx` | Role switcher showed `Buyer Mode`, `Contractor Mode`, `Revenue Admin` unconditionally; trusted `localStorage.getItem("omnibid_pro_active")` | Scoped switcher buttons to `showBuyerMode`, `showContractorMode`, `showAdminMode`; removed `localStorage` Pro spoofing | Verified by TSX inspection + `typecheck`/`build` |
| `admin-revenue.tsx` | Missing `Authorization: Bearer` headers; hardcoded fallback GMV (`850000`) and May–Sep charts; ungated simulation button | Added `getAuthHeaders()`, zero/empty fallback + `isError` alert, gated simulator button to `import.meta.env.DEV` | Verified by TSX + `build` |
| `advanced-auction.tsx` | Exposed `"Simulate Live Bidding War"` buttons to any viewer | Gated both simulator buttons behind `import.meta.env.DEV && isAdmin` | Verified by TSX + `build` |
| `qa.tsx` | Hardcoded `"Passed"` / `"All Systems Online"`, broken links, and non-functional `"Auto Login"` stub | Replaced with live `fetch("/health")` check and valid `App.tsx` routes | Verified by TSX + `build` |
| `requirement-detail.tsx` | Hardcoded fallback GSTIN `"36ABCDE1234F1Z5"` (checksum-invalid), simplified GST formula mismatched PO HTML, misleading `"100% Escrow Protected"` WhatsApp copy | Removed fake GSTIN fallback; switched summary & L1 modal to `calculateUnifiedTaxAndEscrow`; updated WhatsApp broadcast copy | Verified by TSX + `typecheck`/`build` |
| `subscriptions.tsx` | Pro upgrade hit raw endpoint causing silent 402; `"Payments are simulated for MVP"` footer | Wired Pro checkout through `RazorpayCheckoutModal` (`pro_subscription`); updated Starter handling and footer copy | Verified by TSX + `build` |
| `provider-dashboard.tsx`, `new-bid.tsx`, `reverse-auction-faq.tsx`, `i18n.tsx` | Overclaimed instant `"DigiLocker & GST Verified"`, `"100% Escrow Protected"`, `"Zero Dispute Guarantee"`, and `"simulated"` | Replaced with pilot-accurate KYC review queue, milestone-linked tracking, and gateway verification wording | Verified by TSX + `build` |

---

## Section D — Business Logic, Security, Ops & Verification Ledger

### D.1 Verified Fixes Completed During This Audit

| Severity | Finding | Root Cause | Durable Fix & Files Modified |
|---|---|---|---|
| **High** | Vendor qualification & empanelment check bypassed when `qualifiedVendorIds` stored as JSON string | `bids.ts` only checked `Array.isArray(...)` | Parsed both arrays and JSON-serialized string arrays in `server/src/routes/bids.ts`; added integration regression test |
| **High** | Smart Match leaked sealed pre-reveal bid rankings and excluded two-envelope bids | `requirements.ts` lacked `auctionType === "sealed" && !sealedRevealed` guard and filtered `status === "active"` only | Added `409` pre-reveal block and included `envelope_a_approved` bids in `server/src/routes/requirements.ts` |
| **High** | Negotiations endpoint accessible to outsiders, allowed sealed pre-reveal counter-offers, and never updated `bidsTable` | `negotiations.ts` lacked participant/sealed checks and returned counter acceptance without DB write | Scoped `GET`/`POST` to buyer/bidders (`403`), blocked sealed pre-reveal (`409`), bounded counters, updated `bids.bidAmount` in transaction (`server/src/routes/negotiations.ts`) |
| **High** | Dispute mutual settlement proposals lost across server restarts | `disputes.ts` used in-memory `Map` | Persisted structured proposal token inside `disputesTable.resolutionNote` (stripped on read, cleared on resolution) + flagged `manual_gateway_refund_required` (`server/src/routes/disputes.ts`) |
| **High** | KYC/Compliance lacked PAN/GSTIN validation, admin list lacked compliance fields, webhook lacked replay table lock | `compliance.ts` / `kyc.ts` saved arbitrary strings; `admin.ts` omitted vault fields; `webhooks.ts` lacked `webhook_events` dedupe | Enforced `validatePAN`/`validateGSTIN` + entity GSTIN check + `usersTable` sync; enriched `GET /admin/users`; added `webhook_events` idempotency + ledger hold in `webhooks.ts` |
| **High** | Milestone approval race could miscount or prematurely finalize contract | `payments.ts` read `milestonesCompleted` outside atomic count update and checked `milestonesCompleted === 0` | Transactionally counted approved `workProofsTable` records and finalized only at `>= totalMilestones` (`server/src/routes/payments.ts`) |
| **Medium** | Government tender scraper forged synthetic GSTINs (`36GOVT...`); market & affiliate endpoints returned synthetic metrics | `real-tender-scraper.ts`, `market.ts`, `affiliate.ts` returned hardcoded math/demo numbers | Emptied unverified GSTINs (`gstVerified: false`); replaced `Math.sin`/`Math.random` & demo rows with real DB aggregations + `isSampleData: false` |
| **Medium** | `POST /auctions/:id/reveal` failed if `auction_configs` row absent; PO tax drifted from frontend | `auction.ts` only updated existing `auction_configs`; PO HTML used flat calculation | Inserted `auction_configs` if absent; unified PO HTML & frontend on `calculateUnifiedTaxAndEscrow` |

### D.2 Verification Ledger (Executed Locally in `/app/applet`)

| Check | Command | Exact Result | Scope / Caveat |
|---|---|---|---|
| Schema Sync | `npm run schema:check` | **PASSED (`exit 0`)** | Local schema & SQL migration parity check |
| Monorepo Typecheck | `npm run typecheck` | **PASSED (`exit 0`)** | All workspaces (`client`, `server`, `drizzle`, `shared/*`, `scripts`) |
| Production Build | `npm run build` | **PASSED (`exit 0`)** | Client Vite bundle + server esbuild output |
| Test Suite | `npm test` | **28 test files PASSED (`213` tests); 1 skipped (`4` tests)** | Runs against Vitest in-memory mock DB (`tests/integration/business-logic.test.ts` **SKIPPED** offline — NOT counted as passed) |
| Master Compliance Audit | `npx tsx server/src/scripts/master-audit.ts` | **30/30 criteria PASSED** | Tax splits, HMAC, TDS, Rule 46 GST, dispute freeze, 0-paise ledger balance |
| Lockfile Dry Run | `bun install --frozen-lockfile --dry-run` | **PASSED (`exit 0`)** | Local workspace lockfile consistency |
| Dependency Audit | `bun audit --prod --audit-level=critical` / `bun audit` | **0 critical in prod** (`1` direct high `zod@3.25.76`; `32` total dev/prod advisories) | `zod@4.x` breaks `drizzle-zod@0.8.3`; 31 remaining advisories are dev/build CLI (`tar` via `@capacitor/cli`, `glob`, `minimatch`, `esbuild`, `postcss-selector-parser`) |
| Live Server HTTP Smoke | `curl http://127.0.0.1:3000/health` + SPA routes | **VERIFIED after restart** | Dev server in `in-memory-mock` mode; pixel rendering **UNVERIFIED** |
