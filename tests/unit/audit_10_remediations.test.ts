import { describe, it, expect, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";

import app from "../../server/src/app.js";
import { signToken } from "../../server/src/middlewares/auth.js";
import { evaluateReadiness } from "../../server/src/routes/health.js";
import {
  db as srvDb,
  DatabaseUnavailableError,
  resetServerDbForTests,
} from "../../server/src/db/connection.js";
import {
  users as srvUsers,
  milestone_payouts,
  ledger_entries,
} from "../../server/src/db/schema.js";
import {
  db as wsDb,
  usersTable,
  requirementsTable,
  bidsTable,
  auctionConfigsTable,
  notificationsTable,
} from "../../drizzle/src/index.js";
import {
  EscrowService,
  claimAndExecuteDurableMilestonePayout,
} from "../../server/src/services/escrow.service.js";
import { LedgerService } from "../../server/src/services/ledger.service.js";
import {
  calculateUnifiedTaxAndEscrow,
  calculateUnifiedTds,
  calculateGstSplitPaise,
  calculateEscrowBreakdown,
  TAX_PROFESSIONAL_REVIEW_DISCLAIMER,
  TAX_RULE_VERSION,
} from "../../shared/gstin-tds.js";
import {
  initVapidKeys,
  isVapidReady,
  resetVapidCacheForTests,
  validateVapidKeyPair,
} from "../../server/src/services/auto-bootstrap.js";

async function startTestServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function stopTestServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function generateValidVapidPair(): { publicKey: string; privateKey: string } {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey("base64url"),
    privateKey: ecdh.getPrivateKey("base64url"),
  };
}

describe("Audit Remediation Verification — All 10 Confirmed Findings", () => {
  const origEnv = {
    NODE_ENV: process.env.NODE_ENV,
    DATABASE_URL: process.env.DATABASE_URL,
    DIRECT_URL: process.env.DIRECT_URL,
    ALLOW_MOCK_DB: process.env.ALLOW_MOCK_DB,
    DISABLE_VITEST_MOCK_DB: process.env.DISABLE_VITEST_MOCK_DB,
    VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
    AFFILIATE_CRON_SECRET: process.env.AFFILIATE_CRON_SECRET,
  };

  beforeEach(() => {
    EscrowService.resetRuntimeStateForTests();
    EscrowService.setRazorpayProviderForTests(null);
  });

  afterEach(() => {
    EscrowService.setRazorpayProviderForTests(null);
    process.env.NODE_ENV = origEnv.NODE_ENV;
    if (origEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = origEnv.DATABASE_URL;
    if (origEnv.DIRECT_URL === undefined) delete process.env.DIRECT_URL;
    else process.env.DIRECT_URL = origEnv.DIRECT_URL;
    if (origEnv.ALLOW_MOCK_DB === undefined) delete process.env.ALLOW_MOCK_DB;
    else process.env.ALLOW_MOCK_DB = origEnv.ALLOW_MOCK_DB;
    if (origEnv.DISABLE_VITEST_MOCK_DB === undefined) delete process.env.DISABLE_VITEST_MOCK_DB;
    else process.env.DISABLE_VITEST_MOCK_DB = origEnv.DISABLE_VITEST_MOCK_DB;
    if (origEnv.VAPID_PUBLIC_KEY === undefined) delete process.env.VAPID_PUBLIC_KEY;
    else process.env.VAPID_PUBLIC_KEY = origEnv.VAPID_PUBLIC_KEY;
    if (origEnv.VAPID_PRIVATE_KEY === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = origEnv.VAPID_PRIVATE_KEY;
    if (origEnv.AFFILIATE_CRON_SECRET === undefined) delete process.env.AFFILIATE_CRON_SECRET;
    else process.env.AFFILIATE_CRON_SECRET = origEnv.AFFILIATE_CRON_SECRET;

    resetServerDbForTests();
    resetVapidCacheForTests();
  });

  // =========================================================================
  // 1. Fail closed when database is unavailable
  // =========================================================================
  it("1. fails closed with HTTP 503 and rejects writes when DB is missing or ALLOW_MOCK_DB is disabled, and forbids mock DB in production", async () => {
    delete process.env.DATABASE_URL;
    delete process.env.DIRECT_URL;
    process.env.ALLOW_MOCK_DB = "false";
    process.env.DISABLE_VITEST_MOCK_DB = "true";
    resetServerDbForTests();

    const readiness = await evaluateReadiness();
    expect(readiness.httpStatus).toBe(503);
    expect(readiness.body.status).toBe("unhealthy");
    expect(readiness.body.database).toBe("unconfigured");

    // Any DB write must reject with DatabaseUnavailableError (no silent mock)
    await expect(
      srvDb.insert(srvUsers).values({
        id: crypto.randomUUID(),
        role: "buyer",
        name: "Offline User",
        email: "offline@omnibid.test",
      })
    ).rejects.toThrow(DatabaseUnavailableError);

    // Health endpoints must also return HTTP 503
    const { server, baseUrl } = await startTestServer();
    try {
      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(503);
      const healthJson = await healthRes.json();
      expect(healthJson.status).toBe("unhealthy");

      // Protected API write against unconfigured DB must fail with 503 (never fake success)
      const token = signToken({
        userId: crypto.randomUUID(),
        role: "buyer",
        email: "offline-buyer@omnibid.test",
      });
      const writeRes = await fetch(`${baseUrl}/api/requirements`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          categoryId: "10000000-0000-0000-0000-000000000001",
          title: "Offline test requirement",
          description: "Must fail closed when database is offline",
          city: "Hyderabad",
          state: "Telangana",
          pincode: "500081",
          maxBudget: 100000,
          deadlineHours: 48,
        }),
      });
      expect(writeRes.status).toBe(503);

      // Even if ALLOW_MOCK_DB=true is accidentally set with NODE_ENV=production, readiness fails closed
      process.env.NODE_ENV = "production";
      process.env.ALLOW_MOCK_DB = "true";
      const prodReadiness = await evaluateReadiness();
      expect(prodReadiness.httpStatus).toBe(503);
      expect(prodReadiness.body.reason).toMatch(/forbidden in production/i);
    } finally {
      process.env.NODE_ENV = origEnv.NODE_ENV;
      await stopTestServer(server);
    }
  });

  // =========================================================================
  // 2. Durably idempotent milestone payouts & timeout reconciliation
  // =========================================================================
  it("2. makes milestone payouts durably idempotent under concurrency, reconciles timeouts before retrying, and caps cumulative releases", async () => {
    const escrowId = crypto.randomUUID();
    const requirementId = crypto.randomUUID();
    const bidId = crypto.randomUUID();
    let transferCalls = 0;

    const concurrencyClient = {
      payments: {
        transfer: async (_paymentId: string, opts: any) => {
          transferCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return {
            id: `trf_concurrent_${transferCalls}`,
            items: [{ id: `trf_concurrent_${transferCalls}`, notes: opts?.transfers?.[0]?.notes }],
          };
        },
        fetchTransfers: async () => ({ items: [] }),
      },
    };

    const [r1, r2] = await Promise.allSettled([
      claimAndExecuteDurableMilestonePayout({
        client: concurrencyClient,
        escrowId,
        requirementId,
        bidId,
        milestoneNumber: 1,
        amountPaise: 500_000,
        authorizedNetTotalPaise: 1_000_000,
        razorpayPaymentId: "pay_conc_01",
        linkedAccountId: "acc_contractor_01",
      }),
      claimAndExecuteDurableMilestonePayout({
        client: concurrencyClient,
        escrowId,
        requirementId,
        bidId,
        milestoneNumber: 1,
        amountPaise: 500_000,
        authorizedNetTotalPaise: 1_000_000,
        razorpayPaymentId: "pay_conc_01",
        linkedAccountId: "acc_contractor_01",
      }),
    ]);

    expect(transferCalls).toBe(1);
    const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
    const rejected = [r1, r2].filter((r) => r.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);

    // Subsequent replay on same milestone must return recorded transfer without another Razorpay call
    const replay = await claimAndExecuteDurableMilestonePayout({
      client: concurrencyClient,
      escrowId,
      requirementId,
      bidId,
      milestoneNumber: 1,
      amountPaise: 500_000,
      authorizedNetTotalPaise: 1_000_000,
      razorpayPaymentId: "pay_conc_01",
      linkedAccountId: "acc_contractor_01",
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(transferCalls).toBe(1);

    // Exceeding authorized balance fails fail-closed (600_000 > remaining 500_000)
    await expect(
      claimAndExecuteDurableMilestonePayout({
        client: concurrencyClient,
        escrowId,
        requirementId,
        bidId,
        milestoneNumber: 2,
        amountPaise: 600_000,
        authorizedNetTotalPaise: 1_000_000,
        razorpayPaymentId: "pay_conc_01",
        linkedAccountId: "acc_contractor_01",
      })
    ).rejects.toThrow(/exceeds remaining authorized balance/i);

    // Timeout during transfer must transition to reconciliation_required and retry must reconcile via fetchTransfers
    const timeoutEscrowId = crypto.randomUUID();
    let timeoutAttempts = 0;
    let fetchTransfersCalls = 0;
    let remoteTransferCreated = false;

    const timeoutThenReconcileClient = {
      payments: {
        transfer: async (_paymentId: string) => {
          timeoutAttempts += 1;
          remoteTransferCreated = true; // Gateway executed transfer before dropping HTTP response
          throw new Error("ETIMEDOUT upstream gateway socket timeout");
        },
        fetchTransfers: async () => {
          fetchTransfersCalls += 1;
          // Simulate initial fetch error right after timeout, then recovery on operator/worker retry
          if (fetchTransfersCalls === 1) {
            throw new Error("Temporary telemetry blip");
          }
          return {
            items: remoteTransferCreated
              ? [
                  {
                    id: "trf_reconciled_after_timeout",
                    status: "processed",
                    notes: {
                      idempotencyKey: `escrow:${timeoutEscrowId}:m:1`,
                      escrowId: timeoutEscrowId,
                      milestoneNumber: "1",
                    },
                  },
                ]
              : [],
          };
        },
      },
    };

    await expect(
      claimAndExecuteDurableMilestonePayout({
        client: timeoutThenReconcileClient,
        escrowId: timeoutEscrowId,
        requirementId,
        bidId,
        milestoneNumber: 1,
        amountPaise: 400_000,
        authorizedNetTotalPaise: 800_000,
        razorpayPaymentId: "pay_timeout_01",
        linkedAccountId: "acc_contractor_01",
      })
    ).rejects.toThrow(/reconciliation/i);

    const [persistedPayout] = await srvDb
      .select()
      .from(milestone_payouts)
      .where(eq(milestone_payouts.escrow_id, timeoutEscrowId));
    expect(persistedPayout?.status).toBe("reconciliation_required");

    // Retry reconciles transfer from gateway WITHOUT making a duplicate payments.transfer call
    const reconciledRetry = await claimAndExecuteDurableMilestonePayout({
      client: timeoutThenReconcileClient,
      escrowId: timeoutEscrowId,
      requirementId,
      bidId,
      milestoneNumber: 1,
      amountPaise: 400_000,
      authorizedNetTotalPaise: 800_000,
      razorpayPaymentId: "pay_timeout_01",
      linkedAccountId: "acc_contractor_01",
    });

    expect(reconciledRetry.reconciled).toBe(true);
    expect(reconciledRetry.transferId).toBe("trf_reconciled_after_timeout");
    expect(timeoutAttempts).toBe(1);
    expect(fetchTransfersCalls).toBe(2);
  });

  // =========================================================================
  // 3. Protect sealed-bid prices and bidder identities
  // =========================================================================
  it("3. shields sealed-bid prices and competitor identities across REST, stats, activity, SSE auth, and reveals only on explicit reveal", async () => {
    const buyerId = crypto.randomUUID();
    const providerAId = crypto.randomUUID();
    const providerBId = crypto.randomUUID();
    const reqId = crypto.randomUUID();
    const bidAId = crypto.randomUUID();
    const bidBId = crypto.randomUUID();
    const futureEndsAt = new Date(Date.now() + 2 * 3600 * 1000);

    await wsDb.insert(usersTable).values([
      {
        id: buyerId,
        name: "Sealed Auction Buyer",
        email: `sealed-buyer-${buyerId.slice(0, 6)}@omnibid.test`,
        role: "enterprise_buyer",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: providerAId,
        name: "Secret Alpha Infra Pvt Ltd",
        email: `alpha-${providerAId.slice(0, 6)}@omnibid.test`,
        role: "agency_provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500032",
      },
      {
        id: providerBId,
        name: "Secret Beta Civil Corp",
        email: `beta-${providerBId.slice(0, 6)}@omnibid.test`,
        role: "agency_provider",
        city: "Secunderabad",
        state: "Telangana",
        pincode: "500003",
      },
    ]);

    await wsDb.insert(requirementsTable).values({
      id: reqId,
      buyerId,
      categoryId: "10000000-0000-0000-0000-000000000001",
      title: "Sealed Civil Metro Foundation Package",
      description: "Protected sealed bid package",
      city: "Hyderabad",
      state: "Telangana",
      pincode: "500081",
      maxBudget: "5000000.00",
      auctionType: "sealed",
      sealedRevealed: false,
      status: "open",
      auctionEndsAt: futureEndsAt,
      customData: {
        __auctionRules: {
          sealedLiveIdentities: true,
        },
      },
    });

    await wsDb.insert(auctionConfigsTable).values({
      requirementId: reqId,
      auctionType: "sealed",
      maxRounds: 1,
      lotCount: 1,
    });

    await wsDb.insert(bidsTable).values([
      {
        id: bidAId,
        requirementId: reqId,
        providerId: providerAId,
        bidAmount: "4125000.00",
        status: "active",
      },
      {
        id: bidBId,
        requirementId: reqId,
        providerId: providerBId,
        bidAmount: "3890000.00",
        status: "active",
      },
    ]);

    const buyerToken = signToken({ userId: buyerId, role: "enterprise_buyer", email: `sealed-buyer@omnibid.test` });
    const providerAToken = signToken({ userId: providerAId, role: "agency_provider", email: `alpha@omnibid.test` });
    const providerBToken = signToken({ userId: providerBId, role: "agency_provider", email: `beta@omnibid.test` });

    const { server, baseUrl } = await startTestServer();
    try {
      // Unauthenticated request to SSE live-stream MUST be rejected with 401
      const unauthSse = await fetch(`${baseUrl}/api/auctions/${reqId}/live-stream`);
      expect(unauthSse.status).toBe(401);

      // Stats endpoint hides lowestBid & price range while sealed
      const statsRes = await fetch(`${baseUrl}/api/requirements/stats/${reqId}`, {
        headers: { Authorization: `Bearer ${providerAToken}` },
      });
      expect(statsRes.status).toBe(200);
      const statsBody = await statsRes.json();
      expect(statsBody.bidCount).toBe(2);
      expect(statsBody.lowestBid).toBeNull();
      expect(statsBody.highestBid).toBeNull();

      // GET /requirements/:id shields competitor bid prices & names from buyer and competing providers
      const reqDetailRes = await fetch(`${baseUrl}/api/requirements/${reqId}`, {
        headers: { Authorization: `Bearer ${providerAToken}` },
      });
      const reqDetail = await reqDetailRes.json();
      expect(reqDetail.lowestBid).toBeNull();
      const bidAView = reqDetail.bids.find((b: any) => b.id === bidAId);
      const bidBView = reqDetail.bids.find((b: any) => b.id === bidBId);
      expect(bidAView.bidAmount).toBe(4125000); // Own bid visible to Provider A
      expect(bidBView.bidAmount).toBe(0); // Competitor sealed bid masked
      expect(bidBView.bidAmountSealed).toBe(true);
      expect(bidBView.isIdentityMasked).toBe(true);
      expect(bidBView.providerName).not.toContain("Secret Beta");

      // GET /requirements/:id/bids shields competitor bid prices even for buyer before reveal
      const buyerBidsRes = await fetch(`${baseUrl}/api/requirements/${reqId}/bids`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      const buyerBids = await buyerBidsRes.json();
      expect(buyerBids).toHaveLength(2);
      for (const b of buyerBids) {
        expect(b.bidAmount).toBe(0);
        expect(b.bidAmountSealed).toBe(true);
        expect(b.isIdentityMasked).toBe(true);
      }

      // Stream ticket + SSE SNAPSHOT_SYNC hides leaderboard prices when sealed
      const ticketRes = await fetch(`${baseUrl}/api/auctions/${reqId}/stream-ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${providerBToken}` },
      });
      expect(ticketRes.status).toBe(200);
      const { ticket } = await ticketRes.json();

      const ac = new AbortController();
      const sseRes = await fetch(`${baseUrl}/api/auctions/${reqId}/live-stream?ticket=${encodeURIComponent(ticket)}`, {
        signal: ac.signal,
      });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      let sseText = "";
      while (!sseText.includes("event: bids_snapshot")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        sseText += new TextDecoder().decode(chunk.value);
      }
      ac.abort();
      expect(sseText).toContain('"sealed":true');
      expect(sseText).toContain('"currentL1":null');
      expect(sseText).not.toContain("4125000");

      // Explicit buyer reveal sets sealedRevealed = true and unlocks bids
      const revealRes = await fetch(`${baseUrl}/api/auctions/${reqId}/reveal`, {
        method: "POST",
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      expect(revealRes.status).toBe(200);
      const revealBody = await revealRes.json();
      expect(revealBody.revealed).toBe(true);
      expect(revealBody.lowestBid).toBe(3890000);

      const postRevealBidsRes = await fetch(`${baseUrl}/api/requirements/${reqId}/bids`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      const postRevealBids = await postRevealBidsRes.json();
      expect(postRevealBids.map((b: any) => b.bidAmount).sort((a: number, b: number) => a - b)).toEqual([
        3890000,
        4125000,
      ]);
    } finally {
      await stopTestServer(server);
    }
  });

  // =========================================================================
  // 4. Restrict provider GPS access and redact when sharing stops/closes
  // =========================================================================
  it("4. restricts GPS endpoints to active contract participants and redacts coordinates after stop or contract completion", async () => {
    const buyerId = crypto.randomUUID();
    const winnerId = crypto.randomUUID();
    const outsiderId = crypto.randomUUID();
    const reqId = crypto.randomUUID();
    const winBidId = crypto.randomUUID();

    await wsDb.insert(usersTable).values([
      {
        id: buyerId,
        name: "GPS Buyer",
        email: `gps-buyer-${buyerId.slice(0, 6)}@omnibid.test`,
        role: "retail_buyer",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: winnerId,
        name: "Awarded Fleet Contractor",
        email: `gps-win-${winnerId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500032",
      },
      {
        id: outsiderId,
        name: "Outsider Contractor",
        email: `gps-out-${outsiderId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
      },
    ]);

    await wsDb.insert(requirementsTable).values({
      id: reqId,
      buyerId,
      categoryId: "10000000-0000-0000-0000-000000000003",
      title: "Hyderabad Active Dispatch Tracking Job",
      description: "Active awarded delivery",
      city: "Hyderabad",
      state: "Telangana",
      pincode: "500081",
      maxBudget: "90000.00",
      status: "in_progress",
      winningBidId: winBidId,
    });

    await wsDb.insert(bidsTable).values({
      id: winBidId,
      requirementId: reqId,
      providerId: winnerId,
      bidAmount: "85000.00",
      status: "accepted",
    });

    const buyerToken = signToken({ userId: buyerId, role: "retail_buyer", email: "gps-buyer@omnibid.test" });
    const winnerToken = signToken({ userId: winnerId, role: "provider", email: "gps-win@omnibid.test" });
    const outsiderToken = signToken({ userId: outsiderId, role: "provider", email: "gps-out@omnibid.test" });

    const { server, baseUrl } = await startTestServer();
    try {
      // Non-participant outsider cannot read or push GPS
      const outGet = await fetch(`${baseUrl}/api/tracking/gps/${reqId}`, {
        headers: { Authorization: `Bearer ${outsiderToken}` },
      });
      expect(outGet.status).toBe(403);

      const outPost = await fetch(`${baseUrl}/api/tracking/gps`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${outsiderToken}`,
        },
        body: JSON.stringify({
          requirementId: reqId,
          latitude: 17.44,
          longitude: 78.38,
          status: "en_route",
        }),
      });
      expect(outPost.status).toBe(403);

      // Awarded provider posts live GPS
      const winPost = await fetch(`${baseUrl}/api/tracking/gps`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${winnerToken}`,
        },
        body: JSON.stringify({
          requirementId: reqId,
          latitude: 17.4435,
          longitude: 78.3772,
          status: "en_route",
          speedKmh: 42,
          etaMinutes: 18,
        }),
      });
      expect(winPost.status).toBe(201);

      // Buyer reads live coordinates while sharing is active
      const buyerLiveGet = await fetch(`${baseUrl}/api/tracking/gps/${reqId}`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      expect(buyerLiveGet.status).toBe(200);
      const liveData = await buyerLiveGet.json();
      expect(liveData.providers[0].latitude).toBeCloseTo(17.4435, 4);
      expect(liveData.providers[0].longitude).toBeCloseTo(78.3772, 4);
      expect(liveData.providers[0].redacted).toBe(false);

      // Provider stops sharing -> coordinates redacted for buyer
      const stopRes = await fetch(`${baseUrl}/api/tracking/gps/stop`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${winnerToken}`,
        },
        body: JSON.stringify({ requirementId: reqId }),
      });
      expect(stopRes.status).toBe(200);

      const buyerAfterStop = await fetch(`${baseUrl}/api/tracking/gps/${reqId}`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      const afterStopJson = await buyerAfterStop.json();
      expect(afterStopJson.providers[0].latitude).toBeNull();
      expect(afterStopJson.providers[0].longitude).toBeNull();
      expect(afterStopJson.providers[0].speedKmh).toBeNull();
      expect(afterStopJson.providers[0].redacted).toBe(true);
    } finally {
      await stopTestServer(server);
    }
  });

  // =========================================================================
  // 5. Unify tax & ledger calculations
  // =========================================================================
  it("5. unifies integer-paise CGST/SGST/UTGST/IGST & Sec 194C/194J/206AA math and persists balanced ledger journals", async () => {
    // Inter-state IGST vs intra-state CGST+SGST vs Union Territory CGST+UTGST
    const igstSplit = calculateGstSplitPaise({
      baseAmountPaise: 1_000_000,
      supplierStateCode: "36",
      recipientStateCode: "27",
      rateBps: 1800,
    });
    expect(igstSplit.taxType).toBe("IGST");
    expect(igstSplit.igstPaise).toBe(180_000);
    expect(igstSplit.cgstPaise + igstSplit.sgstPaise + igstSplit.utgstPaise).toBe(0);

    const utSplit = calculateGstSplitPaise({
      baseAmountPaise: 1_000_000,
      supplierStateCode: "04", // Chandigarh
      recipientStateCode: "04",
      rateBps: 1800,
    });
    expect(utSplit.taxType).toBe("CGST_UTGST");
    expect(utSplit.cgstPaise).toBe(90_000);
    expect(utSplit.utgstPaise).toBe(90_000);
    expect(utSplit.sgstPaise).toBe(0);

    // Threshold exemption, Sec 194C 1%/2%, Sec 194J 2%/10%, Sec 206AA 20%
    expect(calculateUnifiedTds({ bidAmountInr: 25_000, sector: "Construction" }).tdsPaise).toBe(0);
    expect(
      calculateUnifiedTds({ bidAmountInr: 100_000, sector: "Construction", vendorEntityType: "individual" }).tdsRateBps
    ).toBe(100);
    expect(
      calculateUnifiedTds({ bidAmountInr: 100_000, sector: "Construction", vendorEntityType: "company" }).tdsRateBps
    ).toBe(200);
    expect(
      calculateUnifiedTds({ bidAmountInr: 100_000, sector: "Legal" }).tdsRateBps
    ).toBe(1000);
    expect(
      calculateUnifiedTds({ bidAmountInr: 100_000, sector: "Construction", hasValidPan: false }).tdsRateBps
    ).toBe(2000);

    // Preserve legacy settlement preview contract
    expect(calculateEscrowBreakdown({ grossAmountInr: 25_000 }).netSettlementInr).toBe(24_500);

    const unified = calculateUnifiedTaxAndEscrow({
      bidAmountInr: 100_000,
      sector: "Construction",
      vendorEntityType: "company",
      buyerStateCode: "36",
      providerStateCode: "36",
      platformStateCode: "36",
    });
    expect(unified.taxRuleVersion).toBe(TAX_RULE_VERSION);
    expect(unified.isEstimate).toBe(true);
    expect(unified.taxDisclaimer).toBe(TAX_PROFESSIONAL_REVIEW_DISCLAIMER);

    // Balanced double-entry persistence (hold + payout + refund reversal)
    const reqId = crypto.randomUUID();
    const escrowId = crypto.randomUUID();
    const holdJournalId = `hold:${escrowId}`;

    const holdRes = await LedgerService.recordEscrowHoldJournal({
      journalId: holdJournalId,
      requirementId: reqId,
      escrowId,
      bidAmountPaise: unified.bidPaise,
      platformFeePaise: unified.platformFeePaise,
      cgstPaise: unified.platformFeeGst.cgstPaise,
      sgstPaise: unified.platformFeeGst.sgstPaise,
      utgstPaise: unified.platformFeeGst.utgstPaise,
      igstPaise: unified.platformFeeGst.igstPaise,
      tdsWithheldPaise: unified.tds.tdsPaise,
    });
    expect(holdRes.debitPaise).toBe(holdRes.creditPaise);

    // Idempotent replay should not duplicate rows in ledger_entries
    await LedgerService.recordEscrowHoldJournal({
      journalId: holdJournalId,
      requirementId: reqId,
      escrowId,
      bidAmountPaise: unified.bidPaise,
      platformFeePaise: unified.platformFeePaise,
      cgstPaise: unified.platformFeeGst.cgstPaise,
      sgstPaise: unified.platformFeeGst.sgstPaise,
      tdsWithheldPaise: unified.tds.tdsPaise,
    });

    const reversalRes = await LedgerService.recordRefundOrDisputeReversalJournal({
      journalId: `reversal:${escrowId}`,
      entryType: "dispute_reversal",
      requirementId: reqId,
      escrowId,
      remainingContractorPayablePaise: unified.netProviderPayoutPaise,
      tdsReversalPaise: unified.tds.tdsPaise,
      reason: "Test buyer refund on dispute",
    });
    expect(reversalRes.debitPaise).toBe(reversalRes.creditPaise);

    const persistedEntries = await srvDb
      .select()
      .from(ledger_entries)
      .where(eq(ledger_entries.escrow_id, escrowId));

    const totalDebits = persistedEntries
      .filter((e: any) => e.direction === "DEBIT")
      .reduce((acc: number, e: any) => acc + Number(e.amount_paise), 0);
    const totalCredits = persistedEntries
      .filter((e: any) => e.direction === "CREDIT")
      .reduce((acc: number, e: any) => acc + Number(e.amount_paise), 0);

    expect(persistedEntries.length).toBeGreaterThanOrEqual(4);
    expect(totalDebits).toBe(totalCredits);
  });

  // =========================================================================
  // 6. Fix scheduled affiliate job authentication & error reporting
  // =========================================================================
  it("6. enforces scoped HMAC/Bearer AFFILIATE_CRON_SECRET on POST /api/affiliate/autonomous-cycle and validates cron workflow", async () => {
    const cronSecret = "cron_secret_hardened_2026_production_key_01";
    process.env.AFFILIATE_CRON_SECRET = cronSecret;

    const { server, baseUrl } = await startTestServer();
    try {
      // Unauthenticated -> 401
      const unauthRes = await fetch(`${baseUrl}/api/affiliate/autonomous-cycle`, { method: "POST" });
      expect(unauthRes.status).toBe(401);

      // Standard non-admin buyer JWT -> 403
      const buyerToken = signToken({ userId: crypto.randomUUID(), role: "buyer", email: "user@omnibid.test" });
      const buyerRes = await fetch(`${baseUrl}/api/affiliate/autonomous-cycle`, {
        method: "POST",
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      expect(buyerRes.status).toBe(403);

      // Wrong HMAC signature -> 401
      const ts = String(Math.floor(Date.now() / 1000));
      const badSigRes = await fetch(`${baseUrl}/api/affiliate/autonomous-cycle`, {
        method: "POST",
        headers: {
          "X-Cron-Timestamp": ts,
          "X-Cron-Signature": "0".repeat(64),
        },
      });
      expect(badSigRes.status).toBe(401);

      // Valid signed HMAC-SHA256 timestamp + signature + Bearer token -> 200
      const validSig = crypto
        .createHmac("sha256", cronSecret)
        .update(`${ts}:POST:/api/affiliate/autonomous-cycle`)
        .digest("hex");
      const validRes = await fetch(`${baseUrl}/api/affiliate/autonomous-cycle`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cronSecret}`,
          "X-Cron-Timestamp": ts,
          "X-Cron-Signature": validSig,
        },
      });
      expect(validRes.status).toBe(200);
      const validJson = await validRes.json();
      expect(validJson.success).toBe(true);
    } finally {
      await stopTestServer(server);
    }

    const cronYml = fs.readFileSync(path.resolve(process.cwd(), ".github/workflows/revenue-cron.yml"), "utf-8");
    expect(cronYml).not.toContain("--fail-with-body\" ||");
    expect(cronYml).not.toContain("CRON_ADMIN_JWT");
    expect(cronYml).toContain("AFFILIATE_CRON_SECRET");
    expect(cronYml).toContain("X-Cron-Signature");
    expect(cronYml).toContain("exit 1");
  });

  // =========================================================================
  // 7. Canonicalize database schema and migrations
  // =========================================================================
  it("7. keeps server/src/db/schema.ts strictly re-exported from @omnibid/db with complete canonical SQL migrations", () => {
    const serverSchemaText = fs.readFileSync(path.resolve(process.cwd(), "server/src/db/schema.ts"), "utf-8");
    expect(serverSchemaText).not.toMatch(/\bpgTable\s*\(/);
    expect(serverSchemaText).toContain('from "@omnibid/db/schema"');

    const m1 = fs.readFileSync(path.resolve(process.cwd(), "drizzle/migrations/0001_canonical_schema.sql"), "utf-8");
    const m2 = fs.readFileSync(path.resolve(process.cwd(), "drizzle/migrations/0002_payouts_ledger_security.sql"), "utf-8");
    expect(m1).toContain("ALTER TABLE IF EXISTS users");
    expect(m1).toContain("CREATE TABLE IF NOT EXISTS webhook_events");
    expect(m2).toContain("CREATE TABLE IF NOT EXISTS milestone_payouts");
    expect(m2).toContain("CREATE TABLE IF NOT EXISTS ledger_entries");
    expect(m2).toContain("uq_milestone_payouts_escrow_milestone");
  });

  // =========================================================================
  // 8. Fix notification ownership check
  // =========================================================================
  it("8. prevents User B from marking User A notifications as read and validates UUID payloads", async () => {
    const userAId = crypto.randomUUID();
    const userBId = crypto.randomUUID();
    const notifAId = crypto.randomUUID();
    const notifBId = crypto.randomUUID();

    await wsDb.insert(notificationsTable).values([
      {
        id: notifAId,
        userId: userAId,
        type: "bid_received",
        message: "Private notification for User A",
        isRead: false,
      },
      {
        id: notifBId,
        userId: userBId,
        type: "bid_received",
        message: "Private notification for User B",
        isRead: false,
      },
    ]);

    const tokenA = signToken({ userId: userAId, role: "buyer", email: "userA@omnibid.test" });
    const tokenB = signToken({ userId: userBId, role: "buyer", email: "userB@omnibid.test" });

    const { server, baseUrl } = await startTestServer();
    try {
      // Non-UUID ID rejected
      const badIdRes = await fetch(`${baseUrl}/api/notifications/mark-read`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenB}`,
        },
        body: JSON.stringify({ ids: ["not-a-uuid"] }),
      });
      expect(badIdRes.status).toBe(400);

      // User B tries to mark User A's notification read -> updatedCount === 0, User A stays unread
      const crossUserRes = await fetch(`${baseUrl}/api/notifications/mark-read`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenB}`,
        },
        body: JSON.stringify({ ids: [notifAId] }),
      });
      expect(crossUserRes.status).toBe(200);
      const crossBody = await crossUserRes.json();
      expect(crossBody.updatedCount).toBe(0);

      const [stillUnreadA] = await wsDb
        .select()
        .from(notificationsTable)
        .where(eq(notificationsTable.id, notifAId));
      expect(stillUnreadA.isRead).toBe(false);

      // User A can mark their own notification read
      const ownRes = await fetch(`${baseUrl}/api/notifications/mark-read`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ ids: [notifAId] }),
      });
      expect(ownRes.status).toBe(200);
      const ownBody = await ownRes.json();
      expect(ownBody.updatedCount).toBe(1);
    } finally {
      await stopTestServer(server);
    }
  });

  // =========================================================================
  // 9. Remove insecure VAPID key fallback
  // =========================================================================
  it("9. removes deterministic VAPID fallback, requires valid EC P-256 keys in production, and uses random ephemeral keys in dev/test", () => {
    const autoBootstrapSrc = fs.readFileSync(
      path.resolve(process.cwd(), "server/src/services/auto-bootstrap.ts"),
      "utf-8"
    );
    expect(autoBootstrapSrc).not.toContain('sha256');

    // Missing VAPID in production must throw
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    resetVapidCacheForTests();
    process.env.NODE_ENV = "production";
    expect(() => initVapidKeys()).toThrow(/must be configured/i);
    expect(isVapidReady().ok).toBe(false);

    // Deterministic seed marker / mismatched keypair rejected
    expect(validateVapidKeyPair("omnibid-india-production-ephemeral-vapid-seed-v1", "abc").valid).toBe(false);

    // Valid EC P-256 pair succeeds in production
    const pair = generateValidVapidPair();
    process.env.VAPID_PUBLIC_KEY = pair.publicKey;
    process.env.VAPID_PRIVATE_KEY = pair.privateKey;
    expect(initVapidKeys()).toEqual(pair);
    expect(isVapidReady().ok).toBe(true);

    // Non-production auto-generation produces non-deterministic random pairs
    process.env.NODE_ENV = "test";
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    resetVapidCacheForTests();
    const ephemeral1 = initVapidKeys();
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    resetVapidCacheForTests();
    const ephemeral2 = initVapidKeys();
    expect(ephemeral1.publicKey).not.toBe(ephemeral2.publicKey);
    expect(validateVapidKeyPair(ephemeral1.publicKey, ephemeral1.privateKey).valid).toBe(true);
  });

  // =========================================================================
  // 10. Verify latest repo state & CI workflow integrity
  // =========================================================================
  it("10. aligns CI production workflow with existing Bun/Node toolchain and security/schema/audit gates", () => {
    const ciYml = fs.readFileSync(path.resolve(process.cwd(), ".github/workflows/production.yml"), "utf-8");
    expect(ciYml).not.toContain("pnpm/action-setup");
    expect(ciYml).not.toContain("affiliate-suite");
    expect(ciYml).toContain("npm run schema:check");
    expect(ciYml).toContain("npm run typecheck");
    expect(ciYml).toContain("npm run build");
    expect(ciYml).toContain("npm test");
    expect(ciYml).toContain("master-audit.ts");
    expect(ciYml).toContain("bun audit");
  });
});
