import { Router, type IRouter } from "express";
import { eq, and, desc, asc, avg, count, min, inArray } from "drizzle-orm";
import { db, bidsTable, requirementsTable, usersTable, categoriesTable, reviewsTable, providerSubscriptionsTable, referralsTable, auctionConfigsTable, empanelmentTable } from "@omnibid/db";
import { CreateBidBody, ListBidsQueryParams } from "@omnibid/api-zod";
import { requireAuth, optionalAuth, requireCompliance } from "../middlewares/auth";
import { isAdminIdentity, SlidingWindowRateLimiter } from "../lib/security.js";
import {
  analyzeRequirementAndHyderabadMarket,
  generateAiBidRangeSuggestion,
} from "../lib/bid-range-analyzer.js";
import { classifyGeminiError, GEMINI_BID_SUGGESTION_MODEL } from "../lib/gemini.js";
import { notifyUser } from "../lib/notifications";
import { broadcastAuctionEvent, extendedAuctions } from "./auction.js";
import { notifyOutbid } from "../services/push-notification.service.js";
import {
  dispatchLowerBidAlertsForRequirement,
  isUserSubscribedToRequirement,
} from "../services/requirement-alerts.service.js";
import { recordRequirementActivity } from "../services/activity-log.service.js";
import { broadcastDeal } from "../services/auto-broadcaster.js";
import { SEEDED_AFFILIATE_OFFERS } from "./affiliate.js";
import {
  computeBoqTotals,
  evaluateAutoExtension,
  evaluateBidPrivacyForViewer,
  extractAuctionRules,
  extractBoqItems,
  extractBoqQuotesMap,
  formatSealedBidderAlias,
  shouldHideAggregateLowestBid,
  validateMinDecrementRule,
} from "../lib/auction-integrity.js";

const router: IRouter = Router();

const aiBidSuggestionLimiter = new SlidingWindowRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 20,
  keyPrefix: "ai-bid-suggestion",
});

async function formatBid(b: typeof bidsTable.$inferSelect) {
  const [provider] = await db.select().from(usersTable).where(eq(usersTable.id, b.providerId));
  const [reviewStats] = await db.select({ avg: avg(reviewsTable.rating), count: count() }).from(reviewsTable).where(eq(reviewsTable.revieweeId, b.providerId));
  const [sub] = await db.select().from(providerSubscriptionsTable).where(eq(providerSubscriptionsTable.providerId, b.providerId));
  return {
    id: b.id,
    requirementId: b.requirementId,
    providerId: b.providerId,
    bidAmount: Number(b.bidAmount),
    message: b.message,
    proofOfWork: b.proofOfWork,
    portfolioUrl: b.portfolioUrl,
    estimatedCompletion: b.estimatedCompletion,
    executorType: b.executorType,
    subcontractorName: b.subcontractorName,
    envelopeAUrl: b.envelopeAUrl,
    crewSizeOffered: b.crewSizeOffered,
    isBackhaul: b.isBackhaul,
    bidSource: b.bidSource,
    status: b.status,
    isHighlighted: b.isHighlighted,
    providerName: provider?.name ?? "Unknown",
    providerCity: provider?.city ?? null,
    providerTrustScore: provider?.trustScore ?? 0,
    providerIsVerified: provider?.isVerified ?? false,
    providerAvgRating: reviewStats?.avg ? Number(reviewStats.avg) : null,
    providerReviewCount: Number(reviewStats?.count ?? 0),
    providerSubscriptionPlan: sub?.plan ?? null,
    createdAt: b.createdAt.toISOString(),
  };
}

router.get("/requirements/:requirementId/bids", optionalAuth, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId) ? req.params.requirementId[0] : req.params.requirementId;
  const params = ListBidsQueryParams.safeParse(req.query);
  const sortBy = params.success ? params.data.sortBy : undefined;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, requirementId));
  const bids = await db.select().from(bidsTable).where(eq(bidsTable.requirementId, requirementId)).orderBy(desc(bidsTable.isHighlighted));

  const boqQuotesMap = extractBoqQuotesMap(requirement?.customData);
  const isAdminUser = isAdminIdentity(req.user);
  const isSealedRequirementUnrevealed =
    Boolean(requirement && requirement.auctionType === "sealed" && !requirement.sealedRevealed);

  const aliasByProviderId = new Map<string, string>();
  [...bids]
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
    .forEach((b) => {
      if (!aliasByProviderId.has(b.providerId)) {
        aliasByProviderId.set(b.providerId, formatSealedBidderAlias(aliasByProviderId.size));
      }
    });

  const formatted = (await Promise.all(bids.map(formatBid))).map((item) => {
    const privacy = requirement
      ? evaluateBidPrivacyForViewer({
          requirement,
          bid: { providerId: item.providerId, status: item.status },
          viewerUserId: req.user?.userId,
          isAdminViewer: isAdminUser,
        })
      : {
          isTwoEnvelope: false,
          isSealedAuction: false,
          isSealedUnrevealed: false,
          hideFinancial: false,
          maskIdentity: false,
        };

    const isMyBid = req.user?.userId === item.providerId;
    const canViewEnvelopeA =
      isMyBid || requirement?.buyerId === req.user?.userId || isAdminUser;
    const hideFinancial = privacy.hideFinancial;
    const shouldMaskIdentity = privacy.maskIdentity;

    return {
      ...item,
      providerId: shouldMaskIdentity ? "" : item.providerId,
      providerName: shouldMaskIdentity
        ? (aliasByProviderId.get(item.providerId) ?? "Sealed Bidder")
        : item.providerName,
      providerCity: shouldMaskIdentity ? null : item.providerCity,
      proofOfWork: shouldMaskIdentity ? null : item.proofOfWork,
      portfolioUrl: shouldMaskIdentity ? null : item.portfolioUrl,
      envelopeAUrl: canViewEnvelopeA ? item.envelopeAUrl : null,
      subcontractorName: shouldMaskIdentity ? null : item.subcontractorName,
      bidAmount: hideFinancial ? 0 : item.bidAmount,
      bidAmountSealed: hideFinancial,
      message: hideFinancial
        ? privacy.isSealedUnrevealed
          ? "Financial bid sealed until reveal"
          : "Financial bid hidden until Envelope A approval"
        : item.message,
      isIdentityMasked: shouldMaskIdentity,
      boqQuotes: hideFinancial ? [] : (boqQuotesMap[item.id] ?? []),
    };
  });

  if (sortBy === "lowest_price" && !(isSealedRequirementUnrevealed && !isAdminUser)) {
    formatted.sort((a, b) => a.bidAmount - b.bidAmount);
  } else if (sortBy === "highest_rating") {
    formatted.sort((a, b) => (b.providerAvgRating ?? 0) - (a.providerAvgRating ?? 0));
  } else if (sortBy === "fastest_start") {
    formatted.sort(() => 0);
  }

  formatted.sort((a, b) => (b.isHighlighted ? 1 : 0) - (a.isHighlighted ? 1 : 0));
  res.json(formatted);
});

router.post("/requirements/:requirementId/bids", requireAuth, requireCompliance, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId) ? req.params.requirementId[0] : req.params.requirementId;
  const parsed = CreateBidBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [bidder] = await db
    .select({ role: usersTable.role })
    .from(usersTable)
    .where(eq(usersTable.id, req.user!.userId));
  if (!bidder || !["provider", "both", "solo_provider", "agency_provider"].includes(bidder.role)) {
    res.status(403).json({ error: "Only provider accounts can submit bids." });
    return;
  }

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, requirementId));
  if (!requirement || requirement.status !== "open") { res.status(400).json({ error: "Requirement not open" }); return; }
  if (requirement.buyerId === req.user!.userId) {
    res.status(403).json({ error: "You cannot bid on your own requirement." });
    return;
  }
  if (new Date(requirement.auctionEndsAt).getTime() <= Date.now()) {
    res.status(400).json({ error: "Bidding has ended for this requirement." });
    return;
  }

  // Enforce pre-qualification / invited-vendor whitelist when configured on the auction
  const [auctionConfig] = await db
    .select()
    .from(auctionConfigsTable)
    .where(eq(auctionConfigsTable.requirementId, requirementId));

  if (auctionConfig?.vendorQualificationRequired) {
    let qualifiedIds: string[] = [];
    if (Array.isArray(auctionConfig.qualifiedVendorIds)) {
      qualifiedIds = auctionConfig.qualifiedVendorIds.map(String);
    } else if (typeof auctionConfig.qualifiedVendorIds === "string" && auctionConfig.qualifiedVendorIds.trim()) {
      try {
        const parsedIds = JSON.parse(auctionConfig.qualifiedVendorIds);
        if (Array.isArray(parsedIds)) qualifiedIds = parsedIds.map(String);
      } catch {
        qualifiedIds = [];
      }
    }
    if (qualifiedIds.length > 0) {
      if (!qualifiedIds.includes(req.user!.userId)) {
        res.status(403).json({
          error: "This restricted RFQ is limited to buyer-approved vendors only.",
        });
        return;
      }
    } else {
      const [empanelment] = await db
        .select()
        .from(empanelmentTable)
        .where(
          and(
            eq(empanelmentTable.enterpriseId, requirement.buyerId),
            eq(empanelmentTable.providerId, req.user!.userId),
            eq(empanelmentTable.status, "active")
          )
        );
      if (!empanelment) {
        res.status(403).json({
          error: "Participation requires active empanelment on the buyer's Approved Vendor List.",
        });
        return;
      }
    }
  }

  // A provider may only have one live bid per requirement, including sealed bids under review.
  const [existingBid] = await db
    .select()
    .from(bidsTable)
    .where(
      and(
        eq(bidsTable.requirementId, requirementId),
        eq(bidsTable.providerId, req.user!.userId),
        inArray(bidsTable.status, ["active", "envelope_a_pending", "envelope_a_approved"])
      )
    );
  if (existingBid) {
    res.status(400).json({ error: "You already have a live bid on this requirement." });
    return;
  }

  // Extract buyer-configured auction integrity rules & BOQ line items
  const auctionRules = extractAuctionRules(requirement.customData);
  const boqItems = extractBoqItems(requirement.customData);

  // Server-authoritative integer-paise BOQ total derivation when BOQ unit rates are provided
  let effectiveBidAmount = parsed.data.bidAmount;
  let validatedBoqQuotes: ReturnType<typeof computeBoqTotals>["quotes"] | null = null;
  const rawBoqQuotes = (req.body as { boqQuotes?: Array<{ itemId?: string; unitRateInr?: number }> })?.boqQuotes;

  if (boqItems.length > 0 && Array.isArray(rawBoqQuotes) && rawBoqQuotes.length > 0) {
    const unitRateMap: Record<string, number> = {};
    for (const q of rawBoqQuotes) {
      if (q && typeof q.itemId === "string") {
        unitRateMap[q.itemId] = Math.max(0, Number(q.unitRateInr) || 0);
      }
    }
    const missingLine = boqItems.find((item) => !(unitRateMap[item.id] > 0));
    if (missingLine) {
      res.status(400).json({ error: `Enter a positive unit rate for BOQ item "${missingLine.description}".` });
      return;
    }
    const computedBoq = computeBoqTotals(boqItems, unitRateMap);
    if (computedBoq.grandTotalPaise <= 0) {
      res.status(400).json({ error: "Calculated BOQ total must be greater than ₹0." });
      return;
    }
    effectiveBidAmount = computedBoq.grandTotalInr;
    validatedBoqQuotes = computedBoq.quotes;
  }

  if (effectiveBidAmount > Number(requirement.maxBudget)) {
    res.status(400).json({ error: "Bid amount cannot exceed the buyer's maximum budget." });
    return;
  }

  // Price floor check
  const [category] = await db.select().from(categoriesTable).where(eq(categoriesTable.id, requirement.categoryId));
  if (category?.minBidFloor && effectiveBidAmount < Number(category.minBidFloor)) {
    res.status(400).json({ error: `Bid amount is below the minimum floor of ₹${category.minBidFloor} for ${category.name}` });
    return;
  }

  const [sub] = await db.select().from(providerSubscriptionsTable).where(eq(providerSubscriptionsTable.providerId, req.user!.userId));
  if (sub && sub.bidsRemaining <= 0 && sub.plan === "free") {
    res.status(403).json({ error: "No bids remaining on free plan. Please upgrade." });
    return;
  }

  // New Provider Boost: auto-highlight first 10 bids
  const [allBidsByProvider] = await db.select({ count: count() }).from(bidsTable).where(eq(bidsTable.providerId, req.user!.userId));
  const isNewProvider = Number(allBidsByProvider?.count ?? 0) < 10;
  const shouldHighlight = parsed.data.isHighlighted || isNewProvider;

  // For two_envelope requirements, initial status is envelope_a_pending if envelopeAUrl provided
  const isTwoEnvelope = requirement.bidType === "two_envelope";
  const hasEnvA = !!(parsed.data as { envelopeAUrl?: string }).envelopeAUrl;
  if (isTwoEnvelope && !hasEnvA) {
    res.status(400).json({ error: "Envelope A is required for a two-envelope bid." });
    return;
  }
  const bidStatus = isTwoEnvelope ? (hasEnvA ? "envelope_a_pending" : "active") : "active";

  // Snapshot existing bids for L1 comparison, decrement rule check, and subscriber alerts
  const existingBidsSnapshot = await db
    .select({
      id: bidsTable.id,
      providerId: bidsTable.providerId,
      bidAmount: bidsTable.bidAmount,
      status: bidsTable.status,
    })
    .from(bidsTable)
    .where(eq(bidsTable.requirementId, requirementId))
    .orderBy(asc(bidsTable.bidAmount));

  const previousL1 = existingBidsSnapshot.find((b) => b.status === "active");

  // Enforce buyer's Minimum Bid Decrement rule against current L1 (blocks ₹1 sniping spam)
  if (bidStatus === "active" && previousL1) {
    const decrementCheck = validateMinDecrementRule(
      effectiveBidAmount,
      Number(previousL1.bidAmount),
      auctionRules
    );
    if (!decrementCheck.valid) {
      res.status(400).json({ error: decrementCheck.error });
      return;
    }
  }

  const [bid] = await db.insert(bidsTable).values({
    requirementId,
    providerId: req.user!.userId,
    bidAmount: String(effectiveBidAmount),
    message: parsed.data.message,
    proofOfWork: parsed.data.proofOfWork ?? null,
    portfolioUrl: parsed.data.portfolioUrl ?? null,
    estimatedCompletion: parsed.data.estimatedCompletion,
    executorType: (parsed.data.executorType as "self" | "partial") ?? "self",
    subcontractorName: parsed.data.subcontractorName ?? null,
    envelopeAUrl: (parsed.data as { envelopeAUrl?: string }).envelopeAUrl ?? null,
    crewSizeOffered: (parsed.data as { crewSizeOffered?: number }).crewSizeOffered ?? null,
    isBackhaul: (parsed.data as { isBackhaul?: boolean }).isBackhaul ?? false,
    bidSource: (parsed.data as { bidSource?: string }).bidSource ?? "web",
    isHighlighted: shouldHighlight,
    status: bidStatus as "active" | "envelope_a_pending",
  }).returning();

  // Promote any referred contractor's referral status to converted upon initiating a bid
  try {
    const userReferrals = await db
      .select()
      .from(referralsTable)
      .where(eq(referralsTable.refereeId, req.user!.userId));
    for (const refRow of userReferrals) {
      if (refRow.status === "signed_up" || refRow.status === "clicked" || refRow.status === "pending") {
        await db
          .update(referralsTable)
          .set({ status: "converted", convertedAt: refRow.convertedAt ?? new Date() })
          .where(eq(referralsTable.id, refRow.id));
      }
    }
  } catch {
    // Non-blocking attribution promotion
  }

  // Persist server-computed BOQ line-item quotes on the requirement's customData
  let nextCustomData =
    requirement.customData && typeof requirement.customData === "object"
      ? { ...(requirement.customData as Record<string, unknown>) }
      : {};
  let customDataMutated = false;

  if (validatedBoqQuotes) {
    const existingQuotesMap = extractBoqQuotesMap(nextCustomData);
    existingQuotesMap[bid.id] = validatedBoqQuotes;
    nextCustomData.__boqQuotes = existingQuotesMap;
    customDataMutated = true;
  }

  if (sub && sub.plan === "free") {
    await db.update(providerSubscriptionsTable).set({ bidsRemaining: sub.bidsRemaining - 1 }).where(eq(providerSubscriptionsTable.id, sub.id));
  }

  // Check if this new bid captures L1 position
  const newBidAmount = effectiveBidAmount;
  const isSealedUnrevealed = requirement.auctionType === "sealed" && !requirement.sealedRevealed;
  const shouldExposeBidSignals = bidStatus === "active" && !isSealedUnrevealed;
  const isNewL1 = !previousL1 || newBidAmount < Number(previousL1.bidAmount);

  if (isNewL1) {
    // 1. Configurable Anti-Sniping Timer Extension (with durable max extension cap):
    const extEval = evaluateAutoExtension({
      nowMs: Date.now(),
      auctionEndsAtMs: new Date(requirement.auctionEndsAt).getTime(),
      rules: auctionRules,
    });

    if (extEval.shouldExtend && extEval.newEndsAt) {
      nextCustomData.__auctionRules = {
        ...auctionRules,
        autoExtensionsUsed: extEval.nextExtensionsUsed,
      };
      customDataMutated = true;

      await db
        .update(requirementsTable)
        .set({
          auctionEndsAt: extEval.newEndsAt,
          customData: nextCustomData,
        })
        .where(eq(requirementsTable.id, requirementId));

      extendedAuctions.add(requirementId);

      broadcastAuctionEvent(requirementId, "AUCTION_EXTENDED", {
        requirementId,
        newAuctionEndsAt: extEval.newEndsAt.toISOString(),
        remainingSeconds: extEval.extendedBySeconds,
        extendedBySeconds: extEval.extendedBySeconds,
        autoExtensionsUsed: extEval.nextExtensionsUsed,
        maxAutoExtensions: auctionRules.maxAutoExtensions,
        ...(shouldExposeBidSignals
          ? { triggeredByBidId: bid.id, newL1Amount: newBidAmount }
          : { sealed: true }),
        __isSealedUnrevealed: isSealedUnrevealed,
        __maskIdentity: auctionRules.sealedLiveIdentities,
        reason: `Anti-sniping auto extension (+${extEval.extendedBySeconds}s) triggered within final ${auctionRules.autoExtendWindowSeconds}s`,
        timestamp: new Date().toISOString(),
      });

      recordRequirementActivity({
        id: `auction-extended-${bid.id}`,
        requirementId,
        category: "status",
        type: "auction_extended",
        title: `Auction Deadline Extended (+${Math.round(extEval.extendedBySeconds / 60)}m)`,
        description: shouldExposeBidSignals
          ? `Anti-sniping protection extended closing time (extension #${extEval.nextExtensionsUsed}${auctionRules.maxAutoExtensions > 0 ? ` of ${auctionRules.maxAutoExtensions}` : ""}) after an L1 bid of ₹${Number(newBidAmount).toLocaleString("en-IN")}.`
          : `Anti-sniping protection extended closing time (extension #${extEval.nextExtensionsUsed}).`,
        actorName: "Anti-Sniping Guard",
        actorRole: "System",
        amountInr: shouldExposeBidSignals ? Number(newBidAmount) : null,
        statusFrom: "closing",
        statusTo: "extended",
      });
    } else if (customDataMutated) {
      await db
        .update(requirementsTable)
        .set({ customData: nextCustomData })
        .where(eq(requirementsTable.id, requirementId));
    }
  } else if (customDataMutated) {
    await db
      .update(requirementsTable)
      .set({ customData: nextCustomData })
      .where(eq(requirementsTable.id, requirementId));
  }

  if (isNewL1 && shouldExposeBidSignals) {
    // 2. Trigger notifyOutbid to the previously leading contractor (unless already notified via requirement subscription)
    if (
      previousL1 &&
      previousL1.providerId !== req.user!.userId &&
      !isUserSubscribedToRequirement(requirementId, previousL1.providerId)
    ) {
      notifyOutbid(
        requirementId,
        previousL1.providerId,
        newBidAmount,
        requirement.title
      ).catch((err) => console.warn("[Bids] Failed to send outbid notification:", err));
    }

    // 3. Emit real-time L1 update via SSE (masking bidder identity when sealedLiveIdentities is enabled)
    broadcastAuctionEvent(requirementId, "NEW_L1_BID", {
      requirementId,
      bidId: bid.id,
      amount: newBidAmount,
      providerId: req.user!.userId,
      __maskIdentity: auctionRules.sealedLiveIdentities,
      timestamp: new Date().toISOString(),
    });

    // 4. Trigger non-blocking multi-lingual deal broadcast to Telegram
    const matchedOffer = SEEDED_AFFILIATE_OFFERS.find((o) => o.active) || SEEDED_AFFILIATE_OFFERS[0];
    broadcastDeal(requirement, bid, matchedOffer).catch((err) =>
      console.warn("[Bids] Failed to broadcast deal to Telegram:", err)
    );
  } else if (bidStatus === "active" && isSealedUnrevealed) {
    broadcastAuctionEvent(requirementId, "SEALED_BID_RECEIVED", {
      requirementId,
      bidId: bid.id,
      sealed: true,
      __isSealedUnrevealed: true,
      timestamp: new Date().toISOString(),
    });
  }

  // Notify requirement subscribers only when bid is unsealed & active
  if (shouldExposeBidSignals) {
    dispatchLowerBidAlertsForRequirement({
      requirementId,
      requirementTitle: requirement.title,
      newBidId: bid.id,
      newBidAmount: Number(newBidAmount),
      bidderId: req.user!.userId,
      previousL1Amount: previousL1 ? Number(previousL1.bidAmount) : null,
      existingBids: existingBidsSnapshot,
      isSealed: isSealedUnrevealed,
    }).catch((err) => console.warn("[Bids] Failed to dispatch lower-bid alerts:", err));
  }

  if (bidStatus === "active") {
    const [bidderUser] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, req.user!.userId));
    const maskActivityIdentity = isSealedUnrevealed || auctionRules.sealedLiveIdentities;
    recordRequirementActivity({
      id: `bid-placed-${bid.id}`,
      requirementId,
      category: "bids",
      type: shouldExposeBidSignals && isNewL1 ? "bid_l1_captured" : "bid_placed",
      title: isSealedUnrevealed
        ? "Sealed Bid Submitted"
        : isNewL1
        ? "New L1 Lowest Bid Placed"
        : "Bid Submitted",
      description: isSealedUnrevealed
        ? `Sealed offer submitted (${bid.estimatedCompletion}). Financial details stay hidden until reveal.`
        : `Quoted ₹${Number(newBidAmount).toLocaleString("en-IN")} · Est. completion: ${bid.estimatedCompletion}${isNewL1 ? " — captured L1 lowest position" : ""}.`,
      actorName: maskActivityIdentity ? "Sealed Bidder" : (bidderUser?.name ?? "Contractor"),
      actorRole: "Contractor",
      amountInr: isSealedUnrevealed ? null : Number(newBidAmount),
      statusFrom: null,
      statusTo: "active",
      timestamp: bid.createdAt.toISOString(),
    });
  }

  await notifyUser(requirement.buyerId, "new_bid", `New bid received for "${requirement.title}"`, { requirementId, bidId: bid.id });

  res.status(201).json(await formatBid(bid));
});

router.post("/bids/:id/approve-envelope-a", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [bid] = await db.select().from(bidsTable).where(eq(bidsTable.id, id));
  if (!bid) { res.status(404).json({ error: "Bid not found" }); return; }

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, bid.requirementId));
  if (!requirement) { res.status(404).json({ error: "Requirement not found" }); return; }
  if (requirement.buyerId !== req.user!.userId) { res.status(403).json({ error: "Forbidden" }); return; }

  const existingBidsBeforeReveal = await db
    .select({
      id: bidsTable.id,
      providerId: bidsTable.providerId,
      bidAmount: bidsTable.bidAmount,
      status: bidsTable.status,
    })
    .from(bidsTable)
    .where(eq(bidsTable.requirementId, bid.requirementId))
    .orderBy(asc(bidsTable.bidAmount));

  if (requirement.status !== "open" || requirement.bidType !== "two_envelope") {
    res.status(409).json({ error: "Envelope A can only be reviewed on an open two-envelope requirement." });
    return;
  }
  if (bid.status !== "envelope_a_pending") {
    res.status(409).json({ error: "Only a pending Envelope A can be approved." });
    return;
  }

  const previousLowestRevealed = existingBidsBeforeReveal.find(
    (b) => b.id !== id && (b.status === "active" || b.status === "envelope_a_approved") && Number(b.bidAmount) > 0
  );

  const [updated] = await db.update(bidsTable)
    .set({ status: "envelope_a_approved" })
    .where(eq(bidsTable.id, id))
    .returning();

  await notifyUser(bid.providerId, "envelope_approved", `Your technical bid for "${requirement.title}" was approved! Your financial amount is now visible.`, { requirementId: bid.requirementId, bidId: id });

  const [envProvider] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, bid.providerId));
  recordRequirementActivity({
    id: `bid-env-approved-${id}`,
    requirementId: bid.requirementId,
    category: "status",
    type: "envelope_a_approved",
    title: "Technical Bid Approved & Price Revealed",
    description: `Buyer approved Envelope A for ${envProvider?.name ?? "contractor"}, revealing quote ₹${Number(updated.bidAmount).toLocaleString("en-IN")}.`,
    actorName: "Buyer",
    actorRole: "Buyer",
    amountInr: Number(updated.bidAmount),
    statusFrom: "envelope_a_pending",
    statusTo: "envelope_a_approved",
  });

  dispatchLowerBidAlertsForRequirement({
    requirementId: bid.requirementId,
    requirementTitle: requirement.title,
    newBidId: id,
    newBidAmount: Number(updated.bidAmount),
    bidderId: bid.providerId,
    previousL1Amount: previousLowestRevealed ? Number(previousLowestRevealed.bidAmount) : null,
    existingBids: existingBidsBeforeReveal.filter((b) => b.id !== id),
    isSealed: requirement.auctionType === "sealed" && !requirement.sealedRevealed,
  }).catch((err) => console.warn("[Bids] Failed to dispatch lower-bid alerts on envelope reveal:", err));

  res.json(await formatBid(updated));
});

router.post("/bids/:id/withdraw", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [bid] = await db.select().from(bidsTable).where(eq(bidsTable.id, id));
  if (!bid) { res.status(404).json({ error: "Bid not found" }); return; }
  if (bid.providerId !== req.user!.userId) { res.status(403).json({ error: "Forbidden" }); return; }
  if (!["active", "envelope_a_pending", "envelope_a_approved"].includes(bid.status)) {
    res.status(409).json({ error: "This bid can no longer be withdrawn." });
    return;
  }
  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, bid.requirementId));
  if (!requirement || requirement.status !== "open") {
    res.status(409).json({ error: "Bids can only be withdrawn while the requirement is open." });
    return;
  }
  const [updated] = await db.update(bidsTable).set({ status: "withdrawn" }).where(eq(bidsTable.id, id)).returning();
  const [withdrawingUser] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, bid.providerId));
  recordRequirementActivity({
    id: `bid-withdrawn-${id}`,
    requirementId: bid.requirementId,
    category: "bids",
    type: "bid_withdrawn",
    title: "Bid Withdrawn",
    description: `${withdrawingUser?.name ?? "Contractor"} withdrew their bid of ₹${Number(bid.bidAmount).toLocaleString("en-IN")}.`,
    actorName: withdrawingUser?.name ?? "Contractor",
    actorRole: "Contractor",
    amountInr: Number(bid.bidAmount),
    statusFrom: bid.status,
    statusTo: "withdrawn",
  });
  res.json(await formatBid(updated));
});

router.get("/bids/my", requireAuth, async (req, res): Promise<void> => {
  const bids = await db.select().from(bidsTable).where(eq(bidsTable.providerId, req.user!.userId)).orderBy(desc(bidsTable.createdAt));

  const results = await Promise.all(bids.map(async (b) => {
    const [req2] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, b.requirementId));
    const [cat] = req2 ? await db.select().from(categoriesTable).where(eq(categoriesTable.id, req2.categoryId)) : [null];
    const [buyer] = req2 ? await db.select().from(usersTable).where(eq(usersTable.id, req2.buyerId)) : [null];
    const [bidStats] = req2
      ? await db
          .select({ count: count(), minBid: min(bidsTable.bidAmount) })
          .from(bidsTable)
          .where(
            req2.bidType === "two_envelope"
              ? and(
                  eq(bidsTable.requirementId, req2.id),
                  inArray(bidsTable.status, ["envelope_a_approved", "accepted"])
                )
              : and(eq(bidsTable.requirementId, req2.id), inArray(bidsTable.status, ["active", "accepted"]))
          )
      : [null];

    const hideLowest = req2 ? shouldHideAggregateLowestBid(req2) : false;
    const formattedBid = await formatBid(b);
    return {
      ...formattedBid,
      requirement: req2 && cat && buyer ? {
        id: req2.id,
        buyerId: req2.buyerId,
        categoryId: req2.categoryId,
        categoryName: cat.name,
        categorySlug: cat.slug,
        categoryIconName: cat.iconName,
        title: req2.title,
        description: req2.description,
        customData: req2.customData,
        city: req2.city,
        state: req2.state,
        pincode: req2.pincode,
        maxBudget: Number(req2.maxBudget),
        deadlineHours: req2.deadlineHours,
        auctionEndsAt: req2.auctionEndsAt.toISOString(),
        status: req2.status,
        bidType: req2.bidType,
        isMegaProject: req2.isMegaProject,
        isSyndicate: req2.isSyndicate,
        jugaadMode: req2.jugaadMode,
        attachmentUrl: req2.attachmentUrl,
        winningBidId: req2.winningBidId,
        isHighTicket: req2.isHighTicket,
        isRecurring: req2.isRecurring,
        bidCount: Number(bidStats?.count ?? 0),
        lowestBid: hideLowest ? null : bidStats?.minBid ? Number(bidStats.minBid) : null,
        buyerName: buyer.name,
        createdAt: req2.createdAt.toISOString(),
      } : null,
    };
  }));

  res.json(results);
});

router.get("/bids/:id", requireAuth, async (req, res): Promise<void> => {
  const bidId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [bid] = await db.select().from(bidsTable).where(eq(bidsTable.id, bidId));
  if (!bid) {
    res.status(404).json({ error: "Bid not found" });
    return;
  }

  const [requirement] = await db
    .select()
    .from(requirementsTable)
    .where(eq(requirementsTable.id, bid.requirementId));

  const viewerId = req.user!.userId;
  const isAdminUser = isAdminIdentity(req.user);
  const isParticipant =
    bid.providerId === viewerId ||
    requirement?.buyerId === viewerId ||
    isAdminUser;

  if (!isParticipant) {
    res.status(403).json({ error: "Only the requirement buyer or bidding contractor can view this bid." });
    return;
  }

  const privacy = requirement
    ? evaluateBidPrivacyForViewer({
        requirement,
        bid: { providerId: bid.providerId, status: bid.status },
        viewerUserId: viewerId,
        isAdminViewer: isAdminUser,
      })
    : { hideFinancial: false, maskIdentity: false };

  const formatted = await formatBid(bid);
  res.json({
    ...formatted,
    providerId: privacy.maskIdentity ? "" : formatted.providerId,
    providerName: privacy.maskIdentity ? "Sealed Bidder" : formatted.providerName,
    bidAmount: privacy.hideFinancial ? 0 : formatted.bidAmount,
    bidAmountSealed: privacy.hideFinancial,
  });
});

router.post(
  "/requirements/:requirementId/ai-bid-suggestion",
  requireAuth,
  aiBidSuggestionLimiter.middleware(),
  async (req, res): Promise<void> => {
    const requirementId = Array.isArray(req.params.requirementId)
      ? req.params.requirementId[0]
      : req.params.requirementId;

    try {
      const [requirement] = await db
        .select()
        .from(requirementsTable)
        .where(eq(requirementsTable.id, requirementId));

      if (!requirement) {
        res.status(404).json({ error: "Requirement not found" });
        return;
      }

      const [reqBids, allRequirements, allBids, allCategories] = await Promise.all([
        db
          .select()
          .from(bidsTable)
          .where(eq(bidsTable.requirementId, requirementId)),
        db.select().from(requirementsTable),
        db.select().from(bidsTable),
        db.select().from(categoriesTable),
      ]);

      const category =
        allCategories.find((c) => c.id === requirement.categoryId) ?? null;

      const snapshot = analyzeRequirementAndHyderabadMarket({
        requirement: {
          id: requirement.id,
          title: requirement.title,
          description: requirement.description,
          categoryId: requirement.categoryId,
          city: requirement.city,
          state: requirement.state,
          maxBudget: Number(requirement.maxBudget),
          bidType: requirement.bidType,
          auctionType: requirement.auctionType,
          sealedRevealed: requirement.sealedRevealed,
          customData: requirement.customData,
        },
        category: category
          ? {
              id: category.id,
              name: category.name,
              slug: category.slug,
              priceFloor: category.priceFloor ? Number(category.priceFloor) : null,
            }
          : null,
        requirementBids: reqBids.map((b) => ({
          id: b.id,
          requirementId: b.requirementId,
          providerId: b.providerId,
          bidAmount: Number(b.bidAmount),
          status: b.status,
          createdAt: b.createdAt,
        })),
        allRequirements: allRequirements.map((r) => ({
          id: r.id,
          title: r.title,
          description: r.description,
          categoryId: r.categoryId,
          city: r.city,
          state: r.state,
          maxBudget: Number(r.maxBudget),
          bidType: r.bidType,
          auctionType: r.auctionType,
          sealedRevealed: r.sealedRevealed,
          customData: r.customData,
        })),
        allBids: allBids.map((b) => ({
          id: b.id,
          requirementId: b.requirementId,
          providerId: b.providerId,
          bidAmount: Number(b.bidAmount),
          status: b.status,
          createdAt: b.createdAt,
        })),
        allCategories: allCategories.map((c) => ({
          id: c.id,
          name: c.name,
          slug: c.slug,
          priceFloor: c.priceFloor ? Number(c.priceFloor) : null,
        })),
        requesterUserId: req.user!.userId,
      });

      const suggestion = await generateAiBidRangeSuggestion(snapshot);

      res.json({
        model: GEMINI_BID_SUGGESTION_MODEL,
        generatedAt: new Date().toISOString(),
        suggestion,
        pastBids: snapshot.pastBids,
        hyderabadMarket: snapshot.hyderabadMarket,
        requirementSummary: {
          maxBudgetInr: snapshot.requirement.maxBudgetInr,
          priceFloorInr: snapshot.requirement.priceFloorInr,
          categoryName: snapshot.requirement.categoryName,
          city: snapshot.requirement.city,
          state: snapshot.requirement.state,
        },
      });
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
