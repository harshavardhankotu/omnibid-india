import { describe, it, expect } from "vitest";
import {
  DEFAULT_AUCTION_RULES,
  computeBoqTotals,
  computeRequiredDecrementPaise,
  evaluateAutoExtension,
  extractAuctionRules,
  extractBoqItems,
  extractMilestones,
  formatSealedBidderAlias,
  isSafeHttpUrl,
  sanitizeRequirementCustomData,
  validateMinDecrementRule,
} from "../../server/src/lib/auction-integrity";

describe("Auction Integrity & Structured BOQ Engine", () => {
  describe("Minimum Bid Decrement (Integer Paise)", () => {
    it("computes the higher of fixed INR and percentage decrement in paise", () => {
      const rules = {
        ...DEFAULT_AUCTION_RULES,
        minBidDecrementInr: 500,
        minBidDecrementPercent: 1,
      };
      // 1% of 100,000 = 1,000 > 500 -> 100,000 paise
      expect(computeRequiredDecrementPaise(100_000, rules)).toBe(100_000);
      // 1% of 20,000 = 200 < 500 -> 50,000 paise
      expect(computeRequiredDecrementPaise(20_000, rules)).toBe(50_000);
    });

    it("rejects ₹1 spam undercut when minimum decrement is configured", () => {
      const rules = {
        ...DEFAULT_AUCTION_RULES,
        minBidDecrementInr: 500,
        minBidDecrementPercent: 0,
      };
      const res = validateMinDecrementRule(49_999, 50_000, rules);
      expect(res.valid).toBe(false);
      expect(res.maxAllowedL1Inr).toBe(49_500);
      expect(res.requiredDropInr).toBe(500);
    });

    it("accepts a bid that meets or exceeds the required decrement step", () => {
      const rules = {
        ...DEFAULT_AUCTION_RULES,
        minBidDecrementInr: 500,
        minBidDecrementPercent: 2,
      };
      // 2% of 50,000 = 1,000 -> max allowed new L1 is 49,000
      expect(validateMinDecrementRule(49_000, 50_000, rules).valid).toBe(true);
      expect(validateMinDecrementRule(49_001, 50_000, rules).valid).toBe(false);
    });

    it("permits non-L1 value bids higher than current L1", () => {
      const rules = {
        ...DEFAULT_AUCTION_RULES,
        minBidDecrementInr: 1_000,
      };
      expect(validateMinDecrementRule(55_000, 50_000, rules).valid).toBe(true);
    });
  });

  describe("Anti-Sniping Auto-Extension", () => {
    it("extends auction deadline when a bid arrives inside the snipe window with quota remaining", () => {
      const nowMs = Date.parse("2026-05-01T10:59:00Z");
      const endsAtMs = Date.parse("2026-05-01T11:00:00Z"); // 60s left
      const rules = {
        ...DEFAULT_AUCTION_RULES,
        autoExtendWindowSeconds: 120,
        autoExtendBySeconds: 180,
        maxAutoExtensions: 3,
        autoExtensionsUsed: 1,
      };
      const res = evaluateAutoExtension({ nowMs, auctionEndsAtMs: endsAtMs, rules });
      expect(res.shouldExtend).toBe(true);
      expect(res.nextExtensionsUsed).toBe(2);
      expect(res.extendedBySeconds).toBe(180);
      expect(res.newEndsAt?.toISOString()).toBe("2026-05-01T11:03:00.000Z");
    });

    it("does not extend when remaining time is outside the snipe window", () => {
      const nowMs = Date.parse("2026-05-01T10:50:00Z");
      const endsAtMs = Date.parse("2026-05-01T11:00:00Z"); // 600s left
      const res = evaluateAutoExtension({
        nowMs,
        auctionEndsAtMs: endsAtMs,
        rules: { ...DEFAULT_AUCTION_RULES, autoExtendWindowSeconds: 120 },
      });
      expect(res.shouldExtend).toBe(false);
    });

    it("stops extending once maxAutoExtensions quota is reached, but allows unlimited (-1)", () => {
      const nowMs = Date.parse("2026-05-01T10:59:30Z");
      const endsAtMs = Date.parse("2026-05-01T11:00:00Z");

      const capped = evaluateAutoExtension({
        nowMs,
        auctionEndsAtMs: endsAtMs,
        rules: { ...DEFAULT_AUCTION_RULES, maxAutoExtensions: 3, autoExtensionsUsed: 3 },
      });
      expect(capped.shouldExtend).toBe(false);

      const unlimited = evaluateAutoExtension({
        nowMs,
        auctionEndsAtMs: endsAtMs,
        rules: { ...DEFAULT_AUCTION_RULES, maxAutoExtensions: -1, autoExtensionsUsed: 12 },
      });
      expect(unlimited.shouldExtend).toBe(true);
      expect(unlimited.nextExtensionsUsed).toBe(13);
    });
  });

  describe("Structured BOQ Integer-Paise Totals", () => {
    it("calculates exact line totals and grand total without floating-point drift", () => {
      const items = [
        { id: "i1", description: "TMT Steel Fe550D", unit: "MT", quantity: 2.5 },
        { id: "i2", description: "OPC 53 Cement", unit: "Bags", quantity: 100 },
        { id: "i3", description: "PVC Conduit", unit: "m", quantity: 33.33 },
      ];
      const totals = computeBoqTotals(items, {
        i1: 58450.5,
        i2: 385.25,
        i3: 19.99,
      });

      // 2.5 * 58450.50 = 146126.25 -> 14612625 paise
      // 100 * 385.25 = 38525.00 -> 3852500 paise
      // 33.33 * 19.99 = 666.2667 -> 66627 paise
      expect(totals.quotes[0].lineTotalInr).toBe(146126.25);
      expect(totals.quotes[1].lineTotalInr).toBe(38525);
      expect(totals.quotes[2].lineTotalInr).toBe(666.27);
      expect(totals.grandTotalPaise).toBe(14612625 + 3852500 + 66627);
      expect(totals.grandTotalInr).toBe((14612625 + 3852500 + 66627) / 100);
    });
  });

  describe("Sealed Live Bidder Aliasing & Sanitization", () => {
    it("generates deterministic Bidder A..Z..AA aliases", () => {
      expect(formatSealedBidderAlias(0)).toBe("Bidder A");
      expect(formatSealedBidderAlias(1)).toBe("Bidder B");
      expect(formatSealedBidderAlias(25)).toBe("Bidder Z");
      expect(formatSealedBidderAlias(26)).toBe("Bidder AA");
    });

    it("strips client-spoofed autoExtensionsUsed, __boqQuotes, and pre-approved milestones", () => {
      const sanitized = sanitizeRequirementCustomData({
        projectCode: "PRJ-01",
        __auctionRules: {
          minBidDecrementInr: 1000,
          autoExtensionsUsed: 99,
          sealedLiveIdentities: true,
        },
        __boqQuotes: {
          fakeBid: [{ itemId: "i1", unitRateInr: 1, lineTotalInr: 1 }],
        },
        __boqItems: [{ id: "i1", description: "Steel", unit: "MT", quantity: 10 }],
        __milestones: [
          {
            id: "ms1",
            title: "Mobilization",
            percentage: 100,
            status: "approved",
            proofUrl: "https://example.com/fake.pdf",
          },
        ],
      });

      expect(sanitized).not.toBeNull();
      expect(sanitized?.__boqQuotes).toBeUndefined();
      expect(extractAuctionRules(sanitized).autoExtensionsUsed).toBe(0);
      expect(extractAuctionRules(sanitized).sealedLiveIdentities).toBe(true);
      expect(extractBoqItems(sanitized)).toHaveLength(1);
      const ms = extractMilestones(sanitized);
      expect(ms).toHaveLength(1);
      expect(ms[0].status).toBe("pending");
      expect(ms[0].proofUrl).toBeNull();
    });

    it("rejects non-http(s) proof URLs like javascript: and data:", () => {
      expect(isSafeHttpUrl("https://drive.google.com/file/d/abc")).toBe(true);
      expect(isSafeHttpUrl("http://example.org/photo.jpg")).toBe(true);
      expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
      expect(isSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
      expect(isSafeHttpUrl("")).toBe(false);
    });
  });
});
