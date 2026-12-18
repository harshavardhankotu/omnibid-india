import { Router, type IRouter } from "express";
import { eq, and, desc, count, min, sql, ilike, or, isNull, inArray } from "drizzle-orm";
import { db, requirementsTable, categoriesTable, usersTable, bidsTable, reviewsTable, providerSubscriptionsTable, paymentsTable } from "@omnibid/db";
import { CreateRequirementBody, ListRequirementsQueryParams, AcceptBidBody } from "@omnibid/api-zod";
import { requireAuth, optionalAuth } from "../middlewares/auth";
import { isAdminIdentity } from "../lib/security.js";
import { notifyUser } from "../lib/notifications";
import { calculateUnifiedTaxAndEscrow } from "../lib/gstin-tds.js";
import {
  subscribeToRequirement,
  unsubscribeFromRequirement,
  isUserSubscribedToRequirement,
  getRequirementSubscriberCount,
} from "../services/requirement-alerts.service.js";
import {
  saveRequirementForUser,
  unsaveRequirementForUser,
  getSavedRequirementEntriesForUser,
} from "../services/saved-requirements.service.js";
import {
  getRequirementActivityLog,
  recordRequirementActivity,
} from "../services/activity-log.service.js";
import {
  evaluateBidPrivacyForViewer,
  extractAuctionRules,
  extractBoqQuotesMap,
  extractMilestones,
  formatSealedBidderAlias,
  isSafeHttpUrl,
  sanitizeRequirementCustomData,
  shouldHideAggregateLowestBid,
} from "../lib/auction-integrity.js";
import { avg } from "drizzle-orm";
import { ThinkingLevel, Type } from "@google/genai";
import {
  classifyGeminiError,
  createGeminiClient,
  GEMINI_COPILOT_MODEL,
  GeminiServiceError,
  parseGeminiJson,
  withGeminiRetry,
} from "../lib/gemini.js";

const router: IRouter = Router();

async function getVisibleRequirementBidStats(
  requirement: typeof requirementsTable.$inferSelect,
  isAdminViewer: boolean
): Promise<{
  bidCount: number;
  lowestBid: number | null;
  highestBid: number | null;
  avgBid: number | null;
}> {
  const allBids = await db
    .select({
      bidAmount: bidsTable.bidAmount,
      status: bidsTable.status,
    })
    .from(bidsTable)
    .where(eq(bidsTable.requirementId, requirement.id));

  const nonRejected = allBids.filter(
    (b) => b.status !== "withdrawn" && b.status !== "rejected"
  );
  const bidCount = nonRejected.length;

  if (shouldHideAggregateLowestBid(requirement) && !isAdminViewer) {
    return { bidCount, lowestBid: null, highestBid: null, avgBid: null };
  }

  const visibleFinancialBids = nonRejected.filter((b) => {
    const amt = Number(b.bidAmount);
    if (!Number.isFinite(amt) || amt <= 0) return false;
    if (requirement.bidType === "two_envelope" && !isAdminViewer) {
      return b.status === "envelope_a_approved" || b.status === "accepted";
    }
    return b.status === "active" || b.status === "envelope_a_approved" || b.status === "accepted";
  });

  if (visibleFinancialBids.length === 0) {
    return { bidCount, lowestBid: null, highestBid: null, avgBid: null };
  }

  const amounts = visibleFinancialBids.map((b) => Number(b.bidAmount));
  const lowestBid = Math.min(...amounts);
  const highestBid = Math.max(...amounts);
  const avgBid = amounts.reduce((sum, v) => sum + v, 0) / amounts.length;

  return { bidCount, lowestBid, highestBid, avgBid };
}

function formatReq(r: typeof requirementsTable.$inferSelect, cat: typeof categoriesTable.$inferSelect, buyer: typeof usersTable.$inferSelect, bidCount: number, lowestBid: number | null) {
  return {
    id: r.id,
    buyerId: r.buyerId,
    categoryId: r.categoryId,
    categoryName: cat.name,
    categorySlug: cat.slug,
    categoryIconName: cat.iconName,
    title: r.title,
    description: r.description,
    customData: r.customData,
    city: r.city,
    state: r.state,
    pincode: r.pincode,
    maxBudget: Number(r.maxBudget),
    deadlineHours: r.deadlineHours,
    auctionEndsAt: r.auctionEndsAt.toISOString(),
    status: r.status,
    bidType: r.bidType,
    isMegaProject: r.isMegaProject,
    isSyndicate: r.isSyndicate,
    jugaadMode: r.jugaadMode,
    attachmentUrl: r.attachmentUrl,
    winningBidId: r.winningBidId,
    isHighTicket: r.isHighTicket,
    isRecurring: r.isRecurring,
    recurringInterval: r.recurringInterval,
    depositAmount: r.depositAmount ? Number(r.depositAmount) : null,
    depositPaid: r.depositPaid,
    bidCount,
    lowestBid,
    buyerName: buyer.name,
    createdAt: r.createdAt.toISOString(),
  };
}

router.get("/requirements", optionalAuth, async (req, res): Promise<void> => {
  const params = ListRequirementsQueryParams.safeParse(req.query);

  const conditions = [];
  if (params.success) {
    if (params.data.categoryId) conditions.push(eq(requirementsTable.categoryId, params.data.categoryId as string));
    if (params.data.city) conditions.push(eq(requirementsTable.city, params.data.city as string));
    if (params.data.status) conditions.push(eq(requirementsTable.status, params.data.status as "open" | "accepted" | "completed" | "expired" | "cancelled"));
    else conditions.push(eq(requirementsTable.status, "open"));
    const search = (params.data as { search?: string }).search;
    if (search) {
      conditions.push(or(
        ilike(requirementsTable.title, `%${search}%`),
        ilike(requirementsTable.description, `%${search}%`),
        ilike(requirementsTable.city, `%${search}%`)
      )!);
    }
  } else {
    conditions.push(eq(requirementsTable.status, "open"));
  }

  const limit = params.success && params.data.limit ? Number(params.data.limit) : 20;
  const offset = params.success && params.data.offset ? Number(params.data.offset) : 0;

  const rows = await db
    .select()
    .from(requirementsTable)
    .where(and(...conditions))
    .orderBy(desc(requirementsTable.createdAt))
    .limit(limit)
    .offset(offset);

  const [{ total }] = await db
    .select({ total: count() })
    .from(requirementsTable)
    .where(and(...conditions));

  const isAdminViewer = isAdminIdentity(req.user);
  const results = await Promise.all(rows.map(async (r) => {
    const [cat] = await db.select().from(categoriesTable).where(eq(categoriesTable.id, r.categoryId));
    const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, r.buyerId));
    const stats = await getVisibleRequirementBidStats(r, isAdminViewer);

    return formatReq(r, cat, buyer, stats.bidCount, stats.lowestBid);
  }));

  res.json({ requirements: results, total: Number(total) });
});

router.post("/requirements", requireAuth, async (req, res): Promise<void> => {
  const parsed = CreateRequirementBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { categoryId, title, description, customData, city, state, pincode, maxBudget, deadlineHours, attachmentUrl, isRecurring, recurringInterval } = parsed.data;
  const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));
  if (!buyer) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  if (!["buyer", "both", "retail_buyer", "enterprise_buyer"].includes(buyer.role)) {
    res.status(403).json({ error: "Only buyer accounts can post requirements." });
    return;
  }

  const pd = parsed.data as { isMegaProject?: boolean; isSyndicate?: boolean; jugaadMode?: boolean };
  const auctionEndsAt = new Date(Date.now() + deadlineHours * 60 * 60 * 1000);
  const isHighTicket = maxBudget > 10000;
  const depositAmount = isHighTicket ? String(Math.round(maxBudget * 0.1)) : null;

  // Auto set two_envelope for high-budget enterprise requirements
  const isEnterprise = buyer?.role === "enterprise_buyer";
  const bidType: "standard" | "two_envelope" = (isEnterprise && maxBudget >= 100000) ? "two_envelope" : "standard";

  const sanitizedCustomData = sanitizeRequirementCustomData(customData);

  const [requirement] = await db.insert(requirementsTable).values({
    buyerId: req.user!.userId,
    categoryId,
    title,
    description,
    customData: sanitizedCustomData,
    city,
    state,
    pincode: pincode ?? null,
    maxBudget: String(maxBudget),
    deadlineHours,
    auctionEndsAt,
    isHighTicket,
    bidType,
    isMegaProject: pd.isMegaProject ?? false,
    isSyndicate: pd.isSyndicate ?? false,
    jugaadMode: pd.jugaadMode ?? false,
    isRecurring: isRecurring ?? false,
    recurringInterval: recurringInterval ?? null,
    depositAmount,
    attachmentUrl: attachmentUrl ?? null,
  }).returning();

  const [cat] = await db.select().from(categoriesTable).where(eq(categoriesTable.id, categoryId));

  res.status(201).json(formatReq(requirement, cat, buyer, 0, null));
});

router.get("/requirements/my", requireAuth, async (req, res): Promise<void> => {
  const rows = await db
    .select()
    .from(requirementsTable)
    .where(eq(requirementsTable.buyerId, req.user!.userId))
    .orderBy(desc(requirementsTable.createdAt));

  const isAdminViewer = isAdminIdentity(req.user);
  const results = await Promise.all(rows.map(async (r) => {
    const [cat] = await db.select().from(categoriesTable).where(eq(categoriesTable.id, r.categoryId));
    const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, r.buyerId));
    const stats = await getVisibleRequirementBidStats(r, isAdminViewer);
    return formatReq(r, cat, buyer, stats.bidCount, stats.lowestBid);
  }));

  res.json(results);
});

router.get("/requirements/saved", requireAuth, async (req, res): Promise<void> => {
  const entries = getSavedRequirementEntriesForUser(req.user!.userId);
  if (entries.length === 0) {
    res.json({ requirements: [], savedIds: [] });
    return;
  }

  const isAdminViewer = isAdminIdentity(req.user);
  const hydrated = await Promise.all(
    entries.map(async ({ requirementId, savedAt }) => {
      const [r] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, requirementId));
      if (!r) return null;
      const [cat] = await db.select().from(categoriesTable).where(eq(categoriesTable.id, r.categoryId));
      const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, r.buyerId));
      if (!cat || !buyer) return null;
      const stats = await getVisibleRequirementBidStats(r, isAdminViewer);
      return {
        ...formatReq(r, cat, buyer, stats.bidCount, stats.lowestBid),
        savedAt,
      };
    })
  );

  const valid = hydrated.filter((item): item is NonNullable<typeof item> => item !== null);
  res.json({
    requirements: valid,
    savedIds: valid.map((item) => item.id),
  });
});

router.post("/requirements/:id/bookmark", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }

  const result = saveRequirementForUser(req.user!.userId, id);
  res.status(201).json({
    requirementId: id,
    saved: true,
    savedAt: result.savedAt,
  });
});

router.delete("/requirements/:id/bookmark", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }

  unsaveRequirementForUser(req.user!.userId, id);
  res.json({
    requirementId: id,
    saved: false,
  });
});

router.get("/requirements/stats/:id", optionalAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }

  const stats = await getVisibleRequirementBidStats(requirement, isAdminIdentity(req.user));

  res.json({
    requirementId: id,
    bidCount: stats.bidCount,
    lowestBid: stats.lowestBid,
    highestBid: stats.highestBid,
    avgBid: stats.avgBid,
    isBidWar: stats.bidCount >= 5,
  });
});

router.get("/requirements/:id/subscribe", optionalAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }

  const isAdminViewer = isAdminIdentity(req.user);
  const allBids = await db.select().from(bidsTable).where(eq(bidsTable.requirementId, id));
  const hideOverallLowest = shouldHideAggregateLowestBid(requirement) && !isAdminViewer;
  const activeAmounts = hideOverallLowest
    ? []
    : allBids
        .filter((b) => {
          const amt = Number(b.bidAmount);
          if (amt <= 0) return false;
          if (requirement.bidType === "two_envelope") {
            return b.status === "envelope_a_approved" || b.status === "accepted";
          }
          return b.status === "active" || b.status === "envelope_a_approved" || b.status === "accepted";
        })
        .map((b) => Number(b.bidAmount));
  const overallLowestBid = activeAmounts.length > 0 ? Math.min(...activeAmounts) : null;

  const userAmounts = req.user
    ? allBids
        .filter(
          (b) =>
            b.providerId === req.user!.userId &&
            b.status !== "withdrawn" &&
            b.status !== "rejected" &&
            Number(b.bidAmount) > 0
        )
        .map((b) => Number(b.bidAmount))
    : [];
  const userBestBid = userAmounts.length > 0 ? Math.min(...userAmounts) : null;

  res.json({
    requirementId: id,
    subscribed: req.user ? isUserSubscribedToRequirement(id, req.user.userId) : false,
    subscriberCount: getRequirementSubscriberCount(id),
    userBestBid,
    overallLowestBid,
    currentBestBid: userBestBid ?? overallLowestBid,
  });
});

router.post("/requirements/:id/subscribe", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }

  subscribeToRequirement(id, req.user!.userId);

  const isAdminViewer = isAdminIdentity(req.user);
  const allBids = await db.select().from(bidsTable).where(eq(bidsTable.requirementId, id));
  const hideOverallLowest = shouldHideAggregateLowestBid(requirement) && !isAdminViewer;
  const activeAmounts = hideOverallLowest
    ? []
    : allBids
        .filter((b) => {
          const amt = Number(b.bidAmount);
          if (amt <= 0) return false;
          if (requirement.bidType === "two_envelope") {
            return b.status === "envelope_a_approved" || b.status === "accepted";
          }
          return b.status === "active" || b.status === "envelope_a_approved" || b.status === "accepted";
        })
        .map((b) => Number(b.bidAmount));
  const overallLowestBid = activeAmounts.length > 0 ? Math.min(...activeAmounts) : null;

  const userAmounts = allBids
    .filter(
      (b) =>
        b.providerId === req.user!.userId &&
        b.status !== "withdrawn" &&
        b.status !== "rejected" &&
        Number(b.bidAmount) > 0
    )
    .map((b) => Number(b.bidAmount));
  const userBestBid = userAmounts.length > 0 ? Math.min(...userAmounts) : null;

  res.status(201).json({
    requirementId: id,
    subscribed: true,
    subscriberCount: getRequirementSubscriberCount(id),
    userBestBid,
    overallLowestBid,
    currentBestBid: userBestBid ?? overallLowestBid,
  });
});

router.delete("/requirements/:id/subscribe", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }

  unsubscribeFromRequirement(id, req.user!.userId);

  res.json({
    requirementId: id,
    subscribed: false,
    subscriberCount: getRequirementSubscriberCount(id),
  });
});

router.get("/requirements/:id/activity", optionalAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const events = await getRequirementActivityLog(id, req.user);
  if (events === null) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }
  res.json({ requirementId: id, events });
});

router.get("/requirements/:id", optionalAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }

  const [cat] = await db.select().from(categoriesTable).where(eq(categoriesTable.id, requirement.categoryId));
  const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, requirement.buyerId));

  const isAdminUser = isAdminIdentity(req.user);
  const isSealedUnrevealed = requirement.auctionType === "sealed" && !requirement.sealedRevealed;

  const rawBids = await db
    .select()
    .from(bidsTable)
    .where(eq(bidsTable.requirementId, id))
    .orderBy(desc(bidsTable.isHighlighted), bidsTable.createdAt);

  // Neutralize ordering when sealed bids have not been revealed to prevent rank inference
  const bids =
    isSealedUnrevealed && !isAdminUser
      ? rawBids
      : [...rawBids].sort(
          (a, b) =>
            Number(b.isHighlighted) - Number(a.isHighlighted) ||
            Number(a.bidAmount) - Number(b.bidAmount)
        );

  const boqQuotesMap = extractBoqQuotesMap(requirement.customData);

  // Deterministic bidder alias ordering by earliest bid timestamp when sealed live identities is active
  const aliasByProviderId = new Map<string, string>();
  const chronologicalBids = [...bids].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  for (const cb of chronologicalBids) {
    if (!aliasByProviderId.has(cb.providerId)) {
      aliasByProviderId.set(cb.providerId, formatSealedBidderAlias(aliasByProviderId.size));
    }
  }

  const bidsWithProvider = await Promise.all(bids.map(async (b) => {
    const [provider] = await db.select().from(usersTable).where(eq(usersTable.id, b.providerId));
    const [reviewStats] = await db.select({ avg: avg(reviewsTable.rating), count: count() }).from(reviewsTable).where(eq(reviewsTable.revieweeId, b.providerId));
    const [sub] = await db.select().from(providerSubscriptionsTable).where(eq(providerSubscriptionsTable.providerId, b.providerId));
    const privacy = evaluateBidPrivacyForViewer({
      requirement,
      bid: b,
      viewerUserId: req.user?.userId,
      isAdminViewer: isAdminUser,
    });
    const isMyBid = req.user?.userId === b.providerId;
    const canViewEnvelopeA =
      isMyBid || requirement.buyerId === req.user?.userId || isAdminUser;
    const hideFinancial = privacy.hideFinancial;
    const bidAmount = hideFinancial ? 0 : Number(b.bidAmount);
    const shouldMaskIdentity = privacy.maskIdentity;

    return {
      id: b.id,
      requirementId: b.requirementId,
      providerId: shouldMaskIdentity ? "" : b.providerId,
      bidAmount,
      bidAmountSealed: hideFinancial,
      message: hideFinancial
        ? privacy.isSealedUnrevealed
          ? "Financial bid sealed until reveal"
          : "Financial bid hidden until Envelope A approval"
        : b.message,
      proofOfWork: shouldMaskIdentity ? null : b.proofOfWork,
      portfolioUrl: shouldMaskIdentity ? null : b.portfolioUrl,
      estimatedCompletion: b.estimatedCompletion,
      executorType: b.executorType,
      subcontractorName: shouldMaskIdentity ? null : b.subcontractorName,
      envelopeAUrl: canViewEnvelopeA ? b.envelopeAUrl : null,
      crewSizeOffered: b.crewSizeOffered,
      isBackhaul: b.isBackhaul,
      bidSource: b.bidSource,
      status: b.status,
      isHighlighted: b.isHighlighted,
      providerName: shouldMaskIdentity
        ? (aliasByProviderId.get(b.providerId) ?? "Sealed Bidder")
        : (provider?.name ?? "Unknown"),
      providerCity: shouldMaskIdentity ? null : (provider?.city ?? null),
      providerTrustScore: provider?.trustScore ?? 0,
      providerIsVerified: provider?.isVerified ?? false,
      providerAvgRating: reviewStats?.avg ? Number(reviewStats.avg) : null,
      providerReviewCount: Number(reviewStats?.count ?? 0),
      providerSubscriptionPlan: sub?.plan ?? null,
      isIdentityMasked: shouldMaskIdentity,
      boqQuotes: hideFinancial ? [] : (boqQuotesMap[b.id] ?? []),
      createdAt: b.createdAt.toISOString(),
    };
  }));

  const stats = await getVisibleRequirementBidStats(requirement, isAdminUser);

  res.json({
    ...formatReq(requirement, cat, buyer, stats.bidCount, stats.lowestBid),
    buyer: {
      id: buyer.id,
      name: buyer.name,
      role: buyer.role,
      city: buyer.city,
      state: buyer.state,
      avatarUrl: buyer.avatarUrl,
      trustScore: buyer.trustScore,
      isVerified: buyer.isVerified,
      aadhaarVerified: buyer.aadhaarVerified,
      createdAt: buyer.createdAt.toISOString(),
    },
    bids: bidsWithProvider,
    category: {
      id: cat.id,
      name: cat.name,
      slug: cat.slug,
      iconName: cat.iconName,
      description: cat.description,
      customFields: cat.customFields,
      minBidFloor: cat.minBidFloor ? Number(cat.minBidFloor) : null,
      priceFloor: cat.minBidFloor ? Number(cat.minBidFloor) : null,
    },
  });
});

router.post("/requirements/:id/cancel", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) { res.status(404).json({ error: "Not found" }); return; }
  if (requirement.buyerId !== req.user!.userId) { res.status(403).json({ error: "Forbidden" }); return; }
  if (requirement.status !== "open" || requirement.winningBidId) {
    res.status(409).json({ error: "Only open requirements without an awarded bid can be cancelled." });
    return;
  }
  const [payment] = await db.select().from(paymentsTable).where(eq(paymentsTable.requirementId, id));
  if (payment) {
    res.status(409).json({ error: "A requirement with an existing payment cannot be cancelled; use the payment dispute workflow." });
    return;
  }
  const prevStatus = requirement.status;
  const [updated] = await db.update(requirementsTable)
    .set({ status: "cancelled" })
    .where(and(
      eq(requirementsTable.id, id),
      eq(requirementsTable.status, "open"),
      isNull(requirementsTable.winningBidId)
    ))
    .returning();
  if (!updated) {
    res.status(409).json({ error: "This requirement has already been awarded, cancelled, or closed." });
    return;
  }
  const [cat] = await db.select().from(categoriesTable).where(eq(categoriesTable.id, updated.categoryId));
  const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, updated.buyerId));
  recordRequirementActivity({
    id: `req-cancelled-${id}-${Date.now()}`,
    requirementId: id,
    category: "status",
    type: "requirement_cancelled",
    title: "Requirement Cancelled",
    description: `${buyer?.name ?? "Buyer"} cancelled this procurement requirement.`,
    actorName: buyer?.name ?? "Buyer",
    actorRole: "Buyer",
    statusFrom: prevStatus,
    statusTo: "cancelled",
  });
  res.json(formatReq(updated, cat, buyer, 0, null));
});

router.post("/requirements/:id/accept-bid", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const parsed = AcceptBidBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) { res.status(404).json({ error: "Not found" }); return; }
  if (requirement.buyerId !== req.user!.userId) { res.status(403).json({ error: "Forbidden" }); return; }
  if (requirement.status !== "open") {
    res.status(409).json({ error: "This requirement is no longer accepting a winning bid." });
    return;
  }

  const [bid] = await db.select().from(bidsTable).where(eq(bidsTable.id, parsed.data.bidId));
  if (!bid) { res.status(404).json({ error: "Bid not found" }); return; }
  if (bid.requirementId !== id) {
    res.status(400).json({ error: "Bid does not belong to this requirement." });
    return;
  }
  if (bid.providerId === requirement.buyerId) {
    res.status(400).json({ error: "A buyer cannot accept their own bid." });
    return;
  }
  if (Number(bid.bidAmount) > Number(requirement.maxBudget)) {
    res.status(409).json({ error: "Bid exceeds the requirement's maximum budget and cannot be accepted." });
    return;
  }
  const eligibleBidStatuses = requirement.bidType === "two_envelope"
    ? ["envelope_a_approved"]
    : ["active"];
  if (!eligibleBidStatuses.includes(bid.status)) {
    res.status(409).json({ error: "Only an active, eligible bid can be accepted." });
    return;
  }

  // Check if a payment already exists
  const [existingPayment] = await db.select().from(paymentsTable).where(eq(paymentsTable.requirementId, id));
  if (existingPayment) {
    res.status(409).json({ error: "A payment workflow already exists for this requirement." });
    return;
  }

  const [buyerTaxUser] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));
  const [providerTaxUser] = await db.select().from(usersTable).where(eq(usersTable.id, bid.providerId));
  const unifiedCalc = calculateUnifiedTaxAndEscrow({
    bidAmountInr: Number(bid.bidAmount),
    sector: requirement.sector || "Construction",
    vendorEntityType: providerTaxUser?.entityType || "company",
    providerGstinOrPan: providerTaxUser?.gstin || providerTaxUser?.gstNumber || providerTaxUser?.panNumber || null,
    buyerStateCode: buyerTaxUser?.stateCode || null,
    providerStateCode: providerTaxUser?.stateCode || null,
    includePlatformGstInBuyerPayable: false,
  });

  const prevStatus = requirement.status;
  const award = await db.transaction(async (tx) => {
    const [updatedRequirement] = await tx.update(requirementsTable)
      .set({ status: "accepted", winningBidId: parsed.data.bidId })
      .where(and(eq(requirementsTable.id, id), eq(requirementsTable.status, "open")))
      .returning();
    if (!updatedRequirement) return null;

    await tx.update(bidsTable).set({ status: "accepted" }).where(eq(bidsTable.id, parsed.data.bidId));
    await tx.update(bidsTable).set({ status: "rejected" }).where(and(eq(bidsTable.requirementId, id), sql`${bidsTable.id} != ${parsed.data.bidId}`));

    await tx.insert(paymentsTable).values({
      requirementId: id,
      bidId: parsed.data.bidId,
      buyerId: req.user!.userId,
      providerId: bid.providerId,
      totalAmount: (unifiedCalc.bidPaise / 100).toFixed(2),
      platformFeePercent: (unifiedCalc.platformFeeBps / 100).toFixed(2),
      platformFeeAmount: (unifiedCalc.platformFeePaise / 100).toFixed(2),
      tdsAmount: (unifiedCalc.tds.tdsPaise / 100).toFixed(2),
      netToProvider: (unifiedCalc.netProviderPayoutPaise / 100).toFixed(2),
      mobilizationAdvancePct: 0,
      advanceReleased: false,
      // Never mark a transaction paid/held without authenticated payment-provider confirmation
      escrowStatus: "pending",
      upiTransactionId: null,
      totalMilestones: Math.max(1, extractMilestones(requirement.customData).length),
    });
    return updatedRequirement;
  });
  if (!award) {
    res.status(409).json({ error: "This requirement has already been awarded or closed." });
    return;
  }
  const updated = award;

  await notifyUser(bid.providerId, "bid_accepted", `Your bid for "${requirement.title}" was accepted! Contact the buyer to proceed.`, { requirementId: id, bidId: parsed.data.bidId });

  const [cat] = await db.select().from(categoriesTable).where(eq(categoriesTable.id, updated.categoryId));
  const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, updated.buyerId));
  const [providerUser] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, bid.providerId));
  recordRequirementActivity({
    id: `bid-accepted-${bid.id}`,
    requirementId: id,
    category: "status",
    type: "bid_accepted",
    title: "Winning Bid Awarded",
    description: `${buyer?.name ?? "Buyer"} accepted ${providerUser?.name ?? "contractor"}'s bid of ₹${Number(bid.bidAmount).toLocaleString("en-IN")}.`,
    actorName: buyer?.name ?? "Buyer",
    actorRole: "Buyer",
    amountInr: Number(bid.bidAmount),
    statusFrom: prevStatus,
    statusTo: "accepted",
  });
  const [bidStats] = await db.select({ count: count(), minBid: min(bidsTable.bidAmount) }).from(bidsTable).where(eq(bidsTable.requirementId, id));
  res.json(formatReq(updated, cat, buyer, Number(bidStats?.count ?? 0), bidStats?.minBid ? Number(bidStats.minBid) : null));
});

router.get("/requirements/:id/smart-match", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }

  // Sealed-bid protection: only the requirement buyer or platform admin may run Smart Match across competitor bids
  if (requirement.buyerId !== req.user!.userId && !isAdminIdentity(req.user)) {
    res.status(403).json({
      error: "Forbidden: Only the requirement buyer or platform admin can run Smart Match on active bids.",
    });
    return;
  }

  if (requirement.auctionType === "sealed" && !requirement.sealedRevealed && !isAdminIdentity(req.user)) {
    res.status(409).json({
      error: "Sealed bids cannot be evaluated with Smart Match until the auction is revealed.",
    });
    return;
  }

  const bids = await db
    .select()
    .from(bidsTable)
    .where(
      and(
        eq(bidsTable.requirementId, id),
        inArray(bidsTable.status, ["active", "envelope_a_approved"])
      )
    );

  if (bids.length === 0) {
    res.json({
      recommendedBidId: null,
      justification: "No active bids are currently placed on this requirement. Please wait for contractors to bid."
    });
    return;
  }

  // AI Matching Engine via @google/genai (gemini-4-hydrogen)
  try {
    const ai = createGeminiClient();
    const evaluationPayload = {
      requirement: {
        title: requirement.title,
        description: requirement.description,
        maxBudgetInr: Number(requirement.maxBudget),
        customData: requirement.customData ?? {},
      },
      activeBids: bids.map((b, index) => ({
        index: index + 1,
        bidId: b.id,
        bidderAlias: `Bidder #${index + 1}`,
        amountInr: Number(b.bidAmount),
        estimatedCompletion: b.estimatedCompletion,
        message: b.message,
      })),
    };

    const response = await withGeminiRetry(() =>
      ai.models.generateContent({
        model: GEMINI_COPILOT_MODEL,
        contents: `Evaluate this B2B requirement and its active bids, then recommend the single best value-for-money bid.\n\n${JSON.stringify(evaluationPayload, null, 2)}`,
        config: {
          systemInstruction:
            "You are the OmniBid Smart Match AI assistant for Indian B2B reverse auctions. Pick exactly one bidId from activeBids considering realistic pricing vs maxBudgetInr, completion timeline, and technical alignment with customData. Never invent a bidId.",
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              recommendedBidId: {
                type: Type.STRING,
                description: "The exact bidId from activeBids representing the best match.",
              },
              justification: {
                type: Type.STRING,
                description:
                  "A short, professional 2-sentence justification explaining why this bid is the best match.",
              },
            },
            required: ["recommendedBidId", "justification"],
          },
        },
      })
    );

    const parsedRes = parseGeminiJson<{
      recommendedBidId?: string;
      justification?: string;
    }>(response, "Smart Match");

    if (!parsedRes.recommendedBidId || !bids.some((b) => b.id === parsedRes.recommendedBidId)) {
      throw new GeminiServiceError(
        "Smart Match returned an unrecognized bid reference. Please try again.",
        502,
        "GEMINI_INVALID_SELECTION"
      );
    }

    res.json({
      recommendedBidId: parsedRes.recommendedBidId,
      justification:
        String(parsedRes.justification ?? "").trim() ||
        "Recommended based on budget competitiveness, timeline, and scope alignment.",
    });
  } catch (err) {
    const classified = classifyGeminiError(err);
    req.log?.error(err, "Gemini smart-match engine request failed");
    res.status(classified.statusCode).json({
      error: classified.message,
      code: classified.code,
    });
  }
});

router.post("/requirements/:id/repost", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) { res.status(404).json({ error: "Not found" }); return; }
  if (requirement.buyerId !== req.user!.userId) { res.status(403).json({ error: "Forbidden" }); return; }
  if (!["expired", "completed", "cancelled", "accepted"].includes(requirement.status)) {
    res.status(400).json({ error: "Can only repost completed, expired, accepted, or cancelled requirements" }); return;
  }

  const auctionEndsAt = new Date(Date.now() + requirement.deadlineHours * 60 * 60 * 1000);

  const [reposted] = await db.insert(requirementsTable).values({
    buyerId: requirement.buyerId,
    categoryId: requirement.categoryId,
    title: requirement.title,
    description: requirement.description,
    customData: requirement.customData as Record<string, unknown> | null,
    city: requirement.city,
    state: requirement.state,
    pincode: requirement.pincode,
    maxBudget: requirement.maxBudget,
    deadlineHours: requirement.deadlineHours,
    auctionEndsAt,
    isHighTicket: requirement.isHighTicket,
    isRecurring: requirement.isRecurring,
    recurringInterval: requirement.recurringInterval,
    depositAmount: requirement.depositAmount,
    attachmentUrl: requirement.attachmentUrl,
  }).returning();

  const [cat] = await db.select().from(categoriesTable).where(eq(categoriesTable.id, reposted.categoryId));
  const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, reposted.buyerId));

  res.status(201).json(formatReq(reposted, cat, buyer, 0, null));
});

/**
 * Provider submits milestone completion proof (note + validated http/https evidence URL).
 */
router.post("/requirements/:id/milestones/:milestoneId/submit-proof", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const milestoneId = Array.isArray(req.params.milestoneId) ? req.params.milestoneId[0] : req.params.milestoneId;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) { res.status(404).json({ error: "Requirement not found" }); return; }
  if (!requirement.winningBidId) {
    res.status(400).json({ error: "Milestone proof can only be submitted after a winning bid is accepted." });
    return;
  }

  const [winningBid] = await db.select().from(bidsTable).where(eq(bidsTable.id, requirement.winningBidId));
  if (!winningBid || winningBid.providerId !== req.user!.userId) {
    res.status(403).json({ error: "Only the awarded contractor can submit milestone proof." });
    return;
  }

  const proofNote = typeof req.body?.proofNote === "string" ? req.body.proofNote.trim().slice(0, 1000) : "";
  const rawProofUrl = typeof req.body?.proofUrl === "string" ? req.body.proofUrl.trim() : "";
  if (proofNote.length < 5) {
    res.status(400).json({ error: "Provide a brief completion note (at least 5 characters)." });
    return;
  }
  if (rawProofUrl && !isSafeHttpUrl(rawProofUrl)) {
    res.status(400).json({ error: "Proof URL must be a valid http:// or https:// link." });
    return;
  }

  const existingCustomData =
    requirement.customData && typeof requirement.customData === "object"
      ? { ...(requirement.customData as Record<string, unknown>) }
      : {};
  const milestones = extractMilestones(existingCustomData);
  const targetIdx = milestones.findIndex((m) => m.id === milestoneId);
  if (targetIdx === -1) {
    res.status(404).json({ error: "Milestone not found" });
    return;
  }

  const nowIso = new Date().toISOString();
  milestones[targetIdx] = {
    ...milestones[targetIdx],
    status: "proof_submitted",
    proofNote,
    proofUrl: rawProofUrl || null,
    submittedAt: nowIso,
  };
  existingCustomData.__milestones = milestones;

  await db
    .update(requirementsTable)
    .set({ customData: existingCustomData })
    .where(eq(requirementsTable.id, id));

  const [providerUser] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, req.user!.userId));

  await notifyUser(
    requirement.buyerId,
    "milestone_proof_submitted",
    `${providerUser?.name ?? "Contractor"} submitted completion proof for milestone "${milestones[targetIdx].title}".`,
    { requirementId: id, milestoneId }
  );

  recordRequirementActivity({
    id: `ms-proof-${milestoneId}-${Date.now()}`,
    requirementId: id,
    category: "status",
    type: "milestone_proof_submitted",
    title: `Milestone Proof Submitted: ${milestones[targetIdx].title}`,
    description: proofNote,
    actorName: providerUser?.name ?? "Contractor",
    actorRole: "Contractor",
    statusFrom: "pending",
    statusTo: "proof_submitted",
    timestamp: nowIso,
  });

  res.json({ milestone: milestones[targetIdx], milestones });
});

/**
 * Buyer approves a milestone checkpoint or requests revision.
 */
router.post("/requirements/:id/milestones/:milestoneId/review", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const milestoneId = Array.isArray(req.params.milestoneId) ? req.params.milestoneId[0] : req.params.milestoneId;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, id));
  if (!requirement) { res.status(404).json({ error: "Requirement not found" }); return; }
  if (requirement.buyerId !== req.user!.userId) {
    res.status(403).json({ error: "Only the requirement buyer can review milestones." });
    return;
  }

  const decision = req.body?.decision === "approved" ? "approved" : req.body?.decision === "revision_requested" ? "revision_requested" : null;
  if (!decision) {
    res.status(400).json({ error: "Decision must be 'approved' or 'revision_requested'." });
    return;
  }
  const reviewNote = typeof req.body?.reviewNote === "string" ? req.body.reviewNote.trim().slice(0, 1000) : null;

  const existingCustomData =
    requirement.customData && typeof requirement.customData === "object"
      ? { ...(requirement.customData as Record<string, unknown>) }
      : {};
  const milestones = extractMilestones(existingCustomData);
  const targetIdx = milestones.findIndex((m) => m.id === milestoneId);
  if (targetIdx === -1) {
    res.status(404).json({ error: "Milestone not found" });
    return;
  }

  const prevStatus = milestones[targetIdx].status;
  const nowIso = new Date().toISOString();
  milestones[targetIdx] = {
    ...milestones[targetIdx],
    status: decision,
    approvedAt: decision === "approved" ? nowIso : null,
    reviewNote,
  };
  existingCustomData.__milestones = milestones;

  await db
    .update(requirementsTable)
    .set({ customData: existingCustomData })
    .where(eq(requirementsTable.id, id));

  const [buyerUser] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, req.user!.userId));
  if (requirement.winningBidId) {
    const [winningBid] = await db.select().from(bidsTable).where(eq(bidsTable.id, requirement.winningBidId));
    if (winningBid) {
      await notifyUser(
        winningBid.providerId,
        "milestone_reviewed",
        `Buyer ${decision === "approved" ? "approved" : "requested revision on"} milestone "${milestones[targetIdx].title}".`,
        { requirementId: id, milestoneId, decision }
      );
    }
  }

  recordRequirementActivity({
    id: `ms-review-${milestoneId}-${Date.now()}`,
    requirementId: id,
    category: "status",
    type: decision === "approved" ? "milestone_approved" : "milestone_revision_requested",
    title:
      decision === "approved"
        ? `Milestone Signed Off: ${milestones[targetIdx].title}`
        : `Milestone Revision Requested: ${milestones[targetIdx].title}`,
    description:
      reviewNote ||
      (decision === "approved"
        ? "Buyer verified milestone deliverables and signed off."
        : "Buyer requested revisions before milestone sign-off."),
    actorName: buyerUser?.name ?? "Buyer",
    actorRole: "Buyer",
    statusFrom: prevStatus,
    statusTo: decision,
    timestamp: nowIso,
  });

  res.json({ milestone: milestones[targetIdx], milestones });
});

export default router;
