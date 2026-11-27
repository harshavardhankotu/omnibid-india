import { Router, type IRouter } from "express";
import { and, avg, count, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  bidsTable,
  categoriesTable,
  db,
  negotiationsTable,
  requirementsTable,
  reviewsTable,
  usersTable,
} from "@omnibid/db";
import { requireAdmin, requireAuth } from "../middlewares/auth";
import { isAdminIdentity, SlidingWindowRateLimiter } from "../lib/security.js";
import { classifyGeminiError, GEMINI_COPILOT_MODEL } from "../lib/gemini.js";
import {
  analyzeSiteOrTenderDocument,
  generateBuyerBidComparisonBrief,
  generateContractorBidPitch,
  generateFounderGrowthDraft,
  generateNegotiationAssist,
  generateStructuredBoqDraft,
  sanitizeBidsForComparison,
  validateMultimodalAttachment,
  type NegotiationMessageInput,
} from "../lib/ai-copilot.js";

const router: IRouter = Router();

const aiCopilotLimiter = new SlidingWindowRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 25,
  keyPrefix: "ai-copilot",
});

const AttachmentSchema = z.object({
  mimeType: z.string().min(3).max(80),
  base64Data: z.string().min(10),
  fileName: z.string().max(140).optional(),
});

const BoqDraftBody = z
  .object({
    rawText: z.string().max(4000).optional().default(""),
    city: z.string().max(80).optional(),
    state: z.string().max(80).optional(),
    attachment: AttachmentSchema.optional(),
  })
  .refine(
    (v) => v.rawText.trim().length >= 8 || Boolean(v.attachment),
    { message: "Provide at least 8 characters of scope notes or attach a site photo / BOQ PDF." }
  );

const DocumentAnalyzeBody = z.object({
  attachment: AttachmentSchema,
  contextNote: z.string().max(600).optional(),
  requirementId: z.string().max(80).optional(),
});

const BidPitchBody = z.object({
  requirementId: z.string().min(1).max(80),
  roughNotes: z.string().min(6, "Enter a few rough notes about your team, rates, or timeline.").max(1200),
  targetLanguage: z.enum(["en", "te", "hi", "te-en"]).default("en"),
  quotedAmount: z.number().positive().optional(),
  estimatedCompletion: z.string().max(80).optional(),
  executorType: z.enum(["self", "partial"]).optional(),
});

const NegotiationAssistBody = z.object({
  mode: z.enum(["translate", "suggest_reply", "summarize_agreement"]),
  targetLanguage: z.enum(["en", "te", "hi"]).default("en"),
  providerId: z.string().max(80).optional(),
  userIntent: z.string().max(400).optional(),
});

const GrowthDraftBody = z.object({
  draftType: z.enum(["outreach", "case_study"]),
  segment: z.string().min(2).max(100),
  microMarket: z.string().min(2).max(100),
  channel: z.string().min(2).max(60),
  language: z.enum(["en", "te-en"]).default("en"),
  prospectNote: z.string().max(600).optional(),
  requirementId: z.string().max(80).optional(),
  landingOrigin: z.string().max(200).optional(),
});

/* ----------------------------------------------------------------------------
 * 1. POST /api/ai/boq-draft — Rough Scope (+ optional image/PDF) -> Structured BOQ
 * ---------------------------------------------------------------------------- */
router.post(
  "/ai/boq-draft",
  requireAuth,
  aiCopilotLimiter.middleware(),
  async (req, res): Promise<void> => {
    const parsed = BoqDraftBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid BOQ draft input" });
      return;
    }

    let validatedAttachment = null;
    if (parsed.data.attachment) {
      const check = validateMultimodalAttachment(parsed.data.attachment);
      if (check.valid === false) {
        res.status(400).json({ error: check.error });
        return;
      }
      validatedAttachment = check.attachment;
    }

    try {
      const categories = await db
        .select({ slug: categoriesTable.slug, name: categoriesTable.name })
        .from(categoriesTable);

      const draft = await generateStructuredBoqDraft({
        rawText: parsed.data.rawText,
        city: parsed.data.city,
        state: parsed.data.state,
        categories,
        attachment: validatedAttachment,
      });

      res.json({
        model: GEMINI_COPILOT_MODEL,
        generatedAt: new Date().toISOString(),
        draft,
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

/* ----------------------------------------------------------------------------
 * 2. POST /api/ai/document-analyze — Site Photo / Tender Document Analyzer
 * ---------------------------------------------------------------------------- */
router.post(
  "/ai/document-analyze",
  requireAuth,
  aiCopilotLimiter.middleware(),
  async (req, res): Promise<void> => {
    const parsed = DocumentAnalyzeBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid document upload" });
      return;
    }

    const check = validateMultimodalAttachment(parsed.data.attachment);
    if (check.valid === false) {
      res.status(400).json({ error: check.error });
      return;
    }

    try {
      let requirementTitle: string | undefined;
      let requirementDescription: string | undefined;

      if (parsed.data.requirementId) {
        const [requirement] = await db
          .select({
            title: requirementsTable.title,
            description: requirementsTable.description,
          })
          .from(requirementsTable)
          .where(eq(requirementsTable.id, parsed.data.requirementId));
        if (requirement) {
          requirementTitle = requirement.title;
          requirementDescription = requirement.description;
        }
      }

      const analysis = await analyzeSiteOrTenderDocument({
        attachment: check.attachment,
        contextNote: parsed.data.contextNote,
        requirementTitle,
        requirementDescription,
      });

      res.json({
        model: GEMINI_COPILOT_MODEL,
        generatedAt: new Date().toISOString(),
        fileName: check.attachment.fileName,
        analysis,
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

/* ----------------------------------------------------------------------------
 * 3. POST /api/ai/requirements/:requirementId/bid-comparison — Buyer Risk Brief
 * ---------------------------------------------------------------------------- */
router.post(
  "/ai/requirements/:requirementId/bid-comparison",
  requireAuth,
  aiCopilotLimiter.middleware(),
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

      const isAdminUser = isAdminIdentity(req.user);
      if (requirement.buyerId !== req.user!.userId && !isAdminUser) {
        res.status(403).json({ error: "Only the requirement buyer can run bid comparison briefs." });
        return;
      }

      const [category] = await db
        .select()
        .from(categoriesTable)
        .where(eq(categoriesTable.id, requirement.categoryId));

      const rawBids = await db
        .select()
        .from(bidsTable)
        .where(eq(bidsTable.requirementId, requirementId));

      const enrichedBids = await Promise.all(
        rawBids.map(async (b) => {
          const [provider] = await db
            .select()
            .from(usersTable)
            .where(eq(usersTable.id, b.providerId));
          const [reviewStats] = await db
            .select({ avg: avg(reviewsTable.rating), count: count() })
            .from(reviewsTable)
            .where(eq(reviewsTable.revieweeId, b.providerId));

          return {
            id: b.id,
            providerId: b.providerId,
            providerName: provider?.name ?? "Contractor",
            providerCity: provider?.city ?? null,
            providerTrustScore: provider?.trustScore ?? 0,
            providerIsVerified: provider?.isVerified ?? false,
            providerAvgRating: reviewStats?.avg ? Number(reviewStats.avg) : null,
            providerReviewCount: Number(reviewStats?.count ?? 0),
            bidAmount: Number(b.bidAmount),
            message: b.message,
            estimatedCompletion: b.estimatedCompletion,
            executorType: b.executorType,
            status: b.status,
            createdAt: b.createdAt,
          };
        })
      );

      const sanitized = sanitizeBidsForComparison({
        requirement: {
          status: requirement.status,
          bidType: requirement.bidType,
          auctionEndsAt: requirement.auctionEndsAt,
          customData: requirement.customData,
        },
        bids: enrichedBids,
        isAdminUser,
      });

      if (sanitized.visibleBids.length === 0) {
        res.status(400).json({
          error:
            sanitized.hiddenTwoEnvelopeCount > 0
              ? "Approve at least one Envelope A technical bid before comparing commercial prices."
              : "At least one active bid is required before generating a comparison brief.",
        });
        return;
      }

      const brief = await generateBuyerBidComparisonBrief({
        requirement: {
          title: requirement.title,
          description: requirement.description,
          city: requirement.city,
          state: requirement.state,
          maxBudgetInr: Number(requirement.maxBudget),
          categoryName: category?.name ?? "Civil Works",
        },
        sanitized,
      });

      res.json({
        model: GEMINI_COPILOT_MODEL,
        generatedAt: new Date().toISOString(),
        analyzedBidCount: sanitized.visibleBids.length,
        hiddenTwoEnvelopeCount: sanitized.hiddenTwoEnvelopeCount,
        identitiesMasked: sanitized.identitiesMasked,
        lowestBidInr: sanitized.lowestBidInr,
        averageBidInr: sanitized.averageBidInr,
        brief,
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

/* ----------------------------------------------------------------------------
 * 4. POST /api/ai/bid-pitch — Contractor Pitch Copilot (Telugu/Hindi/English)
 * ---------------------------------------------------------------------------- */
router.post(
  "/ai/bid-pitch",
  requireAuth,
  aiCopilotLimiter.middleware(),
  async (req, res): Promise<void> => {
    const parsed = BidPitchBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid pitch input" });
      return;
    }

    try {
      const [requirement] = await db
        .select()
        .from(requirementsTable)
        .where(eq(requirementsTable.id, parsed.data.requirementId));

      if (!requirement) {
        res.status(404).json({ error: "Requirement not found" });
        return;
      }

      const result = await generateContractorBidPitch({
        requirementTitle: requirement.title,
        requirementDescription: requirement.description,
        city: requirement.city,
        roughNotes: parsed.data.roughNotes,
        targetLanguage: parsed.data.targetLanguage,
        quotedAmountInr: parsed.data.quotedAmount,
        estimatedCompletion: parsed.data.estimatedCompletion,
        executorType: parsed.data.executorType,
      });

      res.json({
        model: GEMINI_COPILOT_MODEL,
        generatedAt: new Date().toISOString(),
        result,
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

/* ----------------------------------------------------------------------------
 * 5. POST /api/ai/negotiations/:requirementId/assist — Translator & Summarizer
 * ---------------------------------------------------------------------------- */
router.post(
  "/ai/negotiations/:requirementId/assist",
  requireAuth,
  aiCopilotLimiter.middleware(),
  async (req, res): Promise<void> => {
    const requirementId = Array.isArray(req.params.requirementId)
      ? req.params.requirementId[0]
      : req.params.requirementId;

    const parsed = NegotiationAssistBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid request" });
      return;
    }

    try {
      const [requirement] = await db
        .select()
        .from(requirementsTable)
        .where(eq(requirementsTable.id, requirementId));

      if (!requirement) {
        res.status(404).json({ error: "Requirement not found" });
        return;
      }

      const userId = req.user!.userId;
      const isBuyer = requirement.buyerId === userId;
      const buyerId = isBuyer ? userId : requirement.buyerId;
      const provId = isBuyer ? (parsed.data.providerId ?? "") : userId;

      if (!provId) {
        res.status(400).json({ error: "providerId is required to identify the negotiation thread." });
        return;
      }

      const [neg] = await db
        .select()
        .from(negotiationsTable)
        .where(
          and(
            eq(negotiationsTable.requirementId, requirementId),
            eq(negotiationsTable.buyerId, buyerId),
            eq(negotiationsTable.providerId, provId)
          )
        );

      if (!neg) {
        res.status(404).json({ error: "Negotiation thread not found or access denied." });
        return;
      }

      if (neg.buyerId !== userId && neg.providerId !== userId) {
        res.status(403).json({ error: "Forbidden: not a participant in this negotiation." });
        return;
      }

      const rawMessages = Array.isArray(neg.messages)
        ? (neg.messages as NegotiationMessageInput[])
        : [];

      if (rawMessages.length === 0 && parsed.data.mode !== "suggest_reply") {
        res.status(400).json({
          error: "Send at least one message in the negotiation thread before translating or summarizing.",
        });
        return;
      }

      const assist = await generateNegotiationAssist({
        mode: parsed.data.mode,
        targetLanguage: parsed.data.targetLanguage,
        callerRole: isBuyer ? "buyer" : "provider",
        requirementTitle: requirement.title,
        maxBudgetInr: Number(requirement.maxBudget),
        counterOfferAmount: neg.counterOfferAmount ? Number(neg.counterOfferAmount) : null,
        counterOfferStatus: neg.counterOfferStatus,
        messages: rawMessages,
        userIntent: parsed.data.userIntent,
      });

      res.json({
        model: GEMINI_COPILOT_MODEL,
        generatedAt: new Date().toISOString(),
        assist,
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

/* ----------------------------------------------------------------------------
 * 6. POST /api/ai/growth/draft — Founder Outreach & Case-Study Drafter (Admin)
 * ---------------------------------------------------------------------------- */
router.get(
  "/ai/growth/case-candidates",
  requireAuth,
  requireAdmin,
  async (_req, res): Promise<void> => {
    try {
      const reqs = await db
        .select()
        .from(requirementsTable)
        .orderBy(desc(requirementsTable.createdAt))
        .limit(20);
      const cats = await db.select().from(categoriesTable);
      const catById = new Map(cats.map((c) => [c.id, c.name]));

      const items = await Promise.all(
        reqs.map(async (r) => {
          const bids = await db
            .select({ bidAmount: bidsTable.bidAmount, status: bidsTable.status })
            .from(bidsTable)
            .where(eq(bidsTable.requirementId, r.id));
          const activeAmounts = bids
            .filter((b) => b.status !== "withdrawn" && Number(b.bidAmount) > 0)
            .map((b) => Number(b.bidAmount));
          return {
            id: r.id,
            title: r.title,
            city: r.city,
            categoryName: catById.get(r.categoryId) ?? "Civil Works",
            maxBudgetInr: Number(r.maxBudget),
            bidCount: activeAmounts.length,
            lowestBidInr: activeAmounts.length > 0 ? Math.min(...activeAmounts) : null,
            status: r.status,
          };
        })
      );

      res.json({ candidates: items });
    } catch {
      res.status(500).json({ error: "Failed to load case-study candidates" });
    }
  }
);

router.post(
  "/ai/growth/draft",
  requireAuth,
  requireAdmin,
  aiCopilotLimiter.middleware(),
  async (req, res): Promise<void> => {
    const parsed = GrowthDraftBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid draft input" });
      return;
    }

    try {
      let realCaseMetrics: {
        categoryName: string;
        city: string;
        maxBudgetInr: number;
        bidCount: number;
        lowestBidInr: number | null;
        status: string;
      } | null = null;

      if (parsed.data.requirementId) {
        const [requirement] = await db
          .select()
          .from(requirementsTable)
          .where(eq(requirementsTable.id, parsed.data.requirementId));

        if (requirement) {
          const [category] = await db
            .select()
            .from(categoriesTable)
            .where(eq(categoriesTable.id, requirement.categoryId));
          const bids = await db
            .select({ bidAmount: bidsTable.bidAmount, status: bidsTable.status })
            .from(bidsTable)
            .where(eq(bidsTable.requirementId, requirement.id));
          const activeAmounts = bids
            .filter((b) => b.status !== "withdrawn" && Number(b.bidAmount) > 0)
            .map((b) => Number(b.bidAmount));

          realCaseMetrics = {
            categoryName: category?.name ?? "Civil Works",
            city: requirement.city,
            maxBudgetInr: Number(requirement.maxBudget),
            bidCount: activeAmounts.length,
            lowestBidInr: activeAmounts.length > 0 ? Math.min(...activeAmounts) : null,
            status: requirement.status,
          };
        }
      }

      const rawOrigin = parsed.data.landingOrigin?.trim() || "https://omnibid.in";
      const safeOrigin = /^https?:\/\//i.test(rawOrigin) ? rawOrigin.replace(/\/+$/, "") : "https://omnibid.in";
      const landingUrl = `${safeOrigin}/hyderabad-civil-works?utm_source=${encodeURIComponent(
        parsed.data.channel.toLowerCase().replace(/\s+/g, "_")
      )}&utm_medium=founder_ai_draft&utm_campaign=hyd_civil_pilot`;

      const draft = await generateFounderGrowthDraft({
        draftType: parsed.data.draftType,
        segment: parsed.data.segment,
        microMarket: parsed.data.microMarket,
        channel: parsed.data.channel,
        language: parsed.data.language,
        prospectNote: parsed.data.prospectNote,
        landingUrl,
        realCaseMetrics,
      });

      res.json({
        model: GEMINI_COPILOT_MODEL,
        generatedAt: new Date().toISOString(),
        draft,
        groundedMetrics: realCaseMetrics,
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
