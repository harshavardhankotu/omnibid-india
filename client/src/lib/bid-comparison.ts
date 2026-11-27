export interface ComparableBid {
  id: string;
  providerId: string;
  bidAmount: number;
  status: string;
}

export interface BidComparisonBarPoint {
  key: "lowest" | "user" | "average" | "highest";
  label: string;
  shortLabel: string;
  amount: number;
  fill: string;
  subtitle: string;
}

export interface BidComparisonMetrics {
  revealedCount: number;
  sealedCount: number;
  lowestBidInr: number | null;
  averageBidInr: number | null;
  highestBidInr: number | null;
  userBidInr: number | null;
  isPreviewMode: boolean;
  comparedUserBidInr: number | null;
  isUserLowest: boolean;
  userRank: number | null;
  deltaVsLowestInr: number | null;
  deltaVsLowestPct: number | null;
  deltaVsAverageInr: number | null;
  deltaVsAveragePct: number | null;
  bars: BidComparisonBarPoint[];
}

export function formatCompactInr(value: number): string {
  if (!Number.isFinite(value)) return "₹0";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_00_00_000) {
    const cr = abs / 1_00_00_000;
    return `${sign}₹${cr % 1 === 0 ? cr.toFixed(0) : cr.toFixed(2)}Cr`;
  }
  if (abs >= 1_00_000) {
    const lakh = abs / 1_00_000;
    return `${sign}₹${lakh % 1 === 0 ? lakh.toFixed(0) : lakh.toFixed(1)}L`;
  }
  if (abs >= 1_000) {
    const k = abs / 1_000;
    return `${sign}₹${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return `${sign}₹${Math.round(abs).toLocaleString("en-IN")}`;
}

/**
 * Pure integer-paise calculation for comparing a user's current (or preview) bid
 * against the auction's lowest (L1) and average bids while respecting Two-Envelope privacy.
 */
export function computeBidComparisonMetrics(params: {
  bids: ComparableBid[];
  currentUserId?: string | null;
  isTwoEnvelope?: boolean;
  isOwner?: boolean;
  previewBidInr?: number | null;
}): BidComparisonMetrics {
  const {
    bids,
    currentUserId = null,
    isTwoEnvelope = false,
    isOwner = false,
    previewBidInr = null,
  } = params;

  const activeBids = bids.filter(
    (b) =>
      b.status !== "withdrawn" &&
      typeof b.bidAmount === "number" &&
      Number.isFinite(b.bidAmount) &&
      b.bidAmount > 0
  );

  const revealedBids = activeBids.filter((bid) => {
    const isSelf = Boolean(currentUserId && bid.providerId === currentUserId);
    const showFinancial =
      !isTwoEnvelope ||
      isSelf ||
      bid.status === "envelope_a_approved" ||
      bid.status === "accepted" ||
      bid.status === "rejected" ||
      !isOwner;
    return showFinancial;
  });

  const sealedCount = Math.max(0, activeBids.length - revealedBids.length);

  // Locate logged-in user's own bid (prefer lowest active/accepted quote if multiple exist)
  const userBids = currentUserId
    ? revealedBids.filter((b) => b.providerId === currentUserId)
    : [];
  const userBidInr =
    userBids.length > 0
      ? Math.min(...userBids.map((b) => b.bidAmount))
      : null;

  if (revealedBids.length === 0) {
    return {
      revealedCount: 0,
      sealedCount,
      lowestBidInr: null,
      averageBidInr: null,
      highestBidInr: null,
      userBidInr,
      isPreviewMode: false,
      comparedUserBidInr: null,
      isUserLowest: false,
      userRank: null,
      deltaVsLowestInr: null,
      deltaVsLowestPct: null,
      deltaVsAverageInr: null,
      deltaVsAveragePct: null,
      bars: [],
    };
  }

  // Integer-paise aggregation for exact average & lowest calculations
  const amountsPaise = revealedBids.map((b) => Math.round(b.bidAmount * 100));
  const lowestPaise = Math.min(...amountsPaise);
  const highestPaise = Math.max(...amountsPaise);
  const sumPaise = amountsPaise.reduce((acc, p) => acc + p, 0);
  const avgPaise = Math.round(sumPaise / amountsPaise.length);

  const lowestBidInr = lowestPaise / 100;
  const highestBidInr = highestPaise / 100;
  const averageBidInr = avgPaise / 100;

  const validPreviewInr =
    userBidInr == null &&
    typeof previewBidInr === "number" &&
    Number.isFinite(previewBidInr) &&
    previewBidInr > 0
      ? Math.round(previewBidInr * 100) / 100
      : null;

  const isPreviewMode = userBidInr == null && validPreviewInr != null;
  const comparedUserBidInr = userBidInr ?? validPreviewInr;

  let isUserLowest = false;
  let userRank: number | null = null;
  let deltaVsLowestInr: number | null = null;
  let deltaVsLowestPct: number | null = null;
  let deltaVsAverageInr: number | null = null;
  let deltaVsAveragePct: number | null = null;

  if (comparedUserBidInr != null) {
    const comparedPaise = Math.round(comparedUserBidInr * 100);
    isUserLowest = comparedPaise <= lowestPaise;
    deltaVsLowestInr = (comparedPaise - lowestPaise) / 100;
    deltaVsLowestPct =
      lowestPaise > 0 ? ((comparedPaise - lowestPaise) / lowestPaise) * 100 : 0;
    deltaVsAverageInr = (comparedPaise - avgPaise) / 100;
    deltaVsAveragePct =
      avgPaise > 0 ? ((comparedPaise - avgPaise) / avgPaise) * 100 : 0;

    const strictlyLowerCount = amountsPaise.filter((p) => p < comparedPaise).length;
    userRank = strictlyLowerCount + 1;
  }

  const bars: BidComparisonBarPoint[] = [];

  if (comparedUserBidInr != null) {
    bars.push({
      key: "user",
      label: isPreviewMode ? "Your Preview Bid" : "Your Current Bid",
      shortLabel: isPreviewMode ? "Your Preview" : isUserLowest ? "Your Bid (L1)" : "Your Bid",
      amount: comparedUserBidInr,
      fill: isUserLowest ? "#059669" : "#2563eb",
      subtitle: isPreviewMode
        ? "Simulated quote against live bids"
        : isUserLowest
        ? "Current L1 lowest quote"
        : `Ranked #${userRank} of ${revealedBids.length}`,
    });
  }

  bars.push({
    key: "lowest",
    label: "Lowest Bid (L1)",
    shortLabel: "Lowest (L1)",
    amount: lowestBidInr,
    fill: "#10b981",
    subtitle: `Best price across ${revealedBids.length} ${revealedBids.length === 1 ? "bid" : "bids"}`,
  });

  bars.push({
    key: "average",
    label: "Average Bid",
    shortLabel: "Average Bid",
    amount: averageBidInr,
    fill: "#64748b",
    subtitle: `Mean across ${revealedBids.length} revealed ${revealedBids.length === 1 ? "quote" : "quotes"}`,
  });

  if (comparedUserBidInr == null && highestPaise > avgPaise) {
    bars.push({
      key: "highest",
      label: "Highest Bid",
      shortLabel: "Highest Bid",
      amount: highestBidInr,
      fill: "#94a3b8",
      subtitle: "Upper quote in current bidding pool",
    });
  }

  return {
    revealedCount: revealedBids.length,
    sealedCount,
    lowestBidInr,
    averageBidInr,
    highestBidInr,
    userBidInr,
    isPreviewMode,
    comparedUserBidInr,
    isUserLowest,
    userRank,
    deltaVsLowestInr,
    deltaVsLowestPct,
    deltaVsAverageInr,
    deltaVsAveragePct,
    bars,
  };
}
