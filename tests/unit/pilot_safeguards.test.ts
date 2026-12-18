import { describe, it, expect, beforeEach, afterEach } from "vitest";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";

import app from "../../server/src/app.js";
import { signToken } from "../../server/src/middlewares/auth.js";
import { EscrowService } from "../../server/src/services/escrow.service.js";
import { evaluateReadiness } from "../../server/src/routes/health.js";
import { ensureServerDbReady, resetServerDbForTests } from "../../server/src/db/connection.js";
import { resetDisputeProposalsForTests } from "../../server/src/routes/disputes.js";
import {
  db as wsDb,
  usersTable,
  requirementsTable,
  bidsTable,
  categoriesTable,
  complianceVaultTable,
  auctionConfigsTable,
  empanelmentTable,
  disputesTable,
  paymentsTable,
} from "../../drizzle/src/index.js";
import {
  buildQuoteComparisonRows,
  countUniqueVisibleSuppliers,
  escapeCsvCell,
  generateQuoteComparisonCsv,
} from "../../client/src/lib/auction-integrity.js";

async function startTestServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function stopTestServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe("Pilot Safeguards & End-to-End Procurement Controls", () => {
  const origKeyId = process.env.RAZORPAY_KEY_ID;
  const origKeySecret = process.env.RAZORPAY_KEY_SECRET;
  const origNodeEnv = process.env.NODE_ENV;
  const origDbUrl = process.env.DATABASE_URL;
  const origAllowMock = process.env.ALLOW_MOCK_DB;
  const origDisableVitestMock = process.env.DISABLE_VITEST_MOCK_DB;

  beforeEach(() => {
    EscrowService.resetRuntimeStateForTests();
    EscrowService.setRazorpayProviderForTests(null);
  });

  afterEach(() => {
    EscrowService.setRazorpayProviderForTests(null);
    if (origKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = origKeyId;
    if (origKeySecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = origKeySecret;
    process.env.NODE_ENV = origNodeEnv;
    if (origDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = origDbUrl;
    if (origAllowMock === undefined) delete process.env.ALLOW_MOCK_DB;
    else process.env.ALLOW_MOCK_DB = origAllowMock;
    if (origDisableVitestMock === undefined) delete process.env.DISABLE_VITEST_MOCK_DB;
    else process.env.DISABLE_VITEST_MOCK_DB = origDisableVitestMock;
    resetServerDbForTests();
  });

  it("enforces compliance gate for solo_provider until admin approves KYC, and rejects non-admin KYC updates", async () => {
    const adminId = crypto.randomUUID();
    const buyerId = crypto.randomUUID();
    const contractorId = crypto.randomUUID();
    const categoryId = crypto.randomUUID();
    const reqId = crypto.randomUUID();

    await wsDb.insert(categoriesTable).values({
      id: categoryId,
      name: "Civil & Structural Works",
      slug: `civil-${categoryId.slice(0, 6)}`,
      sector: "Construction",
      minBidFloor: "1000.00",
    });

    await wsDb.insert(usersTable).values([
      {
        id: adminId,
        name: "Pilot Ops Admin",
        email: `admin-${adminId.slice(0, 6)}@omnibid.test`,
        role: "admin",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: buyerId,
        name: "Hyderabad Infra Buyer",
        email: `buyer-${buyerId.slice(0, 6)}@omnibid.test`,
        role: "enterprise_buyer",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: contractorId,
        name: "Sri Sai Civil Contractor",
        email: `solo-${contractorId.slice(0, 6)}@omnibid.test`,
        role: "solo_provider",
        aadhaarVerified: false,
        kycStatus: "pending",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500032",
      },
    ]);

    await wsDb.insert(requirementsTable).values({
      id: reqId,
      buyerId,
      categoryId,
      title: "M25 Concrete Retaining Wall Package",
      description: "Civil retaining wall construction in Madhapur, Hyderabad",
      city: "Hyderabad",
      state: "Telangana",
      pincode: "500081",
      maxBudget: "250000.00",
      auctionType: "reverse",
      status: "open",
      auctionEndsAt: new Date(Date.now() + 2 * 3600 * 1000),
    });

    const adminToken = signToken({ userId: adminId, role: "admin", email: `admin-${adminId.slice(0, 6)}@omnibid.test` });
    const buyerToken = signToken({ userId: buyerId, role: "enterprise_buyer", email: `buyer-${buyerId.slice(0, 6)}@omnibid.test` });
    const contractorToken = signToken({ userId: contractorId, role: "solo_provider", email: `solo-${contractorId.slice(0, 6)}@omnibid.test` });

    const bidPayload = {
      bidAmount: 210000,
      message: "Experienced civil crew in Hyderabad with M25 RMC batching support.",
      estimatedCompletion: "Tomorrow morning",
      executorType: "self",
      isHighlighted: false,
      isBackhaul: false,
    };

    const { server, baseUrl } = await startTestServer();
    try {
      // 1. Unverified solo_provider is blocked by compliance gate
      const blockedBid = await fetch(`${baseUrl}/api/requirements/${reqId}/bids`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${contractorToken}`,
        },
        body: JSON.stringify(bidPayload),
      });
      expect(blockedBid.status).toBe(403);
      const blockedBody = await blockedBid.json();
      expect(blockedBody.code).toBe("COMPLIANCE_GATE_BLOCKED");

      // 2. Non-admin cannot approve contractor KYC
      const nonAdminUpdate = await fetch(`${baseUrl}/api/admin/users/${contractorId}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({ aadhaarVerified: true, kycStatus: "verified" }),
      });
      expect(nonAdminUpdate.status).toBe(403);

      // 3. Admin approves contractor KYC -> syncs user + compliance vault
      const adminApprove = await fetch(`${baseUrl}/api/admin/users/${contractorId}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ aadhaarVerified: true, kycStatus: "verified" }),
      });
      expect(adminApprove.status).toBe(200);
      const approvedBody = await adminApprove.json();
      expect(approvedBody.aadhaarVerified).toBe(true);
      expect(approvedBody.kycStatus).toBe("verified");

      const [vaultRow] = await wsDb
        .select()
        .from(complianceVaultTable)
        .where(eq(complianceVaultTable.userId, contractorId));
      expect(vaultRow?.aadhaarStatus).toBe("verified");

      // 4. Verified contractor can now submit bid
      const allowedBid = await fetch(`${baseUrl}/api/requirements/${reqId}/bids`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${contractorToken}`,
        },
        body: JSON.stringify(bidPayload),
      });
      expect(allowedBid.status).toBe(201);
    } finally {
      await stopTestServer(server);
    }
  });

  it("enforces deadline, maxBudget, and self-bid guards on bid submission", async () => {
    const buyerId = crypto.randomUUID();
    const providerId = crypto.randomUUID();
    const categoryId = crypto.randomUUID();
    const openReqId = crypto.randomUUID();
    const expiredReqId = crypto.randomUUID();

    await wsDb.insert(categoriesTable).values({
      id: categoryId,
      name: "Cement & Steel Supply",
      slug: `steel-${categoryId.slice(0, 6)}`,
      sector: "Construction",
      minBidFloor: "500.00",
    });

    await wsDb.insert(usersTable).values([
      {
        id: buyerId,
        name: "Dual Role Buyer",
        email: `dual-${buyerId.slice(0, 6)}@omnibid.test`,
        role: "both",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: providerId,
        name: "Deccan Steel Traders",
        email: `steel-${providerId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500072",
      },
    ]);

    await wsDb.insert(requirementsTable).values([
      {
        id: openReqId,
        buyerId,
        categoryId,
        title: "Fe-550D TMT Bar Supply",
        description: "20 MT Fe-550D TMT bars delivered to Kukatpally",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500072",
        maxBudget: "1200000.00",
        auctionType: "reverse",
        status: "open",
        auctionEndsAt: new Date(Date.now() + 2 * 3600 * 1000),
      },
      {
        id: expiredReqId,
        buyerId,
        categoryId,
        title: "Expired Concrete Supply Package",
        description: "Already closed deadline test",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500072",
        maxBudget: "500000.00",
        auctionType: "reverse",
        status: "open",
        auctionEndsAt: new Date(Date.now() - 60 * 1000),
      },
    ]);

    const buyerToken = signToken({ userId: buyerId, role: "both", email: `dual-${buyerId.slice(0, 6)}@omnibid.test` });
    const providerToken = signToken({ userId: providerId, role: "provider", email: `steel-${providerId.slice(0, 6)}@omnibid.test` });

    const { server, baseUrl } = await startTestServer();
    try {
      // Self-bid rejected
      const selfBid = await fetch(`${baseUrl}/api/requirements/${openReqId}/bids`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          bidAmount: 1000000,
          message: "Self bid attempt by buyer account.",
          estimatedCompletion: "Tomorrow morning",
          executorType: "self",
          isHighlighted: false,
          isBackhaul: false,
        }),
      });
      expect(selfBid.status).toBe(403);

      // Over maxBudget rejected
      const overBudget = await fetch(`${baseUrl}/api/requirements/${openReqId}/bids`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${providerToken}` },
        body: JSON.stringify({
          bidAmount: 1350000,
          message: "Quote above buyer max budget ceiling.",
          estimatedCompletion: "Tomorrow morning",
          executorType: "self",
          isHighlighted: false,
          isBackhaul: false,
        }),
      });
      expect(overBudget.status).toBe(400);

      // After auctionEndsAt rejected
      const expiredBid = await fetch(`${baseUrl}/api/requirements/${expiredReqId}/bids`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${providerToken}` },
        body: JSON.stringify({
          bidAmount: 400000,
          message: "Late quote after tender closing time.",
          estimatedCompletion: "Tomorrow morning",
          executorType: "self",
          isHighlighted: false,
          isBackhaul: false,
        }),
      });
      expect(expiredBid.status).toBe(400);
    } finally {
      await stopTestServer(server);
    }
  });

  it("requires participant auth on Draft PO download and fails closed on unconfigured payment checkout", async () => {
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;

    const buyerId = crypto.randomUUID();
    const winnerId = crypto.randomUUID();
    const outsiderId = crypto.randomUUID();
    const categoryId = crypto.randomUUID();
    const reqId = crypto.randomUUID();
    const bidId = crypto.randomUUID();

    await wsDb.insert(categoriesTable).values({
      id: categoryId,
      name: "Road & Drainage Works",
      slug: `road-${categoryId.slice(0, 6)}`,
      sector: "Construction",
      minBidFloor: "1000.00",
    });

    await wsDb.insert(usersTable).values([
      {
        id: buyerId,
        name: "Pilot Buyer Corp",
        email: `po-buyer-${buyerId.slice(0, 6)}@omnibid.test`,
        role: "buyer",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: winnerId,
        name: "Awarded Civil Partner",
        email: `po-win-${winnerId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500032",
      },
      {
        id: outsiderId,
        name: "Unrelated User",
        email: `po-out-${outsiderId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500001",
      },
    ]);

    await wsDb.insert(requirementsTable).values({
      id: reqId,
      buyerId,
      categoryId,
      title: "Internal CC Road & Kerb Stone Package",
      description: "Civil road package for pilot validation",
      city: "Hyderabad",
      state: "Telangana",
      pincode: "500081",
      maxBudget: "350000.00",
      auctionType: "reverse",
      status: "in_progress",
      winningBidId: bidId,
      auctionEndsAt: new Date(Date.now() - 1000),
    });

    await wsDb.insert(bidsTable).values({
      id: bidId,
      requirementId: reqId,
      providerId: winnerId,
      bidAmount: "310000.00",
      status: "accepted",
    });

    const buyerToken = signToken({ userId: buyerId, role: "buyer", email: `po-buyer-${buyerId.slice(0, 6)}@omnibid.test` });
    const winnerToken = signToken({ userId: winnerId, role: "provider", email: `po-win-${winnerId.slice(0, 6)}@omnibid.test` });
    const outsiderToken = signToken({ userId: outsiderId, role: "provider", email: `po-out-${outsiderId.slice(0, 6)}@omnibid.test` });

    const { server, baseUrl } = await startTestServer();
    try {
      // Draft PO auth & participant checks
      const unauthPo = await fetch(`${baseUrl}/api/auctions/${reqId}/purchase-order`);
      expect(unauthPo.status).toBe(401);

      const outsiderPo = await fetch(`${baseUrl}/api/auctions/${reqId}/purchase-order`, {
        headers: { Authorization: `Bearer ${outsiderToken}` },
      });
      expect(outsiderPo.status).toBe(403);

      const buyerPo = await fetch(`${baseUrl}/api/auctions/${reqId}/purchase-order`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      expect(buyerPo.status).toBe(200);
      const poHtml = await buyerPo.text();
      expect(poHtml).toContain("OB-PO-");

      const winnerPo = await fetch(`${baseUrl}/api/auctions/${reqId}/purchase-order`, {
        headers: { Authorization: `Bearer ${winnerToken}` },
      });
      expect(winnerPo.status).toBe(200);

      // Fail closed on unconfigured Razorpay orders
      const escrowOrderRes = await fetch(`${baseUrl}/api/escrow/order`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({ requirementId: reqId, bidId }),
      });
      expect(escrowOrderRes.status).toBe(503);

      const revOrderRes = await fetch(`${baseUrl}/api/payments/create-order`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({ type: "escrow_deposit", requirementId: reqId, bidId }),
      });
      expect(revOrderRes.status).toBe(503);

      const legacyOrderRes = await fetch(`${baseUrl}/api/requirements/${reqId}/payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({ bidId, mobilizationAdvancePct: 0, totalMilestones: 2 }),
      });
      expect(legacyOrderRes.status).toBe(503);
    } finally {
      await stopTestServer(server);
    }
  });

  it("recovers cleanly to dev mock when DATABASE_URL is an invalid URL in dev mode while still failing closed when mock is disabled", async () => {
    // Strict non-mock mode with malformed DATABASE_URL fails closed
    process.env.NODE_ENV = "development";
    process.env.DATABASE_URL = "postgresql://user:pass@[YOUR-HOST]:5432/db";
    process.env.ALLOW_MOCK_DB = "false";
    process.env.DISABLE_VITEST_MOCK_DB = "true";
    resetServerDbForTests();

    const strictReady = await ensureServerDbReady();
    expect(strictReady).toBe(false);
    const strictHealth = await evaluateReadiness();
    expect(strictHealth.httpStatus).toBe(503);

    // Explicit dev preview mode (ALLOW_MOCK_DB=true, NODE_ENV=development) recovers to mock DB cleanly
    process.env.ALLOW_MOCK_DB = "true";
    resetServerDbForTests();

    const devReady = await ensureServerDbReady();
    expect(devReady).toBe(false);
    const devHealth = await evaluateReadiness();
    expect(devHealth.httpStatus).toBe(200);
    expect(devHealth.body.database).toBe("in-memory-mock");
  });

  it("ranks supplier quotes accurately for active reverse auctions while enforcing sealed-bid and two-envelope privacy", () => {
    const rows = buildQuoteComparisonRows({
      maxBudget: 4200000,
      isTwoEnvelope: false,
      isOwner: true,
      bids: [
        {
          id: "bid-2",
          providerId: "prov-2",
          providerName: "Ramesh Engineering Works",
          providerCity: "Visakhapatnam",
          providerTrustScore: 88,
          providerIsVerified: true,
          bidAmount: 3720000,
          status: "active",
          estimatedCompletion: "14 days",
          executorType: "self",
          createdAt: "2026-12-01T10:00:00.000Z",
        },
        {
          id: "bid-1",
          providerId: "prov-1",
          providerName: "StarCrew Infra Agency",
          providerCity: "Hyderabad",
          providerTrustScore: 92,
          providerIsVerified: true,
          bidAmount: 3580000,
          status: "active",
          estimatedCompletion: "12 days",
          executorType: "self",
          createdAt: "2026-12-01T11:00:00.000Z",
        },
        {
          id: "bid-sealed",
          providerId: "",
          providerName: "Bidder C",
          providerTrustScore: 80,
          providerIsVerified: true,
          bidAmount: 0,
          bidAmountSealed: true,
          isIdentityMasked: true,
          status: "active",
          estimatedCompletion: "15 days",
          executorType: "self",
          createdAt: "2026-12-01T12:00:00.000Z",
        },
      ],
    });

    expect(rows).toHaveLength(3);
    expect(rows[0].rankLabel).toBe("L1");
    expect(rows[0].bid.id).toBe("bid-1");
    expect(rows[0].savingsVsBudgetInr).toBe(620000);
    expect(rows[0].savingsVsBudgetPct).toBe(14.8);
    expect(rows[0].deltaVsL1Inr).toBe(0);

    expect(rows[1].rankLabel).toBe("L2");
    expect(rows[1].deltaVsL1Inr).toBe(140000);
    expect(rows[1].deltaVsL1Pct).toBe(3.9);

    expect(rows[2].rankLabel).toBe("Sealed");
    expect(rows[2].isFinancialHidden).toBe(true);
    expect(rows[2].isIdentityMasked).toBe(true);

    const twoEnvRows = buildQuoteComparisonRows({
      maxBudget: 1000000,
      isTwoEnvelope: true,
      isOwner: true,
      bids: [
        {
          id: "env-a",
          providerId: "p1",
          providerName: "Alpha Builders",
          bidAmount: 850000,
          status: "envelope_a_pending",
          estimatedCompletion: "10 days",
          createdAt: "2026-12-01T10:00:00.000Z",
        },
      ],
    });
    expect(twoEnvRows[0].isFinancialHidden).toBe(true);
    expect(twoEnvRows[0].rankLabel).toBe("Sealed");

    const csv = generateQuoteComparisonCsv("Vizag Steel Package", 4200000, rows);
    expect(csv).toContain("StarCrew Infra Agency");
    expect(csv).toContain("3580000");
    expect(csv).toContain("Sealed");
    expect(csv).not.toContain("Visakhapatnam,Pending,80,N/A,0");
  });

  it("enforces vendorQualificationRequired on bids via whitelist and empanelment", async () => {
    const buyerId = crypto.randomUUID();
    const invitedId = crypto.randomUUID();
    const outsiderId = crypto.randomUUID();
    const empanelledId = crypto.randomUUID();
    const categoryId = crypto.randomUUID();
    const reqWhitelistId = crypto.randomUUID();
    const reqEmpanelId = crypto.randomUUID();

    await wsDb.insert(categoriesTable).values({
      id: categoryId,
      name: "Qualified Civil Package",
      slug: `qual-${categoryId.slice(0, 6)}`,
      sector: "Construction",
      minBidFloor: "1000.00",
    });

    await wsDb.insert(usersTable).values([
      {
        id: buyerId,
        name: "Enterprise Civil Buyer",
        email: `eb-${buyerId.slice(0, 6)}@omnibid.test`,
        role: "enterprise_buyer",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: invitedId,
        name: "Invited Contractor",
        email: `inv-${invitedId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: outsiderId,
        name: "Uninvited Contractor",
        email: `out-${outsiderId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: empanelledId,
        name: "Empanelled Contractor",
        email: `emp-${empanelledId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
    ]);

    await wsDb.insert(requirementsTable).values([
      {
        id: reqWhitelistId,
        buyerId,
        categoryId,
        title: "Restricted Whitelist Tender",
        description: "Only explicit qualifiedVendorIds may bid here.",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
        maxBudget: "500000.00",
        auctionType: "reverse",
        status: "open",
        auctionEndsAt: new Date(Date.now() + 2 * 3600 * 1000),
      },
      {
        id: reqEmpanelId,
        buyerId,
        categoryId,
        title: "Empanelled Vendor Tender",
        description: "Only buyer empanelled vendors may bid here.",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
        maxBudget: "500000.00",
        auctionType: "reverse",
        status: "open",
        auctionEndsAt: new Date(Date.now() + 2 * 3600 * 1000),
      },
    ]);

    await wsDb.insert(auctionConfigsTable).values([
      {
        requirementId: reqWhitelistId,
        auctionType: "reverse",
        vendorQualificationRequired: true,
        qualifiedVendorIds: [invitedId],
      },
      {
        requirementId: reqEmpanelId,
        auctionType: "reverse",
        vendorQualificationRequired: true,
        qualifiedVendorIds: [],
      },
    ]);

    await wsDb.insert(empanelmentTable).values({
      enterpriseId: buyerId,
      providerId: empanelledId,
      status: "active",
    });

    const invitedToken = signToken({ userId: invitedId, role: "provider", email: `inv-${invitedId.slice(0, 6)}@omnibid.test` });
    const outsiderToken = signToken({ userId: outsiderId, role: "provider", email: `out-${outsiderId.slice(0, 6)}@omnibid.test` });
    const empanelledToken = signToken({ userId: empanelledId, role: "provider", email: `emp-${empanelledId.slice(0, 6)}@omnibid.test` });

    const payload = {
      bidAmount: 420000,
      message: "Compliant bid from qualified civil works team in Hyderabad.",
      estimatedCompletion: "Within 24 hours",
      executorType: "self",
    };

    const { server, baseUrl } = await startTestServer();
    try {
      const outsiderRes = await fetch(`${baseUrl}/api/requirements/${reqWhitelistId}/bids`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${outsiderToken}` },
        body: JSON.stringify(payload),
      });
      expect(outsiderRes.status).toBe(403);

      const invitedRes = await fetch(`${baseUrl}/api/requirements/${reqWhitelistId}/bids`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${invitedToken}` },
        body: JSON.stringify(payload),
      });
      expect(invitedRes.status).toBe(201);

      const outsiderEmpanelRes = await fetch(`${baseUrl}/api/requirements/${reqEmpanelId}/bids`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${outsiderToken}` },
        body: JSON.stringify(payload),
      });
      expect(outsiderEmpanelRes.status).toBe(403);

      const empanelledRes = await fetch(`${baseUrl}/api/requirements/${reqEmpanelId}/bids`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${empanelledToken}` },
        body: JSON.stringify(payload),
      });
      expect(empanelledRes.status).toBe(201);
    } finally {
      await stopTestServer(server);
    }
  });

  it("blocks outsider & pre-reveal sealed negotiations and updates bidAmount upon counter acceptance", async () => {
    const buyerId = crypto.randomUUID();
    const bidderId = crypto.randomUUID();
    const outsiderId = crypto.randomUUID();
    const categoryId = crypto.randomUUID();
    const openReqId = crypto.randomUUID();
    const sealedReqId = crypto.randomUUID();
    const bidId = crypto.randomUUID();

    await wsDb.insert(categoriesTable).values({
      id: categoryId,
      name: "Negotiation Test Category",
      slug: `neg-${categoryId.slice(0, 6)}`,
      sector: "Construction",
      minBidFloor: "10000.00",
    });

    await wsDb.insert(usersTable).values([
      {
        id: buyerId,
        name: "Neg Buyer",
        email: `nb-${buyerId.slice(0, 6)}@omnibid.test`,
        role: "buyer",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: bidderId,
        name: "Neg Bidder",
        email: `np-${bidderId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: outsiderId,
        name: "Outsider Provider",
        email: `no-${outsiderId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
    ]);

    await wsDb.insert(requirementsTable).values([
      {
        id: openReqId,
        buyerId,
        categoryId,
        title: "Open Negotiation Contract",
        description: "Civil masonry package for negotiation test",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
        maxBudget: "200000.00",
        auctionType: "reverse",
        status: "open",
        auctionEndsAt: new Date(Date.now() + 2 * 3600 * 1000),
      },
      {
        id: sealedReqId,
        buyerId,
        categoryId,
        title: "Sealed Unrevealed Auction",
        description: "Sealed bids cannot negotiate before reveal",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
        maxBudget: "200000.00",
        auctionType: "sealed",
        status: "open",
        auctionEndsAt: new Date(Date.now() + 2 * 3600 * 1000),
      },
    ]);

    await wsDb.insert(bidsTable).values({
      id: bidId,
      requirementId: openReqId,
      providerId: bidderId,
      bidAmount: "180000.00",
      message: "Initial bid for civil masonry contract.",
      estimatedCompletion: "Within 24 hours",
      executorType: "self",
      status: "active",
    });

    const buyerToken = signToken({ userId: buyerId, role: "buyer", email: `nb-${buyerId.slice(0, 6)}@omnibid.test` });
    const bidderToken = signToken({ userId: bidderId, role: "provider", email: `np-${bidderId.slice(0, 6)}@omnibid.test` });
    const outsiderToken = signToken({ userId: outsiderId, role: "provider", email: `no-${outsiderId.slice(0, 6)}@omnibid.test` });

    const { server, baseUrl } = await startTestServer();
    try {
      const outsiderRes = await fetch(`${baseUrl}/api/requirements/${openReqId}/negotiations`, {
        headers: { Authorization: `Bearer ${outsiderToken}` },
      });
      expect(outsiderRes.status).toBe(403);

      const sealedRes = await fetch(`${baseUrl}/api/requirements/${sealedReqId}/negotiations/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          providerId: bidderId,
          text: "Can we negotiate before reveal?",
          isCounterOffer: true,
          counterAmount: 150000,
        }),
      });
      expect(sealedRes.status).toBe(409);

      const counterRes = await fetch(`${baseUrl}/api/requirements/${openReqId}/negotiations/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          providerId: bidderId,
          text: "Can you accept ₹165,000?",
          isCounterOffer: true,
          counterAmount: 165000,
        }),
      });
      expect(counterRes.status).toBe(200);

      const acceptRes = await fetch(`${baseUrl}/api/requirements/${openReqId}/negotiations/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${bidderToken}` },
        body: JSON.stringify({
          action: "accept",
        }),
      });
      expect(acceptRes.status).toBe(200);
      const acceptedBody = await acceptRes.json();
      expect(acceptedBody.updatedBidAmount).toBe(165000);

      const [updatedBid] = await wsDb.select().from(bidsTable).where(eq(bidsTable.id, bidId));
      expect(Number(updatedBid?.bidAmount)).toBe(165000);
    } finally {
      await stopTestServer(server);
    }
  });

  it("persists mutual dispute settlement proposals durably across memory resets", async () => {
    const buyerId = crypto.randomUUID();
    const providerId = crypto.randomUUID();
    const categoryId = crypto.randomUUID();
    const reqId = crypto.randomUUID();
    const bidId = crypto.randomUUID();
    const disputeId = crypto.randomUUID();

    await wsDb.insert(categoriesTable).values({
      id: categoryId,
      name: "Dispute Persistence Test",
      slug: `disp-${categoryId.slice(0, 6)}`,
      sector: "Construction",
      minBidFloor: "1000.00",
    });

    await wsDb.insert(usersTable).values([
      {
        id: buyerId,
        name: "Dispute Buyer",
        email: `db-${buyerId.slice(0, 6)}@omnibid.test`,
        role: "buyer",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: providerId,
        name: "Dispute Provider",
        email: `dp-${providerId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
    ]);

    await wsDb.insert(requirementsTable).values({
      id: reqId,
      buyerId,
      categoryId,
      title: "Dispute Test Requirement",
      description: "Milestone delay resolution test",
      city: "Hyderabad",
      state: "Telangana",
      pincode: "500081",
      maxBudget: "100000.00",
      auctionType: "reverse",
      status: "in_progress",
      winningBidId: bidId,
      auctionEndsAt: new Date(Date.now() + 3600 * 1000),
    });

    await wsDb.insert(bidsTable).values({
      id: bidId,
      requirementId: reqId,
      providerId,
      bidAmount: "90000.00",
      message: "Dispute test accepted bid",
      estimatedCompletion: "Tomorrow morning",
      executorType: "self",
      status: "accepted",
    });

    await wsDb.insert(disputesTable).values({
      id: disputeId,
      requirementId: reqId,
      bidId,
      raisedById: buyerId,
      respondentId: providerId,
      title: "Delayed concrete curing inspection",
      description: "Need mutual settlement resolution on slab work",
      status: "open",
    });

    const buyerToken = signToken({ userId: buyerId, role: "buyer", email: `db-${buyerId.slice(0, 6)}@omnibid.test` });
    const providerToken = signToken({ userId: providerId, role: "provider", email: `dp-${providerId.slice(0, 6)}@omnibid.test` });

    const { server, baseUrl } = await startTestServer();
    try {
      const proposeRes = await fetch(`${baseUrl}/api/disputes/${disputeId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({
          resolution: "mutual",
          settlementAction: "refund_buyer",
          resolutionNote: "Mutual 50% partial refund proposal",
        }),
      });
      expect(proposeRes.status).toBe(202);
      const proposed = await proposeRes.json();
      expect(proposed.pendingMutualProposalBy).toBe(buyerId);
      expect(proposed.resolutionNote).toBeNull();

      // Simulate restart clearing any process-local cache
      resetDisputeProposalsForTests();

      const listRes = await fetch(`${baseUrl}/api/disputes`, {
        headers: { Authorization: `Bearer ${providerToken}` },
      });
      expect(listRes.status).toBe(200);
      const list = await listRes.json();
      const fetched = list.find((d: { id: string }) => d.id === disputeId);
      expect(fetched?.pendingMutualProposalBy).toBe(buyerId);

      const confirmRes = await fetch(`${baseUrl}/api/disputes/${disputeId}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${providerToken}` },
        body: JSON.stringify({
          resolution: "mutual",
          settlementAction: "refund_buyer",
          resolutionNote: "Provider concurs with settlement",
        }),
      });
      expect(confirmRes.status).toBe(200);
      const resolved = await confirmRes.json();
      expect(resolved.status).toBe("resolved");
      expect(resolved.refundReconciliationStatus).toBe("manual_gateway_refund_required");
    } finally {
      await stopTestServer(server);
    }
  });

  it("validates PAN/GSTIN in compliance vault, syncs to user record, and guards Razorpay webhook replay idempotency", async () => {
    const providerId = crypto.randomUUID();
    const buyerId = crypto.randomUUID();
    const adminId = crypto.randomUUID();
    const categoryId = crypto.randomUUID();
    const reqId = crypto.randomUUID();
    const bidId = crypto.randomUUID();
    const orderId = `order_wh_${crypto.randomUUID().slice(0, 8)}`;
    const paymentGatewayId = `pay_wh_${crypto.randomUUID().slice(0, 8)}`;
    const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test_omnibid_secret_12345";

    await wsDb.insert(categoriesTable).values({
      id: categoryId,
      name: "Compliance Webhook Test",
      slug: `cw-${categoryId.slice(0, 6)}`,
      sector: "Construction",
      minBidFloor: "1000.00",
    });

    await wsDb.insert(usersTable).values([
      {
        id: adminId,
        name: "Compliance Admin",
        email: `ca-${adminId.slice(0, 6)}@omnibid.test`,
        role: "admin",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: buyerId,
        name: "Webhook Buyer",
        email: `wb-${buyerId.slice(0, 6)}@omnibid.test`,
        role: "buyer",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
      {
        id: providerId,
        name: "Agency Compliance Contractor",
        email: `ap-${providerId.slice(0, 6)}@omnibid.test`,
        role: "agency_provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      },
    ]);

    await wsDb.insert(requirementsTable).values({
      id: reqId,
      buyerId,
      categoryId,
      title: "Webhook Escrow Sync Package",
      description: "Civil site grading contract",
      city: "Hyderabad",
      state: "Telangana",
      pincode: "500081",
      maxBudget: "100000.00",
      auctionType: "reverse",
      status: "accepted",
      winningBidId: bidId,
      auctionEndsAt: new Date(Date.now() + 3600 * 1000),
    });

    await wsDb.insert(bidsTable).values({
      id: bidId,
      requirementId: reqId,
      providerId,
      bidAmount: "50000.00",
      message: "Bid ready for escrow hold webhook test",
      estimatedCompletion: "Tomorrow morning",
      executorType: "self",
      status: "accepted",
    });

    await wsDb.insert(paymentsTable).values({
      requirementId: reqId,
      bidId,
      buyerId,
      providerId,
      totalAmount: "50000.00",
      platformFeePercent: "2.00",
      platformFeeAmount: "1000.00",
      tdsAmount: "1000.00",
      netToProvider: "49000.00",
      escrowStatus: "pending",
      upiTransactionId: orderId,
      milestonesCompleted: 0,
      totalMilestones: 2,
    });

    const providerToken = signToken({ userId: providerId, role: "agency_provider", email: `ap-${providerId.slice(0, 6)}@omnibid.test` });
    const adminToken = signToken({ userId: adminId, role: "admin", email: `ca-${adminId.slice(0, 6)}@omnibid.test` });

    const { server, baseUrl } = await startTestServer();
    try {
      // Invalid PAN rejected
      const badPanRes = await fetch(`${baseUrl}/api/compliance/my`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${providerToken}` },
        body: JSON.stringify({ panNumber: "INVALIDPAN", gstNumber: "36ABCDE1234F1Z1" }),
      });
      expect(badPanRes.status).toBe(400);

      // Bad checksum GSTIN rejected
      const badChecksumRes = await fetch(`${baseUrl}/api/compliance/my`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${providerToken}` },
        body: JSON.stringify({ panNumber: "ABCDE1234F", gstNumber: "36ABCDE1234F1Z5" }),
      });
      expect(badChecksumRes.status).toBe(400);

      // Valid PAN + valid Telangana GSTIN synced to user & returned by /admin/users
      const goodCompRes = await fetch(`${baseUrl}/api/compliance/my`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${providerToken}` },
        body: JSON.stringify({ panNumber: "ABCDE1234F", gstNumber: "36ABCDE1234F1Z1" }),
      });
      expect(goodCompRes.status).toBe(200);

      const [updatedProvider] = await wsDb.select().from(usersTable).where(eq(usersTable.id, providerId));
      expect(updatedProvider?.panNumber).toBe("ABCDE1234F");
      expect(updatedProvider?.gstNumber).toBe("36ABCDE1234F1Z1");
      expect(updatedProvider?.stateCode).toBe("36");

      const adminUsersRes = await fetch(`${baseUrl}/api/admin/users`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(adminUsersRes.status).toBe(200);
      const adminUsersBody = await adminUsersRes.json();
      const adminList = Array.isArray(adminUsersBody) ? adminUsersBody : adminUsersBody.users || [];
      const enriched = adminList.find((u: { id: string }) => u.id === providerId);
      expect(enriched?.gstNumber).toBe("36ABCDE1234F1Z1");

      // Razorpay webhook capture + replay idempotency
      const whPayload = JSON.stringify({
        event_id: `evt_${paymentGatewayId}`,
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: paymentGatewayId,
              order_id: orderId,
              amount: 5100000, // (50,000 + 1,000) * 100 paise
              currency: "INR",
            },
          },
        },
      });
      const sig = crypto
        .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!)
        .update(whPayload)
        .digest("hex");

      const wh1 = await fetch(`${baseUrl}/api/webhooks/razorpay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": sig,
          "x-razorpay-event-id": `evt_${paymentGatewayId}`,
        },
        body: whPayload,
      });
      expect(wh1.status).toBe(200);

      const [heldPayment] = await wsDb
        .select()
        .from(paymentsTable)
        .where(eq(paymentsTable.requirementId, reqId));
      expect(heldPayment?.escrowStatus).toBe("held");

      // Replay same signed event -> safely idempotent
      const wh2 = await fetch(`${baseUrl}/api/webhooks/razorpay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": sig,
          "x-razorpay-event-id": `evt_${paymentGatewayId}`,
        },
        body: whPayload,
      });
      expect(wh2.status).toBe(200);

      // Participant-scoped GET /api/bids/:id verification
      const unauthBidRes = await fetch(`${baseUrl}/api/bids/${bidId}`);
      expect(unauthBidRes.status).toBe(401);

      const outsiderId = crypto.randomUUID();
      await wsDb.insert(usersTable).values({
        id: outsiderId,
        name: "Outsider Viewer",
        email: `outbid-${outsiderId.slice(0, 6)}@omnibid.test`,
        role: "provider",
        city: "Hyderabad",
        state: "Telangana",
        pincode: "500081",
      });
      const outsiderToken = signToken({ userId: outsiderId, role: "provider", email: `outbid-${outsiderId.slice(0, 6)}@omnibid.test` });
      const outsiderBidRes = await fetch(`${baseUrl}/api/bids/${bidId}`, {
        headers: { Authorization: `Bearer ${outsiderToken}` },
      });
      expect(outsiderBidRes.status).toBe(403);

      const buyerToken = signToken({ userId: buyerId, role: "buyer", email: `wb-${buyerId.slice(0, 6)}@omnibid.test` });
      const buyerBidRes = await fetch(`${baseUrl}/api/bids/${bidId}`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      expect(buyerBidRes.status).toBe(200);
      const buyerBidBody = await buyerBidRes.json();
      expect(buyerBidBody.bidAmount).toBe(50000);
    } finally {
      if (prevWebhookSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
      else process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
      await stopTestServer(server);
    }
  });

  it("disambiguates duplicate-provider quote revisions, protects sealed multiplicity, and sanitizes CSV formula injection", async () => {
    const { server, baseUrl } = await startTestServer();
    try {
      const res = await fetch(`${baseUrl}/api/requirements/a0000000-0000-0000-0000-000000000004`);
      expect(res.status).toBe(200);
      const detail = await res.json();
      expect(detail.maxBudget).toBe(4200000);
      expect(detail.bids).toHaveLength(4);

      const rows = buildQuoteComparisonRows({
        bids: detail.bids,
        maxBudget: detail.maxBudget,
        isTwoEnvelope: detail.bidType === "two_envelope",
        isOwner: false,
      });

      expect(rows).toHaveLength(4);
      expect(countUniqueVisibleSuppliers(rows)).toBe(2);
      expect(rows[0].rankLabel).toBe("L1");
      expect(rows[0].bid.bidAmount).toBe(3580000);
      expect(rows[0].isLatestFromProvider).toBe(true);
      expect(rows[0].providerQuoteCount).toBe(2);
      expect(rows[0].providerQuoteSequence).toBe(2);
      expect(rows[0].savingsVsBudgetInr).toBe(620000);

      expect(rows[1].rankLabel).toBe("L2");
      expect(rows[1].bid.bidAmount).toBe(3720000);
      expect(rows[1].isLatestFromProvider).toBe(true);
      expect(rows[1].deltaVsL1Inr).toBe(140000);

      // Earlier quotes from same suppliers remain distinguishable
      expect(rows[2].isLatestFromProvider).toBe(false);
      expect(rows[2].providerQuoteSequence).toBe(1);
      expect(rows[3].isLatestFromProvider).toBe(false);
      expect(rows[3].providerQuoteSequence).toBe(1);

      const latestOnly = rows.filter((r) => r.isLatestFromProvider);
      expect(latestOnly).toHaveLength(2);

      // Sealed / masked identities must NOT reveal duplicate provider counts or amounts
      const maskedRows = buildQuoteComparisonRows({
        maxBudget: 100000,
        bids: [
          {
            id: "m1",
            providerId: "",
            providerName: "Bidder A",
            providerCity: null,
            bidAmount: 0,
            bidAmountSealed: true,
            isIdentityMasked: true,
            status: "active",
            estimatedCompletion: "5 days",
            createdAt: "2026-12-01T10:00:00Z",
          },
          {
            id: "m2",
            providerId: "",
            providerName: "Bidder B",
            providerCity: null,
            bidAmount: 0,
            bidAmountSealed: true,
            isIdentityMasked: true,
            status: "active",
            estimatedCompletion: "6 days",
            createdAt: "2026-12-01T11:00:00Z",
          },
        ],
      });
      expect(countUniqueVisibleSuppliers(maskedRows)).toBeNull();
      expect(maskedRows.every((r) => r.providerQuoteCount === 1)).toBe(true);
      const maskedCsv = generateQuoteComparisonCsv("=HYPERLINK(\"http://evil\",\"Sealed\")", 100000, maskedRows);
      expect(maskedCsv).toContain("Requirement,\"'=HYPERLINK");
      expect(maskedCsv).not.toContain(",100000,0,");
      expect(maskedCsv).toContain(",Sealed,100000,");
      expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
      expect(escapeCsvCell("+1+1")).toBe("'+1+1");
      expect(escapeCsvCell(-140000)).toBe("-140000");
    } finally {
      await stopTestServer(server);
    }
  });
});
