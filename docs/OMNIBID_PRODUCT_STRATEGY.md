# OmniBid India — Product Strategy, Competitive Landscape & AI Safety Plan

**Date:** 2026-12-18  
**Pilot Hypothesis:**  
> *“Construction/civil contractors in West Hyderabad (Madhapur / Gachibowli / Kukatpally / Miyapur) can source bulk civil materials or specialist subcontractors faster and with fewer spreadsheet errors when a BOQ becomes private, comparable supplier RFQs with quote comparison, award, Draft PO, and delivery milestone proof tracking.”*

---

## Section E.1 — Grounded Competitive Matrix (India Construction & Procurement)

| Platform / Category | Primary Focus | Fee / Monetization Model | Bidding / Workflow Strength | Structural Gap OmniBid Exploits |
|---|---|---|---|---|
| **GeM (Government e-Marketplace)** | Public/PSU procurement across India | Zero buyer fee; ~0.3%–0.5% seller transaction charge (waived/capped on tiers) | Custom/BOQ bids, RA elimination & anti-snipe rules, strict compliance enforcement | Restricted to government entities & heavy compliance bureaucracy; private SME builders cannot run private subcontracts or fast local supplier BOQs |
| **TenderTiger / Tender247** | Public tender aggregation & alerts (CPPP, GeM, state portals) | Annual/tiered SaaS subscriptions for tender alerts & Bid Management Systems (BMS) | Wide scraping coverage of government tenders & document alerts | Discovery-only for public tenders; no structured line-item subcontractor RFQ workflow, quote comparison matrix, or milestone proof tracking for private builders |
| **QuicBid / BuyForBuild** | Private bulk building-material B2B procurement (cement, steel, RMC) | Commission / distributor margin or supplier subscription | Blind-bidded bulk construction material RFQs, daily factory/rate quotes | Focused primarily on standardized commodity materials; weaker fit for custom multi-line subcontract BOQs (MEP, waterproofing, masonry) + RA-bill milestone evidence |
| **Bidcore / BidcoreAI** | Construction estimation, quantity takeoff & DPR/WBS planning | SaaS seat / enterprise project estimation licensing | Automated quantity takeoff, CPWD/MoRTH rate estimation, WBS/DPR generation | Stops at pre-tender cost estimation; does not run live multi-vendor private RFQ collection, supplier quote comparison, or post-award delivery milestone tracking |
| **WhatsApp + Excel (Status Quo)** | ~90% of SME Tier-2/3 Hyderabad civil contractors | Zero software cost (high hidden QS labor & dispute cost) | Frictionless supplier reach via WhatsApp groups & phone calls | Unstructured PDF/photo rates, apples-to-oranges GST/freight exclusions, zero audit trail on rate revisions, lost RA-bill evidence |
| **OmniBid India (Pilot Position)** | Private SME Civil BOQ-to-Quote-to-Milestone Tracker | **Pilot**: ₹0 transaction gate; **Phase 3 Test**: Buyer SaaS seat (₹1,999–₹4,999/mo) or capped subcontract milestone fee | Turns PDF/text BOQ into private WhatsApp-shareable line-item RFQ, L1/L2 matrix, Draft PO & milestone proof log | Must earn habitual repeat usage on BOQ CS speed **before** attempting full marketplace discovery or regulated third-party escrow pooling |

---

## Section E.2 — Regulatory Guardrails (RBI PA Directions & Razorpay Route)

1. **RBI Payment Aggregator (PA) Master Directions Boundary**:
   - Under RBI PA / PSS Act guidelines, collecting buyer funds into an intermediary platform account to hold and disburse later to subcontractors constitutes regulated Payment Aggregator / nodal activity (requiring RBI authorization and ₹15 Cr -> ₹25 Cr minimum net worth thresholds).
   - **Rule for OmniBid**: OmniBid **must never hold or pool real third-party contract funds** on its own balance sheet or unapproved nodal account.
2. **Permitted Production Settlement Paths**:
   - **Path A (Recommended for Pilot & Phase 2)**: **SaaS Workflow + Direct Buyer-to-Vendor Settlement** — OmniBid generates the BOQ Comparative Statement, Draft PO, GST/TDS breakdown (`shared/gstin-tds.ts`), and milestone proof ledger; buyers pay vendors directly via corporate NEFT/RTGS/UPI and log UTR/receipt references (`pending_manual_verification` until verified).
   - **Path B (Automated Split Settlement Only After Onboarding)**: **Razorpay Route** (or licensed escrow partner) where funds move directly through RBI-licensed aggregator rails to KYC-verified `razorpayLinkedAccountId` vendor accounts (`milestone_payouts` + webhook idempotency already implemented in `server/src/services/escrow.service.ts`). Requires formal legal + CA signoff prior to enabling live keys (`rzp_live_*`).

---

## Section E.3 — Seven Core Product Strategy Decisions

1. **Initial ICP & Wedge**:  
   Target **West Hyderabad civil contractors, turnkey interior/commercial builders, and SME developers** (₹2 Cr–₹50 Cr active site volume) who currently spend 4–8 QS hours per package chasing WhatsApp/PDF quotes and building Excel comparative statements (CS). Focus strictly on **2 packages**: Bulk Civil Materials (TMT steel, RMC, cement, aggregates) and Labor+Material Subcontracts (waterproofing, blockwork/plastering, electrical/MEP rough-in).
2. **Solving Asymmetric Buyer Pain vs. Supplier Friction**:  
   Suppliers resist open marketplaces where competitors undercut publicly and buyers fish for benchmark rates. **Solution**: Buyers start with **private invited suppliers** (their own trusted 3–5 dealers/subcontractors via `RfqShareKit`), using **sealed single-shot or two-envelope quotes** so suppliers never suffer race-to-the-bottom exposure before qualification.
3. **Right Auction Mode by Package Type**:  
   - **Standardized Bulk Materials (TMT, Cement, Aggregates)**: `reverse` (or short timed window) works only after specs/freight/GST terms are locked line-by-line.
   - **Work Subcontracts (Waterproofing, MEP, Civil Execution)**: `sealed` or `two_envelope` prevents unqualified underbidding and lets QS compare technical compliance (`Envelope A`) before opening commercials (`Envelope B`).
4. **Payment & Escrow Trust Without Regulatory Exposure**:  
   Replace all `"100% Escrow Protected"` / `"Zero Dispute Guarantee"` claims (already removed in this audit) with **“Milestone-Linked BOQ & Delivery Proof Tracking”** during pilot. Let buyers settle via direct RTGS/NEFT against OmniBid Draft POs while testing whether automated Razorpay Route split-pay increases close rates enough to justify PA onboarding cost.
5. **Monetization Sequencing**:  
   - **Do NOT charge a flat 2% fee on bulk materials** (steel/cement dealer margins are 1.5%–4%; 2% fee triggers instant off-platform bypass).
   - **Sequence**: (1) Validate weekly workflow value free during 4-week Hyderabad concierge pilot; (2) Test **Buyer SaaS Seat (₹1,999–₹4,999/month per contractor firm)** for unlimited BOQ AI extraction, CS export, and Draft POs; (3) Test **0.5%–1.0% capped milestone verification fee** only on labor/turnkey subcontracts when Razorpay Route is live.
6. **Zero-Fake-Liquidity Acquisition Loop**:  
   Never seed synthetic RFQs, fake bidder counts, or simulated GMV. Acquire 1 buyer -> convert their next 2 real BOQs -> invite their existing 4–5 Hyderabad suppliers onto `/compliance` -> those vetted suppliers gain a verified profile and receive future curated private RFQs from neighboring Hyderabad pilot buyers.
7. **Long-Term Defensibility & Moat**:  
   Not generic LLM chat or scraped government tenders. Defensibility compounds through: (a) **normalized Hyderabad micro-market BOQ unit-rate history** across real awarded packages, (b) **site delivery & milestone dispute evidence graphs** per subcontractor (`OmniScore` backed by real completed POs), and (c) **pre-vetted compliance vault records** (verified GSTIN, PAN, and insurance).

---

## Section E.4 — AI Feature Strategy, Evaluation & Guardrails

| AI Feature (`server/src/routes/ai-copilot.ts`, `gemini.ts`) | User Value | Verified Failure Modes | Required Guardrails & Eval Gates |
|---|---|---|---|
| **BOQ PDF / Photo Extractor (`/api/ai/boq-draft`, `/api/ai/document-analyze`)** | Eliminates manual line-item typing from messy contractor Excel/PDFs | `GEMINI_AUTH_ERROR` / rate limits; hallucinated units (`MT` vs `Bags`), wrong quantities, missed GST exclusions | Mandatory **human confirmation gate** highlighting low-confidence rows; preserve raw file alongside extracted table; graceful non-crashing manual edit fallback when Gemini returns upstream error |
| **Smart Match & AI Bid Comparison (`/requirements/:id/smart-match`)** | Summarizes trade-offs (price vs delivery timeline vs verified trust) | Previously lacked sealed pre-reveal guard (fixed in this audit); risk of over-weighting lowest price over qualification | Strict sealed-auction block (`409` pre-reveal); deterministic numeric calculation (`BoqComparativeMatrix`, integer paise) separate from LLM narrative summary |
| **Government Tender Grounding (`government-tenders.service.ts`)** | Contextual public tender feed | Upstream Search Grounding rate limits (`Background search grounding deferred after upstream limit/error`) | Non-blocking background execution so app health/core RFQ loop never crashes; never fabricate buyer GSTINs (fixed in this audit); label unverified public entities clearly |
| **AI Quality Evaluation Metrics** | Ensures trustworthy pilot output | Untested extraction accuracy on scanned Telugu/English site BOQs | Before self-serve rollout, evaluate on **25 real anonymized Hyderabad BOQs**: >= 95% exact quantity/unit extraction accuracy, 0 silent GST/tax hallucinations, < 5s median extraction latency or clean manual fallback |
