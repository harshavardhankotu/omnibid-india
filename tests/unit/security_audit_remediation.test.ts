import { describe, it, expect, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import app from "../../server/src/app.js";
import { signToken } from "../../server/src/middlewares/auth.js";
import {
  EscrowService,
  computeMilestonePayoutPaise,
} from "../../server/src/services/escrow.service.js";
import { LedgerService } from "../../server/src/services/ledger.service.js";
import { computeCalibratedVendorScore } from "../../server/src/routes/market.js";
import { resetDisputeProposalsForTests } from "../../server/src/routes/disputes.js";
import {
  GovernmentTendersService,
  isTenderExpired,
  parseGroundedTenderResponse,
} from "../../server/src/services/government-tenders.service.js";
import { db as serverDb } from "../../server/src/db/connection.js";
import {
  users as srvUsers,
  requirements as srvRequirements,
  bids as srvBids,
  escrow_payments as srvEscrows,
} from "../../server/src/db/schema.js";
import {
  db as wsDb,
  usersTable,
  categoriesTable,
  requirementsTable,
  bidsTable,
  paymentsTable,
  disputesTable,
} from "../../drizzle/src/index.js";
import { eq } from "drizzle-orm";

const TEST_KEY_SECRET = "rzp_test_secret_hardened_audit_998877";

function signRzp(orderId: string, paymentId: string): string {
  return crypto
    .createHmac("sha256", TEST_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
}

describe("Security Audit Remediation — Critical, High & Business Logic Hardening", () => {
  beforeEach(() => {
    EscrowService.resetRuntimeStateForTests();
    EscrowService.setRazorpayProviderForTests(null);
    resetDisputeProposalsForTests();
  });

  afterEach(() => {
    EscrowService.setRazorpayProviderForTests(null);
  });

  // 1. Critical #1: RLS policy hardening
  it("locks down users RLS policy against password_hash exposure and exposes safe public_user_profiles view", () => {
    const rlsPath = path.resolve(process.cwd(), "drizzle/migrations/rls_policies.sql");
    const sqlText = fs.readFileSync(rlsPath, "utf-8");

    // Must NOT allow unrestricted SELECT on users
    expect(sqlText).not.toMatch(/CREATE POLICY select_users ON users[^;]*?USING\s*\(\s*true\s*\)/i);
    // Must restrict select_users to owner only
    expect(sqlText).toMatch(/CREATE POLICY select_users ON users[^;]*?TO authenticated[^;]*?USING\s*\(\s*id\s*=\s*auth\.uid\(\)\s*\)/i);
    // Must revoke direct password_hash select
    expect(sqlText).toMatch(/REVOKE SELECT \(password_hash\) ON TABLE users/i);
    // Must define public_user_profiles view WITHOUT sensitive credential/PII columns
    const viewMatch = sqlText.match(/CREATE OR REPLACE VIEW public_user_profiles[\s\S]*?FROM users;/i);
    expect(viewMatch).not.toBeNull();
    expect(viewMatch![0]).not.toMatch(/password_hash|pan_number|aadhaar|razorpay_account|phone|email/i);
    // Must define participant-scoped RLS on payments, escrow_payments, disputes, work_proofs
    expect(sqlText).toMatch(/CREATE POLICY select_payments ON payments/i);
    expect(sqlText).toMatch(/CREATE POLICY select_escrow_payments ON escrow_payments/i);
    expect(sqlText).toMatch(/CREATE POLICY select_disputes ON disputes/i);
    expect(sqlText).toMatch(/CREATE POLICY select_work_proofs ON work_proofs/i);
  });

  // 2 & 3. Critical #2 & #3: Escrow order binding, captured amount verification, & milestone idempotency
  it("verifies Razorpay captured payment amount/currency/order binding and prevents duplicate or premature milestone releases", async () => {
    const buyerId = crypto.randomUUID();
    const providerId = crypto.randomUUID();
    const reqId = crypto.randomUUID();
    const bidId = crypto.randomUUID();
    const otherReqId = crypto.randomUUID();

    await serverDb.insert(srvUsers).values([
      { id: buyerId, role: "buyer", name: "Audit Buyer", email: `buyer_${buyerId.slice(0, 6)}@test.in` },
      {
        id: providerId,
        role: "provider",
        name: "Audit Contractor",
        email: `prov_${providerId.slice(0, 6)}@test.in`,
        razorpayLinkedAccountId: "acc_verified_live_contractor_001",
        entityType: "company",
      },
    ]);
    await serverDb.insert(srvRequirements).values({
      id: reqId,
      buyerId,
      title: "RCC Drainage Package",
      sector: "Construction",
      budget: "100000.00",
      maxBudget: "100000.00",
      timeline: "60 days",
      status: "open",
    });
    await serverDb.insert(srvBids).values({
      id: bidId,
      requirementId: reqId,
      providerId,
      proposalText: "Complete 3-stage RCC work",
      message: "Complete 3-stage RCC work",
      bidAmount: "100000.00",
      milestoneCount: 3,
      status: "pending",
    });

    // Expected: bid = 100,000 INR -> 2% fee = 2,000 -> total payable = 102,000 INR (10,200,000 paise)
    // TDS (Construction, company, 2%) = 2,000 INR -> net payout = 98,000 INR (9,800,000 paise)
    const createdOrderId = `order_audit_${Date.now()}`;
    const capturedPaymentId = `pay_audit_${Date.now()}`;
    let mockPaymentResponse: any = {
      id: capturedPaymentId,
      order_id: createdOrderId,
      status: "captured",
      currency: "INR",
      amount: 10200000,
    };
    let transferCalls = 0;

    EscrowService.setRazorpayProviderForTests(() => ({
      keySecret: TEST_KEY_SECRET,
      client: {
        orders: {
          create: async () => ({ id: createdOrderId, amount: 10200000, currency: "INR" }),
          fetch: async () => ({
            id: createdOrderId,
            amount: 10200000,
            currency: "INR",
            notes: { requirementId: reqId, bidId },
          }),
        },
        payments: {
          fetch: async () => mockPaymentResponse,
          transfer: async (_payId: string, payload: any) => {
            transferCalls += 1;
            return {
              id: `trf_audit_${transferCalls}`,
              items: [{ id: `trf_audit_${transferCalls}`, amount: payload.transfers[0].amount }],
            };
          },
        },
      },
    }));

    const order = await EscrowService.createEscrowOrder(reqId, bidId);
    expect(order.orderId).toBe(createdOrderId);
    expect(order.totalAmountPaise).toBe(10200000);

    const validSig = signRzp(createdOrderId, capturedPaymentId);

    // Reject if captured payment amount is underpaid (even with valid HMAC!)
    mockPaymentResponse = {
      id: capturedPaymentId,
      order_id: createdOrderId,
      status: "captured",
      currency: "INR",
      amount: 100, // ₹1 instead of ₹1,02,000
    };
    await expect(
      EscrowService.verifyAndHoldEscrow({
        requirementId: reqId,
        bidId,
        razorpayOrderId: createdOrderId,
        razorpayPaymentId: capturedPaymentId,
        signature: validSig,
      })
    ).rejects.toThrow(/does not match expected total/i);

    // Reject if payment status is only 'authorized' (not captured)
    mockPaymentResponse = {
      id: capturedPaymentId,
      order_id: createdOrderId,
      status: "authorized",
      currency: "INR",
      amount: 10200000,
    };
    await expect(
      EscrowService.verifyAndHoldEscrow({
        requirementId: reqId,
        bidId,
        razorpayOrderId: createdOrderId,
        razorpayPaymentId: capturedPaymentId,
        signature: validSig,
      })
    ).rejects.toThrow(/not captured/i);

    // Reject if order bound to a different requirement
    mockPaymentResponse = {
      id: capturedPaymentId,
      order_id: createdOrderId,
      status: "captured",
      currency: "INR",
      amount: 10200000,
    };
    await expect(
      EscrowService.verifyAndHoldEscrow({
        requirementId: otherReqId,
        bidId,
        razorpayOrderId: createdOrderId,
        razorpayPaymentId: capturedPaymentId,
        signature: validSig,
      })
    ).rejects.toThrow();

    // Valid captured INR payment with exact amount succeeds
    const verified = await EscrowService.verifyAndHoldEscrow({
      requirementId: reqId,
      bidId,
      razorpayOrderId: createdOrderId,
      razorpayPaymentId: capturedPaymentId,
      signature: validSig,
    });
    expect(verified).toBe(true);

    const [escrowRow] = await serverDb
      .select()
      .from(srvEscrows)
      .where(eq(srvEscrows.razorpay_order_id, createdOrderId))
      .limit(1);
    expect(escrowRow).toBeTruthy();
    expect(escrowRow.status).toBe("held");

    // Out-of-bounds milestone indices rejected
    await expect(EscrowService.releaseMilestoneDisbursement(escrowRow.id, 0)).rejects.toThrow(/positive integer/i);
    await expect(EscrowService.releaseMilestoneDisbursement(escrowRow.id, 4)).rejects.toThrow(/Invalid milestoneIndex/i);

    // Releasing milestone 3 first must NOT mark the whole escrow released when 1 & 2 are still unpaid
    const rel3 = await EscrowService.releaseMilestoneDisbursement(escrowRow.id, 3);
    expect(rel3.isFullyReleased).toBe(false);
    expect(rel3.idempotentReplay).toBe(false);
    expect(transferCalls).toBe(1);

    // Replaying milestone 3 returns idempotent result WITHOUT sending a second transfer
    const rel3Replay = await EscrowService.releaseMilestoneDisbursement(escrowRow.id, 3);
    expect(rel3Replay.idempotentReplay).toBe(true);
    expect(rel3Replay.transferId).toBe(rel3.transferId);
    expect(transferCalls).toBe(1);

    // Release milestone 1 and 2 -> now all 3 milestones are paid -> fully released
    const rel1 = await EscrowService.releaseMilestoneDisbursement(escrowRow.id, 1);
    expect(rel1.isFullyReleased).toBe(false);
    const rel2 = await EscrowService.releaseMilestoneDisbursement(escrowRow.id, 2);
    expect(rel2.isFullyReleased).toBe(true);
    expect(transferCalls).toBe(3);

    // Exact paise math: sum of all 3 milestones equals net payout (₹98,000) with zero rounding drift
    const totalDisbursedPaise =
      Math.round(rel1.disbursedAmount * 100) +
      Math.round(rel2.disbursedAmount * 100) +
      Math.round(rel3.disbursedAmount * 100);
    expect(totalDisbursedPaise).toBe(9800000);
  });

  it("divides indivisible paise totals across milestones with zero remainder loss", () => {
    const m1 = computeMilestonePayoutPaise(10000, 3, 1);
    const m2 = computeMilestonePayoutPaise(10000, 3, 2);
    const m3 = computeMilestonePayoutPaise(10000, 3, 3);
    expect(m1).toBe(3333);
    expect(m2).toBe(3333);
    expect(m3).toBe(3334);
    expect(m1 + m2 + m3).toBe(10000);
  });

  // 4, 5 & 6. High #4, #5, #6: Live HTTP verification of sealed-bid guards, dispute governance, and cross-table freeze
  it("blocks sealed-bid leaks, enforces admin/mutual dispute governance, and freezes escrow across both models", async () => {
    const buyerId = crypto.randomUUID();
    const providerAId = crypto.randomUUID();
    const providerBId = crypto.randomUUID();
    const outsiderId = crypto.randomUUID();
    const adminId = crypto.randomUUID();
    const catId = crypto.randomUUID();
    const reqId = crypto.randomUUID();
    const bidAId = crypto.randomUUID();
    const bidBId = crypto.randomUUID();

    await wsDb.insert(categoriesTable).values({
      id: catId,
      name: "Civil Roads",
      slug: `civil-roads-${catId.slice(0, 6)}`,
      sector: "construction",
    });

    await wsDb.insert(usersTable).values([
      { id: buyerId, name: "Owner Buyer", email: `owner_${buyerId.slice(0, 6)}@test.in`, passwordHash: "x", role: "enterprise_buyer", city: "Hyderabad" },
      { id: providerAId, name: "Bidder Alpha", email: `alpha_${providerAId.slice(0, 6)}@test.in`, passwordHash: "x", role: "provider", city: "Hyderabad" },
      { id: providerBId, name: "Bidder Beta", email: `beta_${providerBId.slice(0, 6)}@test.in`, passwordHash: "x", role: "provider", city: "Hyderabad" },
      { id: outsiderId, name: "Unrelated User", email: `outsider_${outsiderId.slice(0, 6)}@test.in`, passwordHash: "x", role: "provider", city: "Hyderabad" },
      { id: adminId, name: "Platform Admin", email: `admin_${adminId.slice(0, 6)}@test.in`, passwordHash: "x", role: "admin", city: "Hyderabad" },
    ]);

    await wsDb.insert(requirementsTable).values({
      id: reqId,
      buyerId,
      categoryId: catId,
      title: "Sealed Civil Drainage Bid Test",
      description: "Construction of storm water box drain with sealed bids",
      city: "Hyderabad",
      maxBudget: "500000.00",
      status: "open",
      auctionEndsAt: new Date(Date.now() + 86400000),
    });

    await wsDb.insert(bidsTable).values([
      { id: bidAId, requirementId: reqId, providerId: providerAId, bidAmount: "410000.00", status: "active" },
      { id: bidBId, requirementId: reqId, providerId: providerBId, bidAmount: "450000.00", status: "active" },
    ]);

    const buyerToken = signToken({ userId: buyerId, email: `owner_${buyerId.slice(0, 6)}@test.in`, role: "enterprise_buyer" });
    const providerAToken = signToken({ userId: providerAId, email: `alpha_${providerAId.slice(0, 6)}@test.in`, role: "provider" });
    const providerBToken = signToken({ userId: providerBId, email: `beta_${providerBId.slice(0, 6)}@test.in`, role: "provider" });
    const outsiderToken = signToken({ userId: outsiderId, email: `outsider_${outsiderId.slice(0, 6)}@test.in`, role: "provider" });
    const adminToken = signToken({ userId: adminId, email: `admin_${adminId.slice(0, 6)}@test.in`, role: "admin" });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const publicRequirement = await fetch(`${baseUrl}/api/requirements/${reqId}`);
      const publicRequirementJson: any = await publicRequirement.json();
      expect(publicRequirement.status).toBe(200);
      expect(publicRequirementJson.buyer).not.toHaveProperty("email");
      expect(publicRequirementJson.buyer).not.toHaveProperty("phone");
      expect(publicRequirementJson.buyer).not.toHaveProperty("pincode");

      const crossRequirementId = crypto.randomUUID();
      await wsDb.insert(requirementsTable).values({
        id: crossRequirementId,
        buyerId,
        categoryId: catId,
        title: "Cross-requirement award guard",
        description: "Must not accept a bid belonging to another requirement",
        city: "Hyderabad",
        maxBudget: "500000.00",
        status: "open",
        auctionEndsAt: new Date(Date.now() + 86400000),
      });
      const crossRequirementAward = await fetch(`${baseUrl}/api/requirements/${crossRequirementId}/accept-bid`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${buyerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ bidId: bidAId }),
      });
      expect(crossRequirementAward.status).toBe(400);
      const [unchangedCrossRequirement] = await wsDb.select().from(requirementsTable)
        .where(eq(requirementsTable.id, crossRequirementId));
      expect(unchangedCrossRequirement.status).toBe("open");
      const [unchangedBid] = await wsDb.select().from(bidsTable).where(eq(bidsTable.id, bidAId));
      expect(unchangedBid.status).toBe("active");

      const overBudgetRequirementId = crypto.randomUUID();
      await wsDb.insert(requirementsTable).values({
        id: overBudgetRequirementId,
        buyerId,
        categoryId: catId,
        title: "Bid budget ceiling guard",
        description: "Bids above the posted budget must be rejected",
        city: "Hyderabad",
        maxBudget: "100000.00",
        status: "open",
        auctionEndsAt: new Date(Date.now() + 86400000),
      });
      const overBudgetBid = await fetch(`${baseUrl}/api/requirements/${overBudgetRequirementId}/bids`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${providerAToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          bidAmount: 120000,
          message: "Above the posted budget",
          estimatedCompletion: "30 days",
        }),
      });
      expect(overBudgetBid.status).toBe(400);

      const buyerBid = await fetch(`${baseUrl}/api/requirements/${reqId}/bids`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${buyerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          bidAmount: 400000,
          message: "Self-bid attempt",
          estimatedCompletion: "30 days",
        }),
      });
      expect(buyerBid.status).toBe(403);

      const sealedRequirementId = crypto.randomUUID();
      await wsDb.insert(requirementsTable).values({
        id: sealedRequirementId,
        buyerId,
        categoryId: catId,
        title: "Two-envelope duplicate bid guard",
        description: "A pending sealed bid must prevent a second live bid",
        city: "Hyderabad",
        maxBudget: "100000.00",
        status: "open",
        bidType: "two_envelope",
        auctionEndsAt: new Date(Date.now() + 86400000),
      });
      const sealedBidBody = {
        bidAmount: 90000,
        message: "Sealed technical and commercial offer",
        estimatedCompletion: "20 days",
        envelopeAUrl: "https://example.test/envelope-a.pdf",
      };
      const firstSealedBid = await fetch(`${baseUrl}/api/requirements/${sealedRequirementId}/bids`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${providerAToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(sealedBidBody),
      });
      expect(firstSealedBid.status).toBe(201);
      const duplicateSealedBid = await fetch(`${baseUrl}/api/requirements/${sealedRequirementId}/bids`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${providerAToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(sealedBidBody),
      });
      expect(duplicateSealedBid.status).toBe(400);

      const awardRequirementId = crypto.randomUUID();
      const winningBidId = crypto.randomUUID();
      const secondBidId = crypto.randomUUID();
      await wsDb.insert(requirementsTable).values({
        id: awardRequirementId,
        buyerId,
        categoryId: catId,
        title: "Single award guard",
        description: "Only one bid may be awarded",
        city: "Hyderabad",
        maxBudget: "100000.00",
        status: "open",
        auctionEndsAt: new Date(Date.now() + 86400000),
      });
      await wsDb.insert(bidsTable).values([
        {
          id: winningBidId,
          requirementId: awardRequirementId,
          providerId: providerAId,
          bidAmount: "90000.00",
          message: "Winning offer",
          estimatedCompletion: "20 days",
          status: "active",
        },
        {
          id: secondBidId,
          requirementId: awardRequirementId,
          providerId: providerBId,
          bidAmount: "95000.00",
          message: "Alternative offer",
          estimatedCompletion: "25 days",
          status: "active",
        },
      ]);
      const awardResponse = await fetch(`${baseUrl}/api/requirements/${awardRequirementId}/accept-bid`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${buyerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ bidId: winningBidId }),
      });
      expect(awardResponse.status).toBe(200);
      const secondAwardResponse = await fetch(`${baseUrl}/api/requirements/${awardRequirementId}/accept-bid`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${buyerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ bidId: secondBidId }),
      });
      expect(secondAwardResponse.status).toBe(409);
      const awardPayments = await wsDb.select().from(paymentsTable)
        .where(eq(paymentsTable.requirementId, awardRequirementId));
      expect(awardPayments).toHaveLength(1);
      expect(awardPayments[0].bidId).toBe(winningBidId);
      const cancelAwardedRequirement = await fetch(`${baseUrl}/api/requirements/${awardRequirementId}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      expect(cancelAwardedRequirement.status).toBe(409);

      // High #5a: vendor-ranking blocks competing bidder & outsider (403), allows buyer (200)
      const rankBidder = await fetch(`${baseUrl}/api/market/vendor-ranking/${reqId}`, {
        headers: { Authorization: `Bearer ${providerAToken}` },
      });
      expect(rankBidder.status).toBe(403);

      const rankOutsider = await fetch(`${baseUrl}/api/market/vendor-ranking/${reqId}`, {
        headers: { Authorization: `Bearer ${outsiderToken}` },
      });
      expect(rankOutsider.status).toBe(403);

      const rankBuyer = await fetch(`${baseUrl}/api/market/vendor-ranking/${reqId}`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      expect(rankBuyer.status).toBe(200);
      const rankJson: any = await rankBuyer.json();
      expect(rankJson.vendors).toHaveLength(2);
      expect(rankJson.vendors[0].confidence).toBeDefined();
      expect(rankJson.vendors[0].evidence).toBeDefined();

      // High #5b: smart-match blocks non-buyer bidder (403)
      const smartMatchBidder = await fetch(`${baseUrl}/api/requirements/${reqId}/smart-match`, {
        headers: { Authorization: `Bearer ${providerAToken}` },
      });
      expect(smartMatchBidder.status).toBe(403);

      // High #5c: post-auction blocks outsider (403) and keeps competitor prices sealed while status === 'open'
      const postOutsider = await fetch(`${baseUrl}/api/market/post-auction/${reqId}`, {
        headers: { Authorization: `Bearer ${outsiderToken}` },
      });
      expect(postOutsider.status).toBe(403);

      const postBidderOpen = await fetch(`${baseUrl}/api/market/post-auction/${reqId}`, {
        headers: { Authorization: `Bearer ${providerBToken}` },
      });
      expect(postBidderOpen.status).toBe(200);
      const postOpenJson: any = await postBidderOpen.json();
      expect(postOpenJson.sealedUntilAward).toBe(true);
      expect(postOpenJson.lowestBid).toBeNull();
      expect(postOpenJson.avgBid).toBeNull();
      expect(postOpenJson.providerAnalysis.lowestBid).toBeNull();

      // High #4 & #6: Seed unified escrow in BOTH paymentsTable and server escrow_payments, then test dispute freeze + governance
      await wsDb.insert(paymentsTable).values({
        requirementId: reqId,
        bidId: bidAId,
        buyerId,
        providerId: providerAId,
        totalAmount: "410000.00",
        platformFeePercent: "2.00",
        platformFeeAmount: "8200.00",
        tdsAmount: "8200.00",
        netToProvider: "401800.00",
        escrowStatus: "held",
        upiTransactionId: "pay_unified_001",
        totalMilestones: 2,
      });

      const srvEscrowId = crypto.randomUUID();
      await serverDb
        .insert(srvRequirements)
        .values({
          id: reqId,
          buyerId,
          title: "Sealed Civil Drainage Bid Test",
          sector: "Construction",
          budget: "500000.00",
          maxBudget: "500000.00",
          timeline: "30 days",
          status: "in_escrow",
        })
        .onConflictDoNothing();
      await serverDb
        .update(srvRequirements)
        .set({ status: "in_escrow" })
        .where(eq(srvRequirements.id, reqId));
      await serverDb
        .insert(srvBids)
        .values({
          id: bidAId,
          requirementId: reqId,
          providerId: providerAId,
          proposalText: "Work",
          message: "Work",
          bidAmount: "410000.00",
          milestoneCount: 2,
          status: "accepted",
        })
        .onConflictDoNothing();
      await serverDb.insert(srvEscrows).values({
        id: srvEscrowId,
        requirement_id: reqId,
        bid_id: bidAId,
        razorpay_order_id: `order_unified_${Date.now()}`,
        razorpay_payment_id: "pay_unified_001",
        total_amount: "418200.00",
        platform_fee: "8200.00",
        tds_amount: "8200.00",
        net_provider_payout: "401800.00",
        status: "held",
        released_milestones: [],
      });

      // Buyer raises official dispute via /api/requirements/:id/dispute -> must freeze BOTH paymentsTable & escrow_payments
      const disputeRes = await fetch(`${baseUrl}/api/requirements/${reqId}/dispute`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${buyerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: "Delayed RCC pouring schedule",
          description: "Foundation shuttering is 14 days behind milestone schedule.",
        }),
      });
      expect(disputeRes.status).toBe(201);
      const disputeJson: any = await disputeRes.json();

      // Attempting milestone release on server EscrowService MUST fail with 409 Conflict!
      await expect(EscrowService.releaseMilestoneDisbursement(srvEscrowId, 1)).rejects.toThrow(/409 Conflict/);

      // High #6a: Non-admin buyer CANNOT unilaterally close as buyer_wins (403)
      const unilateralBuyerWin = await fetch(`${baseUrl}/api/disputes/${disputeJson.id}/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${buyerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          resolution: "buyer_wins",
          resolutionNote: "Trying to award myself a win unilaterally",
        }),
      });
      expect(unilateralBuyerWin.status).toBe(403);

      // High #6b: Non-admin provider CANNOT unilaterally close as provider_wins (403)
      const unilateralProviderWin = await fetch(`${baseUrl}/api/disputes/${disputeJson.id}/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${providerAToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          resolution: "provider_wins",
          resolutionNote: "Trying to award myself a win unilaterally",
        }),
      });
      expect(unilateralProviderWin.status).toBe(403);

      // High #6c: Mutual settlement requires BOTH parties — first party gets 202 awaitingCounterpartyConsent
      const mutualProposal = await fetch(`${baseUrl}/api/disputes/${disputeJson.id}/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${buyerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          resolution: "mutual",
          resolutionNote: "Agreed revised schedule for stage 1.",
          settlementAction: "release_to_escrow",
        }),
      });
      expect(mutualProposal.status).toBe(202);
      const propJson: any = await mutualProposal.json();
      expect(propJson.awaitingCounterpartyConsent).toBe(true);
      expect(propJson.status).not.toBe("resolved");

      // Same party cannot confirm their own mutual proposal (409)
      const selfConfirm = await fetch(`${baseUrl}/api/disputes/${disputeJson.id}/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${buyerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          resolution: "mutual",
          resolutionNote: "Trying to self-confirm",
        }),
      });
      expect(selfConfirm.status).toBe(409);

      // Counterparty confirms mutual settlement -> closes dispute AND unfreezes escrow back to 'held'
      const mutualConfirm = await fetch(`${baseUrl}/api/disputes/${disputeJson.id}/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${providerAToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          resolution: "mutual",
          resolutionNote: "Confirmed revised timeline.",
        }),
      });
      expect(mutualConfirm.status).toBe(200);
      const confirmJson: any = await mutualConfirm.json();
      expect(confirmJson.status).toBe("resolved");
      expect(confirmJson.escrowOutcome).toBe("held");

      // High #6d: Admin CAN adjudicate buyer_wins and transition escrow to refunded
      const [dispute2] = await wsDb.insert(disputesTable).values({
        requirementId: reqId,
        bidId: bidAId,
        raisedById: buyerId,
        respondentId: providerAId,
        title: "Second structural defect dispute",
        description: "Honeycombing observed in slab curing inspection.",
        status: "open",
      }).returning();

      const adminResolve = await fetch(`${baseUrl}/api/disputes/${dispute2.id}/resolve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          resolution: "buyer_wins",
          resolutionNote: "Independent structural engineer verified slab failure.",
        }),
      });
      expect(adminResolve.status).toBe(200);
      const adminResJson: any = await adminResolve.json();
      expect(adminResJson.status).toBe("resolved");
      expect(adminResJson.escrowOutcome).toBe("refunded");

      const [updatedPayment] = await wsDb
        .select()
        .from(paymentsTable)
        .where(eq(paymentsTable.requirementId, reqId));
      expect(updatedPayment.escrowStatus).toBe("refunded");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 7. Business Logic #7: Double-entry GST ledger reconciliation
  it("balances double-entry ledger with platform-fee GST included in both Debits and Credits", () => {
    // Inter-state (IGST 18% on 2% fee)
    const interState = LedgerService.generateDoubleEntryLedger({
      transactionId: "tx_reconcile_inter",
      requirementId: "req_1",
      bidAmount: 100000,
      platformFeePercent: 2,
      gstPercent: 18,
      isInterState: true,
      tdsRate: 0.02,
    });

    expect(interState.isBalanced).toBe(true);
    expect(interState.discrepancyPaise).toBe(0);
    // Bid = 10,000,000p, Fee = 200,000p, GST on Fee (18%) = 36,000p -> Inflow = 10,236,000p
    expect(interState.credits.platformRevenuePaise).toBe(200000);
    expect(interState.credits.gstLiabilityPaise.igstPaise).toBe(36000);
    expect(interState.credits.gstLiabilityPaise.totalGstPaise).toBe(36000);
    expect(interState.debits.buyerEscrowInflowPaise).toBe(10236000);
    expect(interState.worksContractGstEstimatePaise).toBe(1800000);
    expect(interState.isEstimate).toBe(true);

    // Intra-state with odd-paise GST remainder check
    const intraState = LedgerService.generateDoubleEntryLedger({
      transactionId: "tx_reconcile_intra",
      requirementId: "req_2",
      bidAmount: 12345.67,
      platformFeePercent: 2,
      gstPercent: 18,
      isInterState: false,
      tdsRate: 0.01,
    });
    expect(intraState.isBalanced).toBe(true);
    expect(intraState.discrepancyPaise).toBe(0);
    expect(
      intraState.credits.gstLiabilityPaise.cgstPaise + intraState.credits.gstLiabilityPaise.sgstPaise
    ).toBe(intraState.credits.gstLiabilityPaise.totalGstPaise);
  });

  // 8. Business Logic #8: Government tenders honest defaults & expiry pruning
  it("avoids fabricated tender defaults and prunes past-closing or stale cached notices", async () => {
    const rawResponse = {
      text: JSON.stringify({
        tenders: [
          {
            tenderRefId: null,
            title: "Resurfacing of Municipal Approach Road Package II",
            authority: "Municipal Engineering Wing",
            portal: "Telangana eProcurement",
            state: null,
            city: null,
            workCategory: "Roads & Bridges",
            estimatedValueInr: null,
            closingDate: "2020-01-01", // expired in the past
            officialUrl: null,
          },
          {
            tenderRefId: "",
            title: "Construction of Overhead Service Reservoir 500 KL",
            authority: "Rural Water Supply Dept",
            portal: "CPPP (eProcure)",
            state: "",
            city: "",
            workCategory: "Water & Drainage",
            estimatedValueInr: 25000000,
            closingDate: "2028-06-30", // active in future
            officialUrl: null,
          },
        ],
      }),
      candidates: [{ finishReason: "STOP" as any }],
    };

    const parsed = parseGroundedTenderResponse(rawResponse, "all", new Date().toISOString());
    expect(parsed.tenders).toHaveLength(2);

    // Never fabricate 'Public NIT', 'India', or 'Hyderabad'
    expect(parsed.tenders[0].tenderRefId).toBe("Not stated in notice");
    expect(parsed.tenders[0].state).toBe("Not specified");
    expect(parsed.tenders[0].city).toBe("Not specified");
    expect(parsed.tenders[0].verificationLevel).toBe("discovery_signal");
    expect(isTenderExpired(parsed.tenders[0])).toBe(true);
    expect(isTenderExpired(parsed.tenders[1])).toBe(false);

    // Service refresh & snapshot must prune expired notices automatically
    const svc = new GovernmentTendersService(async () => rawResponse);
    const snap = await svc.refreshNow();
    expect(snap.totalCount).toBe(1);
    expect(snap.tenders[0].title).toContain("Overhead Service Reservoir");
  });

  // 9. Business Logic #9: Calibrated vendor ranking clamping & respondent dispute rate
  it("clamps all vendor ranking components to [0, 100], penalizes disputes against provider, and exposes confidence", () => {
    const extreme = computeCalibratedVendorScore({
      bidAmount: 1, // tiny bid would previously push priceScore > 139
      maxBudget: 1000000,
      isVerified: true,
      aadhaarVerified: true,
      hasPan: true,
      hasGst: true,
      isEmpanelled: true,
      trustScore: 250, // previously uncapped
      omniScore: 2000, // previously uncapped
      avgRating: 5,
      reviewCount: 0, // sparse history
      completedJobs: 0,
      disputesAgainst: 0,
      rankingMode: "balanced",
    });

    expect(extreme.totalScore).toBeLessThanOrEqual(100);
    expect(extreme.totalScore).toBeGreaterThanOrEqual(0);
    for (const val of Object.values(extreme.scoreBreakdown)) {
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(100);
    }
    expect(extreme.confidence).toBe("low");

    const cleanVendor = computeCalibratedVendorScore({
      bidAmount: 400000,
      maxBudget: 500000,
      isVerified: true,
      aadhaarVerified: true,
      hasPan: true,
      hasGst: true,
      isEmpanelled: false,
      trustScore: 80,
      omniScore: 750,
      avgRating: 4.8,
      reviewCount: 6,
      completedJobs: 8,
      disputesAgainst: 0,
      rankingMode: "balanced",
    });
    const disputedVendor = computeCalibratedVendorScore({
      bidAmount: 400000,
      maxBudget: 500000,
      isVerified: true,
      aadhaarVerified: true,
      hasPan: true,
      hasGst: true,
      isEmpanelled: false,
      trustScore: 80,
      omniScore: 750,
      avgRating: 4.8,
      reviewCount: 6,
      completedJobs: 8,
      disputesAgainst: 4,
      rankingMode: "balanced",
    });

    expect(cleanVendor.confidence).toBe("high");
    expect(disputedVendor.scoreBreakdown.disputeScore).toBeLessThan(cleanVendor.scoreBreakdown.disputeScore);
    expect(disputedVendor.totalScore).toBeLessThan(cleanVendor.totalScore);
  });
});
