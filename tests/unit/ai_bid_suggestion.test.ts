import { describe, it, expect } from "vitest";
import {
  analyzeRequirementAndHyderabadMarket,
  clampSuggestedBidRange,
  isHyderabadTelanganaLocation,
  type BidRecordForAnalysis,
  type CategoryRecordForAnalysis,
  type RequirementRecordForAnalysis,
} from "../../server/src/lib/bid-range-analyzer";

describe("AI Suggested Bid Range Analyzer (Hyderabad Civil Works)", () => {
  const civilCat: CategoryRecordForAnalysis = {
    id: "cat_civil",
    name: "Civil Works & Construction",
    slug: "construction",
    priceFloor: 200_000,
  };

  const targetReq: RequirementRecordForAnalysis = {
    id: "req_target",
    title: "G+2 Residential RCC & Masonry in Miyapur",
    description: "Complete structural RCC slab, column work, and brickwork",
    categoryId: "cat_civil",
    city: "Hyderabad",
    state: "Telangana",
    maxBudget: 1_500_000,
    bidType: "open",
    customData: {
      __auctionRules: {
        minBidDecrementInr: 15_000,
        minBidDecrementPercent: 0,
      },
    },
  };

  const hydComparableReq: RequirementRecordForAnalysis = {
    id: "req_hyd_2",
    title: "Commercial RCC Frame in Gachibowli",
    description: "RCC columns and beams",
    categoryId: "cat_civil",
    city: "Hyderabad",
    state: "Telangana",
    maxBudget: 2_000_000,
    bidType: "open",
    customData: null,
  };

  const mumbaiReq: RequirementRecordForAnalysis = {
    id: "req_mum_1",
    title: "RCC Repair in Andheri",
    description: "Mumbai civil repair",
    categoryId: "cat_civil",
    city: "Mumbai",
    state: "Maharashtra",
    maxBudget: 5_000_000,
    bidType: "open",
    customData: null,
  };

  it("identifies Hyderabad & Telangana metro locations accurately", () => {
    expect(isHyderabadTelanganaLocation("Hyderabad", "Telangana")).toBe(true);
    expect(isHyderabadTelanganaLocation("Patancheru", null)).toBe(true);
    expect(isHyderabadTelanganaLocation("Secunderabad", "TS")).toBe(true);
    expect(isHyderabadTelanganaLocation("Mumbai", "Maharashtra")).toBe(false);
  });

  it("analyzes past bids, downward trend, min decrement, and exact Hyderabad category market average", () => {
    const reqBids: BidRecordForAnalysis[] = [
      {
        id: "b1",
        requirementId: "req_target",
        providerId: "p1",
        bidAmount: 1_400_000,
        status: "pending",
        createdAt: "2026-11-20T10:00:00Z",
      },
      {
        id: "b2",
        requirementId: "req_target",
        providerId: "p2",
        bidAmount: 1_300_000,
        status: "pending",
        createdAt: "2026-11-21T10:00:00Z",
      },
      {
        id: "b3",
        requirementId: "req_target",
        providerId: "p3",
        bidAmount: 1_260_000,
        status: "pending",
        createdAt: "2026-11-22T10:00:00Z",
      },
      {
        id: "b_withdrawn",
        requirementId: "req_target",
        providerId: "p4",
        bidAmount: 500_000,
        status: "withdrawn",
        createdAt: "2026-11-22T12:00:00Z",
      },
    ];

    const allBids: BidRecordForAnalysis[] = [
      ...reqBids,
      {
        id: "b_hyd_1",
        requirementId: "req_hyd_2",
        providerId: "p5",
        bidAmount: 1_700_000, // 85% of 2M
        status: "accepted",
        createdAt: "2026-11-18T10:00:00Z",
      },
      {
        id: "b_mum_1",
        requirementId: "req_mum_1",
        providerId: "p6",
        bidAmount: 4_800_000, // Must NOT pollute Hyderabad exact-category average
        status: "accepted",
        createdAt: "2026-11-15T10:00:00Z",
      },
    ];

    const snapshot = analyzeRequirementAndHyderabadMarket({
      requirement: targetReq,
      category: civilCat,
      requirementBids: reqBids,
      allRequirements: [targetReq, hydComparableReq, mumbaiReq],
      allBids,
      allCategories: [civilCat],
      requesterUserId: "p_new",
    });

    // Past bids analysis (withdrawn bid excluded)
    expect(snapshot.pastBids.visibleBidCount).toBe(3);
    expect(snapshot.pastBids.lowestBidInr).toBe(1_260_000);
    expect(snapshot.pastBids.highestBidInr).toBe(1_400_000);
    expect(snapshot.pastBids.medianBidInr).toBe(1_300_000);
    expect(snapshot.pastBids.downwardTrendPct).toBe(10); // (1.4M - 1.26M) / 1.4M = 10%
    expect(snapshot.pastBids.requiredDecrementInr).toBe(15_000);
    expect(snapshot.pastBids.maxAllowedNextL1Inr).toBe(1_245_000);

    // Hyderabad exact-category average excludes Mumbai's 4.8M bid
    expect(snapshot.hyderabadMarket.marketScope).toBe("hyderabad_exact_category");
    expect(snapshot.hyderabadMarket.sampleRequirementsCount).toBe(2);
    expect(snapshot.hyderabadMarket.sampleBidsCount).toBe(4);
    expect(snapshot.hyderabadMarket.marketAverageBidInr).toBe(
      Math.round((1_400_000 + 1_300_000 + 1_260_000 + 1_700_000) / 4)
    );
    expect(snapshot.hyderabadMarket.budgetScaledMarketEstimateInr).toBeGreaterThan(1_000_000);
    expect(snapshot.hyderabadMarket.budgetScaledMarketEstimateInr).toBeLessThan(1_500_000);
  });

  it("redacts unapproved financial bids on two-envelope sealed RFPs", () => {
    const sealedReq: RequirementRecordForAnalysis = {
      ...targetReq,
      bidType: "two_envelope",
    };

    const bids: BidRecordForAnalysis[] = [
      {
        id: "b_sealed",
        requirementId: "req_target",
        providerId: "other_provider",
        bidAmount: 950_000,
        status: "pending",
        createdAt: "2026-11-22T10:00:00Z",
      },
      {
        id: "b_approved",
        requirementId: "req_target",
        providerId: "approved_provider",
        bidAmount: 1_200_000,
        status: "envelope_a_approved",
        createdAt: "2026-11-22T11:00:00Z",
      },
    ];

    const snapshot = analyzeRequirementAndHyderabadMarket({
      requirement: sealedReq,
      category: civilCat,
      requirementBids: bids,
      allRequirements: [sealedReq],
      allBids: bids,
      allCategories: [civilCat],
      requesterUserId: "requesting_contractor",
    });

    expect(snapshot.pastBids.visibleBidCount).toBe(1);
    expect(snapshot.pastBids.hiddenSealedBidCount).toBe(1);
    expect(snapshot.pastBids.lowestBidInr).toBe(1_200_000);
  });

  it("clamps AI suggested bounds safely to integer INR within [priceFloor, maxBudget] and ordered min <= optimal <= max", () => {
    const snapshot = analyzeRequirementAndHyderabadMarket({
      requirement: targetReq,
      category: civilCat,
      requirementBids: [],
      allRequirements: [targetReq],
      allBids: [],
      allCategories: [civilCat],
      requesterUserId: "p_new",
    });

    const clamped = clampSuggestedBidRange(
      {
        suggestedMinInr: 50_000, // below 200k floor
        suggestedOptimalInr: 1_900_000, // above 1.5M budget
        suggestedMaxInr: 1_200_000.7, // out of order & decimal
        confidenceLevel: "medium",
        strategyHeadline: "Competitive opening bid",
        rationale: "Grounded in Hyderabad civil benchmark.",
        keyFactors: ["Respects category floor", "Fits buyer ceiling"],
      },
      snapshot
    );

    expect(clamped.suggestedMinInr).toBe(200_000);
    expect(clamped.suggestedOptimalInr).toBe(1_200_001);
    expect(clamped.suggestedMaxInr).toBe(1_500_000);
    expect(clamped.suggestedMinInr).toBeLessThanOrEqual(clamped.suggestedOptimalInr);
    expect(clamped.suggestedOptimalInr).toBeLessThanOrEqual(clamped.suggestedMaxInr);
    expect(Number.isInteger(clamped.suggestedOptimalInr)).toBe(true);
  });
});
