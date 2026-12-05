# OmniBid India Repository Audit Report

**Review date:** 2026-12-06
**Repository copy:** `omnibid-india-audit`, branch `main`
**Status:** Local changes only; not committed or pushed

## Executive summary

The audit focused on marketplace bidding and awards, payment/escrow transitions, privacy boundaries, database TLS configuration, and the related API contracts and tests. Several material business-logic and security issues were corrected, including invalid awards, public buyer contact disclosure, sealed-bid leakage, and disabled TLS verification.

The repository is **not ready for processing real funds in production** until the remaining payout-concurrency, tax-rule, and dependency-lockfile issues below have been resolved and verified in a staging environment.

## Findings fixed

| Area | Finding and remediation |
|---|---|
| Bidding | Added provider-role, open-auction, self-bid, deadline, budget, and sealed-envelope requirements. Duplicate live bids now include pending and approved two-envelope bids. |
| Awards | Reject bids belonging to another requirement, self-awards, over-budget bids, and bids in invalid states. Award creation now uses a conditional status update and inserts the payment through the same database transaction. |
| Cancellation | Cancellation now uses a conditional update so it cannot overwrite an award/closed state if the requirement changes concurrently. |
| Buyer privacy | Public requirement details no longer return buyer email, phone, or pincode in the buyer profile. |
| Sealed bids | Masked Envelope A attachment URLs from non-participants and hid two-envelope financial information until approval. |
| Payments | Bound payment initialization to the awarded bid, reused pending gateway orders, validated captured Razorpay status/order/currency/amount, and tightened milestone proof ownership and state checks. |
| Payouts | Prevented full release after milestone payout begins, atomically claimed the full-release state, and stopped treating a mobilization advance as paid before an actual transfer. |
| Transport security | Removed database TLS certificate-verification bypasses from runtime and maintenance scripts; corrected setup guidance. |
| Contracts and tests | Updated OpenAPI/generated schemas and added regression tests for the fixes. |

## Remaining risks and recommended priority

### P0 — Make milestone disbursement concurrency-safe

The milestone approval route checks for an approved proof, calls the external transfer, and only then commits approval and increments `milestonesCompleted`. There is no durable atomic reservation/unique constraint for the milestone transfer. Concurrent approval requests can both pass the initial check and potentially send duplicate transfers; stale reads can also make the counter inaccurate.

**Recommendation:** Add a database-backed per-payment/per-milestone payout claim with a unique constraint, persist transfer state and provider reference, and use a gateway-supported idempotency key. Reconcile uncertain transfer outcomes before allowing retries. Exercise simultaneous requests in integration tests.

### P0 — Resolve dependency advisories in the deployment lockfile

The recorded production dependency audit reported **34 advisories: 1 critical, 14 high, and 19 moderate**, including `proxy-addr` and other transitive packages. The committed `pnpm-lock.yaml` remains unchanged. Attempts to use the current pnpm setup exposed a mismatch between lockfile overrides, package/workspace configuration, and the installed package-manager workflow.

**Recommendation:** Confirm the intended pnpm version and workspace layout, reconcile the manifests/overrides, update the lockfile with the project’s supported package manager, then run a frozen install and production audit. Do not rely on the locally resolved npm dependency tree as evidence that the committed pnpm lockfile is safe.

### P1 — Unify and validate tax calculations

Payment and award calculations use a flat 2% TDS rule above a threshold, while the escrow service/master audit covers rates that vary by sector and entity type. These paths can produce different net contractor payouts for the same contract.

**Recommendation:** Have an Indian tax professional confirm the applicable sections, thresholds, entity handling, and PAN/GST cases. Implement one shared calculation service and test the same contracts through every payment path before release.

### P1 — Make bid uniqueness a database invariant

The request-level duplicate check now blocks sequential repeated live bids, including two-envelope bids awaiting review. Concurrent requests can still both pass the check before either inserts.

**Recommendation:** Decide whether one live bid per provider/requirement is the intended business rule, then enforce it with a database constraint/index or a transaction/locking strategy that also allows the intended withdrawal-and-resubmission flow.

### P1 — Define payout reconciliation and operational controls

Full payout intentionally remains locked if the gateway result is uncertain, to avoid a second transfer. That is safer than blind retry but currently requires manual reconciliation.

**Recommendation:** Provide an auditable reconciliation workflow with operator permissions, provider transaction lookup, recorded evidence, and alerts for payments left `in_progress`.

### P2 — Reduce initial client bundle size

The production build succeeds, but Vite reports a roughly **2.48 MB minified** JavaScript chunk (about **698 KB gzip**).

**Recommendation:** Profile route-level imports and split large feature bundles; verify the real user impact before changing chunk configuration.

## Verification performed

- Full test suite: **193 passed, 4 skipped** across 27 test files (one file skipped).
- Targeted audit regression suite: **7 passed**.
- Monorepo typecheck: passed.
- Client and server production builds: passed.
- Repository master audit script: **30/30 criteria passed**.
- `git diff --check`: passed.

Build caveat: Vite emitted the existing large-chunk warning noted above. Tests/builds used the local test setup; no production database, live payment account, or deployed environment was exercised.

## Scope and limitations

This was a source-level audit centered on high-risk marketplace and payment flows, related API contracts, database TLS configuration, and automated tests. It was not a formal penetration test, independent legal/tax opinion, full infrastructure review, or live end-to-end payment certification.

The changes are present in the local working copy only. They have not been committed, pushed, or deployed.

## Agent-facing text audit

### Inventory and classification

Sizes below are the byte counts captured before pruning on 2026-12-06. “Restates source” means the document duplicates code, types, configuration, or tests; “enforceable” means a command or test can verify it. Judgment-call content is identified separately. `AUDIT_REPORT.md` was 6,722 bytes at the time of this inventory; it is a requested audit deliverable, not an instruction file.

| File | Bytes | Claim groups and classification | Disposition |
|---|---:|---|---|
| `README.md` | 8,197 | Product/architecture/security/stack assertions: mostly restate source or were unsupported/stale. Setup and test commands: mechanically checkable from package scripts and CI. Universal-marketplace positioning: judgment/marketing. | Replaced with 957-byte project overview and verified command summary. |
| `DATA_DICTIONARY.md` | 4,663 | View names, columns, formulas: restate `drizzle/migrations/analytics_views.sql`; several descriptions overclaimed captured/collected status not expressed by the SQL. | Deleted; SQL is the source of truth. |
| `DEPLOYMENT.md` | 4,699 | CI and hosting claims: restate or conflict with `.github/workflows/production.yml`; environment settings are operational configuration, not enforced in this repository. | Deleted as stale/contradictory. |
| `DEPLOYMENT_GUIDE.md` | 11,348 | Commands, env names, route paths: restate or conflict with package scripts/runtime code. Rollback instructions included a destructive schema-drop command. | Deleted; not safe to treat as operational runbook. |
| `docs/api-map.md` | 980 | API endpoint claims: restate server routes and generated API contracts; labelled “Phase A.” | Deleted as stale. |
| `docs/env-setup.md` | 1,486 | Environment variable purposes: restate runtime references; included stale integrations/names. | Deleted; `.env.example` and source are authoritative. |
| `docs/local-testing-guide.md` | 988 | Node version, setup, scripts and tests: mechanically checkable, but several commands/packages were stale or absent. | Deleted; root package scripts and CI are authoritative. |
| `docs/qa-matrix.md` | 1,010 | Expected API/UI behavior: mechanically testable in principle; assertions were old “Phase A” scenarios and not a trustworthy current test inventory. | Deleted; current Vitest tests are the executable record. |
| `docs/route-map.md` | 709 | UI paths: restate client routes and were labelled “Phase A.” | Deleted as stale. |
| `AUDIT_REPORT.md` | 6,722 at inventory | Audit findings and prioritized business/security judgment calls; not onboarding or agent instructions. | Kept as the user-requested audit deliverable. |

Repository search found no `AGENTS.md`, `SKILL.md`, Gemini rule file, `.github/instructions` file, or `.cursor/rules` file. `.gitignore` contained two references to nonexistent NX instruction files; those dead entries were removed. `server/src/lib/gemini.ts` and `server/src/services/gemini.service.ts` are implementation code, not Gemini instructions or skills.

### Pruning and measurable text reduction

The eight removed guides totalled 25,883 bytes; the root README fell from 8,197 to 957 bytes. The scanned prose set (README plus those guides) fell from 34,080 to 957 bytes, a **97.2% byte reduction**. This measures file size, not actual model tokenization or task performance. The previous audit report remains separately available as a deliverable.

The retained README only gives a short project description, the commands already declared in the root package scripts, and pointers to source directories. Those commands were checked against `package.json`/CI; `npm run typecheck` passed during this pass. Runtime behavior and database facts are left in executable source/tests rather than copied into another guide.

### Ablation evaluation status and limits

The requested blinded 3-condition × 3-replicate experiment was **not run**. This environment does not expose a way to control/remove injected system and extension context in fresh sessions, prove the three clean commits differ only in the selected text, inspect complete file-open transcripts for every replicate, or guarantee an independent blinded judge model. Running sessions without those controls would not be a valid ablation and could leak condition identity into judging.

No preregistered score threshold, rubric scores, blinded diffs, or scorecard are claimed. The pruning above was based on verifiable duplication, staleness, and safety conflicts—not on an ablation result. In this session, all nine pre-prune Markdown documents were opened for inspection; that establishes access, **not** that their text improved task outcomes. Actual context-window value remains unmeasured.

To complete the experiment properly, run the three conditions in an evaluation harness that can pin model/version, remove condition leakage, capture file-open/tool transcripts, and provide blinded independent grading. Pre-register the rubric and prune threshold before launching the nine runs; do not retain additional agent instructions or skills based on this unrun experiment.
