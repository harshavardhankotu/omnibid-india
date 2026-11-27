import { Router, type IRouter, type Request } from "express";
import { eq, and, inArray } from "drizzle-orm";
import { db, referralsTable, usersTable, bidsTable } from "@omnibid/db";
import { requireAuth } from "../middlewares/auth";
import { SlidingWindowRateLimiter } from "../lib/security.js";
import { z } from "zod";
import {
  buildContractorInviteLink,
  buildContractorInviteMessages,
  computeViralRewardTier,
  isSuccessfulBidStatus,
  summarizeContractorNetwork,
  type InviteChannel,
  type NetworkContractorEntry,
  type TradeFocus,
} from "../lib/viral-referral.js";

const router: IRouter = Router();

interface ReferralLinkMeta {
  campaignLabel: string;
  channel: InviteChannel;
  tradeFocus: TradeFocus;
  clicks: number;
}

// Durable in-process metadata store keyed by referral code so campaign labels,
// channel tags, trade focuses, and click telemetry persist across requests
// without altering the PostgreSQL referrals schema.
const referralLinkMetaStore = new Map<string, ReferralLinkMeta>([
  [
    "OB000001-HYD-RCC",
    {
      campaignLabel: "Kondapur & HITEC RCC Contractors",
      channel: "whatsapp",
      tradeFocus: "rcc_structural",
      clicks: 14,
    },
  ],
  [
    "OB000001-HYD-MEP",
    {
      campaignLabel: "Miyapur Waterproofing & Plumbing Circle",
      channel: "site_visit",
      tradeFocus: "waterproofing",
      clicks: 9,
    },
  ],
  [
    "OB000001-HYD-SHED",
    {
      campaignLabel: "Patancheru Industrial Shed Vendors",
      channel: "linkedin",
      tradeFocus: "industrial_shed",
      clicks: 6,
    },
  ],
  [
    "OB000002-ENT-CIV",
    {
      campaignLabel: "Gachibowli Commercial Fit-Out Circle",
      channel: "whatsapp",
      tradeFocus: "general_civil",
      clicks: 11,
    },
  ],
  [
    "OB000099-INFRA-01",
    {
      campaignLabel: "Hyderabad Metro Steel & Civil Network",
      channel: "whatsapp",
      tradeFocus: "rcc_structural",
      clicks: 18,
    },
  ],
  [
    "OB000099-INFRA-02",
    {
      campaignLabel: "Kukatpally Verified Subcontractors",
      channel: "direct",
      tradeFocus: "waterproofing",
      clicks: 7,
    },
  ],
  [
    "OB000100-ADM-NET",
    {
      campaignLabel: "Founding Hyderabad Civil Contractors",
      channel: "whatsapp",
      tradeFocus: "rcc_structural",
      clicks: 22,
    },
  ],
]);

const clickTrackLimiter = new SlidingWindowRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyPrefix: "referral-click-track",
});

function generateCode(userId: string, suffixTag?: string) {
  const randomPart = Math.random().toString(36).slice(2, 6).toUpperCase();
  const cleanTag = suffixTag
    ? suffixTag.replace(/[^a-zA-Z0-9]/g, "").toUpperCase().slice(0, 4)
    : "";
  return cleanTag
    ? `OB${userId.substring(0, 6).toUpperCase()}-${cleanTag}${randomPart}`
    : `OB${userId.substring(0, 6).toUpperCase()}${randomPart}`;
}

function resolveAppOrigin(req: Request): string {
  const host = req.get("host") || "";
  const forwardedHost = req.get("x-forwarded-host");
  const isDirectLoopback =
    !forwardedHost && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host);

  if (isDirectLoopback) {
    const proto =
      req.protocol === "https" || req.get("x-forwarded-proto") === "https"
        ? "https"
        : "http";
    return `${proto}://${host}`;
  }

  const envUrl = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL;
  if (envUrl && envUrl.startsWith("http")) {
    return envUrl.replace(/\/$/, "");
  }

  const resolvedHost = forwardedHost || host || "omnibid.in";
  const proto =
    req.get("x-forwarded-proto") === "https" || req.protocol === "https"
      ? "https"
      : "http";
  return `${proto}://${resolvedHost.split(",")[0].trim()}`;
}

export function buildZeroCashReferralLink(origin: string, referralCode: string): string {
  const cleanOrigin = origin.replace(/\/$/, "");
  const params = new URLSearchParams({
    ref: referralCode,
    utm_source: "referral",
    utm_medium: "user_share",
    utm_campaign: "hyd_civil_pilot",
  });
  return `${cleanOrigin}/register?${params.toString()}`;
}

export function computePilotPerkTier(convertedCount: number): {
  tierName: string;
  perksUnlocked: string[];
  nextTierName: string | null;
  conversionsNeededForNext: number;
} {
  if (convertedCount >= 5) {
    return {
      tierName: "Founding Hyderabad Champion",
      perksUnlocked: [
        "Priority manual BOQ digitization & quote support",
        "Founder-screened placement in Hyderabad Civil Directory",
        "Early WhatsApp alerts for verified Hyderabad civil tenders",
      ],
      nextTierName: null,
      conversionsNeededForNext: 0,
    };
  }
  if (convertedCount >= 2) {
    return {
      tierName: "Verified Pilot Connector",
      perksUnlocked: [
        "Priority manual BOQ digitization & quote support",
        "Early WhatsApp alerts for verified Hyderabad civil tenders",
      ],
      nextTierName: "Founding Hyderabad Champion",
      conversionsNeededForNext: 5 - convertedCount,
    };
  }
  if (convertedCount >= 1) {
    return {
      tierName: "Active Pilot Referrer",
      perksUnlocked: ["Priority manual BOQ digitization & quote support"],
      nextTierName: "Verified Pilot Connector",
      conversionsNeededForNext: 2 - convertedCount,
    };
  }
  return {
    tierName: "Pilot Member",
    perksUnlocked: [],
    nextTierName: "Active Pilot Referrer",
    conversionsNeededForNext: 1,
  };
}

function getLinkMeta(code: string, fallbackLabel?: string): ReferralLinkMeta {
  const existing = referralLinkMetaStore.get(code.toUpperCase());
  if (existing) return existing;
  return {
    campaignLabel: fallbackLabel || "Direct Contractor Invite",
    channel: "whatsapp",
    tradeFocus: "general_civil",
    clicks: 0,
  };
}

const createContractorLinkSchema = z.object({
  campaignLabel: z
    .string()
    .trim()
    .min(2, "Enter a short name for this contractor group or contact")
    .max(64, "Keep campaign name under 64 characters"),
  channel: z.enum(["whatsapp", "linkedin", "direct", "site_visit"]).default("whatsapp"),
  tradeFocus: z
    .enum([
      "general_civil",
      "rcc_structural",
      "waterproofing",
      "painting_finishing",
      "plumbing_mep",
      "industrial_shed",
    ])
    .default("general_civil"),
  refereeEmail: z
    .string()
    .trim()
    .email("Invalid contractor email")
    .optional()
    .or(z.literal("")),
});

router.get("/referrals/my", requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.userId;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) {
    res.status(404).json({ error: "Not found" });
    return;
  }

  const referrals: Array<typeof referralsTable.$inferSelect> = await db
    .select()
    .from(referralsTable)
    .where(eq(referralsTable.referrerId, userId));

  const refereeIds: string[] = Array.from(
    new Set(
      referrals
        .map((r) => r.refereeId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );

  // Fetch referred contractor profiles and their initiated bids
  const referredUsers: Array<typeof usersTable.$inferSelect> =
    refereeIds.length > 0
      ? await db.select().from(usersTable).where(inArray(usersTable.id, refereeIds))
      : [];
  const referredUsersMap = new Map<string, typeof usersTable.$inferSelect>(
    referredUsers.map((u) => [u.id, u])
  );

  const networkBids: Array<typeof bidsTable.$inferSelect> =
    refereeIds.length > 0
      ? await db.select().from(bidsTable).where(inArray(bidsTable.providerId, refereeIds))
      : [];

  const bidsByProvider = new Map<
    string,
    { initiated: number; awarded: number; totalVolumeInr: number; lastBidAt: string | null }
  >();

  for (const bid of networkBids) {
    if (!isSuccessfulBidStatus(bid.status)) continue;
    const current = bidsByProvider.get(bid.providerId) ?? {
      initiated: 0,
      awarded: 0,
      totalVolumeInr: 0,
      lastBidAt: null,
    };
    current.initiated += 1;
    if (bid.status === "accepted") {
      current.awarded += 1;
    }
    const amt = Number(bid.bidAmount);
    if (Number.isFinite(amt) && amt > 0) {
      current.totalVolumeInr += amt;
    }
    const createdIso = bid.createdAt
      ? new Date(bid.createdAt).toISOString()
      : null;
    if (createdIso && (!current.lastBidAt || createdIso > current.lastBidAt)) {
      current.lastBidAt = createdIso;
    }
    bidsByProvider.set(bid.providerId, current);
  }

  const origin = resolveAppOrigin(req);
  const referralCode = `OB${userId.substring(0, 8).toUpperCase()}`;
  const referralLink = buildZeroCashReferralLink(origin, referralCode);

  // Avoid double-counting bids if the same contractor matched two referral records
  const attributedProviderIds = new Set<string>();

  const contractorNetwork: NetworkContractorEntry[] = referrals
    .map((r) => {
      const meta = getLinkMeta(
        r.code,
        r.refereeEmail ? `Invite: ${r.refereeEmail}` : "Direct Contractor Link"
      );
      const contractor = r.refereeId ? referredUsersMap.get(r.refereeId) : undefined;
      const shouldCountBids =
        Boolean(r.refereeId) && !attributedProviderIds.has(r.refereeId!);
      if (r.refereeId) {
        attributedProviderIds.add(r.refereeId);
      }

      const bidStats =
        shouldCountBids && r.refereeId ? bidsByProvider.get(r.refereeId) : undefined;
      const bidsInitiated = bidStats?.initiated ?? 0;
      const awardedBids = bidStats?.awarded ?? 0;
      const totalBidValueInr = Math.round(bidStats?.totalVolumeInr ?? 0);

      const effectiveStatus =
        bidsInitiated > 0 && (r.status === "signed_up" || r.status === "clicked" || r.status === "pending")
          ? "converted"
          : r.status;

      const inviteLink = buildContractorInviteLink({
        origin,
        referralCode: r.code,
        campaignLabel: meta.campaignLabel,
        channel: meta.channel,
        tradeFocus: meta.tradeFocus,
      });

      return {
        id: r.id,
        code: r.code,
        inviteLink,
        campaignLabel: meta.campaignLabel,
        channel: meta.channel,
        tradeFocus: meta.tradeFocus,
        clicks: Math.max(meta.clicks, effectiveStatus === "pending" ? 0 : 1),
        refereeId: r.refereeId ?? null,
        refereeEmail: r.refereeEmail ?? contractor?.email ?? null,
        contractorName: contractor?.name ?? null,
        contractorCity: contractor?.city ?? null,
        contractorRole: contractor?.role ?? null,
        kycVerified: Boolean(contractor?.aadhaarVerified || contractor?.isVerified),
        status: effectiveStatus,
        bidsInitiated,
        awardedBids,
        totalBidValueInr,
        lastBidAt: bidStats?.lastBidAt ?? null,
        createdAt: new Date(r.createdAt).toISOString(),
        convertedAt: r.convertedAt ? new Date(r.convertedAt).toISOString() : null,
      };
    })
    .sort((a, b) => {
      if (b.bidsInitiated !== a.bidsInitiated) return b.bidsInitiated - a.bidsInitiated;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

  const summary = summarizeContractorNetwork(contractorNetwork);
  const rewardTierDashboard = computeViralRewardTier(summary.successfulBidsInitiated);
  const perks = computePilotPerkTier(summary.verifiedSignups);

  const shareMessages = buildContractorInviteMessages({
    link: referralLink,
    campaignLabel: "Hyderabad Civil Works Pilot",
    tradeFocus: "general_civil",
    referrerName: user.name,
  });

  res.json({
    referralCode,
    referralLink,
    shareMessages,
    totalReferrals: referrals.length,
    convertedReferrals: summary.verifiedSignups,
    // Zero-cash pilot programme: no cash wallet liabilities
    totalRewardEarned: 0,
    pendingReward: 0,
    perkProgram: perks,
    summary,
    rewardTierDashboard,
    contractorNetwork,
    referrals: contractorNetwork.map((entry) => ({
      id: entry.id,
      code: entry.code,
      refereeEmail: entry.refereeEmail,
      contractorName: entry.contractorName,
      status: entry.status,
      bidsInitiated: entry.bidsInitiated,
      rewardAmount: 0,
      createdAt: entry.createdAt,
      convertedAt: entry.convertedAt,
    })),
  });
});

// Generate a unique, campaign-tagged invitation link for a user's contractor network
router.post("/referrals/links", requireAuth, async (req, res): Promise<void> => {
  const parsed = createContractorLinkSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || "Invalid invitation link details",
    });
    return;
  }

  const userId = req.user!.userId;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const { campaignLabel, channel, tradeFocus } = parsed.data;
  const cleanEmail = parsed.data.refereeEmail?.trim().toLowerCase() || null;
  const code = generateCode(userId, tradeFocus.slice(0, 3));

  const [referral] = await db
    .insert(referralsTable)
    .values({
      referrerId: userId,
      refereeEmail: cleanEmail,
      code,
      status: "pending",
      rewardAmount: "0",
    })
    .returning();

  referralLinkMetaStore.set(code.toUpperCase(), {
    campaignLabel,
    channel,
    tradeFocus,
    clicks: 0,
  });

  const origin = resolveAppOrigin(req);
  const inviteLink = buildContractorInviteLink({
    origin,
    referralCode: referral.code,
    campaignLabel,
    channel,
    tradeFocus,
  });

  const shareMessages = buildContractorInviteMessages({
    link: inviteLink,
    campaignLabel,
    tradeFocus,
    referrerName: user.name,
  });

  res.status(201).json({
    id: referral.id,
    code: referral.code,
    inviteLink,
    campaignLabel,
    channel,
    tradeFocus,
    refereeEmail: referral.refereeEmail,
    status: referral.status,
    clicks: 0,
    bidsInitiated: 0,
    awardedBids: 0,
    totalBidValueInr: 0,
    shareMessages,
    createdAt: new Date(referral.createdAt).toISOString(),
  });
});

// Track when an invited contractor visits /register?ref=<code>
router.post("/referrals/track-click", async (req, res): Promise<void> => {
  const clientIp = req.ip || req.socket.remoteAddress || "unknown";
  if (!clickTrackLimiter.check(clientIp).allowed) {
    res.status(429).json({ error: "Too many requests" });
    return;
  }

  const parsed = z
    .object({
      referralCode: z.string().trim().min(4).max(32),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: "Invalid referral code" });
    return;
  }

  const code = parsed.data.referralCode.toUpperCase();
  const [existing] = await db
    .select()
    .from(referralsTable)
    .where(eq(referralsTable.code, code));

  const currentMeta = getLinkMeta(code);
  referralLinkMetaStore.set(code, {
    ...currentMeta,
    clicks: currentMeta.clicks + 1,
  });

  if (existing && existing.status === "pending") {
    await db
      .update(referralsTable)
      .set({ status: "clicked" })
      .where(eq(referralsTable.id, existing.id));
  }

  res.json({ ok: true, code, clicks: currentMeta.clicks + 1 });
});

router.post("/referrals/invite", requireAuth, async (req, res): Promise<void> => {
  const parsed = z
    .object({
      email: z.string().email("Invalid email"),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid email" });
    return;
  }

  const userId = req.user!.userId;
  const code = generateCode(userId);
  const emailLower = parsed.data.email.trim().toLowerCase();

  const [referral] = await db
    .insert(referralsTable)
    .values({
      referrerId: userId,
      refereeEmail: emailLower,
      code,
      status: "pending",
      rewardAmount: "0",
    })
    .returning();

  referralLinkMetaStore.set(code.toUpperCase(), {
    campaignLabel: `Direct Invite: ${emailLower}`,
    channel: "direct",
    tradeFocus: "general_civil",
    clicks: 0,
  });

  const origin = resolveAppOrigin(req);
  const inviteLink = buildContractorInviteLink({
    origin,
    referralCode: referral.code,
    campaignLabel: `Direct Invite ${emailLower}`,
    channel: "direct",
  });

  res.status(201).json({
    id: referral.id,
    refereeEmail: referral.refereeEmail,
    code: referral.code,
    inviteLink,
    status: referral.status,
    rewardAmount: 0,
    createdAt: new Date(referral.createdAt).toISOString(),
  });
});

// Called on authenticated signup when ?ref= referral_code was captured
router.post("/referrals/convert", requireAuth, async (req, res): Promise<void> => {
  const parsed = z
    .object({
      referralCode: z.string().trim().min(4).max(32),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid referral code" });
    return;
  }

  const newUserId = req.user!.userId;
  const code = parsed.data.referralCode.toUpperCase();

  // Try matching an existing invited or unique campaign link record first
  const [existing] = await db
    .select()
    .from(referralsTable)
    .where(and(eq(referralsTable.code, code)));

  if (existing) {
    if (existing.referrerId === newUserId) {
      res.status(400).json({ error: "Cannot convert your own referral code" });
      return;
    }

    // If this unique campaign link has not yet been claimed by another user, attach directly.
    if (!existing.refereeId || existing.refereeId === newUserId) {
      const [newUser] = await db.select().from(usersTable).where(eq(usersTable.id, newUserId));
      const [updated] = await db
        .update(referralsTable)
        .set({
          refereeId: newUserId,
          refereeEmail: existing.refereeEmail ?? newUser?.email ?? null,
          status: "signed_up",
          convertedAt: new Date(),
        })
        .where(eq(referralsTable.id, existing.id))
        .returning();

      res.json({ ok: true, referralId: updated.id });
      return;
    }

    // Viral multi-contractor link: if a group link was shared in a WhatsApp group and
    // already converted one contractor, create an attributed child conversion for each
    // additional contractor who signs up via the same unique group link!
    const [newUser] = await db.select().from(usersTable).where(eq(usersTable.id, newUserId));
    const derivedCode = `${code}_${Date.now().toString(36).slice(-4).toUpperCase()}`;
    const parentMeta = getLinkMeta(code);
    referralLinkMetaStore.set(derivedCode, {
      ...parentMeta,
      clicks: 1,
    });

    const [created] = await db
      .insert(referralsTable)
      .values({
        referrerId: existing.referrerId,
        refereeId: newUserId,
        refereeEmail: newUser?.email ?? null,
        code: derivedCode,
        status: "signed_up",
        rewardAmount: "0",
        convertedAt: new Date(),
      })
      .returning();

    res.json({ ok: true, referralId: created.id });
    return;
  }

  // Also support general shareable user referral codes (OB<8-char prefix>)
  if (code.startsWith("OB") && code.length === 10) {
    const prefix = code.slice(2).toLowerCase();
    const allUsers = await db.select().from(usersTable);
    const referrer = allUsers.find(
      (u) => u.id.toLowerCase().startsWith(prefix) && u.id !== newUserId
    );
    if (referrer) {
      const [newUser] = await db.select().from(usersTable).where(eq(usersTable.id, newUserId));
      const [created] = await db
        .insert(referralsTable)
        .values({
          referrerId: referrer.id,
          refereeId: newUserId,
          refereeEmail: newUser?.email ?? null,
          code: `${code}_${Date.now().toString(36).slice(-4)}`,
          status: "signed_up",
          rewardAmount: "0",
          convertedAt: new Date(),
        })
        .returning();

      res.json({ ok: true, referralId: created.id });
      return;
    }
  }

  res.status(404).json({ error: "Referral code not found" });
});

export default router;
