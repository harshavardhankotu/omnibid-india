# OmniBid India — Verification Reconciliation & Phase 2 Pilot Readiness

**Scope & Status Notice**: This document reconciles the current AI Studio working tree against GitHub `main`, documents observed check results (without counting skipped tests as passing), lists minimal pilot safeguards implemented for a controlled single-region pilot, and defines the validation and pre-paid-launch gate plan. **Uncommitted local workspace changes are not pushed or deployed to GitHub `main`**, and **no live customer payments or production migrations have been executed**.

---

## 1. Phase 1 — Repository Reconciliation & Verification

### 1.1 Working Tree vs. GitHub `main`
- **GitHub `main` HEAD verified**: `harshavardhankotu/omnibid-india` @ `6b93635e739476db4861d83acb87d7661251457d` (`2026-12-18T02:43:11Z`, `"feat(gemini): improve error classification and fallback handling"`).
- **Local workspace state**: No `.git` metadata is present in `/app/applet`. Git blob SHA-1 comparison against commit `6b93635` shows:
  - **316 files identical** to `6b93635` (including all 5 files introduced in `6b93635`: `server/src/lib/gemini.ts`, `server/src/routes/market.ts`, `server/src/services/government-tenders.service.ts`, `server/src/services/social-insights.service.ts`, `tests/unit/government_tenders.test.ts`).
  - **52+ files modified locally** relative to `6b93635` implementing the 10 audit remediations plus pilot safeguards.
  - **12+ files created locally** (not on GitHub `main` at `6b93635`), including `docs/OPERATIONS_AND_COMPLIANCE.md`, `docs/PHASE_2_PILOT_READINESS.md`, `docs/OMNIBID_FULL_AUDIT.md`, `docs/OMNIBID_PRODUCT_STRATEGY.md`, `docs/OMNIBID_NEXT_STEPS.md`, `drizzle/migrations/0001_canonical_schema.sql`, `drizzle/migrations/0002_payouts_ledger_security.sql`, `drizzle/src/schema/escrow_ledger.ts`, `scripts/check-schema-sync.ts`, `tests/unit/audit_10_remediations.test.ts`, and `tests/unit/pilot_safeguards.test.ts` (plus real HTTP checks replacing the empty `tests/api/health.test.ts` stub).
  - **4 files present on `6b93635` only** (absent locally): `pnpm-lock.yaml`, `client/.env.example`, `server/.env.example`, `affiliate-suite/.env.example`.

### 1.2 Verification Matrix of Claimed Audit Remediations

| # | Claimed Remediation | Verified Implementation in Checkout | Migration / Schema Support | Regression Test Evidence |
|---|---|---|---|---|
| 1 | Fail closed when DB unavailable | `drizzle/src/index.ts`, `server/src/db/connection.ts`, `server/src/routes/health.ts` (`/health`, `/healthz` return 503; `DatabaseUnavailableError` in non-test/unconfigured DB; production forbids mock DB) | `scripts/check-schema-sync.ts` | `tests/unit/audit_10_remediations.test.ts` (Case 1), `tests/api/health.test.ts` |
| 2 | Durably idempotent milestone payouts | `server/src/services/escrow.service.ts` (`claimAndExecuteDurableMilestonePayout`, `reconcileRequiringPayouts`), `server/src/routes/payments.ts` (transactional `work_proofs` count), `server/src/routes/escrow.ts` | `drizzle/src/schema/escrow_ledger.ts` (`milestone_payouts` + `uq_milestone_payouts_escrow_milestone`), `drizzle/migrations/0002_payouts_ledger_security.sql` | `tests/unit/audit_10_remediations.test.ts` (Case 2) |
| 3 | Shield sealed bids & identities | `server/src/lib/auction-integrity.ts`, `server/src/routes/bids.ts` (`qualifiedVendorIds` array/JSON + empanelment), `server/src/routes/requirements.ts` (`smart-match` 409 gate), `server/src/routes/auction.ts`, `server/src/routes/negotiations.ts` | `requirements.sealedRevealed`, `auctionConfigsTable` | `tests/unit/audit_10_remediations.test.ts` (Case 3), `tests/unit/pilot_safeguards.test.ts` |
| 4 | Authorize GPS tracking & stop-sharing redaction | `server/src/routes/tracking.ts` (participant ownership checks, redacted coords when stopped) | `trackingLogsTable` | `tests/unit/audit_10_remediations.test.ts` (Case 4) |
| 5 | Unified integer-paise GST/TDS & balanced ledger | `shared/gstin-tds.ts`, `server/src/lib/gstin-tds.ts`, `client/src/lib/gstin-tds.ts`, `server/src/services/ledger.service.ts`, `server/src/routes/auction.ts` (PO HTML), `client/src/pages/requirement-detail.tsx` | `ledger_entries` in `0002_payouts_ledger_security.sql` | `tests/unit/audit_10_remediations.test.ts` (Case 5), `master-audit.ts` |
| 6 | Scheduled affiliate job HMAC/Bearer auth & fail CI | `server/src/middlewares/auth.ts` (`requireAdminOrCronSecret`), `server/src/routes/affiliate.ts`, `.github/workflows/revenue-cron.yml` | N/A | `tests/unit/audit_10_remediations.test.ts` (Case 6) |
| 7 | Canonical DB schema & SQL migrations | `server/src/db/schema.ts` re-exports from `@omnibid/db/schema`; `scripts/check-schema-sync.ts` (`npm run schema:check`) | `0001_canonical_schema.sql`, `0002_payouts_ledger_security.sql` | `tests/unit/audit_10_remediations.test.ts` (Case 7) |
| 8 | Notification ownership enforcement | `server/src/routes/notifications.ts` (`and(eq(userId, ...), inArray(id, ...))` + UUID validation) | `notificationsTable` | `tests/unit/audit_10_remediations.test.ts` (Case 8) |
| 9 | Remove deterministic VAPID fallback | `server/src/services/auto-bootstrap.ts` (EC P-256 validation, required env in prod, random ephemeral dev keys) | `pushSubscriptionsTable` | `tests/unit/audit_10_remediations.test.ts` (Case 9) |
| 10 | CI workflow & security/schema gates | `.github/workflows/production.yml` (`oven-sh/setup-bun@v2`, `bun install --frozen-lockfile`, schema/typecheck/build/test/audit `--prod --audit-level=critical`) | N/A | `tests/unit/audit_10_remediations.test.ts` (Case 10) |

### 1.3 Root Cause of Failed GitHub Actions Run (`50211586565`)
- **Failure observed on `main` (`6b93635`)**: GitHub Actions Run `#16` (`50211586565`) failed at Step 5 (`Install Monorepo Dependencies`) running `pnpm install --dangerously-allow-all-builds` with `pnpm/action-setup@v3` (pnpm v11):
  1. **Missing `pnpm-workspace.yaml`**: `main` declares workspace packages via npm/bun `"workspaces"` in root `package.json`, while `pnpm` v11 refuses workspace resolution without `pnpm-workspace.yaml`.
  2. **Stale `pnpm-lock.yaml`**: Contained old catalog/lockfile v9.0 references incompatible with current package manifests.
  3. **Secondary latent CI break on `main`**: Step 11 in `main` ran `python -m py_compile affiliate-suite/*.py`, but `affiliate-suite/` on `main` contained only `.env.example` (no `.py` files).
- **Local remediation status**: `.github/workflows/production.yml` in the workspace has been rewritten to `oven-sh/setup-bun@v2` + `bun install --frozen-lockfile`, removed the nonexistent `affiliate-suite/*.py` step, and runs `schema:check`, `typecheck`, `build`, `npm test`, `master-audit.ts`, and `bun audit --prod --audit-level=critical`.
- **Verification**: `bun install --frozen-lockfile --dry-run` succeeds locally (`exit 0`), `npm test` passes **28 test files (`213` tests)** with `tests/integration/business-logic.test.ts` (**4 live-Postgres tests**) cleanly skipped offline, and `master-audit.ts` passes **30/30**. Re-running GitHub Actions requires committing and pushing these workspace changes to GitHub.

### 1.4 Dependency Advisory Triage (`37 -> 32` Advisories; `0` Critical in Prod)
After inspecting all 37 `bun audit` advisories, **safe, backwards-compatible upgrades** were applied cleanly (`server/package.json` `esbuild` `0.27.3 -> ^0.28.2` + `bun update cross-spawn terser postcss-selector-parser esbuild`), clearing **5 advisories** with zero breaking changes:
- **Cleared (5)**:
  - `cross-spawn@7.0.6 -> 7.1.2` (**3 cleared**: 1 critical, 2 high — transitive CLI dependency)
  - `terser@5.51.2 -> 5.51.4` (**1 cleared**: moderate — build minifier)
  - `esbuild@0.27.3 -> 0.28.2` (**1 cleared**: low — server bundler)

**Remaining Advisories (32 total: 1 Critical, 22 High, 9 Moderate; `bun audit --prod` has 1 High `zod` & 0 Critical)** — intentionally NOT force-upgraded or suppressed:

| Package | Advisory Count | Direct vs. Transitive | Prod Server / Browser Exposure | Safe Upgrade Status / Risk |
|---|---|---|---|---|
| `zod` (`3.25.76` `<4.6.6`) | 1 High (`GHSA-mrhx-c7xc-m3w5` DoS on crafted schema parsing) | **Direct** (`root`, `client`, `server`, `drizzle`, `api-zod`) | **Yes (API request validation)** — mitigated via Express `1mb` JSON limit (`6mb` route-scoped AI BOQ upload) | **Breaking change**: requires `zod@4` migration across `drizzle-zod` & `@omnibid/api-zod`. Schedule dedicated v4 upgrade sprint. |
| `tar` (`6.2.1`) | 25 (1 Critical, 21 High, 3 Moderate) | Transitive via `@capacitor/cli@6.2.3` (`devDependencies`) | **None in web runtime** (mobile build CLI only) | **Breaking change**: requires `@capacitor/cli@6 -> 8` + Capacitor Android SDK major migration. |
| `glob` (`9.3.5`, `11.1.0`) & `minimatch` (`5.1.9`, `8.0.7`, `10.2.6`) | 4 Moderate | Transitive via `@capacitor/cli` & `vite-plugin-pwa > workbox-build` (`devDependencies`) | **None in web runtime** (build/CLI only) | Requires `@capacitor/cli` v8 and `vite-plugin-pwa`/`workbox-build` upstream release. |
| `postcss-selector-parser` (`6.0.10`) | 1 Moderate | Transitive via `@tailwindcss/typography` | **None at runtime** (compile-time CSS only) | Pinned upstream by `@tailwindcss/typography`. |
| `esbuild` (`0.18.20`) | 1 Moderate | Transitive via `drizzle-kit > @esbuild-kit/esm-loader` | **None in production runtime** (schema dev CLI only) | Bundled inside `drizzle-kit@0.28.x`; requires `drizzle-kit` major update. |

---

## 2. Phase 2 — End-to-End Pilot Flow Mapping & Minimal Safeguards

### 2.1 End-to-End Buyer-to-Contractor Workflow Map

| Step | Stage | Client Route(s) & Components | Server Endpoint(s) | Status & Safeguards |
|---|---|---|---|---|
| 1 | **Create BOQ / Requirement** | `/requirements/new` (`new-requirement.tsx`), `/hyderabad-civil-works` (`hyderabad-civil-works.tsx`) | `POST /api/requirements`, `POST /api/ai/boq-draft`, `POST /api/ai/document-analyze` | Validates budget, category, deadline, optional BOQ line items (`__boqItems`), milestones (`__milestones`), min decrement (`__auctionRules`). |
| 2 | **Invite / Discover Suppliers** | `/requirements/:id` (`RfqShareKit`), `/requirements` | `GET /api/requirements`, `GET /api/qa/:id` | Supports direct private/WhatsApp RFQ sharing via `RfqShareKit` and city/category discovery without needing fake bids; scraped tenders no longer forge buyer GSTINs. |
| 3 | **Compliance & Contractor Onboarding** | `/compliance` (`compliance.tsx`) | `GET /api/compliance/my`, `PUT /api/compliance/my`, `GET/PUT /api/admin/users` | Enforces `validatePAN`/`validateGSTIN`, syncs `panNumber`/`gstNumber`/`stateCode` to `usersTable`, keeps KYC `"pending"` until admin/authoritative approval, exposes vault status on `/admin/users`. |
| 4 | **Submit Quote / Bid** | `/bid/new/:requirementId` (`new-bid.tsx`) | `POST /api/requirements/:id/bids` (`requireAuth`, `requireCompliance`) | Enforces non-self-bid (`403`), open status & `auctionEndsAt` (`400`), `maxBudget` (`400`), `vendorQualificationRequired` (`qualifiedVendorIds` array/JSON & active `empanelmentTable`), category `minBidFloor`, server-computed integer-paise BOQ totals, single live bid per provider, min decrement & +120s anti-snipe auto-extend. |
| 5 | **Compare Quotes & BOQ CS** | `/requirements/:id` (`BoqComparativeMatrix`), `/quote-comparison/:id` | `GET /api/requirements/:id/bids`, `GET /api/requirements/:id/stats`, `GET /api/requirements/:id/smart-match`, `POST /api/auctions/:id/reveal` | Sealed / Two-Envelope privacy hides competitor identities and financials until buyer reveal (`409` on `smart-match` & `negotiations` pre-reveal); `reveal` works cleanly even when `auction_configs` row was not pre-created. |
| 6 | **Negotiate, Award & Draft PO** | `/negotiate/:id`, `/requirements/:id` (Accept Bid + Lock L1 modal) | `GET/POST /api/requirements/:id/negotiations*`, `POST /api/requirements/:id/accept-bid`, `GET /api/auctions/:id/purchase-order` | Negotiations restricted to buyer/bidders (`403` outsiders), counter acceptance updates `bidsTable.bidAmount` transactionally; PO HTML uses canonical `calculateUnifiedTaxAndEscrow` and authenticated Blob download. |
| 7 | **Milestone / Sandbox Checkout** | `/payment/:requirementId` (`payment-detail.tsx`), `/escrow/checkout/:bidId` (`escrow-checkout.tsx`), `RazorpayCheckoutModal` | `POST /api/requirements/:id/payment`, `POST /api/escrow/order`, `POST /api/payments/create-order`, `POST /api/webhooks/razorpay` | Fixed double `/api/api/escrow/*` route; removed silent mock-success fallback; UTR submissions stay `pending_manual_verification`; Razorpay webhook guarded by `webhook_events` replay lock + `LedgerService.recordEscrowHoldJournal`. |
| 8 | **Work Proof & Delivery Evidence** | `/payment/:requirementId`, `/requirements/:id` (`MilestoneProofChecklist`) | `POST /api/requirements/:id/payment/submit-proof`, `POST /api/auctions/:id/milestones/:mid/proof` | Restricted to `held` / `in_progress` states, safe http/https proof URLs only. |
| 9 | **Milestone Approval & Release** | `/payment/:requirementId` | `POST /api/requirements/:id/payment/approve-milestone`, `POST /api/escrow/:id/release` | Blocked during active dispute (`409`); transactional `work_proofs` count; durably idempotent via `milestone_payouts` unique constraint; reconciles gateway timeouts before retry. |
| 10 | **Completion & Reviews** | `/payment/:requirementId` (`ContractFeedback`) | `POST /api/reviews` | Enabled only after all milestones complete (`>= totalMilestones`); updates OmniScore. |
| 11 | **Dispute Freeze & Resolution** | `/payment/:requirementId`, `/disputes` (`disputes.tsx`) | `POST /api/requirements/:id/dispute`, `POST /api/disputes/:id/resolve` | Freezes both `payments` and `escrow_payments` (`status='disputed'`); mutual settlement proposals persist durably in `disputesTable`; refund resolutions flag `manual_gateway_refund_required`. |
| 12 | **Cancel / Repost / Repeat** | `/requirements/:id` (`RepostRequirement`), `/dashboard/buyer` | `POST /api/requirements/:id/repost`, `DELETE/PATCH /api/requirements/:id` | Supports reposting closed/expired RFQs and tracking repeat buyer usage. |

### 2.2 Known Edge Cases & Remaining Gaps Tracked for Post-Pilot Hardening
1. **Role-Gating Asymmetry in `requireCompliance`**: Currently `server/src/middlewares/auth.ts` enforces Aadhaar/KYC verification strictly for `solo_provider` and `agency_provider`, while legacy `provider` and `both` roles bypass this check. Keep concierge onboarding strictly on `solo_provider` / `agency_provider` (or tighten `provider` gating before open self-serve launch).
2. **Duplicate Escrow Models (`payments` vs. `escrow_payments`)**: `payment-detail.tsx` uses `/api/requirements/:id/payment*` (`paymentsTable`), while `escrow-checkout.tsx` uses `/api/escrow/*` (`escrow_payments`). `syncUnifiedEscrowStatus` and `hasActiveDisputeFreeze` coordinate state across both, and `milestone_payouts` protects payouts for both, but the data models should be consolidated prior to full production scale.
3. **Cancellation & Refund Settlement**: Dispute/refund reversal ledger entries exist (`LedgerService.recordRefundOrDisputeReversalJournal`), whereas automated Razorpay gateway refund API calls remain manual/admin-operated (`manual_gateway_refund_required`) during the concierge pilot.

---

## 3. Phase 3 — Hyderabad / Telangana Concierge Pilot Validation Plan

### 3.1 Core Hypothesis to Validate
> *"Construction/civil contractors and SME developers in West Hyderabad (Madhapur / Gachibowli / Kukatpally / Miyapur) can source materials or specialist subcontractors faster and with fewer spreadsheet errors when a BOQ is converted into private, comparable line-item RFQs with structured L1/line-item comparison, PO summary, and milestone proof tracking."*

### 3.2 Discovery Interview Guides (Before & During Pilot)

#### Buyer Interview Guide (Civil Contractors, Project Managers, Site Engineers)
1. Walk me through the last subcontract or material package (RMC, TMT steel, plastering, waterproofing, MEP, excavation) you sourced. How did you split the BOQ into vendor packages?
2. How did you send the quantities to suppliers (WhatsApp PDF, Excel, phone calls)? How long did it take to receive 3 comparable quotes?
3. What happened when one vendor excluded transport, GST, or unloading while another included it? How did you normalize rates?
4. Who makes the final award decision (Site Engineer, QS, Managing Partner/Director), and what artifact do they need to sign off (comparative statement, draft PO, WhatsApp confirmation)?
5. Have you had price creep, quantity mismatch, or hidden extras mid-execution? What caused it?
6. How do you currently pay subcontractors/suppliers (advance %, running bills/RA bills, delivery challan signoff, PDCs, RTGS/NEFT)? Would you ever lock funds upfront via a third-party platform, or do you prefer direct RTGS/NEFT after platform award?
7. What makes a contractor hesitate to share a BOQ link online (confidentiality of client rates, vendor poaching, GST/cash split)?
8. If an operator converts your PDF/Excel BOQ into a private vendor comparison sheet within 2 hours, what would make you use it on every new package next month?

#### Supplier / Subcontractor Interview Guide (Trade Contractors & Material Dealers)
1. How do you currently get RFQ inquiries from Hyderabad builders/contractors, and what percentage are worth quoting?
2. When you receive a scanned PDF or WhatsApp photo BOQ, how long does it take to prepare unit rates and submit?
3. Why do you sometimes avoid quoting on platforms (race-to-bottom reverse auctions, visible competitor prices, delayed buyer awards, payment default risk)?
4. What assurances do you need before committing crew or dispatching material (buyer GST verification, clear milestone payment schedule, mobilization advance, signed PO)?
5. Do you prefer sealed single-shot quotes (your price hidden from rivals) or open reverse bidding? Why?
6. If you receive a private mobile link with pre-structured BOQ items and zero fee to submit a quote, what info is missing today that stops you from quoting in 10 minutes?

### 3.3 2–4 Week Concierge Pilot Execution Plan (Zero Fake Liquidity)
- **Geography & Scope**: West Hyderabad / ORR Corridor (`Hyderabad`, `Telangana`), focusing exclusively on 2 high-frequency civil subcategories:
  1. **Bulk Civil Materials**: Fe-550D TMT Steel, M25/M30 RMC, OPC/PPC Cement, River/M-Sand & Aggregates.
  2. **Labor + Material Subcontracts**: Waterproofing, Blockwork/Plastering, MEP/Electrical rough-in, Flooring/Tiling.
- **Guardrail**: **Do NOT seed fake RFQs, AI-generated competitor bids, or simulated payments.** Every RFQ and every bid must belong to a real vetted participant.
- **Week 1 — Supply & Demand Setup**:
  - Recruit **5–8 active civil buyers** (tier-2/3 builders, interior/civil turnkeys, industrial shed contractors) via direct outreach and past networks.
  - Pre-onboard and manually KYC-verify **15–25 local suppliers/subcontractors** across the two focus categories (`PUT /api/admin/users/:id` after collecting GST/PAN/Aadhaar check).
  - Run 60-minute onboarding walkthroughs using `/hyderabad-civil-works` (BOQ-to-RFQ extractor) and private RFQ share links (`RfqShareKit`).
- **Weeks 2–3 — Concierge Live RFQs**:
  - Concierge operator helps each buyer turn 1–2 real upcoming BOQ packages into private RFQs (`sealed` or `two_envelope` preferred if suppliers resist open reverse auctions), sharing the private `/bid/new/:id` links directly to 3–5 verified local suppliers via WhatsApp.
  - Track time-to-first-quote, time-to-3-quotes, BOQ comparative matrix usage (`BoqComparativeMatrix`), and Draft PO downloads.
  - **Payment mode during concierge pilot**: Test quote comparison + PO + milestone proof logging with **offline direct buyer-to-vendor RTGS/NEFT/UPI settlement** OR **Razorpay Test/Sandbox keys only** (`rzp_test_*`). Do **not** hold real third-party funds in an unapproved intermediary nodal setup.
- **Week 4 — Milestone Completion, Debrief & Repeat Decision**:
  - Monitor delivery/work proof uploads (`POST /api/auctions/:id/milestones/:mid/proof` or `/payment/:id`) and completion reviews.
  - Run 20-minute exit debriefs with every buyer and quoting supplier; log whether the buyer posts a 2nd RFQ unprompted.

### 3.4 Minimum Telemetry & Funnel Metrics (`analyticsEventsTable`)
Emit via existing `POST /api/analytics/events` (`server/src/routes/analytics.ts`) across the pilot cohort:
1. `boq_rfq_created` (`requirementId`, `category`, `boqLineCount`, `auctionType`, `city`)
2. `rfq_supplier_invited` (`requirementId`, `channel: "whatsapp_share" | "direct"`, `invitedCount`)
3. `supplier_quote_submitted` (`requirementId`, `bidId`, `quotedWithinHours`, `usedBoqLineRates`)
4. `boq_cs_matrix_viewed` (`requirementId`, `bidCount`)
5. `rfq_awarded` (`requirementId`, `bidId`, `timeToAwardHours`, `quotesReceived`)
6. `draft_po_downloaded` (`requirementId`, `role`)
7. `milestone_proof_submitted` (`requirementId`, `milestoneNumber`)
8. `milestone_approved` (`requirementId`, `milestoneNumber`)
9. `buyer_repeat_rfq_created` (`buyerId`, `priorAwardCount`)

**Core North-Star & Funnel KPIs**:
- `% of RFQs receiving >= 3 comparable BOQ quotes within 48 hours`
- `Median time from BOQ creation to comparable CS award` (vs buyer baseline reported in Week 1 interview)
- `Supplier quote completion rate` (`quotes submitted / invited suppliers opening link`)
- `Unprompted repeat RFQ rate` (`buyers posting >= 2 real RFQs in 4 weeks`)

### 3.5 Concrete Pass / Pivot / Stop Criteria (End of Week 4)

| Outcome | Quantitative & Behavioral Thresholds | Decision |
|---|---|---|
| **PASS (Proceed to Paid Test)** | >= 10 real RFQs posted; >= 70% get >= 3 real comparable BOQ quotes within 48h; >= 5 real awards/POs issued; >= 3 buyers post a 2nd RFQ; buyers confirm >= 50% time saved over WhatsApp/Excel CS. | Lock pricing test cohort, complete CA/Legal + Razorpay Route onboarding, consolidate payment tables. |
| **PIVOT (Narrow Workflow)** | Buyers love BOQ-to-CS & WhatsApp intake but refuse in-app reverse auctions or platform payments (`< 2` in-app awards despite `>= 5` CS comparisons). | Strip auction/escrow gating for Phase 3; focus purely on **Private BOQ-to-RFQ Comparison + Draft PO SaaS** for civil QS teams. |
| **STOP (Invalidate Hypothesis)** | `< 40%` RFQ-to-3-quotes rate after concierge help, `< 2` real awards across 4 weeks, or both buyers & suppliers revert entirely to phone/WhatsApp without opening CS links. | Pause marketplace build; re-interview cohort to diagnose root cause (trust, credit terms, cash settlement, or pricing). |

### 3.6 Pricing Hypotheses to Test (Unvalidated — Do Not Hardcode as Final Pricing)
1. **Hypothesis A — Buyer SaaS Seat (Zero Transaction Friction)**: ₹1,999–₹4,999/month per contractor firm for unlimited BOQ AI extraction, private supplier RFQ links, comparative statements, and PO generation (avoids taking a % cut on thin-margin bulk steel/cement trades).
2. **Hypothesis B — Verified Award / Milestone Fee**: 0.5%–1.0% only on **subcontract labor/turnkey packages** where milestone tracking + verification adds trust, capped per PO (since 2% flat fee kills bulk commodity steel/cement margins).
3. **Hypothesis C — Supplier Verified Badge / Lead Access**: Paid verified directory / tender alert subscription (₹999/mo) tested only after buyers bring consistent private RFQ volume.

### 3.7 Pre-Paid-Launch Validation Gate Checklist (Mandatory Before Live Money)
- [ ] **Legal & RBI/PSS Act Review**: Written legal signoff confirming whether OmniBid operates purely as an invoicing/SaaS software layer, a licensed Payment Aggregator/Escrow partner (`Razorpay Route` with compliant nodal settlement), or requires an RBI-regulated escrow/nodal bank agreement before touching third-party contract funds.
- [ ] **Tax / CA Review**: Chartered Accountant signoff on `shared/gstin-tds.ts` (`TAX_RULE_VERSION`): Section 194C (1%/2% above ₹30k single / ₹1L aggregate), Section 194J, Section 206AA (20% missing/invalid PAN), Section 194O (e-commerce operator TCS/TDS applicability), GST SAC codes (`9983`/`9954`), and statutory invoice/Form 16A formatting.
- [ ] **Payment Provider Onboarding**: Live Razorpay KYC approval, Route Linked Accounts enabled and verified for every pilot vendor (`razorpayLinkedAccountId`), live `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` configured, and end-to-end webhook replay + transfer reconciliation tested in Razorpay Sandbox.
- [ ] **Database, Migrations & CI Enforcement**: Apply `0001_canonical_schema.sql`, `0002_payouts_ledger_security.sql`, and `rls_policies.sql` to staging/production Postgres; push workspace commits to GitHub and verify green CI workflow (`schema:check`, `typecheck`, `build`, `test`, `master-audit.ts`, plus live Postgres integration tests in `tests/integration/business-logic.test.ts`).
- [ ] **Security & Operations Readiness**: Configure `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY`, `SESSION_SECRET`, `AFFILIATE_CRON_SECRET`, `ALLOWED_ORIGINS`, runbook for `reconciliation_required` payouts and disputed milestone arbitration, and resolve direct `zod@4` migration prior to public scale.
