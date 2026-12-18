import { ThinkingLevel, Type } from "@google/genai";
import { db } from "../db/connection.js";
import { requirements, bids, users } from "../db/schema.js";
import { eq } from "drizzle-orm";
import {
  createGeminiClient,
  GEMINI_COPILOT_MODEL,
  GeminiServiceError,
  parseGeminiJson,
  withGeminiRetry,
} from "../lib/gemini.js";

export interface SmartMatchResponse {
  recommendedBidId: string;
  confidenceScore: number;
  reasoningSummary: string;
  riskFactors: string[];
}

export class GeminiService {
  /**
   * Deterministic scoring calculation based on price competitiveness, KYC verification,
   * milestone structure, and technical scope alignment.
   */
  static computeHeuristicScore(params: {
    budget: number;
    bidAmount: number;
    kycStatus?: string;
    milestoneCount?: number;
    proposalText?: string;
    customData?: any;
  }): { score: number; confidence: number; reason: string } {
    const { budget, bidAmount, kycStatus = "verified", milestoneCount = 1, proposalText = "", customData = {} } = params;
    let score = 50;

    // Price ratio score
    if (bidAmount <= budget) {
      score += Math.min(30, ((budget - bidAmount) / budget) * 50);
    } else {
      score -= ((bidAmount - budget) / budget) * 40;
    }

    if (kycStatus === "verified") score += 15;
    if (milestoneCount >= 2) score += 5;

    const customDataStr = JSON.stringify(customData).toLowerCase();
    const proposalLower = proposalText.toLowerCase();
    if (customDataStr.includes("steel") && proposalLower.includes("steel")) score += 10;
    if (customDataStr.includes("kubernetes") && proposalLower.includes("cloud")) score += 10;

    return {
      score: Math.round(score * 10) / 10,
      confidence: 0.88,
      reason: `Bid of Rs. ${bidAmount} vs target Rs. ${budget} (KYC: ${kycStatus}, Milestones: ${milestoneCount})`,
    };
  }

  /**
   * Evaluates bids against requirement metadata using @google/genai (gemini-4-hydrogen)
   * with strict structured JSON schema output.
   */
  static async evaluateSmartMatch(requirementId: string): Promise<SmartMatchResponse> {
    const [req] = await db.select().from(requirements).where(eq(requirements.id, requirementId)).limit(1);
    if (!req) {
      throw new Error("Requirement not found");
    }

    const bidList = await db
      .select({
        bid: bids,
        provider: users,
      })
      .from(bids)
      .leftJoin(users, eq(bids.providerId, users.id))
      .where(eq(bids.requirementId, requirementId));

    if (!bidList || bidList.length === 0) {
      throw new Error("No bids found for this requirement to evaluate");
    }

    const ai = createGeminiClient();
    const candidatePayload = {
      requirement: {
        title: req.title,
        sector: req.sector,
        budgetInr: req.budget ?? req.maxBudget,
        timeline: req.timeline,
        customData: req.customData,
      },
      candidateBids: bidList.map((b, i) => ({
        index: i + 1,
        bidId: b.bid.id,
        providerName: b.provider?.name ?? "Contractor",
        kycStatus: b.provider?.kycStatus ?? "pending",
        city: b.provider?.city ?? "",
        proposalText: b.bid.proposalText ?? b.bid.message,
        bidAmountInr: b.bid.bidAmount,
        milestoneCount: b.bid.milestoneCount,
      })),
    };

    const response = await withGeminiRetry(() =>
      ai.models.generateContent({
        model: GEMINI_COPILOT_MODEL,
        contents: `Evaluate the following B2B procurement requirement and candidate bids, then select the best value-for-money, technically compliant bid.\n\n${JSON.stringify(candidatePayload, null, 2)}`,
        config: {
          systemInstruction:
            "You are an Indian B2B procurement and technical contract evaluator for OmniBid India. Select one recommendedBidId strictly from the candidateBids array, return a confidenceScore between 0.0 and 1.0, a concise 2-3 sentence reasoningSummary, and 1-4 concrete riskFactors.",
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              recommendedBidId: {
                type: Type.STRING,
                description: "Exact bidId from candidateBids offering the best value and compliance.",
              },
              confidenceScore: {
                type: Type.NUMBER,
                description: "Confidence score from 0.0 to 1.0.",
              },
              reasoningSummary: {
                type: Type.STRING,
                description: "2-3 concise sentences explaining cost, timeline, and technical alignment.",
              },
              riskFactors: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: "Key execution or commercial risks to verify before award.",
              },
            },
            required: ["recommendedBidId", "confidenceScore", "reasoningSummary", "riskFactors"],
          },
        },
      })
    );

    const parsed = parseGeminiJson<Partial<SmartMatchResponse>>(response, "Smart Match");
    const validIds = new Set(bidList.map((b) => b.bid.id));
    if (!parsed.recommendedBidId || !validIds.has(parsed.recommendedBidId)) {
      throw new GeminiServiceError(
        "Smart Match returned a bid identifier outside the active candidate list. Please retry.",
        502,
        "GEMINI_INVALID_SELECTION"
      );
    }

    const numericConfidence = Number(parsed.confidenceScore);
    const confidenceScore = Number.isFinite(numericConfidence)
      ? Math.max(0, Math.min(1, Math.round(numericConfidence * 100) / 100))
      : 0.85;

    return {
      recommendedBidId: parsed.recommendedBidId,
      confidenceScore,
      reasoningSummary: String(parsed.reasoningSummary ?? "").trim(),
      riskFactors: Array.isArray(parsed.riskFactors)
        ? parsed.riskFactors.map((r) => String(r ?? "").trim()).filter(Boolean).slice(0, 5)
        : [],
    };
  }
}
