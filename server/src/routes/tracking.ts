import { Router, type IRouter } from "express";
import { eq, and, desc } from "drizzle-orm";
import {
  db, usersTable, requirementsTable, bidsTable,
  gpsTrackingTable, sustainabilityRecordsTable,
} from "@omnibid/db";
import { requireAuth } from "../middlewares/auth";
import { isAdminIdentity } from "../lib/security.js";
import { z } from "zod";

const router: IRouter = Router();

const PROVIDER_ROLES = ["provider", "both", "solo_provider", "agency_provider"];
const ACTIVE_TRACKING_STATUSES = new Set(["accepted", "in_escrow", "in_progress"]);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Haversine distance in km
function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function resolveTrackingContext(
  requirementId: string,
  user: { userId: string; role?: string; email?: string }
) {
  if (!UUID_REGEX.test(requirementId)) {
    return { errorStatus: 400 as const, error: "Invalid requirement ID format" };
  }

  const [requirement] = await db
    .select()
    .from(requirementsTable)
    .where(eq(requirementsTable.id, requirementId));
  if (!requirement) {
    return { errorStatus: 404 as const, error: "Requirement not found" };
  }

  let winningBid: typeof bidsTable.$inferSelect | undefined;
  if (requirement.winningBidId) {
    const [b] = await db.select().from(bidsTable).where(eq(bidsTable.id, requirement.winningBidId));
    winningBid = b;
  }
  if (!winningBid) {
    const [acceptedBid] = await db
      .select()
      .from(bidsTable)
      .where(and(eq(bidsTable.requirementId, requirementId), eq(bidsTable.status, "accepted")));
    winningBid = acceptedBid;
  }

  const isAdmin = isAdminIdentity(user);
  const isBuyer = requirement.buyerId === user.userId;
  const isAwardedProvider = Boolean(winningBid && winningBid.providerId === user.userId);
  const isContractActive = ACTIVE_TRACKING_STATUSES.has(requirement.status);

  return {
    requirement,
    winningBid,
    isAdmin,
    isBuyer,
    isAwardedProvider,
    isContractActive,
  };
}

// POST /tracking/gps — only the awarded provider on an active contract may post GPS coordinates
router.post("/tracking/gps", requireAuth, async (req, res): Promise<void> => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));
  if (!user || !PROVIDER_ROLES.includes(user.role)) {
    res.status(403).json({ error: "Providers only" });
    return;
  }

  const parsed = z.object({
    requirementId: z.string().uuid(),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    status: z.enum(["en_route", "on_site", "completed"]).default("en_route"),
    etaMinutes: z.number().min(0).optional(),
    speedKmh: z.number().min(0).optional(),
    accuracyMeters: z.number().min(0).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const ctx = await resolveTrackingContext(parsed.data.requirementId, req.user!);
  if ("errorStatus" in ctx) {
    res.status(ctx.errorStatus).json({ error: ctx.error });
    return;
  }
  if (!ctx.isAwardedProvider && !ctx.isAdmin) {
    res.status(403).json({ error: "Forbidden — only the awarded contractor can share GPS for this requirement" });
    return;
  }
  if (!ctx.isContractActive) {
    res.status(409).json({ error: `GPS tracking is only allowed on active contracts (current status: ${ctx.requirement.status})` });
    return;
  }

  const isSharing = parsed.data.status !== "completed";

  const [tracking] = await db.insert(gpsTrackingTable).values({
    requirementId: parsed.data.requirementId,
    userId: user.id,
    role: "provider",
    latitude: String(parsed.data.latitude),
    longitude: String(parsed.data.longitude),
    status: parsed.data.status,
    etaMinutes: parsed.data.etaMinutes,
    speedKmh: parsed.data.speedKmh !== undefined ? String(parsed.data.speedKmh) : null,
    accuracyMeters: parsed.data.accuracyMeters,
    isSharing,
  }).returning();

  if (isSharing) {
    await db.update(usersTable).set({
      latitude: String(parsed.data.latitude),
      longitude: String(parsed.data.longitude),
    }).where(eq(usersTable.id, user.id));
  }

  res.status(201).json({
    ...tracking,
    latitude: isSharing ? Number(tracking.latitude) : null,
    longitude: isSharing ? Number(tracking.longitude) : null,
    speedKmh: isSharing ? Number(tracking.speedKmh ?? 0) : null,
    isSharing,
    createdAt: tracking.createdAt.toISOString(),
    message: parsed.data.status === "on_site" ? "Arrival confirmed — buyer has been notified" : "Location updated",
  });
});

// GET /tracking/gps/:requirementId — restricted to buyer, awarded provider, or admin; redacts exact coordinates when sharing stopped or contract inactive
router.get("/tracking/gps/:requirementId", requireAuth, async (req, res): Promise<void> => {
  const reqId = String(req.params.requirementId);
  const ctx = await resolveTrackingContext(reqId, req.user!);
  if ("errorStatus" in ctx) {
    res.status(ctx.errorStatus).json({ error: ctx.error });
    return;
  }

  if (!ctx.isBuyer && !ctx.isAwardedProvider && !ctx.isAdmin) {
    res.status(403).json({
      error: "Forbidden — GPS tracking data is restricted to the contract buyer, awarded contractor, or admin",
    });
    return;
  }

  const req_ = ctx.requirement;

  const trackingPoints = await db.select().from(gpsTrackingTable)
    .where(eq(gpsTrackingTable.requirementId, reqId))
    .orderBy(desc(gpsTrackingTable.createdAt))
    .limit(50);

  // Filter strictly to the awarded provider (if known) and pick latest per provider
  const byProvider = new Map<string, typeof trackingPoints[0]>();
  for (const pt of trackingPoints) {
    if (ctx.winningBid && pt.userId !== ctx.winningBid.providerId) continue;
    if (!byProvider.has(pt.userId)) byProvider.set(pt.userId, pt);
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));

  const latestPoints = Array.from(byProvider.values());
  const sanitizedProviders = latestPoints.map((p) => {
    const canExposeExactLocation =
      ctx.isContractActive && p.isSharing === true && p.status !== "completed";

    return {
      userId: p.userId,
      latitude: canExposeExactLocation && p.latitude !== null ? Number(p.latitude) : null,
      longitude: canExposeExactLocation && p.longitude !== null ? Number(p.longitude) : null,
      status: p.status,
      etaMinutes: canExposeExactLocation ? p.etaMinutes : null,
      speedKmh: canExposeExactLocation ? Number(p.speedKmh ?? 0) : null,
      isSharing: Boolean(canExposeExactLocation),
      redacted: !canExposeExactLocation,
      lastUpdated: p.createdAt.toISOString(),
    };
  });

  const onSite = sanitizedProviders.filter(p => p.status === "on_site").length;
  const enRoute = sanitizedProviders.filter(p => p.status === "en_route").length;

  const isEnterprise = user?.role === "enterprise_buyer";
  const slaStatus = isEnterprise ? {
    totalProviders: sanitizedProviders.length,
    onSite,
    enRoute,
    slaBreached: sanitizedProviders.some(p => p.etaMinutes !== null && p.etaMinutes > 60),
    overallStatus: onSite > 0 ? "on_site" : enRoute > 0 ? "en_route" : "awaiting_start",
  } : null;

  res.json({
    requirementId: reqId,
    requirementTitle: req_.title,
    requirementCity: req_.city,
    contractStatus: req_.status,
    isContractActive: ctx.isContractActive,
    providers: sanitizedProviders,
    slaStatus,
    privacyNote: "Exact GPS coordinates are restricted to active contract participants and are redacted when sharing stops or the job closes.",
  });
});

// POST /tracking/gps/stop — awarded provider (or admin) stops sharing location
router.post("/tracking/gps/stop", requireAuth, async (req, res): Promise<void> => {
  const parsed = z.object({ requirementId: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const ctx = await resolveTrackingContext(parsed.data.requirementId, req.user!);
  if ("errorStatus" in ctx) {
    res.status(ctx.errorStatus).json({ error: ctx.error });
    return;
  }
  if (!ctx.isAwardedProvider && !ctx.isAdmin) {
    res.status(403).json({ error: "Forbidden — only the awarded contractor can stop GPS sharing for this contract" });
    return;
  }

  const targetUserId = ctx.winningBid?.providerId ?? req.user!.userId;
  await db.update(gpsTrackingTable)
    .set({ isSharing: false })
    .where(and(eq(gpsTrackingTable.requirementId, parsed.data.requirementId), eq(gpsTrackingTable.userId, targetUserId)));

  res.json({ ok: true, isSharing: false, message: "Location sharing stopped and coordinates redacted" });
});

// POST /tracking/sustainability — compute and save sustainability record for a bid
router.post("/tracking/sustainability", requireAuth, async (req, res): Promise<void> => {
  const parsed = z.object({
    requirementId: z.string().uuid(),
    bidId: z.string().uuid().optional(),
    providerLat: z.number(),
    providerLon: z.number(),
    requirementLat: z.number(),
    requirementLon: z.number(),
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const distanceKm = haversineKm(
    parsed.data.providerLat, parsed.data.providerLon,
    parsed.data.requirementLat, parsed.data.requirementLon,
  );

  // Carbon: ~0.21 kg CO2/km for a typical van/bike
  const estimatedCarbonKg = distanceKm * 0.21;
  const fuelSavedLitres = Math.max(0, (50 - distanceKm) * 0.07); // vs 50km baseline
  const routeEfficiencyScore = Math.round(Math.min(100, Math.max(0, 100 - distanceKm * 1.2)));
  const sustainabilityLabel = distanceKm < 5 ? "eco_winner"
    : distanceKm < 15 ? "local_match"
      : distanceKm < 40 ? "regional"
        : "national";

  const [record] = await db.insert(sustainabilityRecordsTable).values({
    requirementId: parsed.data.requirementId,
    bidId: parsed.data.bidId ?? null,
    distanceKm: String(distanceKm.toFixed(2)),
    estimatedCarbonKg: String(estimatedCarbonKg.toFixed(3)),
    fuelSavedLitres: String(fuelSavedLitres.toFixed(3)),
    localProviderBonus: String((sustainabilityLabel === "eco_winner" ? 5 : sustainabilityLabel === "local_match" ? 3 : 0).toFixed(2)),
    routeEfficiencyScore: String(routeEfficiencyScore.toFixed(2)),
    sustainabilityLabel,
  }).returning();

  res.status(201).json({
    ...record,
    distanceKm: Number(record.distanceKm),
    estimatedCarbonKg: Number(record.estimatedCarbonKg),
    fuelSavedLitres: Number(record.fuelSavedLitres),
    routeEfficiencyScore: Number(record.routeEfficiencyScore),
    createdAt: record.createdAt.toISOString(),
    summary: sustainabilityLabel === "eco_winner"
      ? `🌱 Eco winner! Provider is only ${distanceKm.toFixed(1)}km away — minimal carbon footprint.`
      : sustainabilityLabel === "local_match"
        ? `📍 Local match at ${distanceKm.toFixed(1)}km — shorter travel saves time and fuel.`
        : `📦 Provider is ${distanceKm.toFixed(1)}km away — consider closer alternatives for green points.`,
  });
});

export default router;
