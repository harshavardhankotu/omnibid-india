# OmniBid India — Full Product, Engineering, Security & UI Audit

**Audit Date:** 2026-12-18  
**Core Hypothesis Under Test:**  
> *“OmniBid helps buyers turn a real procurement need or BOQ into qualified private quotes, compare offers, award work, and track fulfillment with clear evidence and dispute handling.”*

**Reporting Epistemology:**
- **VERIFIED**: Directly observed via command output, source file inspection, static build/typecheck, live local HTTP smoke check, or passing test execution in `/app/applet`.
- **REPORTED**: Stated in prior repository reports or upstream commit metadata and reconciled against current source files.
- **UNKNOWN / UNVERIFIED**: Live production PostgreSQL state, unpushed GitHub CI run, live Razorpay Route settlements, CA/RBI legal opinions, and rendered Chromium pixel/DOM layout (Playwright/Chromium/Firefox are absent in this container).

---

## Section A — Workspace Identification & Remediation Reconciliation

### A.1 Workspace, Git & Deployment Status
| Field | Status / Observation | Evidence |
|---|---|---|
| Workspace Path | `/app/applet` | Verified via `pwd` |
| `.git` Metadata | **Absent locally (`UNKNOWN` git commit locally)** | `ls -la .git` -> `No such file or directory` |
| Reported GitHub `main` HEAD | `harshavardhankotu/omnibid-india` @ `6b93635e739476db4861d83acb87d7661251457d` (`2026-12-18T02:43:11Z`) | Documented in `docs/PHASE_2_PILOT_READINESS.md` & `AUDIT_REPORT.md` |
| Local vs. Upstream State | **AI Studio local-only, UNPUSHED, UNDEPLOYED** | All audit remediations, pilot safeguards, `tests/unit/pilot_safeguards.test.ts`, `tests/api/health.test.ts`, and fixes from this audit reside solely in `/app/applet` |
| Execution Mode Observed | Dev/test (`ALLOW_MOCK_DB` / Vitest mock DB when `DATABASE_URL` is absent) | Live Postgres tests (`tests/integration/business-logic.test.ts`, 4 tests) **SKIPPED** offline |

### A.2 File-by-File Verification of Prior Remediations & Pilot Safeguards

| # | Area | Status | Connected Files & Verification Evidence | Audit Fixes Added in This Pass |
|---|---|---|---|---|
| 1 | Fail-closed DB startup & `/health` | **VERIFIED (Local)** | `drizzle/src/index.ts`, `server/src/db/connection.ts`, `server/src/routes/health.ts` (`NODE_ENV=production` rejects `ALLOW_MOCK_DB=true`; `/health` & `/healthz` return HTTP `503` if DB offline) | Implemented real HTTP loopback checks in `tests/api/health.test.ts` (replacing empty stub). Live Postgres failover **UNVERIFIED**. |
| 2 | Durably idempotent milestone payouts | **VERIFIED (Unit/Mock)** | `drizzle/src/schema/escrow_ledger.ts` (`milestone_payouts` unique constraints), `drizzle/migrations/0002_payouts_ledger_security.sql`, `server/src/services/escrow.service.ts` (`claimAndExecuteDurableMilestonePayout`, `reconcileRequiringPayouts`), `server/src/routes/{payments,escrow}.ts` | Fixed concurrency race in `payments.ts` `approve-milestone`: now transactionally derives `milestonesCompleted` from approved `work_proofs` count and finalizes completion only at `>= totalMilestones`. Live Razorpay Route transfers **UNVERIFIED**. |
| 3 | Sealed-bid privacy (routes, streams, aggregates) | **VERIFIED (Unit/Mock)** | `server/src/lib/auction-integrity.ts`, `server/src/routes/{auction,bids,requirements,negotiations}.ts`, `server/src/services/{activity-log,requirement-alerts}.service.ts` | Fixed 5 holes: (1) `bids.ts` parses JSON/array `qualifiedVendorIds`; (2) `requirements.ts` `smart-match` blocks pre-reveal sealed (`409`) & includes `envelope_a_approved`; (3) `auction.ts` `reveal` handles missing `auction_configs` row; (4) `negotiations.ts` scopes access (`403`), blocks sealed pre-reveal (`409`), bounds counters, updates `bids.bidAmount`; (5) added participant-scoped `GET /bids/:id` respecting privacy. |
| 4 | Participant GPS access & stop redaction | **VERIFIED (Unit/Mock)** | `server/src/routes/tracking.ts`, `client/src/pages/tracking.tsx` | Enforces participant/contract-active checks and redacts coords (`null`, `redacted: true`) on stop. |
| 5 | Unified integer-paise tax & balanced ledger | **VERIFIED (Unit/Audit)** | `shared/gstin-tds.ts`, `server/src/lib/gstin-tds.ts`, `client/src/lib/gstin-tds.ts`, `server/src/services/ledger.service.ts` | Fixed PO HTML (`auction.ts`) & UI summary (`requirement-detail.tsx`) drift by unifying on `calculateUnifiedTaxAndEscrow` and removing `"36ABCDE1234F1Z5"` fallback. |
| 6 | Authenticated affiliate cron | **VERIFIED (Local)** | `server/src/middlewares/auth.ts` (`requireAdminOrCronSecret`), `server/src/routes/affiliate.ts`, `.github/workflows/revenue-cron.yml` | Unit-tested; live GitHub Actions cron execution **UNVERIFIED**. |
| 7 | Canonical schema & SQL migrations | **VERIFIED (Local)** | `drizzle/src/schema/*`, `server/src/db/schema.ts`, `drizzle/migrations/{0001_canonical_schema,0002_payouts_ledger_security,rls_policies}.sql`, `scripts/check-schema-sync.ts` | `npm run schema:check` passes; execution against live staging/prod PostgreSQL **UNVERIFIED**. |
| 8 | Notification ownership enforcement | **VERIFIED (Unit/Mock)** | `server/src/routes/notifications.ts`, `drizzle/src/mock-db.ts` | UUID check + `and(eq(userId, ...), inArray(id, ...))` prevents cross-user mark-read IDOR. |
| 9 | Production VAPID configuration | **VERIFIED (Local)** | `server/src/services/auto-bootstrap.ts` | Enforces EC P-256 validation in production and ephemeral random dev keys locally; live Web Push **UNVERIFIED**. |
| 10 | Pilot safeguards & `PHASE_2_PILOT_READINESS.md` | **VERIFIED & RECONCILED** | `docs/PHASE_2_PILOT_READINESS.md`, `tests/unit/pilot_safeguards.test.ts`, `.github/workflows/production.yml` | Scoped CI audit (`--prod --audit-level=critical`), expanded `pilot_safeguards.test.ts`, fixed frontend/backend honesty issues, and reconciled documentation. |

---

## Section B — Complete Feature Connection Map & E2E Journeys

### B.1 All 11 Feature Domains (UI -> API -> Service -> DB -> Permissions -> Tests)

| Domain | UI Routes & Components | API Routes & Services | DB Tables | Actor & Prereqs | Status | Consumers | Failure & Recovery |
|---|---|---|---|---|---|---|---|
| **1. Onboarding, Roles, KYC & Compliance** | `/login`, `/register`, `/compliance` (`compliance.tsx`), `/admin` | `POST /api/auth/*`, `GET/PUT /api/compliance/my`, `POST /api/kyc/*`, `GET/PUT /api/admin/users` (`auth.ts`, `compliance.ts`, `kyc.ts`, `admin.ts`) | `usersTable`, `complianceVaultTable` | Auth user; `enterprise_buyer`/`agency_provider` require checksum-valid GSTIN; `solo_provider`/`agency_provider` require verified KYC (`requireCompliance`) | **Real (local manual KYC)** — no DigiLocker OAuth (`kyc.ts` note); **Gap**: legacy `provider`/`both` bypass `requireCompliance` | Bid submission, tax calculation (`stateCode`, PAN 206AA), admin approval | Invalid PAN/GSTIN rejected (`400`); KYC stays `pending` until admin approval (`403 COMPLIANCE_GATE_BLOCKED`) |
| **2. Requirement Creation & BOQ Upload/Parsing** | `/requirements/new`, `/hyderabad-civil-works` | `POST /api/requirements`, `POST /api/ai/boq-draft`, `POST /api/ai/document-analyze` (`requirements.ts`, `ai-copilot.ts`) | `requirementsTable` (`customData.__boqItems`, `__milestones`, `__auctionRules`), `categoriesTable` | Authenticated buyer/both; valid category, budget ceiling `> 0`, deadline | **Real (BOQ/RFQ)**; **Conditional AI** (needs `GEMINI_API_KEY`) | Supplier bidding, BOQ matrix, milestone schedule, Draft PO | AI quota/auth error (`GEMINI_AUTH_ERROR`) returns HTTP status cleanly; manual BOQ form continues unblocked |
| **3. Tender Discovery -> Private Sourcing** | `/requirements`, `/marketplace` (`marketplace.tsx`), `/market` (`market-intelligence.tsx`) | `GET /api/requirements`, `GET /api/market/tenders` (`government-tenders.service.ts`, `real-tender-scraper.ts`) | `requirementsTable`, public tender cache | Public browse; optional `GEMINI_API_KEY` for background grounding | **Partially wired / Real fallback** (fixed `/marketplace` missing `queryFn`; public tenders unverified GSTINs flagged `gstVerified: false`) | Discovery, prefill/reference for private BOQ creation | Upstream Gemini limit logs deferred warning without crashing; no automated 1-click public-to-private RFQ clone yet |
| **4. Provider Discovery, Matching, Invitations & RFQs** | `/requirements/:id` (`RfqShareKit`), `/qa/:id` | `GET /api/requirements/:id/smart-match`, `POST /api/requirements/:id/subscribe`, `GET/POST /api/qa/*` (`requirements.ts`, `requirement-alerts.service.ts`) | `empanelmentTable`, `auctionConfigsTable`, `requirementSubscriptionsTable`, `requirementQasTable` | Buyer owns RFQ; optional `vendorQualificationRequired` + `qualifiedVendorIds` / `empanelmentTable` | **Real** (WhatsApp/direct `RfqShareKit` link share + DB-backed invite whitelist) | `POST /bids`, email/push/WhatsApp alerts | `smart-match` blocks `409` on unrevealed sealed auctions; outsider bids on qualified RFQs fail (`403`) |
| **5. Sealed/Open Auctions, Bids, Quote Matrix & Negotiation** | `/bid/new/:id`, `/quote-comparison/:id`, `/auction/:id`, `/negotiate/:id` (`BoqComparativeMatrix`) | `GET/POST /api/requirements/:id/bids`, `GET /api/bids/:id`, `POST /api/auctions/:id/reveal`, `GET/POST /api/requirements/:id/negotiations*` (`bids.ts`, `auction.ts`, `negotiations.ts`, `auction-integrity.ts`) | `bidsTable`, `requirementsTable`, `auctionConfigsTable`, `negotiationMessagesTable` | Authenticated provider (`requireCompliance`); non-self-bid; live window; 1 active bid/provider | **Real** (SSE live ticker + sealed masking + transactional counter acceptance) | Buyer award (`accept-bid`), Draft PO, escrow order | Pre-reveal sealed quotes masked; `negotiations` blocks outsiders (`403`) & sealed pre-reveal (`409`); anti-snipe extends `auctionEndsAt` `+120s` |
| **6. Award, Draft PO & Cancellation** | `/requirements/:id` (Accept Bid + Lock L1 Modal) | `POST /api/requirements/:id/accept-bid`, `GET /api/auctions/:id/purchase-order`, `DELETE/PATCH /api/requirements/:id`, `POST /api/requirements/:id/repost` | `requirementsTable`, `bidsTable`, `paymentsTable` | Requirement buyer only; open status; valid non-self bid | **Real** (Blob-authenticated HTML PO, conditional atomic status update) | Checkout/milestone schedule, reviews | Conditional update prevents concurrent cancellation overwriting award (`409`) |
| **7. Checkout, Payment Verification, Tax, Fees & Ledger** | `/payment/:id` (`payment-detail.tsx`), `/escrow/checkout/:bidId` (`escrow-checkout.tsx`), `RazorpayCheckoutModal` | `POST /api/requirements/:id/payment`, `POST /api/escrow/order`, `POST /api/escrow/verify`, `POST /api/webhooks/razorpay` (`payments.ts`, `escrow.ts`, `webhooks.ts`, `shared/gstin-tds.ts`, `ledger.service.ts`) | `paymentsTable`, `escrowPaymentsTable`, `webhookEventsTable`, `ledgerEntriesTable` | Buyer of awarded bid; **Sandbox-only** without live `rzp_live_*` + Razorpay Route onboarding | **Sandbox-only / Fail-closed** (throws `503` when keys unconfigured; UTR stays `pending_manual_verification`; **Duplicate Truth**: `payments` vs `escrow_payments` tables synced via `syncUnifiedEscrowStatus`) | Milestone proof & payout release, GST/TDS summaries | Duplicate webhooks idempotent via `webhook_events`; ledger enforces `SUM(DEBIT) === SUM(CREDIT)` in integer paise |
| **8. Milestones, Delivery Proof, Payouts, Refunds & Disputes** | `/payment/:id`, `/disputes` (`disputes.tsx`), `MilestoneProofChecklist` | `submit-proof`, `approve-milestone`, `POST /api/escrow/:id/release`, `POST /api/requirements/:id/dispute`, `POST /api/disputes/:id/resolve` (`payments.ts`, `escrow.service.ts`, `disputes.ts`) | `workProofsTable`, `milestonePayoutsTable`, `disputesTable`, `reviewsTable` | Contract buyer/awarded provider/admin; proof requires `held`/`in_progress` + safe `http/https` URL | **Real workflow + Sandbox transfer** (dispute freezes payouts `409`; mutual settlement persisted in DB; refunds flagged `manual_gateway_refund_required`) | Contractor `OmniScore`, completion reviews | Gateway timeout transitions `milestone_payouts` to `reconciliation_required`; retries inspect Razorpay transfers before re-sending |
| **9. Notifications, Messaging, GPS Tracking & Analytics** | `/notifications`, `/tracking/:id`, `/analytics` | `notifications.ts`, `push.ts`, `tracking.ts`, `analytics.ts`, `broadcasts.ts` | `notificationsTable`, `pushSubscriptionsTable`, `trackingLogsTable`, `analyticsEventsTable` | Authenticated owner/participant; active contract required for GPS coords | **Real** (ownership-scoped mark-read, redacted stopped GPS, real funnel events) | Push alerts, buyer tracking, pilot KPI funnel | Missing `VAPID_*` blocks prod startup; non-participants blocked (`403`) on GPS |
| **10. AI Features & Human Review** | `/hyderabad-civil-works`, `/bid/new/:id`, `/requirements/:id` (`AiBidComparisonPanel`) | `POST /api/ai/boq-draft`, `POST /api/ai/document-analyze`, `POST /api/requirements/:id/ai-bid-suggestion`, `GET /api/requirements/:id/smart-match` | Reads `requirementsTable`, `bidsTable`, `categoriesTable` | Auth user; requires `GEMINI_API_KEY`; rate-limited (`SlidingWindowRateLimiter`) | **Conditional / Sandbox-degraded** (`GEMINI_AUTH_ERROR` seen in env without valid billed key) | Prefills editable BOQ draft (human review required before `POST /requirements`) | Errors classified via `classifyGeminiError`; numeric matrices (`BoqComparativeMatrix`) remain deterministic |
| **11. Subscriptions, Finance, Referrals, Affiliate & Admin** | `/subscriptions`, `/finance`, `/referral`, `/admin*`, `/growth`, `/qa` | `subscriptions.ts`, `revenue-payments.ts`, `finance.ts`, `referrals.ts`, `affiliate.ts`, `growth.ts`, `admin.ts`, `qa.ts` | `providerSubscriptionsTable`, `revenueTransactionsTable`, `referralsTable`, `affiliateClicksTable`, `growthLeadsTable` | Admin JWT or `AFFILIATE_CRON_SECRET` HMAC for cron; Pro tier via `RazorpayCheckoutModal` | **Mixed** (Subscription checkout fails closed without keys; `affiliate` & `admin/revenue` demo stubs cleared; `finance.ts` indicative eligibility only) | Tier flags (`pro`), concierge lead tracking | Unconfigured Razorpay returns clear `503` error instead of faking paid Pro access |

### B.2 Five End-to-End Journeys & Discovered Breakages
1. **Buyer BOQ/RFQ -> Supplier Invite -> Quotes -> Matrix -> Award -> Fulfillment**: Verified end-to-end across `/hyderabad-civil-works` / `/requirements/new` -> `RfqShareKit` -> `/bid/new/:id` -> `/quote-comparison/:id` -> `accept-bid` -> Draft PO -> milestone proof -> completion (`pilot_safeguards.test.ts`). **Fixed broken link**: `/marketplace` previously had no `queryFn` and mapped wrong field names.
2. **Provider Verification -> Eligibility -> Matching/Ranking -> Buyer Trust**: Verified across `/compliance` (`PUT /api/compliance/my`) -> `PUT /api/admin/users/:id` -> `requireCompliance` + `vendorQualificationRequired` -> `evaluateBidPrivacyForViewer`. **Fixed**: PAN/GSTIN validation + `usersTable` sync + admin list enrichment + JSON-string `qualifiedVendorIds`. **Remaining edge case**: legacy `provider` and `both` roles still bypass `requireCompliance`.
3. **Order/Payment -> Verification -> Ledger -> Proof -> Release/Reconciliation**: Verified via unit/integration mocks across `POST /webhooks/razorpay` -> `webhook_events` + `LedgerService` -> `submit-proof` -> `approve-milestone` -> `milestone_payouts`. **Fixed broken link**: `/escrow/checkout/:bidId` previously called a missing `GET /api/bids/:id` route with no `queryFn`; now wired and participant-scoped. **Duplicate source of truth**: `payments` vs `escrow_payments` tables remain dual-mode and need post-pilot consolidation.
4. **Cancellation / Dispute -> Freeze -> Resolution -> Final Ledger**: Verified via `hasActiveDisputeFreeze` across `payments` + `escrow_payments`, blocking `approve-milestone` and `release` (`409`), persisting mutual proposals in `disputesTable.resolutionNote`, and flagging `manual_gateway_refund_required`.
5. **Tender Discovery -> Freshness -> Conversion to Private Sourcing**: Verified `real-tender-scraper.ts` & `government-tenders.service.ts` non-fatal background grounding and honest unverified GSTIN state (`gstVerified: false`). **Missing automation**: No 1-click UI action converts a scraped public tender directly into a pre-filled private RFQ (manual copy to `/requirements/new` required).

---

## Section C — UI Code, Accessibility & HTTP Audit

> **Browser Execution Notice:** Playwright, Chromium, Chrome, and Firefox binaries are **NOT installed** in this container (`which playwright chromium google-chrome firefox` empty). Therefore, **rendered pixel layout, computed contrast ratios, visual overflow, and interactive focus rings remain UNVERIFIED** and must be verified via Playwright in staging before launch.

### C.1 Static UI, Routing, Accessibility & Honesty Fixes Applied
- **Broken Data Fetching Fixed (`marketplace.tsx`, `escrow-checkout.tsx`)**: Both pages had TanStack `useQuery` calls missing `queryFn` (while `App.tsx` defines no default `queryFn`), plus `/marketplace` expected non-existent array fields and `/escrow/checkout/:bidId` called a non-existent `GET /api/bids/:id` endpoint. Both now have authenticated `queryFn`s, loading/error/empty states, and `aria-label` attributes on search/slider controls.
- **Permission & Role Hygiene (`layout.tsx`, `advanced-auction.tsx`, `admin-revenue.tsx`)**: Removed unconditional persona switcher buttons (`Buyer Mode`, `Contractor Mode`, `Revenue Admin`), removed `localStorage.getItem("omnibid_pro_active")` spoofing, added `Authorization: Bearer` headers to `admin-revenue.tsx`, and gated simulation buttons behind `import.meta.env.DEV && isAdmin`.
- **Product Truth Cleanup Across All Checked Views**:
  - `marketplace.tsx`: Replaced `"Zero-Trust Escrow Protected"` -> `"Milestone-Linked BOQ & Proof Tracking"`.
  - `requirement-detail.tsx`: Removed hardcoded `"36ABCDE1234F1Z5"` GSTIN fallback, unified summary & L1 settlement modals on `calculateUnifiedTaxAndEscrow`, updated WhatsApp copy.
  - `payment-detail.tsx` & `escrow-checkout.tsx`: Removed mock-success fallbacks and overstated vault-custody toast copy.
  - `compliance.tsx`, `provider-dashboard.tsx`, `new-bid.tsx`, `subscriptions.tsx`, `reverse-auction-faq.tsx`, `i18n.tsx`: Removed `"DigiLocker & GST Verified"`, `"100% Escrow Protected"`, `"Zero Dispute Guarantee"`, and `"Payments are simulated for MVP"` claims; replaced `compliance.tsx` GST placeholder with checksum-valid `"36ABCDE1234F1Z1"`.
  - `qa.tsx`: Replaced hardcoded `"Passed"` / `"All Systems Online"` and dead links with live `/health` probe and valid routes.

### C.2 Live HTTP Verification (Restarted Server on `http://127.0.0.1:3000`)
- `GET /health` -> **HTTP `200`** (`{"status":"ok","database":"in-memory-mock"}`) in local preview mode.
- `GET /requirements`, `GET /hyderabad-civil-works`, `GET /quote-comparison` -> **HTTP `200`** SPA HTML responses.

---

## Section D — Business Logic, Security & Operations Audit

### D.1 Access Control, RLS, Input Validation & Dependency Exposure
- **Supabase RLS & Grants (`drizzle/migrations/rls_policies.sql`)**: **VERIFIED in SQL**. `users` has `REVOKE ALL ON TABLE users FROM anon`, `REVOKE SELECT (password_hash)` from `anon, authenticated`, owner-scoped `USING (id = auth.uid())`, and safe `public_user_profiles` barrier view. `bids` enforces `(r.auction_type <> 'sealed' OR r.sealed_revealed = true)` and `two_envelope` checks in SQL RLS. `milestone_payouts` and `ledger_entries` revoke all `anon, authenticated` privileges. **Unapplied** to any live Postgres instance locally.
- **Upload / Rate Limit / Transport Controls**: `server/src/app.ts` enforces `1mb` JSON body limit (`6mb` route-scoped for AI BOQ PDF/photo endpoints), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `SlidingWindowRateLimiter` on AI routes, http/https proof URL checks, and constant-time HMAC verification (`webhooks.ts`, `requireAdminOrCronSecret`).
- **Migrations, Backups & Operations (`docs/OPERATIONS_AND_COMPLIANCE.md`)**: Versioned SQL (`0001`, `0002`, `rls_policies.sql`), pre-DDL snapshot instructions, and SQL queries for recovering `reconciliation_required` payouts are documented; live backup/restore drills remain **UNVERIFIED**.
- **Dependency Audit (`bun audit` vs `bun audit --prod`)**:
  - `bun audit --prod --audit-level=critical`: **0 critical vulnerabilities** (`exit 0`).
  - `bun audit --prod`: **1 direct high advisory** (`zod@3.25.76` `<4.6.6`, `GHSA-mrhx-c7xc-m3w5` DoS on crafted schema collections, mitigated partially by `1mb` body limit; upgrading to `zod@4.x` breaks `drizzle-zod@0.8.3` and requires coordinated sprint).
  - `bun audit` (including `devDependencies`): **32 total advisories** (1 critical, 22 high, 9 moderate), 31 of which live in build/mobile CLI `devDependencies` (`tar@6.2.1` via `@capacitor/cli`, `glob`, `minimatch`, `esbuild@0.18.20` via `drizzle-kit`, `postcss-selector-parser`). Not force-upgraded or suppressed.

### D.2 Exact Verification Ledger

| Check | Result | Caveats |
|---|---|---|
| `npm run schema:check` | **PASSED (`exit 0`)** | Local schema & migration parity |
| `npm run typecheck` & `lint_applet` | **PASSED (`exit 0`)** | All monorepo workspaces |
| `npm run build` & `compile_applet` | **PASSED (`exit 0`)** | Client Vite + server esbuild (~2.48 MB client bundle warning pre-existing) |
| `npm test` | **28 files PASSED (`213+` tests); 1 file SKIPPED (`4` tests)** | Runs against in-memory Vitest mock DB; `tests/integration/business-logic.test.ts` **SKIPPED** (no live `DATABASE_URL`) |
| `npx tsx server/src/scripts/master-audit.ts` | **30/30 criteria PASSED** | Integer-paise tax splits, Rule 46 GST, TDS rates, HMAC replay, 0-paise ledger solvency |
| `bun install --frozen-lockfile --dry-run` | **PASSED (`exit 0`)** | Local lockfile integrity |
| `bun audit --prod --audit-level=critical` | **PASSED (`0` critical)** | `1` direct high `zod@3.25.76`; `31` dev/CLI advisories |
| Rendered Browser / Chromium E2E | **UNVERIFIED** | Playwright / Chromium absent in container |
