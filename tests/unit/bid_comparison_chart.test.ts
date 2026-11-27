import { describe, it, expect } from "vitest";
import { computeBidComparisonMetrics } from "../../client/src/lib/bid-comparison";

describe("computeBidComparisonMetrics", () => {
  const sampleBids = [
    { id: "b1", providerId: "u1", bidAmount: 48000, status: "active" as const },
    { id: "b2", providerId: "u2", bidAmount: 52000, status: "active" as const },
    { id: "b3", providerId: "u3", bidAmount: 56000, status: "active" as const },
  ];

  it("compares a logged-in bidder's current bid against lowest and average in exact paise", () => {
    const metrics = computeBidComparisonMetrics({
      bids: sampleBids,
      currentUserId: "u2",
    });

    expect(metrics.revealedCount).toBe(3);
    expect(metrics.lowestBidInr).toBe(48000);
    expect(metrics.averageBidInr).toBe(52000);
    expect(metrics.userBidInr).toBe(52000);
    expect(metrics.isUserLowest).toBe(false);
    expect(metrics.userRank).toBe(2);
    expect(metrics.deltaVsLowestInr).toBe(4000);
    expect(metrics.deltaVsAverageInr).toBe(0);
    expect(metrics.bars.map((b) => b.key)).toEqual(["user", "lowest", "average"]);
  });

  it("detects when the current user holds the L1 lowest position", () => {
    const metrics = computeBidComparisonMetrics({
      bids: sampleBids,
      currentUserId: "u1",
    });

    expect(metrics.isUserLowest).toBe(true);
    expect(metrics.userRank).toBe(1);
    expect(metrics.deltaVsLowestInr).toBe(0);
    expect(metrics.deltaVsAverageInr).toBe(-4000);
    expect(metrics.bars[0].shortLabel).toBe("Your Bid (L1)");
  });

  it("supports a preview bid when the current user has not bid yet", () => {
    const metrics = computeBidComparisonMetrics({
      bids: sampleBids,
      currentUserId: "u99",
      previewBidInr: 47000,
    });

    expect(metrics.userBidInr).toBeNull();
    expect(metrics.isPreviewMode).toBe(true);
    expect(metrics.comparedUserBidInr).toBe(47000);
    expect(metrics.isUserLowest).toBe(true);
    expect(metrics.userRank).toBe(1);
    expect(metrics.deltaVsLowestInr).toBe(-1000);
    expect(metrics.bars.map((b) => b.key)).toEqual(["user", "lowest", "average"]);
  });

  it("respects Two-Envelope financial hiding for requirement owner", () => {
    const sealedBids = [
      { id: "b1", providerId: "u1", bidAmount: 45000, status: "envelope_a_pending" as const },
      { id: "b2", providerId: "u2", bidAmount: 50000, status: "envelope_a_approved" as const },
    ];

    const buyerView = computeBidComparisonMetrics({
      bids: sealedBids,
      currentUserId: "buyer1",
      isTwoEnvelope: true,
      isOwner: true,
    });

    expect(buyerView.revealedCount).toBe(1);
    expect(buyerView.sealedCount).toBe(1);
    expect(buyerView.lowestBidInr).toBe(50000);
    expect(buyerView.averageBidInr).toBe(50000);
  });

  it("excludes withdrawn bids and handles fractional paise averages cleanly", () => {
    const metrics = computeBidComparisonMetrics({
      bids: [
        { id: "b1", providerId: "u1", bidAmount: 100.1, status: "active" as const },
        { id: "b2", providerId: "u2", bidAmount: 100.2, status: "active" as const },
        { id: "b3", providerId: "u3", bidAmount: 100.3, status: "active" as const },
        { id: "b4", providerId: "u4", bidAmount: 1, status: "withdrawn" as const },
      ],
      currentUserId: "u2",
    });

    expect(metrics.revealedCount).toBe(3);
    expect(metrics.averageBidInr).toBe(100.2);
    expect(metrics.lowestBidInr).toBe(100.1);
  });
});
