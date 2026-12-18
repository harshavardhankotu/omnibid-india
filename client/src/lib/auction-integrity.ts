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

export interface ComparableBidInput {
  id: string;
  providerId: string;
  providerName: string;
  providerCity?: string | null;
  providerTrustScore?: number;
  providerIsVerified?: boolean;
  providerAvgRating?: number | null;
  providerReviewCount?: number;
  bidAmount: number;
  bidAmountSealed?: boolean;
  isIdentityMasked?: boolean;
  status: string;
  estimatedCompletion: string;
  executorType?: string;
  crewSizeOffered?: number | null;
  isHighlighted?: boolean;
  isBackhaul?: boolean;
  message?: string;
  createdAt: string;
}

export interface QuoteComparisonRow {
  bid: ComparableBidInput;
  rankIndex: number | null;
  rankLabel: string;
  isL1: boolean;
  isFinancialHidden: boolean;
  isIdentityMasked: boolean;
  providerQuoteCount: number;
  providerQuoteSequence: number;
  isLatestFromProvider: boolean;
  savingsVsBudgetInr: number | null;
  savingsVsBudgetPct: number | null;
  deltaVsL1Inr: number | null;
  deltaVsL1Pct: number | null;
}

/**
 * Counts unique non-masked suppliers across quote comparison rows.
 * Returns null if all rows have masked identities (to avoid leaking multiplicity).
 */
export function countUniqueVisibleSuppliers(rows: QuoteComparisonRow[]): number | null {
  const unmasked = rows.filter((r) => !r.isIdentityMasked && Boolean(r.bid.providerId));
  if (unmasked.length === 0) return null;
  return new Set(unmasked.map((r) => r.bid.providerId)).size;
}

/**
 * Ranks bids for a reverse auction quote comparison matrix while enforcing
 * sealed-bid and two-envelope visibility rules and tracking duplicate-provider revisions.
 */
export function buildQuoteComparisonRows(params: {
  bids: ComparableBidInput[];
  maxBudget: number;
  isTwoEnvelope?: boolean;
  isOwner?: boolean;
}): QuoteComparisonRow[] {
  const { bids, maxBudget, isTwoEnvelope = false, isOwner = false } = params;

  const normalized = bids
    .filter((b) => b.status !== "withdrawn")
    .map((bid) => {
      const isEnvAPendingOwner = isTwoEnvelope && isOwner && bid.status === "envelope_a_pending";
      const isFinancialHidden =
        Boolean(bid.bidAmountSealed) ||
        isEnvAPendingOwner ||
        !Number.isFinite(bid.bidAmount) ||
        bid.bidAmount <= 0;
      return {
        bid,
        isFinancialHidden,
        isIdentityMasked: Boolean(bid.isIdentityMasked),
      };
    });

  // Track chronological revisions strictly for unmasked bids with a known providerId
  const bidsByProvider = new Map<string, ComparableBidInput[]>();
  for (const item of normalized) {
    if (item.isIdentityMasked || !item.bid.providerId) continue;
    const list = bidsByProvider.get(item.bid.providerId) ?? [];
    list.push(item.bid);
    bidsByProvider.set(item.bid.providerId, list);
  }
  const providerMetaByBidId = new Map<
    string,
    { count: number; sequence: number; isLatest: boolean }
  >();
  for (const list of bidsByProvider.values()) {
    const ordered = [...list].sort((a, b) => {
      const tDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (tDiff !== 0) return tDiff;
      return a.id.localeCompare(b.id);
    });
    ordered.forEach((b, i) => {
      providerMetaByBidId.set(b.id, {
        count: ordered.length,
        sequence: i + 1,
        isLatest: i === ordered.length - 1,
      });
    });
  }

  const revealed = normalized
    .filter((item) => !item.isFinancialHidden)
    .sort((a, b) => {
      if (a.bid.bidAmount !== b.bid.bidAmount) {
        return a.bid.bidAmount - b.bid.bidAmount;
      }
      const trustDiff = (b.bid.providerTrustScore ?? 0) - (a.bid.providerTrustScore ?? 0);
      if (trustDiff !== 0) return trustDiff;
      return new Date(a.bid.createdAt).getTime() - new Date(b.bid.createdAt).getTime();
    });

  const hidden = normalized.filter((item) => item.isFinancialHidden);
  const l1Amount = revealed.length > 0 ? revealed[0].bid.bidAmount : null;

  const revealedRows: QuoteComparisonRow[] = revealed.map((item, idx) => {
    const amount = item.bid.bidAmount;
    const savingsVsBudgetInr = maxBudget > 0 ? maxBudget - amount : null;
    const savingsVsBudgetPct =
      maxBudget > 0 ? Number((((maxBudget - amount) / maxBudget) * 100).toFixed(1)) : null;
    const deltaVsL1Inr = l1Amount != null ? amount - l1Amount : null;
    const deltaVsL1Pct =
      l1Amount != null && l1Amount > 0
        ? Number((((amount - l1Amount) / l1Amount) * 100).toFixed(1))
        : null;
    const meta = providerMetaByBidId.get(item.bid.id);

    return {
      bid: item.bid,
      rankIndex: idx + 1,
      rankLabel: `L${idx + 1}`,
      isL1: idx === 0,
      isFinancialHidden: false,
      isIdentityMasked: item.isIdentityMasked,
      providerQuoteCount: meta?.count ?? 1,
      providerQuoteSequence: meta?.sequence ?? 1,
      isLatestFromProvider: meta?.isLatest ?? true,
      savingsVsBudgetInr,
      savingsVsBudgetPct,
      deltaVsL1Inr,
      deltaVsL1Pct,
    };
  });

  const hiddenRows: QuoteComparisonRow[] = hidden.map((item) => {
    const meta = providerMetaByBidId.get(item.bid.id);
    return {
      bid: item.bid,
      rankIndex: null,
      rankLabel: "Sealed",
      isL1: false,
      isFinancialHidden: true,
      isIdentityMasked: item.isIdentityMasked,
      providerQuoteCount: meta?.count ?? 1,
      providerQuoteSequence: meta?.sequence ?? 1,
      isLatestFromProvider: meta?.isLatest ?? true,
      savingsVsBudgetInr: null,
      savingsVsBudgetPct: null,
      deltaVsL1Inr: null,
      deltaVsL1Pct: null,
    };
  });

  return [...revealedRows, ...hiddenRows];
}

export function escapeCsvCell(val: string | number | null | undefined): string {
  if (val == null) return "";
  let s = String(val);
  if (typeof val === "string" && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function generateQuoteComparisonCsv(
  requirementTitle: string,
  maxBudget: number,
  rows: QuoteComparisonRow[]
): string {
  const header = [
    "Rank",
    "Supplier",
    "Quote Revision",
    "City",
    "KYC Status",
    "Trust Score",
    "Avg Rating",
    "Quoted Amount (INR)",
    "Max Budget (INR)",
    "Savings vs Budget (INR)",
    "Savings vs Budget (%)",
    "Delta vs L1 (INR)",
    "Estimated Completion",
    "Execution Mode",
    "Bid Status",
  ];

  const dataRows = rows.map((row) => [
    row.rankLabel,
    row.bid.providerName,
    row.isIdentityMasked
      ? "Sealed"
      : row.providerQuoteCount > 1
      ? `${row.isLatestFromProvider ? "Latest" : "Earlier"} (${row.providerQuoteSequence}/${row.providerQuoteCount})`
      : "Single Quote",
    row.isIdentityMasked ? "Masked" : row.bid.providerCity || "India",
    row.bid.providerIsVerified ? "Verified" : "Pending",
    row.bid.providerTrustScore ?? 0,
    row.bid.providerAvgRating != null ? row.bid.providerAvgRating.toFixed(1) : "N/A",
    row.isFinancialHidden ? "Sealed" : row.bid.bidAmount,
    maxBudget,
    row.savingsVsBudgetInr ?? "",
    row.savingsVsBudgetPct != null ? `${row.savingsVsBudgetPct}%` : "",
    row.deltaVsL1Inr ?? "",
    row.bid.estimatedCompletion,
    row.bid.executorType === "partial" ? "Subcontract / Partial" : "Self-Executing",
    row.bid.status,
  ]);

  return [
    ["Requirement", requirementTitle],
    header,
    ...dataRows,
  ]
    .map((line) => line.map(escapeCsvCell).join(","))
    .join("\n");
}

