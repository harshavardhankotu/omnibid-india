/**
 * Server-side Auction Integrity, Structured BOQ, and Milestone Proof Helpers
 * Enforces minimum bid decrements, anti-sniping auto-extension caps,
 * sealed live bidder aliasing, integer-paise BOQ totals, and safe URL checks.
 */

export interface AuctionIntegrityRules {
  minBidDecrementInr: number;
  minBidDecrementPercent: number;
  autoExtendWindowSeconds: number;
  autoExtendBySeconds: number;
  maxAutoExtensions: number; // 0 = disabled, -1 = unlimited
  autoExtensionsUsed: number;
  sealedLiveIdentities: boolean;
}

export interface BoqLineItem {
  id: string;
  description: string;
  unit: string;
  quantity: number;
  targetUnitRateInr?: number;
}

export interface BoqQuoteItem {
  itemId: string;
  unitRateInr: number;
  lineTotalInr: number;
}

export interface MilestoneCheckpoint {
  id: string;
  title: string;
  percentage: number;
  status: "pending" | "proof_submitted" | "approved" | "revision_requested";
  proofNote?: string | null;
  proofUrl?: string | null;
  submittedAt?: string | null;
  approvedAt?: string | null;
  reviewNote?: string | null;
}

export const DEFAULT_AUCTION_RULES: AuctionIntegrityRules = {
  minBidDecrementInr: 0,
  minBidDecrementPercent: 0,
  autoExtendWindowSeconds: 120,
  autoExtendBySeconds: 120,
  maxAutoExtensions: 5,
  autoExtensionsUsed: 0,
  sealedLiveIdentities: false,
};

export function extractAuctionRules(customData: unknown): AuctionIntegrityRules {
  if (!customData || typeof customData !== "object") {
    return { ...DEFAULT_AUCTION_RULES };
  }
  const raw = (customData as Record<string, unknown>).__auctionRules;
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_AUCTION_RULES };
  }
  const r = raw as Record<string, unknown>;
  return {
    minBidDecrementInr: Math.max(0, Math.min(10_000_000, Math.round(Number(r.minBidDecrementInr) || 0))),
    minBidDecrementPercent: Math.max(0, Math.min(50, Number(r.minBidDecrementPercent) || 0)),
    autoExtendWindowSeconds: Math.max(0, Math.min(3600, Math.round(Number(r.autoExtendWindowSeconds ?? 120)))),
    autoExtendBySeconds: Math.max(0, Math.min(3600, Math.round(Number(r.autoExtendBySeconds ?? 120)))),
    maxAutoExtensions:
      typeof r.maxAutoExtensions === "number" && Number.isFinite(r.maxAutoExtensions)
        ? Math.max(-1, Math.min(50, Math.trunc(r.maxAutoExtensions)))
        : 5,
    autoExtensionsUsed: Math.max(0, Math.trunc(Number(r.autoExtensionsUsed) || 0)),
    sealedLiveIdentities: Boolean(r.sealedLiveIdentities),
  };
}

export function extractBoqItems(customData: unknown): BoqLineItem[] {
  if (!customData || typeof customData !== "object") return [];
  const raw = (customData as Record<string, unknown>).__boqItems;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .slice(0, 15)
    .map((item, idx) => ({
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, 64) : `boq-${idx + 1}`,
      description: String(item.description ?? "").trim().slice(0, 200),
      unit: String(item.unit ?? "Nos").trim().slice(0, 30) || "Nos",
      quantity: Math.max(0.01, Math.min(1_000_000, Number(item.quantity) || 1)),
      targetUnitRateInr:
        item.targetUnitRateInr != null && Number.isFinite(Number(item.targetUnitRateInr)) && Number(item.targetUnitRateInr) >= 0
          ? Number(item.targetUnitRateInr)
          : undefined,
    }))
    .filter((item) => item.description.length > 0);
}

export function extractBoqQuotesMap(customData: unknown): Record<string, BoqQuoteItem[]> {
  if (!customData || typeof customData !== "object") return {};
  const raw = (customData as Record<string, unknown>).__boqQuotes;
  if (!raw || typeof raw !== "object") return {};
  const map: Record<string, BoqQuoteItem[]> = {};
  for (const [bidId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    map[bidId] = list
      .filter((q): q is Record<string, unknown> => Boolean(q && typeof q === "object"))
      .map((q) => ({
        itemId: String(q.itemId ?? ""),
        unitRateInr: Math.max(0, Number(q.unitRateInr) || 0),
        lineTotalInr: Math.max(0, Number(q.lineTotalInr) || 0),
      }));
  }
  return map;
}

export function extractMilestones(customData: unknown): MilestoneCheckpoint[] {
  if (!customData || typeof customData !== "object") return [];
  const raw = (customData as Record<string, unknown>).__milestones;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
    .slice(0, 10)
    .map((m, idx) => {
      const st = String(m.status ?? "pending");
      const validStatus: MilestoneCheckpoint["status"] =
        st === "proof_submitted" || st === "approved" || st === "revision_requested"
          ? st
          : "pending";
      return {
        id: typeof m.id === "string" && m.id.trim() ? m.id.trim().slice(0, 64) : `ms-${idx + 1}`,
        title: String(m.title ?? "").trim().slice(0, 140),
        percentage: Math.max(1, Math.min(100, Math.round(Number(m.percentage) || 0))),
        status: validStatus,
        proofNote: typeof m.proofNote === "string" ? m.proofNote.slice(0, 1000) : null,
        proofUrl: typeof m.proofUrl === "string" && isSafeHttpUrl(m.proofUrl) ? m.proofUrl : null,
        submittedAt: typeof m.submittedAt === "string" ? m.submittedAt : null,
        approvedAt: typeof m.approvedAt === "string" ? m.approvedAt : null,
        reviewNote: typeof m.reviewNote === "string" ? m.reviewNote.slice(0, 1000) : null,
      };
    })
    .filter((m) => m.title.length > 0);
}

/**
 * Sanitizes incoming requirement customData so structured rules, BOQ items,
 * and milestones are strictly validated before DB persistence.
 */
export function sanitizeRequirementCustomData(
  rawCustomData: Record<string, unknown> | undefined | null
): Record<string, unknown> | null {
  if (!rawCustomData || typeof rawCustomData !== "object") return null;
  const cleaned: Record<string, unknown> = { ...rawCustomData };

  if ("__auctionRules" in cleaned) {
    cleaned.__auctionRules = {
      ...extractAuctionRules(cleaned),
      autoExtensionsUsed: 0, // Never accept client-supplied used count on creation
    };
  }
  if ("__boqItems" in cleaned) {
    const items = extractBoqItems(cleaned);
    if (items.length > 0) cleaned.__boqItems = items;
    else delete cleaned.__boqItems;
  }
  if ("__milestones" in cleaned) {
    const ms = extractMilestones(cleaned).map((m) => ({
      ...m,
      status: "pending" as const,
      proofNote: null,
      proofUrl: null,
      submittedAt: null,
      approvedAt: null,
      reviewNote: null,
    }));
    if (ms.length > 0) cleaned.__milestones = ms;
    else delete cleaned.__milestones;
  }
  // Never allow client to seed __boqQuotes during requirement creation
  delete cleaned.__boqQuotes;

  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

export function computeRequiredDecrementPaise(
  currentL1Inr: number,
  rules: AuctionIntegrityRules
): number {
  if (!Number.isFinite(currentL1Inr) || currentL1Inr <= 0) return 0;
  const currentL1Paise = Math.round(currentL1Inr * 100);
  const fixedPaise = Math.max(0, Math.round(rules.minBidDecrementInr * 100));
  const bps = Math.max(0, Math.round(rules.minBidDecrementPercent * 100));
  const pctPaise =
    bps > 0 ? Number((BigInt(currentL1Paise) * BigInt(bps) + 5000n) / 10000n) : 0;
  return Math.max(fixedPaise, pctPaise);
}

export function validateMinDecrementRule(
  newBidInr: number,
  currentL1Inr: number | null,
  rules: AuctionIntegrityRules
): { valid: boolean; maxAllowedL1Inr?: number; requiredDropInr?: number; error?: string } {
  if (currentL1Inr == null || currentL1Inr <= 0) return { valid: true };
  const requiredDropPaise = computeRequiredDecrementPaise(currentL1Inr, rules);
  if (requiredDropPaise <= 0) return { valid: true };

  const newBidPaise = Math.round(newBidInr * 100);
  const currentL1Paise = Math.round(currentL1Inr * 100);

  if (newBidPaise > currentL1Paise) {
    return { valid: true };
  }

  const maxAllowedL1Paise = Math.max(100, currentL1Paise - requiredDropPaise);
  if (newBidPaise > maxAllowedL1Paise) {
    const maxAllowedL1Inr = maxAllowedL1Paise / 100;
    const requiredDropInr = requiredDropPaise / 100;
    return {
      valid: false,
      maxAllowedL1Inr,
      requiredDropInr,
      error: `To beat the current L1 bid of ₹${currentL1Inr.toLocaleString("en-IN")}, your quote must drop by at least ₹${requiredDropInr.toLocaleString("en-IN")} (max ₹${maxAllowedL1Inr.toLocaleString("en-IN")}).`,
    };
  }

  return { valid: true };
}

export function evaluateAutoExtension(params: {
  nowMs: number;
  auctionEndsAtMs: number;
  rules: AuctionIntegrityRules;
}): {
  shouldExtend: boolean;
  newEndsAt?: Date;
  nextExtensionsUsed: number;
  extendedBySeconds: number;
} {
  const { nowMs, auctionEndsAtMs, rules } = params;
  const remainingSeconds = Math.floor((auctionEndsAtMs - nowMs) / 1000);

  if (
    rules.autoExtendWindowSeconds <= 0 ||
    rules.autoExtendBySeconds <= 0 ||
    rules.maxAutoExtensions === 0
  ) {
    return { shouldExtend: false, nextExtensionsUsed: rules.autoExtensionsUsed, extendedBySeconds: 0 };
  }

  const hasQuota =
    rules.maxAutoExtensions === -1 || rules.autoExtensionsUsed < rules.maxAutoExtensions;

  if (!hasQuota || remainingSeconds > rules.autoExtendWindowSeconds) {
    return { shouldExtend: false, nextExtensionsUsed: rules.autoExtensionsUsed, extendedBySeconds: 0 };
  }

  const newEndsAt = new Date(Math.max(auctionEndsAtMs, nowMs) + rules.autoExtendBySeconds * 1000);
  return {
    shouldExtend: true,
    newEndsAt,
    nextExtensionsUsed: rules.autoExtensionsUsed + 1,
    extendedBySeconds: rules.autoExtendBySeconds,
  };
}

export function computeBoqTotals(
  items: BoqLineItem[],
  unitRatesByItemId: Record<string, number>
): { quotes: BoqQuoteItem[]; grandTotalPaise: number; grandTotalInr: number } {
  let grandTotalPaise = 0;
  const quotes: BoqQuoteItem[] = items.map((item) => {
    const rawRate = Math.max(0, Number(unitRatesByItemId[item.id]) || 0);
    const unitRatePaise = Math.round(rawRate * 100);
    const qtyScaled = Math.round(item.quantity * 100);
    const lineTotalPaise = Number(
      (BigInt(unitRatePaise) * BigInt(qtyScaled) + 50n) / 100n
    );
    grandTotalPaise += lineTotalPaise;
    return {
      itemId: item.id,
      unitRateInr: unitRatePaise / 100,
      lineTotalInr: lineTotalPaise / 100,
    };
  });

  return {
    quotes,
    grandTotalPaise,
    grandTotalInr: grandTotalPaise / 100,
  };
}

export function formatSealedBidderAlias(indexZeroBased: number): string {
  let n = Math.max(0, Math.trunc(indexZeroBased));
  let letters = "";
  do {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `Bidder ${letters}`;
}

export function isSafeHttpUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export interface SealedPrivacyEvaluation {
  isTwoEnvelope: boolean;
  isSealedAuction: boolean;
  isSealedUnrevealed: boolean;
  hideFinancial: boolean;
  maskIdentity: boolean;
}

export function evaluateBidPrivacyForViewer(params: {
  requirement: {
    bidType?: string | null;
    auctionType?: string | null;
    sealedRevealed?: boolean | null;
    status?: string | null;
    auctionEndsAt?: Date | string | null;
    customData?: unknown;
  };
  bid: {
    providerId: string;
    status: string;
  };
  viewerUserId?: string | null;
  isAdminViewer?: boolean;
}): SealedPrivacyEvaluation {
  const { requirement, bid, viewerUserId, isAdminViewer = false } = params;
  const rules = extractAuctionRules(requirement.customData);
  const isTwoEnvelope = requirement.bidType === "two_envelope";
  const isSealedAuction = requirement.auctionType === "sealed";
  const isSealedUnrevealed = isSealedAuction && !Boolean(requirement.sealedRevealed);
  const isMyBid = Boolean(viewerUserId && viewerUserId === bid.providerId);
  const isApproved = bid.status === "envelope_a_approved" || bid.status === "accepted";

  const hideFinancial =
    !isMyBid &&
    !isAdminViewer &&
    ((isTwoEnvelope && !isApproved) || isSealedUnrevealed);

  const endsAtMs = requirement.auctionEndsAt
    ? new Date(requirement.auctionEndsAt).getTime()
    : 0;
  const isAuctionStillLive =
    requirement.status === "open" && Number.isFinite(endsAtMs) && endsAtMs > Date.now();

  const maskIdentity =
    !isMyBid &&
    !isAdminViewer &&
    isAuctionStillLive &&
    (rules.sealedLiveIdentities || isSealedUnrevealed);

  return {
    isTwoEnvelope,
    isSealedAuction,
    isSealedUnrevealed,
    hideFinancial,
    maskIdentity,
  };
}

export function shouldHideAggregateLowestBid(requirement: {
  bidType?: string | null;
  auctionType?: string | null;
  sealedRevealed?: boolean | null;
}): boolean {
  if (requirement.auctionType === "sealed" && !requirement.sealedRevealed) {
    return true;
  }
  return false;
}
