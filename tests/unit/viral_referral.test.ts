import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Server } from "http";
import app from "../../server/src/app.js";
import { signToken } from "../../server/src/middlewares/auth.js";
import {
  buildContractorInviteLink,
  buildContractorInviteMessages,
  computeViralRewardTier,
  isSuccessfulBidStatus,
  sanitizeCampaignSlug,
  summarizeContractorNetwork,
} from "../../server/src/lib/viral-referral.js";

describe("Viral Referral Tracking & Reward-Tier Dashboard", () => {
  describe("Pure Viral Reward-Tier & Attribution Math", () => {
    it("computes reward tiers accurately across 0, 1, 5, 12, and 25+ initiated bids", () => {
      const t0 = computeViralRewardTier(0);
      expect(t0.currentTier.name).toBe("Network Starter");
      expect(t0.nextTier?.name).toBe("Bid Catalyst");
      expect(t0.bidsNeededForNext).toBe(1);
      expect(t0.overallProgressPct).toBe(0);

      const t1 = computeViralRewardTier(1);
      expect(t1.currentTier.name).toBe("Bid Catalyst");
      expect(t1.nextTier?.name).toBe("Corridor Connector");
      expect(t1.bidsNeededForNext).toBe(4);

      const t5 = computeViralRewardTier(5);
      expect(t5.currentTier.name).toBe("Corridor Connector");
      expect(t5.nextTier?.name).toBe("Trade Network Leader");
      expect(t5.bidsNeededForNext).toBe(7);

      const t12 = computeViralRewardTier(12);
      expect(t12.currentTier.name).toBe("Trade Network Leader");
      expect(t12.nextTier?.name).toBe("Founding Syndicate Partner");
      expect(t12.bidsNeededForNext).toBe(13);

      const t30 = computeViralRewardTier(30);
      expect(t30.currentTier.name).toBe("Founding Syndicate Partner");
      expect(t30.nextTier).toBeNull();
      expect(t30.bidsNeededForNext).toBe(0);
      expect(t30.overallProgressPct).toBe(100);
      expect(t30.tiers.every((tier) => tier.unlocked)).toBe(true);
    });

    it("builds sanitized unique contractor invitation links and bilingual WhatsApp messages", () => {
      expect(sanitizeCampaignSlug("  Kondapur RCC & Waterproofing!! ")).toBe(
        "kondapur-rcc-waterproofing"
      );

      const link = buildContractorInviteLink({
        origin: "https://omnibid.in/",
        referralCode: "OB000001-RCC1",
        campaignLabel: "Kondapur RCC Crew",
        channel: "whatsapp",
        tradeFocus: "rcc_structural",
      });

      expect(link).toContain("https://omnibid.in/register?");
      expect(link).toContain("ref=OB000001-RCC1");
      expect(link).toContain("utm_source=whatsapp");
      expect(link).toContain("utm_campaign=kondapur-rcc-crew");
      expect(link).toContain("trade=rcc_structural");

      const messages = buildContractorInviteMessages({
        link,
        campaignLabel: "Kondapur RCC Crew",
        tradeFocus: "rcc_structural",
        referrerName: "Priya Sharma",
      });
      expect(messages.english).toContain("Priya Sharma");
      expect(messages.english).toContain(link);
      expect(messages.teluguEnglish).toContain("Namaskaram");
      expect(messages.teluguEnglish).toContain(link);
    });

    it("counts only valid active/envelope/accepted bid statuses as successful bids", () => {
      expect(isSuccessfulBidStatus("active")).toBe(true);
      expect(isSuccessfulBidStatus("envelope_a_pending")).toBe(true);
      expect(isSuccessfulBidStatus("envelope_a_approved")).toBe(true);
      expect(isSuccessfulBidStatus("accepted")).toBe(true);
      expect(isSuccessfulBidStatus("withdrawn")).toBe(false);
      expect(isSuccessfulBidStatus("rejected")).toBe(false);
      expect(isSuccessfulBidStatus(null)).toBe(false);
    });

    it("aggregates network summary metrics cleanly", () => {
      const summary = summarizeContractorNetwork([
        {
          id: "r1",
          code: "OB1",
          inviteLink: "https://omnibid.in/register?ref=OB1",
          campaignLabel: "RCC Group",
          channel: "whatsapp",
          tradeFocus: "rcc_structural",
          clicks: 12,
          refereeId: "u1",
          refereeEmail: "c1@test.in",
          contractorName: "StarCrew",
          contractorCity: "Hyderabad",
          contractorRole: "agency_provider",
          kycVerified: true,
          status: "converted",
          bidsInitiated: 4,
          awardedBids: 1,
          totalBidValueInr: 2500000,
          lastBidAt: "2026-11-26T10:00:00.000Z",
          createdAt: "2026-11-20T10:00:00.000Z",
          convertedAt: "2026-11-21T10:00:00.000Z",
        },
        {
          id: "r2",
          code: "OB2",
          inviteLink: "https://omnibid.in/register?ref=OB2",
          campaignLabel: "Waterproofing Group",
          channel: "linkedin",
          tradeFocus: "waterproofing",
          clicks: 5,
          refereeId: "u2",
          refereeEmail: "c2@test.in",
          contractorName: "Deccan Coat",
          contractorCity: "Hyderabad",
          contractorRole: "solo_provider",
          kycVerified: false,
          status: "signed_up",
          bidsInitiated: 0,
          awardedBids: 0,
          totalBidValueInr: 0,
          lastBidAt: null,
          createdAt: "2026-11-22T10:00:00.000Z",
          convertedAt: "2026-11-23T10:00:00.000Z",
        },
      ]);

      expect(summary.totalLinksCreated).toBe(2);
      expect(summary.totalClicks).toBe(17);
      expect(summary.verifiedSignups).toBe(2);
      expect(summary.activeBiddingContractors).toBe(1);
      expect(summary.successfulBidsInitiated).toBe(4);
      expect(summary.awardedBidsCount).toBe(1);
      expect(summary.networkBidVolumeInr).toBe(2500000);
      expect(summary.signupToBidRatePct).toBe(50);
    });
  });

  describe("HTTP Viral Referral Endpoints", () => {
    let server: Server;
    let baseUrl: string;
    let userToken: string;

    beforeAll(async () => {
      userToken = signToken({
        userId: "00000000-0000-0000-0000-000000000001",
        email: "buyer1@omnibid.test",
        role: "retail_buyer",
      });

      await new Promise<void>((resolve) => {
        server = app.listen(0, () => {
          const address = server.address();
          if (address && typeof address === "object") {
            baseUrl = `http://127.0.0.1:${address.port}`;
          }
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    });

    it("rejects unauthenticated access to GET /api/referrals/my and POST /api/referrals/links", async () => {
      const getRes = await fetch(`${baseUrl}/api/referrals/my`);
      expect(getRes.status).toBe(401);

      const postRes = await fetch(`${baseUrl}/api/referrals/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaignLabel: "Unauthorized Group" }),
      });
      expect(postRes.status).toBe(401);
    });

    it("returns live contractor network bid counts and reward-tier progression on GET /api/referrals/my", async () => {
      const res = await fetch(`${baseUrl}/api/referrals/my`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      expect(res.status).toBe(200);
      const data: any = await res.json();

      expect(data.referralCode).toMatch(/^OB/);
      expect(data.referralLink).toContain("/register?");
      expect(data.summary).toBeDefined();
      expect(data.summary.successfulBidsInitiated).toBeGreaterThan(0);
      expect(data.summary.activeBiddingContractors).toBeGreaterThan(0);
      expect(data.summary.networkBidVolumeInr).toBeGreaterThan(0);
      expect(data.rewardTierDashboard).toBeDefined();
      expect(data.rewardTierDashboard.tiers).toHaveLength(5);
      expect(data.rewardTierDashboard.currentTier.level).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(data.contractorNetwork)).toBe(true);
      expect(data.contractorNetwork.length).toBeGreaterThanOrEqual(2);
    });

    it("generates a unique contractor invitation link, tracks a click, and reflects it in GET /api/referrals/my", async () => {
      const createRes = await fetch(`${baseUrl}/api/referrals/links`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userToken}`,
        },
        body: JSON.stringify({
          campaignLabel: "Miyapur Terrace Waterproofing Crew",
          channel: "whatsapp",
          tradeFocus: "waterproofing",
        }),
      });

      expect(createRes.status).toBe(201);
      const created: any = await createRes.json();
      expect(created.code).toMatch(/^OB/);
      expect(created.inviteLink).toContain(`ref=${created.code}`);
      expect(created.inviteLink).toContain("utm_campaign=miyapur-terrace-waterproofing-crew");
      expect(created.shareMessages.english).toContain(created.inviteLink);
      expect(created.shareMessages.teluguEnglish).toContain(created.inviteLink);

      // Simulate an invited contractor visiting the unique registration link
      const clickRes = await fetch(`${baseUrl}/api/referrals/track-click`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ referralCode: created.code }),
      });
      expect(clickRes.status).toBe(200);
      const clickData: any = await clickRes.json();
      expect(clickData.ok).toBe(true);
      expect(clickData.clicks).toBeGreaterThanOrEqual(1);

      // Verify updated link appears in contractorNetwork with status "clicked"
      const statsRes = await fetch(`${baseUrl}/api/referrals/my`, {
        headers: { Authorization: `Bearer ${userToken}` },
      });
      const statsData: any = await statsRes.json();
      const found = statsData.contractorNetwork.find((e: any) => e.code === created.code);
      expect(found).toBeDefined();
      expect(found.campaignLabel).toBe("Miyapur Terrace Waterproofing Crew");
      expect(found.status).toBe("clicked");
      expect(found.clicks).toBeGreaterThanOrEqual(1);
    });
  });
});
