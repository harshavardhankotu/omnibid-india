/**
 * Auction Integrity, Structured BOQ, and Milestone Proof Helpers
 * Uses integer-paise math for all decrement and line-item total calculations.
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
    minBidDecrementInr: Math.max(0, Math.round(Number(r.minBidDecrementInr) || 0)),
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
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `boq-${idx + 1}`,
      description: String(item.description ?? "").trim().slice(0, 200),
      unit: String(item.unit ?? "Nos").trim().slice(0, 30) || "Nos",
      quantity: Math.max(0.01, Number(item.quantity) || 1),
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
        id: typeof m.id === "string" && m.id.trim() ? m.id.trim() : `ms-${idx + 1}`,
        title: String(m.title ?? "").trim().slice(0, 140),
        percentage: Math.max(1, Math.min(100, Math.round(Number(m.percentage) || 0))),
        status: validStatus,
        proofNote: typeof m.proofNote === "string" ? m.proofNote : null,
        proofUrl: typeof m.proofUrl === "string" ? m.proofUrl : null,
        submittedAt: typeof m.submittedAt === "string" ? m.submittedAt : null,
        approvedAt: typeof m.approvedAt === "string" ? m.approvedAt : null,
        reviewNote: typeof m.reviewNote === "string" ? m.reviewNote : null,
      };
    })
    .filter((m) => m.title.length > 0);
}

/**
 * Computes required minimum decrement in integer paise when beating an existing L1 bid.
 */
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

/**
 * Validates whether a new bid respects the buyer's minimum decrement rule when undercutting current L1.
 * Note: Bids higher than current L1 (e.g. non-L1 value/rating bids) are allowed unless they attempt
 * to undercut L1 by less than the minimum step (preventing ₹1 spam bids).
 */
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

  // Only enforce decrement step when attempting to beat or match L1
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

/**
 * Computes exact integer-paise BOQ line totals and grand total.
 */
export function computeBoqTotals(
  items: BoqLineItem[],
  unitRatesByItemId: Record<string, number>
): { quotes: BoqQuoteItem[]; grandTotalPaise: number; grandTotalInr: number } {
  let grandTotalPaise = 0;
  const quotes: BoqQuoteItem[] = items.map((item) => {
    const rawRate = Math.max(0, Number(unitRatesByItemId[item.id]) || 0);
    const unitRatePaise = Math.round(rawRate * 100);
    const qtyScaled = Math.round(item.quantity * 100); // supports up to 2 decimals of qty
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

/**
 * Generates deterministic anonymous bidder alias ("Bidder A", "Bidder B", ... "Bidder AA")
 * for sealed live reverse auctions.
 */
export function formatSealedBidderAlias(indexZeroBased: number): string {
  let n = Math.max(0, Math.trunc(indexZeroBased));
  let letters = "";
  do {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `Bidder ${letters}`;
}

/**
 * Validates that an uploaded/pasted proof URL uses only http: or https: schemes.
 */
export function isSafeHttpUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
