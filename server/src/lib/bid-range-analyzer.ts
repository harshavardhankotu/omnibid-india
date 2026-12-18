import { ThinkingLevel, Type } from "@google/genai";
import {
  computeRequiredDecrementPaise,
  extractAuctionRules,
  extractBoqItems,
} from "./auction-integrity.js";
import {
  createGeminiClient,
  GEMINI_BID_SUGGESTION_MODEL,
  parseGeminiJson,
  withGeminiRetry,
} from "./gemini.js";

export interface RequirementRecordForAnalysis {
  id: string;
  title: string;
  description: string;
  categoryId: string;
  city: string | null;
  state: string | null;
  maxBudget: number;
  bidType: string;
  auctionType?: string;
  sealedRevealed?: boolean;
  customData: unknown;
}

export interface CategoryRecordForAnalysis {
  id: string;
  name: string;
  slug: string;
  priceFloor: number | null;
}

export interface BidRecordForAnalysis {
  id: string;
  requirementId: string;
  providerId: string;
  bidAmount: number;
  status: string;
  createdAt: Date | string;
}

export interface PastBidSummary {
  visibleBidCount: number;
  hiddenSealedBidCount: number;
  lowestBidInr: number | null;
  averageBidInr: number | null;
  medianBidInr: number | null;
  highestBidInr: number | null;
  downwardTrendPct: number | null;
  requiredDecrementInr: number;
  maxAllowedNextL1Inr: number | null;
  bidTimelineInr: number[];
}

export interface HyderabadMarketBenchmark {
  categoryName: string;
  marketScope:
    | "hyderabad_exact_category"
    | "hyderabad_civil_cluster"
    | "category_wide_fallback"
    | "no_historical_samples";
  scopeLabel: string;
  sampleRequirementsCount: number;
  sampleBidsCount: number;
  marketAverageBidInr: number | null;
  marketMedianBidInr: number | null;
  averageDiscountBelowBudgetPct: number | null;
  budgetScaledMarketEstimateInr: number | null;
}

export interface BidAnalysisSnapshot {
  requirement: {
    id: string;
    title: string;
    description: string;
    city: string;
    state: string;
    categoryName: string;
    categorySlug: string;
    maxBudgetInr: number;
    priceFloorInr: number | null;
    bidType: string;
    boqItemCount: number;
  };
  pastBids: PastBidSummary;
  hyderabadMarket: HyderabadMarketBenchmark;
}

export interface AiBidRangeSuggestion {
  suggestedMinInr: number;
  suggestedOptimalInr: number;
  suggestedMaxInr: number;
  optimalPctOfBudget: number;
  vsHyderabadMarketPct: number | null;
  confidenceLevel: "high" | "medium" | "low";
  strategyHeadline: string;
  rationale: string;
  keyFactors: string[];
}

export function isHyderabadTelanganaLocation(
  city?: string | null,
  state?: string | null
): boolean {
  const combined = `${city ?? ""} ${state ?? ""}`.toLowerCase();
  return (
    combined.includes("hyderabad") ||
    combined.includes("secunderabad") ||
    combined.includes("telangana") ||
    combined.includes("cyberabad") ||
    combined.includes("rangareddy") ||
    combined.includes("medchal") ||
    combined.includes("sangareddy") ||
    combined.includes("patancheru") ||
    combined.includes("gachibowli") ||
    combined.includes("miyapur") ||
    combined.includes("kukatpally") ||
    combined.includes("madhapur") ||
    combined.includes("shamshabad") ||
    combined.includes("uppal")
  );
}

function isCivilCategoryText(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("civil") ||
    lower.includes("construct") ||
    lower.includes("rcc") ||
    lower.includes("masonry") ||
    lower.includes("waterproof") ||
    lower.includes("plumb") ||
    lower.includes("steel") ||
    lower.includes("infra") ||
    lower.includes("building") ||
    lower.includes("road") ||
    lower.includes("contractor") ||
    lower.includes("floor")
  );
}

function computeIntegerMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return Math.round(sorted[mid]);
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function computeIntegerMean(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Math.round(sum / values.length);
}

export function analyzeRequirementAndHyderabadMarket(input: {
  requirement: RequirementRecordForAnalysis;
  category: CategoryRecordForAnalysis | null;
  requirementBids: BidRecordForAnalysis[];
  allRequirements: RequirementRecordForAnalysis[];
  allBids: BidRecordForAnalysis[];
  allCategories: CategoryRecordForAnalysis[];
  requesterUserId: string;
}): BidAnalysisSnapshot {
  const {
    requirement,
    category,
    requirementBids,
    allRequirements,
    allBids,
    allCategories,
    requesterUserId,
  } = input;

  const maxBudgetInr = Math.max(1, Math.round(Number(requirement.maxBudget) || 0));
  const priceFloorInr =
    category?.priceFloor && Number(category.priceFloor) > 0
      ? Math.round(Number(category.priceFloor))
      : null;

  const rules = extractAuctionRules(requirement.customData);
  const boqItems = extractBoqItems(requirement.customData);
  const isTwoEnvelope = requirement.bidType === "two_envelope";
  const isSealedUnrevealed =
    requirement.auctionType === "sealed" && !Boolean(requirement.sealedRevealed);

  // 1. Analyze target requirement's past bids (strictly excluding withdrawn, sealed, & unapproved envelopes)
  const activeReqBids = requirementBids
    .filter((b) => b.status !== "withdrawn" && Number(b.bidAmount) > 0)
    .sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );

  let hiddenSealedBidCount = 0;
  const visibleBids = activeReqBids.filter((b) => {
    const isMyBid = b.providerId === requesterUserId;
    const isVisibleEnvelope =
      (!isTwoEnvelope ||
        isMyBid ||
        b.status === "envelope_a_approved" ||
        b.status === "accepted") &&
      (!isSealedUnrevealed || isMyBid);
    if (!isVisibleEnvelope) {
      hiddenSealedBidCount += 1;
      return false;
    }
    return true;
  });

  const timelineAmounts = visibleBids.map((b) => Math.round(Number(b.bidAmount)));
  const lowestBidInr = timelineAmounts.length > 0 ? Math.min(...timelineAmounts) : null;
  const highestBidInr = timelineAmounts.length > 0 ? Math.max(...timelineAmounts) : null;
  const averageBidInr = computeIntegerMean(timelineAmounts);
  const medianBidInr = computeIntegerMedian(timelineAmounts);

  let downwardTrendPct: number | null = null;
  if (timelineAmounts.length >= 2 && timelineAmounts[0] > 0) {
    const first = timelineAmounts[0];
    const last = timelineAmounts[timelineAmounts.length - 1];
    downwardTrendPct = Math.round(((first - last) / first) * 1000) / 10;
  }

  const requiredDecrementInr =
    lowestBidInr && lowestBidInr > 0
      ? Math.round(computeRequiredDecrementPaise(lowestBidInr, rules) / 100)
      : 0;

  const maxAllowedNextL1Inr =
    lowestBidInr && lowestBidInr > 0
      ? Math.max(
          priceFloorInr ?? 1,
          lowestBidInr - (requiredDecrementInr > 0 ? requiredDecrementInr : 1)
        )
      : null;

  // 2. Compute Hyderabad civil work category market average from comparable persisted bids
  const categoryMap = new Map<string, CategoryRecordForAnalysis>();
  for (const c of allCategories) {
    categoryMap.set(c.id, c);
  }

  const bidsByReqId = new Map<string, BidRecordForAnalysis[]>();
  for (const b of allBids) {
    if (b.status === "withdrawn" || Number(b.bidAmount) <= 0) continue;
    const arr = bidsByReqId.get(b.requirementId) ?? [];
    arr.push(b);
    bidsByReqId.set(b.requirementId, arr);
  }

  const targetCategoryName = category?.name || "Civil Works & Construction";
  const targetCategorySlug = category?.slug || "construction";

  const collectSamples = (
    reqs: RequirementRecordForAnalysis[]
  ): {
    reqCount: number;
    bidAmounts: number[];
    ratioBpsList: number[];
  } => {
    const bidAmounts: number[] = [];
    const ratioBpsList: number[] = [];
    let reqWithBidsCount = 0;

    for (const r of reqs) {
      if (r.auctionType === "sealed" && !Boolean(r.sealedRevealed)) {
        continue;
      }
      const rBudget = Math.round(Number(r.maxBudget) || 0);
      const rBids = (bidsByReqId.get(r.id) ?? []).filter((b) => {
        if (r.bidType === "two_envelope") {
          return b.status === "envelope_a_approved" || b.status === "accepted";
        }
        return true;
      });
      if (rBids.length === 0) continue;
      reqWithBidsCount += 1;

      for (const b of rBids) {
        const amt = Math.round(Number(b.bidAmount));
        if (amt <= 0) continue;
        bidAmounts.push(amt);
        if (rBudget > 0) {
          const ratioBps = Math.round((amt * 10000) / rBudget);
          if (ratioBps >= 3000 && ratioBps <= 12000) {
            ratioBpsList.push(ratioBps);
          }
        }
      }
    }

    return { reqCount: reqWithBidsCount, bidAmounts, ratioBpsList };
  };

  // Tier A: Exact category in Hyderabad / Telangana
  const hyderabadExactReqs = allRequirements.filter(
    (r) =>
      r.categoryId === requirement.categoryId &&
      isHyderabadTelanganaLocation(r.city, r.state)
  );
  const tierA = collectSamples(hyderabadExactReqs);

  // Tier B: Broader Hyderabad / Telangana civil works cluster
  const hyderabadCivilReqs = allRequirements.filter((r) => {
    if (!isHyderabadTelanganaLocation(r.city, r.state)) return false;
    const rCat = categoryMap.get(r.categoryId);
    return (
      r.categoryId === requirement.categoryId ||
      isCivilCategoryText(`${rCat?.name ?? ""} ${rCat?.slug ?? ""} ${r.title}`)
    );
  });
  const tierB = collectSamples(hyderabadCivilReqs);

  // Tier C: Same category across India fallback
  const sameCategoryAllReqs = allRequirements.filter(
    (r) => r.categoryId === requirement.categoryId
  );
  const tierC = collectSamples(sameCategoryAllReqs);

  let marketScope: HyderabadMarketBenchmark["marketScope"] = "no_historical_samples";
  let scopeLabel = `No comparable bids yet for ${targetCategoryName} in Hyderabad`;
  let chosen = tierA;

  if (tierA.bidAmounts.length > 0) {
    marketScope = "hyderabad_exact_category";
    scopeLabel = `${targetCategoryName} in Hyderabad / Telangana`;
    chosen = tierA;
  } else if (tierB.bidAmounts.length > 0) {
    marketScope = "hyderabad_civil_cluster";
    scopeLabel = `Hyderabad / Telangana Civil Works Cluster`;
    chosen = tierB;
  } else if (tierC.bidAmounts.length > 0) {
    marketScope = "category_wide_fallback";
    scopeLabel = `${targetCategoryName} (All-Region Benchmark — limited Hyderabad samples)`;
    chosen = tierC;
  }

  const marketAverageBidInr = computeIntegerMean(chosen.bidAmounts);
  const marketMedianBidInr = computeIntegerMedian(chosen.bidAmounts);
  const meanRatioBps = computeIntegerMean(chosen.ratioBpsList);
  const averageDiscountBelowBudgetPct =
    meanRatioBps !== null
      ? Math.round(((10000 - meanRatioBps) / 100) * 10) / 10
      : null;
  const budgetScaledMarketEstimateInr =
    meanRatioBps !== null ? Math.round((maxBudgetInr * meanRatioBps) / 10000) : null;

  return {
    requirement: {
      id: requirement.id,
      title: requirement.title,
      description: requirement.description.slice(0, 600),
      city: requirement.city || "Hyderabad",
      state: requirement.state || "Telangana",
      categoryName: targetCategoryName,
      categorySlug: targetCategorySlug,
      maxBudgetInr,
      priceFloorInr,
      bidType: requirement.bidType,
      boqItemCount: boqItems.length,
    },
    pastBids: {
      visibleBidCount: visibleBids.length,
      hiddenSealedBidCount,
      lowestBidInr,
      averageBidInr,
      medianBidInr,
      highestBidInr,
      downwardTrendPct,
      requiredDecrementInr,
      maxAllowedNextL1Inr,
      bidTimelineInr: timelineAmounts.slice(-10),
    },
    hyderabadMarket: {
      categoryName: targetCategoryName,
      marketScope,
      scopeLabel,
      sampleRequirementsCount: chosen.reqCount,
      sampleBidsCount: chosen.bidAmounts.length,
      marketAverageBidInr,
      marketMedianBidInr,
      averageDiscountBelowBudgetPct,
      budgetScaledMarketEstimateInr,
    },
  };
}

/**
 * Clamps and validates AI-produced INR bounds against hard auction invariants:
 * - Positive integer rupees
 * - Respects category priceFloorInr (never below floor)
 * - Respects maxBudgetInr (never above buyer max budget)
 * - Enforces suggestedMinInr <= suggestedOptimalInr <= suggestedMaxInr
 */
export function clampSuggestedBidRange(
  raw: {
    suggestedMinInr: number;
    suggestedOptimalInr: number;
    suggestedMaxInr: number;
    confidenceLevel: string;
    strategyHeadline: string;
    rationale: string;
    keyFactors: string[];
  },
  snapshot: BidAnalysisSnapshot
): AiBidRangeSuggestion {
  const maxBudget = Math.max(1, snapshot.requirement.maxBudgetInr);
  const hardFloor = Math.min(
    maxBudget,
    Math.max(1, snapshot.requirement.priceFloorInr ?? 1)
  );

  const clampVal = (v: number): number => {
    const rounded = Number.isFinite(v) ? Math.round(v) : Math.round(maxBudget * 0.85);
    return Math.max(hardFloor, Math.min(maxBudget, rounded));
  };

  let minInr = clampVal(raw.suggestedMinInr);
  let optInr = clampVal(raw.suggestedOptimalInr);
  let maxInr = clampVal(raw.suggestedMaxInr);

  const ordered = [minInr, optInr, maxInr].sort((a, b) => a - b);
  minInr = ordered[0];
  optInr = ordered[1];
  maxInr = ordered[2];

  const optimalPctOfBudget = Math.round((optInr / maxBudget) * 1000) / 10;

  const marketRef =
    snapshot.hyderabadMarket.budgetScaledMarketEstimateInr ??
    snapshot.hyderabadMarket.marketAverageBidInr;
  const vsHyderabadMarketPct =
    marketRef && marketRef > 0
      ? Math.round(((optInr - marketRef) / marketRef) * 1000) / 10
      : null;

  const normalizedConfidence: "high" | "medium" | "low" =
    raw.confidenceLevel === "high" ||
    raw.confidenceLevel === "medium" ||
    raw.confidenceLevel === "low"
      ? raw.confidenceLevel
      : snapshot.pastBids.visibleBidCount >= 3 &&
          snapshot.hyderabadMarket.sampleBidsCount >= 3
        ? "high"
        : snapshot.pastBids.visibleBidCount >= 1 ||
            snapshot.hyderabadMarket.sampleBidsCount >= 1
          ? "medium"
          : "low";

  return {
    suggestedMinInr: minInr,
    suggestedOptimalInr: optInr,
    suggestedMaxInr: maxInr,
    optimalPctOfBudget,
    vsHyderabadMarketPct,
    confidenceLevel: normalizedConfidence,
    strategyHeadline: (raw.strategyHeadline || "Balanced competitive bid target").slice(0, 140),
    rationale: (raw.rationale || "").slice(0, 600),
    keyFactors: (Array.isArray(raw.keyFactors) ? raw.keyFactors : [])
      .map((f) => String(f).trim())
      .filter(Boolean)
      .slice(0, 4),
  };
}

export async function generateAiBidRangeSuggestion(
  snapshot: BidAnalysisSnapshot
): Promise<AiBidRangeSuggestion> {
  const ai = createGeminiClient();

  const prompt = [
    "Analyze this reverse-auction requirement and provide a realistic, integer-INR suggested bid range for a civil works contractor.",
    "Ground your recommendation strictly in the provided past bids on this requirement and the Hyderabad/Telangana category market average.",
    "Respect the buyer's maxBudgetInr ceiling, any category priceFloorInr, and the minimum L1 decrement rule (maxAllowedNextL1Inr) when past bids exist.",
    "Do not invent external facts or fake guarantees. Keep the strategyHeadline under 18 words, rationale to 2-3 clear sentences, and provide 3-4 concise keyFactors.",
    "",
    "DATA SNAPSHOT (JSON):",
    JSON.stringify(snapshot, null, 2),
  ].join("\n");

  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_BID_SUGGESTION_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          "You are a senior Indian civil-works procurement pricing analyst specializing in Hyderabad & Telangana B2B reverse auctions. Output strictly valid JSON matching the schema with integer INR amounts (no decimals).",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            suggestedMinInr: {
              type: Type.INTEGER,
              description: "Aggressive competitive lower-bound bid in whole INR",
            },
            suggestedOptimalInr: {
              type: Type.INTEGER,
              description: "Recommended target bid in whole INR balancing win rate and margin",
            },
            suggestedMaxInr: {
              type: Type.INTEGER,
              description: "Safe upper competitive bid ceiling in whole INR",
            },
            confidenceLevel: {
              type: Type.STRING,
              enum: ["high", "medium", "low"],
              description: "One of: high, medium, low",
            },
            strategyHeadline: {
              type: Type.STRING,
              description: "One crisp sentence summarizing the bidding strategy",
            },
            rationale: {
              type: Type.STRING,
              description:
                "2-3 clear sentences explaining how the requirement's past bids and Hyderabad category market average shaped this range",
            },
            keyFactors: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: "3-4 short bullet factors behind the suggested range",
            },
          },
          required: [
            "suggestedMinInr",
            "suggestedOptimalInr",
            "suggestedMaxInr",
            "confidenceLevel",
            "strategyHeadline",
            "rationale",
            "keyFactors",
          ],
        },
      },
    })
  );

  const parsed = parseGeminiJson<{
    suggestedMinInr: number;
    suggestedOptimalInr: number;
    suggestedMaxInr: number;
    confidenceLevel: string;
    strategyHeadline: string;
    rationale: string;
    keyFactors: string[];
  }>(response, "AI pricing model");

  return clampSuggestedBidRange(parsed, snapshot);
}
