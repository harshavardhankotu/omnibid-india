# OmniBid India — Prioritized Next Steps & Pilot Launch Checklist

**Date:** 2026-12-18  
**Current State:** All 10 initial audit remediations plus 15 code/UI/truthfulness fixes from this audit pass (including `GET /api/bids/:id`, fixed `/marketplace` and `/escrow/checkout/:bidId` data fetching, `vendorQualificationRequired` parsing, sealed `smart-match`/`negotiations` privacy, durable dispute proposals, PAN/GSTIN validation, milestone race protection, and product-copy alignment) are implemented and verified locally. **Changes are local to `/app/applet` (unpushed, undeployed, without a live PostgreSQL instance or live Razorpay account).**

---

## Prioritized Remediation & Launch Roadmap

### P0 — Blocking Infrastructure & Release Integrity (Do Before Any Real User Traffic)
1. **Persist & Push AI Studio Workspace Changes to GitHub**
   - *Owner*: Engineering Lead
   - *Action*: Reconcile `/app/applet` changes onto a clean Git branch against `harshavardhankotu/omnibid-india` (`main`), commit all migrations (`0001`, `0002`, `rls_policies.sql`), code fixes, docs, and updated `.github/workflows/production.yml`, and verify GitHub Actions runs green end-to-end.
   - *Acceptance*: Green GitHub Actions run (`schema:check`, `typecheck`, `build`, `npm test`, `master-audit.ts`, `bun audit --prod --audit-level=critical`).
2. **Provision Managed PostgreSQL + Apply Canonical Migrations & RLS**
   - *Owner*: DevOps / Backend Lead
   - *Action*: Provision staging/production PostgreSQL (with TLS), apply `0001_canonical_schema.sql`, `0002_payouts_ledger_security.sql`, and `rls_policies.sql`, verify `ALLOW_MOCK_DB` is **unset / `false`**, and configure required production secrets (`DATABASE_URL`, `JWT_SECRET`, `SESSION_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `AFFILIATE_CRON_SECRET`, `ALLOWED_ORIGINS`).
   - *Acceptance*: `/health` returns `200` (`database: "connected"`), `tests/integration/business-logic.test.ts` (all 4 live DB tests) **passes** instead of skipping, and server fails closed (`503`) if DB is stopped.
3. **Configure Gemini API Key Billing/Quota or Graceful Degrade**
   - *Owner*: Backend / Ops
   - *Action*: Resolve `GEMINI_AUTH_ERROR` seen in runtime logs by provisioning a valid non-rate-limited `GEMINI_API_KEY` on the server environment, while keeping manual BOQ entry as zero-blocker fallback when AI extraction is disabled/throttled.
   - *Acceptance*: `POST /api/ai/boq-draft` extracts a test Hyderabad civil BOQ with confidence labels, and `requirements/new` works seamlessly even when `GEMINI_API_KEY` is blank.

### P1 — Payment, Compliance & Pilot Safety Gates (Mandatory Before Live Money)
4. **Razorpay Sandbox -> Route Legal & CA Signoff**
   - *Owner*: Founder + CA + Legal Counsel
   - *Action*: Keep live payment keys **off** during early concierge pilot (use direct offline buyer-to-vendor RTGS/NEFT settlement OR `rzp_test_*` sandbox only). Obtain written CA signoff on `shared/gstin-tds.ts` (`TAX_RULE_VERSION`) and legal/RBI PA confirmation before turning on `rzp_live_*` + Razorpay Route split settlements (`razorpayLinkedAccountId`).
   - *Acceptance*: Signed tax/legal memo; successful Razorpay Sandbox capture -> webhook replay -> milestone payout transfer -> timeout reconciliation drill.
5. **Tighten Legacy Role Compliance & Consolidate Dual Escrow Tables**
   - *Owner*: Backend Engineer
   - *Action*: Extend `requireCompliance` KYC enforcement beyond `solo_provider`/`agency_provider` to `provider` and `both` before opening self-serve signups; consolidate `payments` (`/api/requirements/:id/payment*`) and `escrow_payments` (`/api/escrow/*`) into a single canonical payment flow.
   - *Acceptance*: Unverified `provider`/`both` accounts blocked (`403 COMPLIANCE_GATE_BLOCKED`); single payment state machine across UI and API.
6. **Add Real Chromium E2E Tests + Resolve `zod@4` Advisory**
   - *Owner*: QA / Frontend Engineer
   - *Action*: Run Playwright Chromium tests against the running staging server across desktop (`1440px`) and mobile (`375px`) viewports covering Buyer BOQ -> `/marketplace` -> Supplier Quote -> Sealed Reveal -> Quote Comparison Matrix -> Draft PO -> `/escrow/checkout/:bidId` -> Milestone Proof -> Dispute Freeze. Schedule coordinated `zod@4` + `drizzle-zod` upgrade to clear the single remaining high prod advisory (`GHSA-mrhx-c7xc-m3w5`).
   - *Acceptance*: Zero console/runtime errors, WCAG focus/contrast check passed on mobile & desktop, and `0` high/critical advisories on `bun audit --prod`.

### P2 — Hyderabad Concierge Pilot Execution (Weeks 1–4)
7. **Onboard 5–8 Civil Buyers & 15–25 Pre-Vetted Local Suppliers**
   - *Focus*: West Hyderabad (`Madhapur`, `Gachibowli`, `Kukatpally`, `Miyapur`), strictly Bulk Civil Materials (TMT steel, RMC, cement, sand/aggregates) & Waterproofing/MEP/Masonry subcontracts.
   - *Guardrail*: Zero seeded/fake RFQs or competitor bids; concierge operator verifies GSTIN/PAN/Aadhaar via `PUT /api/admin/users/:id`.
8. **Run 10+ Real Private BOQ RFQs & Measure Week-4 Pass/Pivot Gate**
   - *Targets*: `>= 70%` RFQs getting `>= 3` comparable BOQ quotes within 48h, `>= 5` real awards/POs, `>= 3` unprompted repeat buyer RFQs (`analyticsEventsTable`).

### P3 — Post-Pilot Scale & Product Polishing
9. **Client Bundle Code-Splitting**: Split ~2.48 MB Vite bundle using `React.lazy` per route (`/admin/*`, `/hyderabad-civil-works`, charts) to improve mobile field-engineer load speed on 4G connections.
10. **Self-Serve Supplier Onboarding & Automated Refund API**: Add automated Razorpay refund execution + operator arbitration UI (`reconciliation_required` queue) after concierge volume proves unit economics.
