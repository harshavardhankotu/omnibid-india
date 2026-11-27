import { describe, expect, it } from "vitest";
import {
  MAX_ATTACHMENT_BYTES,
  normalizeBidPitch,
  normalizeBoqDraft,
  normalizeDocumentAnalysis,
  sanitizeBidsForComparison,
  validateMultimodalAttachment,
} from "../../server/src/lib/ai-copilot";
import { GeminiServiceError, parseGeminiJson } from "../../server/src/lib/gemini";

describe("AI Copilot Suite — Validation, Privacy & Normalization", () => {
  describe("validateMultimodalAttachment", () => {
    it("accepts valid PNG/JPEG/WebP/PDF base64 payloads and sanitizes fileName", () => {
      const sample = Buffer.from("fake-image-bytes").toString("base64");
      const res = validateMultimodalAttachment({
        mimeType: "image/png",
        base64Data: `data:image/png;base64,${sample}`,
        fileName: "../../site<photo>1.png",
      });
      expect(res.valid).toBe(true);
      if (res.valid) {
        expect(res.attachment.mimeType).toBe("image/png");
        expect(res.attachment.base64Data).toBe(sample);
        expect(res.attachment.byteLength).toBe(16);
        expect(res.attachment.fileName).not.toContain("/");
        expect(res.attachment.fileName).not.toContain("<");
      }
    });

    it("rejects unsafe MIME types such as SVG or HTML", () => {
      const sample = Buffer.from("<svg></svg>").toString("base64");
      const res = validateMultimodalAttachment({
        mimeType: "image/svg+xml",
        base64Data: sample,
        fileName: "payload.svg",
      });
      expect(res.valid).toBe(false);
    });

    it("rejects payloads exceeding 4 MB decoded size", () => {
      const oversized = Buffer.alloc(MAX_ATTACHMENT_BYTES + 128, 65).toString("base64");
      const res = validateMultimodalAttachment({
        mimeType: "application/pdf",
        base64Data: oversized,
        fileName: "huge-tender.pdf",
      });
      expect(res.valid).toBe(false);
    });

    it("rejects malformed base64 payloads", () => {
      const res = validateMultimodalAttachment({
        mimeType: "image/jpeg",
        base64Data: "not-valid-base64!!!",
      });
      expect(res.valid).toBe(false);
    });
  });

  describe("sanitizeBidsForComparison", () => {
    const futureEndsAt = new Date(Date.now() + 3600_000).toISOString();

    const sampleBids = [
      {
        id: "b1",
        providerId: "p1",
        providerName: "Sri Balaji Infra",
        providerCity: "Hyderabad",
        providerTrustScore: 88,
        providerIsVerified: true,
        providerAvgRating: 4.7,
        providerReviewCount: 12,
        bidAmount: 200000,
        message: "Complete waterproofing with Fosroc brushbond.",
        estimatedCompletion: "Within 24 hours",
        executorType: "self",
        status: "active",
        createdAt: "2026-11-26T10:00:00Z",
      },
      {
        id: "b2",
        providerId: "p2",
        providerName: "Deccan Builders",
        providerCity: "Hyderabad",
        providerTrustScore: 72,
        providerIsVerified: false,
        providerAvgRating: 4.1,
        providerReviewCount: 3,
        bidAmount: 100000,
        message: "Low quote labour only.",
        estimatedCompletion: "Tomorrow morning",
        executorType: "partial",
        status: "active",
        createdAt: "2026-11-26T10:15:00Z",
      },
      {
        id: "b3",
        providerId: "p3",
        providerName: "Withdrawn Contractor",
        providerCity: "Hyderabad",
        providerTrustScore: 50,
        providerIsVerified: false,
        providerAvgRating: null,
        providerReviewCount: 0,
        bidAmount: 90000,
        message: "Withdrawn",
        estimatedCompletion: "Within 2 days",
        executorType: "self",
        status: "withdrawn",
        createdAt: "2026-11-26T10:20:00Z",
      },
    ];

    it("masks bidder identities during live sealed auctions and flags abnormally low quotes", () => {
      const result = sanitizeBidsForComparison({
        requirement: {
          status: "open",
          bidType: "standard",
          auctionEndsAt: futureEndsAt,
          customData: {
            __auctionRules: {
              sealedLiveIdentities: true,
            },
          },
        },
        bids: sampleBids,
        isAdminUser: false,
      });

      expect(result.identitiesMasked).toBe(true);
      expect(result.visibleBids).toHaveLength(2);
      expect(result.visibleBids.map((b) => b.label)).not.toContain("Sri Balaji Infra");
      expect(result.visibleBids.map((b) => b.label)).not.toContain("Deccan Builders");
      expect(result.lowestBidInr).toBe(100000);
      expect(result.averageBidInr).toBe(150000);
      expect(result.visibleBids[0].isAbnormallyLow).toBe(true);
      expect(result.visibleBids[1].isAbnormallyLow).toBe(false);
    });

    it("excludes unapproved two-envelope commercial bids for non-admin buyers", () => {
      const twoEnvBids = [
        { ...sampleBids[0], status: "envelope_a_pending" },
        { ...sampleBids[1], status: "envelope_a_approved" },
      ];

      const buyerView = sanitizeBidsForComparison({
        requirement: {
          status: "open",
          bidType: "two_envelope",
          auctionEndsAt: futureEndsAt,
          customData: {},
        },
        bids: twoEnvBids,
        isAdminUser: false,
      });

      expect(buyerView.hiddenTwoEnvelopeCount).toBe(1);
      expect(buyerView.visibleBids).toHaveLength(1);
      expect(buyerView.visibleBids[0].label).toBe("Deccan Builders");
    });
  });

  describe("normalizeBoqDraft", () => {
    it("normalizes milestone percentages to 100%, clamps deadlines, and matches civil category slug", () => {
      const normalized = normalizeBoqDraft(
        {
          title: "Terrace Waterproofing in Kondapur",
          description: "1800 sqft terrace waterproofing with elastomeric coat.",
          categorySlug: "unknown-slug",
          city: "Hyderabad",
          state: "Telangana",
          maxBudget: 240000,
          deadlineHours: 19,
          boqItems: [
            { description: "Surface cleaning & crack filling", unit: "Sqft", quantity: 1800, targetUnitRateInr: 35 },
            { description: "2-coat elastomeric waterproofing", unit: "Sqft", quantity: 1800, targetUnitRateInr: 90 },
          ],
          milestones: [
            { title: "Mobilization", percentage: 20 },
            { title: "Execution", percentage: 30 },
            { title: "Handover", percentage: 30 },
          ],
          missingClarifications: ["Confirm Dr. Fixit vs Fosroc brand"],
          assumptions: ["Water and electricity provided by society"],
        },
        ["it-software", "civil-construction", "logistics"]
      );

      expect(normalized.categorySlug).toBe("civil-construction");
      expect(normalized.deadlineHours).toBe(24);
      const sum = normalized.milestones.reduce((s, m) => s + m.percentage, 0);
      expect(sum).toBe(100);
      expect(normalized.boqItems).toHaveLength(2);
    });
  });

  describe("normalizeBidPitch & normalizeDocumentAnalysis", () => {
    it("enforces pitch length <= 480 characters to fit inside the 500-char UI field", () => {
      const longPitch = "Experienced Hyderabad civil waterproofing crew ready to start immediately. ".repeat(12);
      const normalized = normalizeBidPitch({
        pitch: longPitch,
        keyInclusions: ["Material included", "Site cleaning"],
        clarificationsToAsk: ["Water tank shifting"],
        suggestedTimelineNote: "10 working days",
        detectedInputLanguage: "Telugu-English",
      });

      expect(normalized.pitch.length).toBeLessThanOrEqual(480);
      expect(normalized.keyInclusions).toHaveLength(2);
    });

    it("provides safe defaults and normalizes scope items, contract risks, and missing clauses", () => {
      const doc = normalizeDocumentAnalysis({
        detectedTrades: ["Waterproofing", "Masonry"],
        scopeOfWorkItems: [
          { item: "Terrace Waterproofing", specification: "1800 sqft, 2-coat elastomeric membrane" },
          { item: "", specification: "ignored empty item" },
        ],
        contractRisks: [
          {
            clause: "Liquidated Damages",
            severity: "high",
            explanation: "Uncapped 1% per day delay penalty exceeds standard 5-10% cap.",
          },
          {
            clause: "GST Clause",
            severity: "invalid" as unknown as "low",
            explanation: "Does not clarify whether quoted rates include 18% GST.",
          },
        ],
        missingClauses: [
          {
            clauseName: "Defect Liability Period (DLP)",
            whyItMatters: "No defined warranty window or retention release timeline after handover.",
          },
        ],
      });
      expect(doc.documentType.length).toBeGreaterThan(0);
      expect(doc.scopeSummary.length).toBeGreaterThan(0);
      expect(doc.detectedTrades).toEqual(["Waterproofing", "Masonry"]);
      expect(doc.scopeOfWorkItems).toHaveLength(1);
      expect(doc.contractRisks).toHaveLength(2);
      expect(doc.contractRisks[0].severity).toBe("high");
      expect(doc.contractRisks[1].severity).toBe("medium");
      expect(doc.riskAssessment.overallRiskLevel).toBe("high");
      expect(doc.riskAssessment.flaggedClauses.some((c) => c.category === "liquidated_damages")).toBe(true);
      expect(doc.missingClauses).toHaveLength(1);
      expect(doc.riskFlags.length).toBeGreaterThan(0);
    });

    it("normalizes explicit riskAssessment flagged clauses for liquidated damages and payment delays", () => {
      const doc = normalizeDocumentAnalysis({
        riskAssessment: {
          overallRiskLevel: "high",
          overallVerdict: "Contains strict delay penalties and open-ended 90-day payment terms.",
          flaggedClauses: [
            {
              category: "liquidated_damages",
              categoryLabel: "Liquidated Damages",
              detected: true,
              severity: "high",
              clauseQuoteOrLocation: "Clause 14.2: 1% penalty per day of delay without cap",
              riskExplanation: "Uncapped daily delay penalty exposes the contractor to disproportionate deductions.",
              mitigationAction: "Negotiate a 0.5% per week rate capped at 5% of total contract value.",
            },
            {
              category: "payment_delays",
              categoryLabel: "Payment Delays",
              detected: true,
              severity: "medium",
              clauseQuoteOrLocation: "Clause 9: Payment within 90 days subject to client approval",
              riskExplanation: "90-day credit cycle strains working capital for civil material procurement.",
              mitigationAction: "Request 15-day RA bill certification and milestone payment release.",
            },
          ],
        },
      });

      expect(doc.riskAssessment.overallRiskLevel).toBe("high");
      expect(doc.riskAssessment.flaggedClauses).toHaveLength(2);
      expect(doc.riskAssessment.flaggedClauses[0].category).toBe("liquidated_damages");
      expect(doc.riskAssessment.flaggedClauses[1].category).toBe("payment_delays");
      expect(doc.riskAssessment.flaggedClauses[1].mitigationAction).toContain("15-day");
    });
  });

  describe("parseGeminiJson (finishReason diagnostics & fence stripping)", () => {
    it("parses raw and markdown-fenced JSON cleanly", () => {
      const direct = parseGeminiJson<{ ok: boolean }>({ text: '{"ok":true}', candidates: [] });
      expect(direct.ok).toBe(true);

      const fenced = parseGeminiJson<{ count: number }>({
        text: "```json\n{\"count\": 42}\n```",
        candidates: [{ finishReason: "STOP" as any }],
      });
      expect(fenced.count).toBe(42);
    });

    it("throws 422 GEMINI_SAFETY_BLOCKED when finishReason is SAFETY", () => {
      expect(() =>
        parseGeminiJson(
          { text: "", candidates: [{ finishReason: "SAFETY" as any }] },
          "Tender Analyzer"
        )
      ).toThrowError(GeminiServiceError);

      try {
        parseGeminiJson({ text: "", candidates: [{ finishReason: "SAFETY" as any }] });
      } catch (err) {
        expect(err).toBeInstanceOf(GeminiServiceError);
        expect((err as GeminiServiceError).statusCode).toBe(422);
        expect((err as GeminiServiceError).code).toBe("GEMINI_SAFETY_BLOCKED");
      }
    });

    it("throws 502 GEMINI_TRUNCATED_RESPONSE when MAX_TOKENS cuts off JSON", () => {
      try {
        parseGeminiJson({
          text: '{"scopeSummary": "Partial output...',
          candidates: [{ finishReason: "MAX_TOKENS" as any }],
        });
        expect.unreachable("Expected truncation error");
      } catch (err) {
        expect(err).toBeInstanceOf(GeminiServiceError);
        expect((err as GeminiServiceError).statusCode).toBe(502);
        expect((err as GeminiServiceError).code).toBe("GEMINI_TRUNCATED_RESPONSE");
      }
    });

    it("throws 502 GEMINI_EMPTY_RESPONSE on blank response text", () => {
      try {
        parseGeminiJson({ text: "   ", candidates: [{ finishReason: "STOP" as any }] });
        expect.unreachable("Expected empty response error");
      } catch (err) {
        expect(err).toBeInstanceOf(GeminiServiceError);
        expect((err as GeminiServiceError).statusCode).toBe(502);
        expect((err as GeminiServiceError).code).toBe("GEMINI_EMPTY_RESPONSE");
      }
    });
  });
});
