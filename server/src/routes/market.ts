import { Router, type IRouter } from "express";
import { eq, count, avg, sum, and, sql, gte, desc } from "drizzle-orm";
import {
  db, usersTable, requirementsTable, bidsTable, categoriesTable,
  paymentsTable, reviewsTable, disputesTable, complianceVaultTable,
  vendorRankingsTable, sustainabilityRecordsTable,
} from "@omnibid/db";
import { requireAuth, optionalAuth } from "../middlewares/auth";
import { predictMarketPrice } from "../services/price-predictor.service.js";
import {
  governmentTendersService,
  type TenderRegionFocus,
  type TenderSortOption,
} from "../services/government-tenders.service.js";
import { socialInsightsService } from "../services/social-insights.service.js";
import { isAdminIdentity, SlidingWindowRateLimiter } from "../lib/security.js";
import { classifyGeminiError } from "../lib/gemini.js";
import { z } from "zod";

const router: IRouter = Router();

function clampScore(value: number, minVal = 0, maxVal = 100): number {
  if (!Number.isFinite(value)) return minVal;
  return Math.max(minVal, Math.min(maxVal, Math.round(value)));
}

export interface VendorScoreInputs {
  bidAmount: number;
  maxBudget: number;
  isVerified: boolean;
  aadhaarVerified: boolean;
  hasPan: boolean;
  hasGst: boolean;
  isEmpanelled: boolean;
  trustScore: number;
  omniScore: number;
  avgRating: number | null;
  reviewCount: number;
  completedJobs: number;
  disputesAgainst: number;
  rankingMode: string;
}

export function computeCalibratedVendorScore(inputs: VendorScoreInputs) {
  const {
    bidAmount,
    maxBudget,
    isVerified,
    aadhaarVerified,
    hasPan,
    hasGst,
    isEmpanelled,
    trustScore: rawTrust,
    omniScore: rawOmni,
    avgRating: rawAvgRating,
    reviewCount,
    completedJobs,
    disputesAgainst,
    rankingMode,
  } = inputs;

  const priceRatio = maxBudget > 0 ? bidAmount / maxBudget : 1;
  // Strictly bounded [0, 100] score components
  const priceScore = clampScore((1 - priceRatio) * 100 + 40);
  const complianceScore = clampScore(
    (isVerified ? 30 : 0) +
      (aadhaarVerified ? 20 : 0) +
      (hasPan ? 20 : 0) +
      (hasGst ? 20 : 0) +
      (isEmpanelled ? 10 : 0)
  );
  // Normalize trustScore (0-100) and omniScore (0-1000 -> 0-100) as a weighted blend strictly in [0, 100]
  const normalizedTrust = clampScore(rawTrust);
  const normalizedOmni = clampScore(rawOmni / 10);
  const trustScore = clampScore(normalizedTrust * 0.6 + normalizedOmni * 0.4);

  // Neutral prior (3.5/5) only when reviewCount === 0, flagged in confidence
  const effectiveRating = reviewCount > 0 && rawAvgRating !== null ? Math.max(0, Math.min(5, rawAvgRating)) : 3.5;
  const ratingScore = clampScore(effectiveRating * 20);
  const completionScore = clampScore(completedJobs * 10);

  // Dispute rate based on disputes raised AGAINST the provider (respondent), normalized over total jobs + disputes
  const disputeDenominator = Math.max(completedJobs + disputesAgainst, 1);
  const disputeRate = disputesAgainst > 0 ? Math.min(1, disputesAgainst / disputeDenominator) : 0;
  const disputeScore = clampScore((1 - disputeRate) * 100);

  const weights = {
    balanced: { price: 0.25, compliance: 0.2, trust: 0.15, rating: 0.2, completion: 0.15, dispute: 0.05 },
    lowest_cost: { price: 0.55, compliance: 0.15, trust: 0.1, rating: 0.1, completion: 0.05, dispute: 0.05 },
    best_compliance: { price: 0.1, compliance: 0.4, trust: 0.2, rating: 0.1, completion: 0.1, dispute: 0.1 },
    fastest_start: { price: 0.2, compliance: 0.15, trust: 0.15, rating: 0.15, completion: 0.25, dispute: 0.1 },
    best_price: { price: 0.5, compliance: 0.1, trust: 0.15, rating: 0.15, completion: 0.05, dispute: 0.05 },
  };

  const w = weights[rankingMode as keyof typeof weights] ?? weights.balanced;
  const totalScore = clampScore(
    priceScore * w.price +
      complianceScore * w.compliance +
      trustScore * w.trust +
      ratingScore * w.rating +
      completionScore * w.completion +
      disputeScore * w.dispute
  );

  // Evidence-backed confidence indicator so sparse vendor history is transparent to buyers
  let confidence: "high" | "medium" | "low" = "low";
  let confidenceNote = "Limited platform history — verify credentials and references before awarding.";
  if (completedJobs >= 5 && reviewCount >= 3) {
    confidence = "high";
    confidenceNote = `Based on ${completedJobs} completed jobs and ${reviewCount} verified reviews.`;
  } else if (completedJobs >= 2 || reviewCount >= 1) {
    confidence = "medium";
    confidenceNote = `Moderate history (${completedJobs} completed jobs, ${reviewCount} reviews).`;
  }

  return {
    totalScore,
    effectiveRating: Number(effectiveRating.toFixed(1)),
    disputeRate: Number((disputeRate * 100).toFixed(1)),
    scoreBreakdown: {
      priceScore,
      complianceScore,
      trustScore,
      ratingScore,
      completionScore,
      disputeScore,
    },
    confidence,
    confidenceNote,
    evidence: {
      completedJobs,
      reviewCount,
      disputesAgainst,
      isVerified,
      aadhaarVerified,
      hasPan,
      hasGst,
      isEmpanelled,
    },
  };
}

const govTenderRefreshLimiter = new SlidingWindowRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 8,
  keyPrefix: "gov-tenders-refresh",
});

const socialInsightsRefreshLimiter = new SlidingWindowRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 10,
  keyPrefix: "social-insights-refresh",
});

const GovernmentTendersQuery = z.object({
  search: z.string().max(120).optional(),
  portal: z.string().max(80).optional(),
  state: z.string().max(80).optional(),
  workCategory: z.string().max(80).optional(),
  minValueInr: z.coerce.number().min(0).optional(),
  maxValueInr: z.coerce.number().min(0).optional(),
  sortBy: z.enum(["newest", "value_desc", "closing_soon"]).optional(),
});

const GovernmentTendersRefreshBody = z.object({
  regionFocus: z.enum(["all", "telangana", "south_india", "national"]).optional(),
  focusKeywords: z.string().max(120).optional(),
});

const SocialInsightsQuery = z.object({
  search: z.string().max(120).optional(),
  channel: z.string().max(80).optional(),
  corridor: z.string().max(80).optional(),
  signalType: z.string().max(80).optional(),
});

const SocialInsightsRefreshBody = z.object({
  mode: z.enum(["feeds", "ai_grounded"]).optional().default("feeds"),
  focusCorridor: z.string().max(80).optional(),
});

const PROVIDER_ROLES = ["provider", "both", "solo_provider", "agency_provider"];
const BUYER_ROLES = ["buyer", "both", "retail_buyer", "enterprise_buyer"];

const PricePredictorQuery = z.object({
  categoryId: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  deadlineHours: z.coerce.number().min(1).max(168).optional(),
  currentBudget: z.coerce.number().min(0).optional(),
  isSyndicate: z.enum(["true", "false"]).optional(),
  isMegaProject: z.enum(["true", "false"]).optional(),
});

// GET /market/price-predictor — historical bid-based Target Price range predictor
router.get("/market/price-predictor", optionalAuth, async (req, res): Promise<void> => {
  const parsed = PricePredictorQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const q = parsed.data;
  const prediction = await predictMarketPrice({
    categoryId: q.categoryId || undefined,
    city: q.city || undefined,
    state: q.state || undefined,
    deadlineHours: q.deadlineHours,
    currentBudget: q.currentBudget,
    isSyndicate: q.isSyndicate === "true",
    isMegaProject: q.isMegaProject === "true",
  });

  res.json(prediction);
});

// GET /market/intelligence?categorySlug=&city= — competitor intelligence for providers
router.get("/market/intelligence", requireAuth, async (req, res): Promise<void> => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));
  if (!user) { res.status(404).json({ error: "Not found" }); return; }

  const isProvider = PROVIDER_ROLES.includes(user.role);
  const isBuyer = BUYER_ROLES.includes(user.role);

  const { categorySlug, city } = req.query as { categorySlug?: string; city?: string };
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  // Category market stats
  // Category market stats
  const marketStats = await db.select({
    categoryName: categoriesTable.name,
    categorySlug: categoriesTable.slug,
    totalRequirements: count(requirementsTable.id),
    avgBudget: avg(requirementsTable.maxBudget),
    avgBidCount: sql<number>`avg((select count(*) from bids where requirement_id = requirements.id))`,
    avgWinningBid: avg(bidsTable.bidAmount),
    minBidFloor: categoriesTable.minBidFloor,
  }).from(categoriesTable)
    .leftJoin(requirementsTable, and(
      eq(requirementsTable.categoryId, categoriesTable.id),
      gte(requirementsTable.createdAt, thirtyDaysAgo),
    ))
    .leftJoin(bidsTable, and(
      eq(bidsTable.requirementId, requirementsTable.id),
      eq(bidsTable.status, "accepted"),
    ))
    .where(categorySlug ? eq(categoriesTable.slug, categorySlug) : sql`true`)
    .groupBy(categoriesTable.id)
    .orderBy(desc(count(requirementsTable.id)))
    .limit(categorySlug ? 1 : 10);

  // City demand heat map
  const cityDemand = await db.select({
    city: requirementsTable.city,
    requirementCount: count(),
    avgBudget: avg(requirementsTable.maxBudget),
  }).from(requirementsTable)
    .where(and(
      gte(requirementsTable.createdAt, thirtyDaysAgo),
      city ? eq(requirementsTable.city, city) : sql`true`,
    ))
    .groupBy(requirementsTable.city)
    .orderBy(desc(count()))
    .limit(10);

  // Market saturation by category (how many providers vs requirements)
  const saturation = await db.select({
    categoryName: categoriesTable.name,
    categorySlug: categoriesTable.slug,
    reqCount: count(requirementsTable.id),
  }).from(categoriesTable)
    .leftJoin(requirementsTable, and(eq(requirementsTable.categoryId, categoriesTable.id), eq(requirementsTable.status, "open")))
    .groupBy(categoriesTable.id)
    .orderBy(desc(count(requirementsTable.id)));

  // Real historical bid window aggregation from persisted bids (no fabricated randomness)
  const recentBids = await db
    .select({ createdAt: bidsTable.createdAt, status: bidsTable.status })
    .from(bidsTable)
    .where(gte(bidsTable.createdAt, thirtyDaysAgo));

  const hourlyBuckets = new Map<number, { total: number; accepted: number }>();
  for (const b of recentBids) {
    const hr = new Date(b.createdAt).getHours();
    const cur = hourlyBuckets.get(hr) ?? { total: 0, accepted: 0 };
    cur.total += 1;
    if (b.status === "accepted") cur.accepted += 1;
    hourlyBuckets.set(hr, cur);
  }

  const bidWindowData = Array.from(hourlyBuckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([hour, stats]) => ({
      hour,
      label: `${hour.toString().padStart(2, "0")}:00`,
      successRate: stats.total > 0 ? Math.round((stats.accepted / stats.total) * 100) : 0,
      bidVolume: stats.total,
    }));

  const topWindow = [...bidWindowData].sort((a, b) => b.bidVolume - a.bidVolume)[0];

  const providerView = isProvider ? {
    recommendedBidWindow:
      recentBids.length >= 10 && topWindow
        ? `${topWindow.label} (${topWindow.bidVolume} bids observed)`
        : "Insufficient historical bid volume yet",
    avgWinningBidDiscount: "Calculated from awarded bids per category",
    marketSaturation: saturation.map(s => ({
      category: s.categoryName,
      slug: s.categorySlug,
      openRequirements: Number(s.reqCount),
      saturationLevel: Number(s.reqCount) > 20 ? "high" : Number(s.reqCount) > 8 ? "medium" : "low",
    })),
    bidWindowAnalysis: bidWindowData,
    competitivenessIndex: recentBids.length,
    tip:
      recentBids.length >= 10 && topWindow
        ? `Highest observed bidding activity occurred around ${topWindow.label} across ${recentBids.length} recent bids.`
        : "Not enough historical bids yet to compute hourly acceptance recommendations.",
  } : null;

  const buyerView = isBuyer ? {
    supplierDepth: marketStats.map(s => ({
      category: s.categoryName,
      slug: s.categorySlug,
      totalRequirements: Number(s.totalRequirements ?? 0),
      avgBidsPerRequirement: Number(s.avgBidCount ?? 0).toFixed(1),
      avgWinningBid: Number(s.avgWinningBid ?? 0),
      minBidFloor: Number(s.minBidFloor ?? 0),
      priceFloor: Number(s.minBidFloor ?? 0),
    })),
    regionalSupplyAvailability: cityDemand.map(c => ({
      city: c.city,
      requirementCount: Number(c.requirementCount),
      avgBudget: Number(c.avgBudget ?? 0),
      supplyStrength: Number(c.requirementCount) > 10 ? "strong" : Number(c.requirementCount) > 3 ? "moderate" : "limited",
    })),
  } : null;

  res.json({
    role: user.role,
    asOf: new Date().toISOString(),
    marketStats: marketStats.map(s => ({
      categoryName: s.categoryName,
      categorySlug: s.categorySlug,
      totalRequirements: Number(s.totalRequirements ?? 0),
      avgBudget: Number(s.avgBudget ?? 0),
      avgWinningBid: Number(s.avgWinningBid ?? 0),
      minBidFloor: Number(s.minBidFloor ?? 0),
      priceFloor: Number(s.minBidFloor ?? 0),
    })),
    cityDemand: cityDemand.map(c => ({
      city: c.city,
      requirementCount: Number(c.requirementCount),
      avgBudget: Number(c.avgBudget ?? 0),
    })),
    providerView,
    buyerView,
  });
});

// GET /market/vendor-ranking/:requirementId — AI vendor ranking strictly for requirement buyer or admin
router.get("/market/vendor-ranking/:requirementId", requireAuth, async (req, res): Promise<void> => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));
  if (!user) { res.status(404).json({ error: "Not found" }); return; }

  const reqId = String(req.params.requirementId);
  const [req_] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, reqId));
  if (!req_) { res.status(404).json({ error: "Requirement not found" }); return; }

  // Sealed-bid protection: only the owning buyer or a platform admin may inspect vendor bid rankings & prices
  if (req_.buyerId !== req.user!.userId && !isAdminIdentity(req.user)) {
    res.status(403).json({
      error: "Forbidden: Only the requirement buyer or platform admin can view vendor bid rankings.",
    });
    return;
  }

  const requestedMode = typeof req.query.mode === "string" && req.query.mode.trim() ? req.query.mode.trim() : undefined;
  const rankingMode = requestedMode ?? (user.role === "enterprise_buyer" ? "balanced" : "best_price");

  // Get bids for this requirement
  const bids = await db.select({
    bidId: bidsTable.id,
    providerId: bidsTable.providerId,
    bidAmount: bidsTable.bidAmount,
    estimatedCompletion: bidsTable.estimatedCompletion,
    crewSizeOffered: bidsTable.crewSizeOffered,
    bidStatus: bidsTable.status,
  }).from(bidsTable)
    .where(and(eq(bidsTable.requirementId, reqId), sql`status not in ('withdrawn','rejected')`));

  if (bids.length === 0) { res.json({ rankingMode, vendors: [], message: "No bids yet" }); return; }

  // Fetch provider details
  const providerIds: string[] = Array.from(new Set<string>(bids.map(b => String(b.providerId))));

  const rankings = await Promise.all(providerIds.map(async (providerId: string) => {
    const [provider] = await db.select().from(usersTable).where(eq(usersTable.id, providerId));
    if (!provider) return null;

    const providerBid = bids.find(b => b.providerId === providerId);
    if (!providerBid) return null;

    const [revStats] = await db.select({ avg: avg(reviewsTable.rating), count: count() }).from(reviewsTable).where(eq(reviewsTable.revieweeId, providerId));
    const [payStats] = await db.select({ completed: count() }).from(paymentsTable).where(and(eq(paymentsTable.providerId, providerId), eq(paymentsTable.escrowStatus, "released")));
    // Count disputes raised AGAINST this provider (respondent), not disputes they raised
    const [dispStats] = await db.select({ count: count() }).from(disputesTable).where(eq(disputesTable.respondentId, providerId));
    const [complianceRec] = await db.select().from(complianceVaultTable).where(eq(complianceVaultTable.userId, providerId));

    const completedJobs = Number(payStats?.completed ?? 0);
    const reviewCount = Number(revStats?.count ?? 0);
    const rawAvgRating = revStats?.avg !== null && revStats?.avg !== undefined ? Number(revStats.avg) : null;
    const disputesAgainst = Number(dispStats?.count ?? 0);
    const bidAmount = Number(providerBid.bidAmount);
    const maxBudget = Number(req_.maxBudget);

    const calibrated = computeCalibratedVendorScore({
      bidAmount,
      maxBudget,
      isVerified: Boolean(provider.isVerified),
      aadhaarVerified: Boolean(provider.aadhaarVerified),
      hasPan: Boolean(complianceRec?.panNumber),
      hasGst: Boolean(complianceRec?.gstNumber),
      isEmpanelled: Boolean(complianceRec?.isEmpanelled),
      trustScore: Number(provider.trustScore ?? 50),
      omniScore: Number(provider.omniScore ?? 500),
      avgRating: rawAvgRating,
      reviewCount,
      completedJobs,
      disputesAgainst,
      rankingMode,
    });

    const { totalScore, scoreBreakdown } = calibrated;

    // Buyer-facing label (simplified for retail_buyer)
    const retailLabels = totalScore >= 75 ? "Trusted Choice"
      : scoreBreakdown.priceScore >= 70 ? "Best Price"
        : scoreBreakdown.completionScore >= 80 ? "Fastest Available"
          : "Nearby Best Match";

    const enterpriseLabel = rankingMode === "lowest_cost" ? "Lowest Cost"
      : rankingMode === "best_compliance" ? "Compliance Champion"
        : rankingMode === "fastest_start" ? "Fastest Mobilization"
          : "Balanced Recommendation";

    return {
      providerId,
      name: provider.name,
      city: provider.city,
      bidAmount,
      estimatedCompletion: providerBid.estimatedCompletion,
      rankingScore: totalScore,
      label: user.role === "retail_buyer" ? retailLabels : enterpriseLabel,
      scoreBreakdown,
      confidence: calibrated.confidence,
      confidenceNote: calibrated.confidenceNote,
      evidence: calibrated.evidence,
      disputeRatePct: calibrated.disputeRate,
      omniScore: provider.omniScore,
      isVerified: provider.isVerified,
      avgRating: calibrated.effectiveRating,
      completedJobs,
      fraudScore: provider.fraudScore,
    };
  }));

  const validRankings = rankings.filter(Boolean).sort((a, b) => b!.rankingScore - a!.rankingScore);

  // Persist rankings
  for (let i = 0; i < validRankings.length; i++) {
    const r = validRankings[i]!;
    await db.insert(vendorRankingsTable).values({
      requirementId: reqId,
      vendorId: r.providerId,
      rankingScore: String(r.rankingScore),
      rankPosition: i + 1,
      rankLabel: r.label,
      rankingMode,
      scoreBreakdown: r.scoreBreakdown as Record<string, number>,
    }).onConflictDoNothing();
  }

  res.json({ rankingMode, vendors: validRankings.map((r, i) => ({ ...r, rank: i + 1 })) });
});

// GET /market/post-auction/:requirementId — post-auction analysis (scoped to buyer, admin, or participating bidder)
router.get("/market/post-auction/:requirementId", requireAuth, async (req, res): Promise<void> => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));
  if (!user) { res.status(404).json({ error: "Not found" }); return; }

  const reqId = String(req.params.requirementId);
  const [req_] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, reqId));
  if (!req_) { res.status(404).json({ error: "Requirement not found" }); return; }

  const allBids = await db.select({
    id: bidsTable.id,
    providerId: bidsTable.providerId,
    bidAmount: bidsTable.bidAmount,
    status: bidsTable.status,
    createdAt: bidsTable.createdAt,
    estimatedCompletion: bidsTable.estimatedCompletion,
    rankingScore: bidsTable.rankingScore,
  }).from(bidsTable).where(eq(bidsTable.requirementId, reqId)).orderBy(sql`bid_amount asc`);

  const isAdmin = isAdminIdentity(req.user);
  const isOwnerBuyer = req_.buyerId === user.id;
  const isBuyer = (BUYER_ROLES.includes(user.role) && isOwnerBuyer) || isOwnerBuyer;
  const isProvider = PROVIDER_ROLES.includes(user.role);
  const myBid = isProvider ? allBids.find(b => b.providerId === user.id) : null;

  // Enforce participant access control so unrelated users cannot inspect private auction pricing
  if (!isBuyer && !isAdmin && !myBid) {
    res.status(403).json({
      error: "Forbidden: Post-auction analysis is restricted to the requirement buyer, participating bidders, or platform admins.",
    });
    return;
  }

  // Sealed-bid privacy: while the auction is still 'open', never expose competitor aggregate prices to bidders
  const canViewCompetitorPrices = isBuyer || isAdmin || req_.status !== "open";

  const maxBudget = Number(req_.maxBudget);
  const bidAmounts = allBids.map(b => Number(b.bidAmount));
  const winningBid = allBids.find(b => b.status === "accepted");
  const winningAmount = canViewCompetitorPrices && winningBid ? Number(winningBid.bidAmount) : null;
  const lowestBid = canViewCompetitorPrices ? Math.min(...(bidAmounts.length > 0 ? bidAmounts : [0])) : null;
  const avgBid = canViewCompetitorPrices
    ? (bidAmounts.length > 0 ? bidAmounts.reduce((a, b) => a + b, 0) / bidAmounts.length : 0)
    : null;
  const timeToFirstBid = allBids.length > 0
    ? Math.round((allBids[0].createdAt.getTime() - req_.createdAt.getTime()) / (1000 * 60))
    : null;

  const buyerAnalysis = isBuyer || isAdmin ? {
    savingsAmount: winningAmount ? maxBudget - winningAmount : null,
    savingsPercent: winningAmount ? Math.round(((maxBudget - winningAmount) / maxBudget) * 100) : null,
    timeToFirstBidMinutes: timeToFirstBid,
    totalBidsReceived: allBids.length,
    lowestBid: lowestBid ?? 0,
    avgBid: Math.round(avgBid ?? 0),
    budgetUtilizationPercent: winningAmount ? Math.round((winningAmount / maxBudget) * 100) : null,
    completionConfidence: winningAmount && winningAmount < maxBudget * 0.9 ? "high" : "moderate",
    competitionLevel: allBids.length >= 5 ? "high" : allBids.length >= 3 ? "medium" : "low",
    recommendations: [
      allBids.length < 3 ? "Consider increasing budget or extending deadline to attract more bids" : null,
      winningAmount && winningAmount > maxBudget * 0.9 ? "Winning bid was close to max budget — consider posting earlier for more competition" : null,
      timeToFirstBid && timeToFirstBid > 120 ? "Responses took over 2 hours — try posting during peak hours (10am–1pm)" : null,
    ].filter(Boolean),
  } : null;

  const providerAnalysis = myBid ? {
    myBidAmount: Number(myBid.bidAmount),
    myBidStatus: myBid.status,
    myRank: canViewCompetitorPrices ? allBids.findIndex(b => b.id === myBid.id) + 1 : null,
    totalBidders: allBids.length,
    lowestBid: canViewCompetitorPrices ? lowestBid : null,
    avgBid: canViewCompetitorPrices && avgBid !== null ? Math.round(avgBid) : null,
    pricingGap: canViewCompetitorPrices && lowestBid !== null ? Number(myBid.bidAmount) - lowestBid : null,
    pricingGapPercent: canViewCompetitorPrices && lowestBid && lowestBid > 0
      ? Math.round(((Number(myBid.bidAmount) - lowestBid) / lowestBid) * 100)
      : null,
    winLoss: myBid.status === "accepted" ? "won" : allBids.length > 0 && winningBid ? "lost" : "pending",
    winReason: myBid.status === "accepted"
      ? "Best combination of price, compliance, and trust score"
      : null,
    lossReason: canViewCompetitorPrices && myBid.status !== "accepted" && winningBid && lowestBid !== null
      ? Number(myBid.bidAmount) > lowestBid * 1.15
        ? "Bid was above market rate by >15%"
        : "Competitor had stronger compliance/trust profile"
      : null,
    recommendations: canViewCompetitorPrices && avgBid !== null
      ? [
          Number(myBid.bidAmount) > avgBid ? "Your bid was above average — consider competitive pricing next time" : null,
          myBid.status === "active" ? "Bid still active — follow up or send a revised proposal" : null,
        ].filter(Boolean)
      : ["Auction is still open — competitor prices remain sealed until award."],
  } : null;

  const enterpriseAnalysis = user.role === "enterprise_buyer" && req_.buyerId === user.id ? {
    vendorCompetitiveness: {
      highCompetition: allBids.length >= 5,
      uniqueVendors: new Set(allBids.map(b => b.providerId)).size,
      priceSpread: lowestBid && avgBid ? "Rs." + lowestBid.toLocaleString("en-IN") + " to Rs." + Math.max(...bidAmounts).toLocaleString("en-IN") : null,
      awardEfficiency: winningAmount && maxBudget ? `${Math.round((winningAmount / maxBudget) * 100)}% of ceiling` : null,
    },
    rateByCategory: [{ category: "This Requirement", avgRate: Math.round(avgBid ?? 0), floorRate: lowestBid ?? 0 }],
    sourcingHealth: allBids.length >= 3 ? "healthy" : "needs_attention",
  } : null;

  res.json({
    requirementId: reqId,
    title: req_.title,
    status: req_.status,
    maxBudget,
    auctionEndedAt: req_.auctionEndsAt.toISOString(),
    totalBids: allBids.length,
    sealedUntilAward: !canViewCompetitorPrices,
    lowestBid,
    avgBid: avgBid !== null ? Math.round(avgBid) : null,
    winningBid: winningAmount,
    buyerAnalysis,
    providerAnalysis,
    enterpriseAnalysis,
  });
});

// GET /market/sustainability/:requirementId
router.get("/market/sustainability/:requirementId", requireAuth, async (req, res): Promise<void> => {
  const reqId = String(req.params.requirementId);
  const [req_] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, reqId));
  if (!req_) { res.status(404).json({ error: "Not found" }); return; }

  const records = await db.select().from(sustainabilityRecordsTable)
    .where(eq(sustainabilityRecordsTable.requirementId, reqId))
    .orderBy(desc(sustainabilityRecordsTable.createdAt))
    .limit(10);

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));

  const simplified = !user || !["enterprise_buyer", "agency_provider"].includes(user.role);

  res.json({
    records: records.map(r => ({
      bidId: r.bidId,
      distanceKm: Number(r.distanceKm ?? 0),
      estimatedCarbonKg: Number(r.estimatedCarbonKg ?? 0),
      routeEfficiencyScore: Number(r.routeEfficiencyScore ?? 0),
      sustainabilityLabel: r.sustainabilityLabel,
      fuelSavedLitres: Number(r.fuelSavedLitres ?? 0),
      createdAt: r.createdAt.toISOString(),
    })),
    summary: simplified
      ? { message: "Local provider chosen — shorter travel saves time and fuel ✅" }
      : {
          totalCarbonSavedKg: records.reduce((s, r) => s + Number(r.estimatedCarbonKg ?? 0), 0),
          avgEfficiencyScore: records.length > 0 ? records.reduce((s, r) => s + Number(r.routeEfficiencyScore ?? 0), 0) / records.length : 0,
          totalFuelSavedLitres: records.reduce((s, r) => s + Number(r.fuelSavedLitres ?? 0), 0),
          localMatchRate: `${Math.round((records.filter(r => r.sustainabilityLabel === "local_match").length / Math.max(records.length, 1)) * 100)}%`,
        },
  });
});

// GET /market/government-tenders — filterable active civil work tender notifications from official govt portals
router.get("/market/government-tenders", requireAuth, async (req, res): Promise<void> => {
  const parsed = GovernmentTendersQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid filter parameters" });
    return;
  }

  // Ensure background search grounding kicks off automatically when configured and still idle
  if (governmentTendersService.getSyncState() === "idle" && process.env.GEMINI_API_KEY?.trim()) {
    governmentTendersService.triggerBackgroundSync();
  }

  const q = parsed.data;
  const snapshot = governmentTendersService.getSnapshot({
    search: q.search,
    portal: q.portal,
    state: q.state,
    workCategory: q.workCategory,
    minValueInr: q.minValueInr,
    maxValueInr: q.maxValueInr,
    sortBy: q.sortBy as TenderSortOption | undefined,
  });

  res.json(snapshot);
});

// POST /market/government-tenders/refresh — trigger an on-demand search-grounded sync
router.post(
  "/market/government-tenders/refresh",
  requireAuth,
  govTenderRefreshLimiter.middleware(),
  async (req, res): Promise<void> => {
    const parsed = GovernmentTendersRefreshBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid refresh parameters" });
      return;
    }

    try {
      const snapshot = await governmentTendersService.refreshNow({
        regionFocus: parsed.data.regionFocus as TenderRegionFocus | undefined,
        focusKeywords: parsed.data.focusKeywords,
      });
      res.json(snapshot);
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.statusCode).json({
        error: classified.message,
        code: classified.code,
      });
    }
  }
);

// GET /market/social-insights — live Hyderabad infrastructure discussion trends from LinkedIn & civil engineering communities
router.get("/market/social-insights", requireAuth, async (req, res): Promise<void> => {
  const parsed = SocialInsightsQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid filter parameters" });
    return;
  }

  const snapshot = await socialInsightsService.getInsights({
    search: parsed.data.search,
    channel: parsed.data.channel,
    corridor: parsed.data.corridor,
    signalType: parsed.data.signalType,
  });

  res.json(snapshot);
});

// POST /market/social-insights/refresh — refresh live community feeds or run AI Search Grounding LinkedIn/group scan
router.post(
  "/market/social-insights/refresh",
  requireAuth,
  socialInsightsRefreshLimiter.middleware(),
  async (req, res): Promise<void> => {
    const parsed = SocialInsightsRefreshBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid refresh parameters" });
      return;
    }

    if (parsed.data.mode === "feeds") {
      const snapshot = await socialInsightsService.refreshLiveFeeds();
      res.json(snapshot);
      return;
    }

    try {
      const snapshot = await socialInsightsService.runAiGroundedScan(parsed.data.focusCorridor);
      res.json(snapshot);
    } catch (err) {
      const classified = classifyGeminiError(err);
      res.status(classified.statusCode).json({
        error: classified.message,
        code: classified.code,
      });
    }
  }
);

export default router;
