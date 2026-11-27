import { ThinkingLevel, Type, type Schema } from "@google/genai";
import {
  createGeminiClient,
  GEMINI_COPILOT_MODEL,
  parseGeminiJson,
  withGeminiRetry,
} from "./gemini.js";
import {
  extractAuctionRules,
  formatSealedBidderAlias,
} from "./auction-integrity.js";

export const ALLOWED_MULTIMODAL_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024; // 4 MB decoded ceiling

export interface ValidatedAttachment {
  mimeType: string;
  base64Data: string;
  byteLength: number;
  fileName: string;
}

export function validateMultimodalAttachment(input: {
  mimeType?: string;
  base64Data?: string;
  fileName?: string;
}): { valid: true; attachment: ValidatedAttachment } | { valid: false; error: string } {
  const mimeType = String(input.mimeType ?? "").trim().toLowerCase();
  if (!ALLOWED_MULTIMODAL_MIMES.has(mimeType)) {
    return {
      valid: false,
      error: "Unsupported file format. Upload a JPEG, PNG, WebP image, or PDF document.",
    };
  }

  const rawData = String(input.base64Data ?? "").trim();
  const stripped = rawData.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (!stripped || !/^[A-Za-z0-9+/]+=*$/.test(stripped) || stripped.length % 4 !== 0) {
    return {
      valid: false,
      error: "Invalid file payload encoding.",
    };
  }

  const byteLength = Buffer.from(stripped, "base64").byteLength;
  if (byteLength <= 0) {
    return { valid: false, error: "Uploaded file is empty." };
  }
  if (byteLength > MAX_ATTACHMENT_BYTES) {
    return {
      valid: false,
      error: "File exceeds the 4 MB size limit. Please compress or crop and retry.",
    };
  }

  const safeName = String(input.fileName ?? "attachment")
    .replace(/[^a-zA-Z0-9._ -]/g, "")
    .slice(0, 120) || "attachment";

  return {
    valid: true,
    attachment: {
      mimeType,
      base64Data: stripped,
      byteLength,
      fileName: safeName,
    },
  };
}

function clampString(value: unknown, maxLen: number, fallback = ""): string {
  const str = String(value ?? "").trim();
  if (!str) return fallback;
  if (str.length <= maxLen) return str;
  const sliced = str.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  if (lastSpace > maxLen * 0.65) {
    return `${sliced.slice(0, lastSpace).trimEnd()}…`;
  }
  return `${sliced.trimEnd()}…`;
}

function clampStringList(value: unknown, maxItems: number, maxItemLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => clampString(v, maxItemLen))
    .filter((v) => v.length > 0)
    .slice(0, maxItems);
}

/* ============================================================================
 * 1. ROUGH SCOPE -> STRUCTURED BOQ GENERATOR (Text + Optional Site Photo/PDF)
 * ============================================================================ */

export interface BoqDraftItem {
  description: string;
  unit: string;
  quantity: number;
  targetUnitRateInr: number;
}

export interface BoqDraftMilestone {
  title: string;
  percentage: number;
}

export interface StructuredBoqDraftResult {
  title: string;
  description: string;
  categorySlug: string;
  city: string;
  state: string;
  maxBudget: number;
  deadlineHours: number;
  boqItems: BoqDraftItem[];
  milestones: BoqDraftMilestone[];
  missingClarifications: string[];
  assumptions: string[];
}

export function normalizeBoqDraft(
  raw: Partial<StructuredBoqDraftResult>,
  availableSlugs: string[],
  fallbackCity = "Hyderabad",
  fallbackState = "Telangana"
): StructuredBoqDraftResult {
  const allowedDeadlines = [2, 6, 12, 24, 48, 72];
  const rawDeadline = Number(raw.deadlineHours) || 24;
  const deadlineHours = allowedDeadlines.reduce((prev, curr) =>
    Math.abs(curr - rawDeadline) < Math.abs(prev - rawDeadline) ? curr : prev
  );

  const normalizedBoq: BoqDraftItem[] = Array.isArray(raw.boqItems)
    ? raw.boqItems
        .map((item) => ({
          description: clampString(item?.description, 160),
          unit: clampString(item?.unit, 24, "Nos"),
          quantity: Math.max(0.1, Math.round((Number(item?.quantity) || 1) * 100) / 100),
          targetUnitRateInr: Math.max(0, Math.round(Number(item?.targetUnitRateInr) || 0)),
        }))
        .filter((item) => item.description.length > 0)
        .slice(0, 15)
    : [];

  const boqSum = normalizedBoq.reduce(
    (sum, item) => sum + Math.round(item.quantity * item.targetUnitRateInr),
    0
  );
  const rawBudget = Math.round(Number(raw.maxBudget) || 0);
  const maxBudget = Math.max(
    1000,
    Math.min(500_000_000, rawBudget > 0 ? rawBudget : boqSum > 0 ? boqSum : 50000)
  );

  // Normalize milestones so they always total exactly 100% if present
  let milestones: BoqDraftMilestone[] = Array.isArray(raw.milestones)
    ? raw.milestones
        .map((m) => ({
          title: clampString(m?.title, 100),
          percentage: Math.max(5, Math.min(90, Math.round(Number(m?.percentage) || 0))),
        }))
        .filter((m) => m.title.length > 0)
        .slice(0, 5)
    : [];

  if (milestones.length > 0) {
    const total = milestones.reduce((s, m) => s + m.percentage, 0);
    if (total !== 100 && total > 0) {
      let running = 0;
      milestones = milestones.map((m, idx) => {
        if (idx === milestones.length - 1) {
          return { ...m, percentage: Math.max(1, 100 - running) };
        }
        const scaled = Math.max(5, Math.round((m.percentage / total) * 100));
        running += scaled;
        return { ...m, percentage: scaled };
      });
    }
  }

  const requestedSlug = String(raw.categorySlug ?? "").trim().toLowerCase();
  const categorySlug = availableSlugs.includes(requestedSlug)
    ? requestedSlug
    : availableSlugs.find((s) => s.includes("civil") || s.includes("construction")) ??
      availableSlugs[0] ??
      "";

  return {
    title: clampString(raw.title, 120, "Civil Works & Construction Requirement"),
    description: clampString(
      raw.description,
      1400,
      "Structured scope drafted from buyer notes."
    ),
    categorySlug,
    city: clampString(raw.city, 60, fallbackCity),
    state: clampString(raw.state, 60, fallbackState),
    maxBudget,
    deadlineHours,
    boqItems: normalizedBoq,
    milestones,
    missingClarifications: clampStringList(raw.missingClarifications, 6, 160),
    assumptions: clampStringList(raw.assumptions, 5, 160),
  };
}

export async function generateStructuredBoqDraft(params: {
  rawText: string;
  city?: string;
  state?: string;
  categories: Array<{ slug: string; name: string }>;
  attachment?: ValidatedAttachment | null;
}): Promise<StructuredBoqDraftResult> {
  const ai = createGeminiClient();
  const categoryCatalog = params.categories
    .map((c) => `${c.slug} (${c.name})`)
    .join(", ");

  const responseSchema: Schema = {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      description: { type: Type.STRING },
      categorySlug: { type: Type.STRING },
      city: { type: Type.STRING },
      state: { type: Type.STRING },
      maxBudget: { type: Type.NUMBER },
      deadlineHours: { type: Type.NUMBER },
      boqItems: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            description: { type: Type.STRING },
            unit: { type: Type.STRING },
            quantity: { type: Type.NUMBER },
            targetUnitRateInr: { type: Type.NUMBER },
          },
          required: ["description", "unit", "quantity", "targetUnitRateInr"],
        },
      },
      milestones: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            percentage: { type: Type.NUMBER },
          },
          required: ["title", "percentage"],
        },
      },
      missingClarifications: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      assumptions: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: [
      "title",
      "description",
      "categorySlug",
      "city",
      "state",
      "maxBudget",
      "deadlineHours",
      "boqItems",
      "milestones",
      "missingClarifications",
      "assumptions",
    ],
  };

  const parts: Array<
    | { text: string }
    | { inlineData: { mimeType: string; data: string } }
  > = [];

  if (params.attachment) {
    parts.push({
      inlineData: {
        mimeType: params.attachment.mimeType,
        data: params.attachment.base64Data,
      },
    });
  }

  parts.push({
    text: [
      `Convert the buyer's rough procurement notes${params.attachment ? " and attached site photo/BOQ document" : ""} into a structured, contractor-ready Indian RFQ & BOQ.`,
      `Available category slugs (pick the single closest slug): ${categoryCatalog || "civil-construction"}.`,
      `Default city/state if unspecified: ${params.city || "Hyderabad"}, ${params.state || "Telangana"}.`,
      `Buyer rough scope notes:\n${params.rawText || "(See attached document/image)"}`,
      `Rules:`,
      `- Output realistic Indian units (Sqft, Rft, Cum, Nos, Bags, LS, Days).`,
      `- Provide 3 to 8 itemized BOQ lines with conservative target unit rates in INR (₹) appropriate for Hyderabad/Indian civil works.`,
      `- Provide 3 payment milestones whose percentages sum to 100 (e.g., 30/40/30).`,
      `- Choose deadlineHours from [2, 6, 12, 24, 48, 72].`,
      `- List 2 to 5 concrete missingClarifications (material brand, GST inclusion, debris disposal, scaffolding, water/electricity supply, etc.).`,
      `- Never invent fake GSTINs, fake brand warranties, or live escrow promises.`,
    ].join("\n"),
  });

  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_COPILOT_MODEL,
      contents: [{ role: "user", parts }],
      config: {
        systemInstruction:
          "You are an Indian civil engineering and procurement quantity surveyor assisting buyers on OmniBid India. Return strictly valid JSON matching the schema with grounded, practical BOQ structure.",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema,
      },
    })
  );

  const parsed = parseGeminiJson<Partial<StructuredBoqDraftResult>>(response, "BOQ Copilot");
  return normalizeBoqDraft(
    parsed,
    params.categories.map((c) => c.slug),
    params.city || "Hyderabad",
    params.state || "Telangana"
  );
}

/* ============================================================================
 * 2. SITE PHOTO OR TENDER DOCUMENT ANALYZER (Multimodal Image / PDF)
 * ============================================================================ */

export interface ScopeOfWorkItem {
  item: string;
  specification: string;
}

export interface ContractRiskFlag {
  clause: string;
  severity: "high" | "medium" | "low";
  explanation: string;
}

export type RiskClauseCategory =
  | "liquidated_damages"
  | "payment_delays"
  | "retention_and_dlp"
  | "scope_creep_and_variations"
  | "termination_and_indemnity"
  | "tax_and_price_escalation"
  | "other";

export interface FlaggedClauseAssessment {
  category: RiskClauseCategory;
  categoryLabel: string;
  detected: boolean;
  severity: "high" | "medium" | "low";
  clauseQuoteOrLocation: string;
  riskExplanation: string;
  mitigationAction: string;
}

export interface TenderRiskAssessment {
  overallRiskLevel: "high" | "medium" | "low";
  overallVerdict: string;
  flaggedClauses: FlaggedClauseAssessment[];
}

export interface MissingClauseFlag {
  clauseName: string;
  whyItMatters: string;
}

export interface DocumentAnalysisResult {
  documentType: string;
  scopeSummary: string;
  scopeOfWorkItems: ScopeOfWorkItem[];
  detectedTrades: string[];
  estimatedMaterialsAndGst: string[];
  riskAssessment: TenderRiskAssessment;
  contractRisks: ContractRiskFlag[];
  missingClauses: MissingClauseFlag[];
  riskFlags: string[];
  clarificationQuestions: string[];
  suggestedBoqNotes: string;
}

const RISK_CATEGORY_LABELS: Record<RiskClauseCategory, string> = {
  liquidated_damages: "Liquidated Damages",
  payment_delays: "Payment Delays",
  retention_and_dlp: "Retention & Defect Liability",
  scope_creep_and_variations: "Scope Creep & Variations",
  termination_and_indemnity: "Termination & Indemnity",
  tax_and_price_escalation: "GST, TDS & Price Escalation",
  other: "Commercial Clause Risk",
};

function normalizeRiskCategory(value: unknown): RiskClauseCategory {
  const key = String(value ?? "").trim().toLowerCase() as RiskClauseCategory;
  return key in RISK_CATEGORY_LABELS ? key : "other";
}

function normalizeSeverity(value: unknown): "high" | "medium" | "low" {
  return value === "high" || value === "medium" || value === "low" ? value : "medium";
}

export function normalizeDocumentAnalysis(
  raw: Partial<DocumentAnalysisResult>
): DocumentAnalysisResult {
  const scopeOfWorkItems: ScopeOfWorkItem[] = Array.isArray(raw.scopeOfWorkItems)
    ? raw.scopeOfWorkItems
        .map((row) => ({
          item: clampString(row?.item, 140),
          specification: clampString(row?.specification, 260, "Verify specification on site"),
        }))
        .filter((row) => row.item.length > 0)
        .slice(0, 12)
    : [];

  const contractRisks: ContractRiskFlag[] = Array.isArray(raw.contractRisks)
    ? raw.contractRisks
        .map((r) => ({
          clause: clampString(r?.clause, 100),
          severity: normalizeSeverity(r?.severity),
          explanation: clampString(r?.explanation, 260),
        }))
        .filter((r) => r.clause.length > 0 && r.explanation.length > 0)
        .slice(0, 8)
    : [];

  const rawFlagged = Array.isArray(raw.riskAssessment?.flaggedClauses)
    ? raw.riskAssessment.flaggedClauses
    : [];

  const normalizedFlagged: FlaggedClauseAssessment[] = rawFlagged
    .map((entry) => {
      const category = normalizeRiskCategory(entry?.category);
      return {
        category,
        categoryLabel: clampString(entry?.categoryLabel, 60, RISK_CATEGORY_LABELS[category]),
        detected: Boolean(entry?.detected),
        severity: normalizeSeverity(entry?.severity),
        clauseQuoteOrLocation: clampString(
          entry?.clauseQuoteOrLocation,
          200,
          "Not explicitly quoted in uploaded pages"
        ),
        riskExplanation: clampString(entry?.riskExplanation, 280),
        mitigationAction: clampString(
          entry?.mitigationAction,
          220,
          "Clarify written terms before submitting final bid."
        ),
      };
    })
    .filter((entry) => entry.riskExplanation.length > 0)
    .slice(0, 8);

  const fallbackFlagged: FlaggedClauseAssessment[] =
    normalizedFlagged.length > 0
      ? normalizedFlagged
      : contractRisks.map((r) => {
          const lower = `${r.clause} ${r.explanation}`.toLowerCase();
          const category: RiskClauseCategory = lower.includes("liquidated") || lower.includes("delay penalty") || lower.includes("ld")
            ? "liquidated_damages"
            : lower.includes("payment") || lower.includes("credit") || lower.includes("invoice")
              ? "payment_delays"
              : lower.includes("retention") || lower.includes("defect") || lower.includes("dlp")
                ? "retention_and_dlp"
                : lower.includes("gst") || lower.includes("tds") || lower.includes("escalation")
                  ? "tax_and_price_escalation"
                  : lower.includes("termination") || lower.includes("indemnity")
                    ? "termination_and_indemnity"
                    : lower.includes("variation") || lower.includes("extra") || lower.includes("scope")
                      ? "scope_creep_and_variations"
                      : "other";
          return {
            category,
            categoryLabel: RISK_CATEGORY_LABELS[category],
            detected: true,
            severity: r.severity,
            clauseQuoteOrLocation: r.clause,
            riskExplanation: r.explanation,
            mitigationAction: "Request written clarification prior to award.",
          };
        });

  const highestDetectedSeverity: "high" | "medium" | "low" = fallbackFlagged.some(
    (c) => c.detected && c.severity === "high"
  )
    ? "high"
    : fallbackFlagged.some((c) => c.detected && c.severity === "medium")
      ? "medium"
      : "low";

  const riskAssessment: TenderRiskAssessment = {
    overallRiskLevel:
      raw.riskAssessment?.overallRiskLevel === "high" ||
      raw.riskAssessment?.overallRiskLevel === "medium" ||
      raw.riskAssessment?.overallRiskLevel === "low"
        ? raw.riskAssessment.overallRiskLevel
        : highestDetectedSeverity,
    overallVerdict: clampString(
      raw.riskAssessment?.overallVerdict,
      360,
      fallbackFlagged.some((c) => c.detected)
        ? "Key commercial clauses flagged below should be reviewed and clarified in writing before signing."
        : "No major adverse penalty or payment-delay clauses were explicitly detected in the uploaded pages."
    ),
    flaggedClauses: fallbackFlagged,
  };

  const missingClauses: MissingClauseFlag[] = Array.isArray(raw.missingClauses)
    ? raw.missingClauses
        .map((m) => ({
          clauseName: clampString(m?.clauseName, 100),
          whyItMatters: clampString(m?.whyItMatters, 240),
        }))
        .filter((m) => m.clauseName.length > 0 && m.whyItMatters.length > 0)
        .slice(0, 8)
    : [];

  const legacyRiskFlags = clampStringList(raw.riskFlags, 6, 180);
  const derivedRiskFlags =
    legacyRiskFlags.length > 0
      ? legacyRiskFlags
      : contractRisks.slice(0, 6).map((r) => `${r.clause}: ${r.explanation}`);

  return {
    documentType: clampString(raw.documentType, 80, "Tender Document / Site Photo"),
    scopeSummary: clampString(
      raw.scopeSummary,
      900,
      "Document reviewed for scope of work, contract risks, and missing clauses."
    ),
    scopeOfWorkItems,
    detectedTrades: clampStringList(raw.detectedTrades, 8, 60),
    estimatedMaterialsAndGst: clampStringList(raw.estimatedMaterialsAndGst, 6, 160),
    riskAssessment,
    contractRisks,
    missingClauses,
    riskFlags: derivedRiskFlags,
    clarificationQuestions: clampStringList(raw.clarificationQuestions, 6, 180),
    suggestedBoqNotes: clampString(raw.suggestedBoqNotes, 1000),
  };
}

export async function analyzeSiteOrTenderDocument(params: {
  attachment: ValidatedAttachment;
  contextNote?: string;
  requirementTitle?: string;
  requirementDescription?: string;
}): Promise<DocumentAnalysisResult> {
  const ai = createGeminiClient();

  const responseSchema: Schema = {
    type: Type.OBJECT,
    properties: {
      documentType: { type: Type.STRING },
      scopeSummary: { type: Type.STRING },
      scopeOfWorkItems: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            item: { type: Type.STRING },
            specification: { type: Type.STRING },
          },
          required: ["item", "specification"],
        },
      },
      detectedTrades: { type: Type.ARRAY, items: { type: Type.STRING } },
      estimatedMaterialsAndGst: { type: Type.ARRAY, items: { type: Type.STRING } },
      riskAssessment: {
        type: Type.OBJECT,
        properties: {
          overallRiskLevel: { type: Type.STRING, enum: ["high", "medium", "low"] },
          overallVerdict: { type: Type.STRING },
          flaggedClauses: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                category: {
                  type: Type.STRING,
                  enum: [
                    "liquidated_damages",
                    "payment_delays",
                    "retention_and_dlp",
                    "scope_creep_and_variations",
                    "termination_and_indemnity",
                    "tax_and_price_escalation",
                    "other",
                  ],
                },
                categoryLabel: { type: Type.STRING },
                detected: { type: Type.BOOLEAN },
                severity: { type: Type.STRING, enum: ["high", "medium", "low"] },
                clauseQuoteOrLocation: { type: Type.STRING },
                riskExplanation: { type: Type.STRING },
                mitigationAction: { type: Type.STRING },
              },
              required: [
                "category",
                "categoryLabel",
                "detected",
                "severity",
                "clauseQuoteOrLocation",
                "riskExplanation",
                "mitigationAction",
              ],
            },
          },
        },
        required: ["overallRiskLevel", "overallVerdict", "flaggedClauses"],
      },
      contractRisks: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            clause: { type: Type.STRING },
            severity: { type: Type.STRING, enum: ["high", "medium", "low"] },
            explanation: { type: Type.STRING },
          },
          required: ["clause", "severity", "explanation"],
        },
      },
      missingClauses: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            clauseName: { type: Type.STRING },
            whyItMatters: { type: Type.STRING },
          },
          required: ["clauseName", "whyItMatters"],
        },
      },
      riskFlags: { type: Type.ARRAY, items: { type: Type.STRING } },
      clarificationQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
      suggestedBoqNotes: { type: Type.STRING },
    },
    required: [
      "documentType",
      "scopeSummary",
      "scopeOfWorkItems",
      "detectedTrades",
      "estimatedMaterialsAndGst",
      "riskAssessment",
      "contractRisks",
      "missingClauses",
      "riskFlags",
      "clarificationQuestions",
      "suggestedBoqNotes",
    ],
  };

  const contextLines = [
    params.requirementTitle ? `Requirement title: ${params.requirementTitle}` : "",
    params.requirementDescription
      ? `Requirement description: ${params.requirementDescription.slice(0, 600)}`
      : "",
    params.contextNote ? `User question / focus: ${params.contextNote}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_COPILOT_MODEL,
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: params.attachment.mimeType,
                data: params.attachment.base64Data,
              },
            },
            {
              text: [
                `Inspect this uploaded tender document PDF, photo of a printed/handwritten tender, or site photo for an Indian civil/commercial procurement workflow.`,
                contextLines,
                `Instructions:`,
                `- Identify documentType (e.g., "Civil Works Tender Notice", "Work Order Draft", "Handwritten BOQ Photo", "Site Photo").`,
                `- Extract scopeSummary and 3 to 10 concrete scopeOfWorkItems (item + visible specification, quantity, material grade, or execution boundary). Strictly report only what is actually visible; if illegible or partial, say so honestly.`,
                `- List detectedTrades (e.g., Waterproofing, RCC, Masonry, Electrical, Plumbing, Painting).`,
                `- Populate riskAssessment carefully by scanning the document specifically for:`,
                `  1. "liquidated_damages" (Liquidated Damages / delay penalty per day or week, uncapped penalties, forfeiture).`,
                `  2. "payment_delays" (Payment Delays, vague "subject to fund availability", >45-60 day credit cycles, missing invoice certification SLA, no interest on delayed bills).`,
                `  3. "retention_and_dlp" (High retention >5-10%, indefinite defect liability period, unclear release triggers).`,
                `  4. "scope_creep_and_variations" (Unpriced extra items, "anything required to complete" lump-sum traps, unilateral scope changes).`,
                `  5. "termination_and_indemnity" (Unilateral termination without payment for completed work, one-sided indemnity).`,
                `  6. "tax_and_price_escalation" (Unclear GST inclusion/exclusion, TDS 194C deductions, fixed-price material escalation risk).`,
                `- For each relevant riskAssessment.flaggedClauses entry, set detected=true if the risky clause or omission creates real exposure in the document, quote or reference the visible section in clauseQuoteOrLocation (never invent fake quotes — if absent, write "Not specified in uploaded pages"), assign severity (high/medium/low), explain riskExplanation clearly, and give a concrete 1-line mitigationAction.`,
                `- Also populate contractRisks (concise list), missingClauses (3 to 6 essential Indian contract clauses absent from the uploaded pages), riskFlags, clarificationQuestions (3 to 5 pre-bid questions), estimatedMaterialsAndGst, and suggestedBoqNotes.`,
              ].join("\n"),
            },
          ],
        },
      ],
      config: {
        systemInstruction:
          "You are an experienced Indian civil quantity surveyor and procurement contracts specialist reviewing tender documents and site photos for OmniBid India. Automatically scan for high-impact contract clauses like Liquidated Damages and Payment Delays. Never fabricate numbers, clauses, approvals, or GSTINs not visible in the document; clearly note if only partial pages were provided. Return strictly valid JSON.",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema,
      },
    })
  );

  const parsed = parseGeminiJson<Partial<DocumentAnalysisResult>>(response, "Tender Document Analyzer");
  return normalizeDocumentAnalysis(parsed);
}

/* ============================================================================
 * 3. BUYER BID COMPARISON & RISK BRIEF (Sealed-Bid & Two-Envelope Safe)
 * ============================================================================ */

export interface RawComparisonBid {
  id: string;
  providerId: string;
  providerName: string;
  providerCity: string | null;
  providerTrustScore: number;
  providerIsVerified: boolean;
  providerAvgRating: number | null;
  providerReviewCount: number;
  bidAmount: number;
  message: string;
  estimatedCompletion: string;
  executorType: string;
  status: string;
  createdAt: Date | string;
}

export interface SanitizedComparisonBid {
  label: string;
  bidAmountInr: number;
  estimatedCompletion: string;
  executorType: string;
  trustScore: number;
  isVerified: boolean;
  avgRating: number | null;
  reviewCount: number;
  pitchSummary: string;
  isAbnormallyLow: boolean;
  pctBelowAverage: number | null;
}

export function sanitizeBidsForComparison(params: {
  requirement: {
    status: string;
    bidType: string;
    auctionEndsAt: Date | string;
    customData: unknown;
  };
  bids: RawComparisonBid[];
  isAdminUser: boolean;
}): {
  visibleBids: SanitizedComparisonBid[];
  hiddenTwoEnvelopeCount: number;
  identitiesMasked: boolean;
  lowestBidInr: number | null;
  averageBidInr: number | null;
} {
  const rules = extractAuctionRules(params.requirement.customData);
  const isAuctionStillLive =
    params.requirement.status === "open" &&
    new Date(params.requirement.auctionEndsAt).getTime() > Date.now();
  const isTwoEnvelope = params.requirement.bidType === "two_envelope";
  const identitiesMasked =
    rules.sealedLiveIdentities && isAuctionStillLive && !params.isAdminUser;

  const aliasByProviderId = new Map<string, string>();
  [...params.bids]
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
    .forEach((b) => {
      if (!aliasByProviderId.has(b.providerId)) {
        aliasByProviderId.set(b.providerId, formatSealedBidderAlias(aliasByProviderId.size));
      }
    });

  let hiddenTwoEnvelopeCount = 0;
  const eligible = params.bids.filter((b) => {
    if (b.status === "withdrawn" || b.status === "rejected") return false;
    const isApproved = b.status === "envelope_a_approved" || b.status === "accepted";
    if (isTwoEnvelope && !isApproved && !params.isAdminUser) {
      hiddenTwoEnvelopeCount += 1;
      return false;
    }
    return b.bidAmount > 0;
  });

  if (eligible.length === 0) {
    return {
      visibleBids: [],
      hiddenTwoEnvelopeCount,
      identitiesMasked,
      lowestBidInr: null,
      averageBidInr: null,
    };
  }

  const amounts = eligible.map((b) => b.bidAmount);
  const averageBidInr = Math.round(amounts.reduce((s, n) => s + n, 0) / amounts.length);
  const lowestBidInr = Math.min(...amounts);

  const visibleBids: SanitizedComparisonBid[] = [...eligible]
    .sort((a, b) => a.bidAmount - b.bidAmount)
    .slice(0, 12)
    .map((b) => {
      const pctBelowAverage =
        averageBidInr > 0 && eligible.length >= 2
          ? Math.round(((averageBidInr - b.bidAmount) / averageBidInr) * 100)
          : null;
      const isAbnormallyLow = pctBelowAverage !== null && pctBelowAverage >= 25;
      return {
        label: identitiesMasked
          ? (aliasByProviderId.get(b.providerId) ?? "Sealed Bidder")
          : b.providerName,
        bidAmountInr: Math.round(b.bidAmount),
        estimatedCompletion: b.estimatedCompletion,
        executorType: b.executorType,
        trustScore: b.providerTrustScore,
        isVerified: b.providerIsVerified,
        avgRating: b.providerAvgRating,
        reviewCount: b.providerReviewCount,
        pitchSummary: clampString(b.message, 260),
        isAbnormallyLow,
        pctBelowAverage,
      };
    });

  return {
    visibleBids,
    hiddenTwoEnvelopeCount,
    identitiesMasked,
    lowestBidInr,
    averageBidInr,
  };
}

export interface BuyerBidComparisonResult {
  executiveSummary: string;
  recommendedShortlist: Array<{
    bidderLabel: string;
    quotedInr: number;
    fitReason: string;
    cautionNote: string;
  }>;
  outlierAndRiskFlags: Array<{
    bidderLabel: string;
    severity: "high" | "medium" | "low";
    issue: string;
  }>;
  tradeoffHighlights: string[];
  verificationQuestions: string[];
}

export async function generateBuyerBidComparisonBrief(params: {
  requirement: {
    title: string;
    description: string;
    city: string;
    state: string;
    maxBudgetInr: number;
    categoryName: string;
  };
  sanitized: ReturnType<typeof sanitizeBidsForComparison>;
}): Promise<BuyerBidComparisonResult> {
  const ai = createGeminiClient();

  const responseSchema: Schema = {
    type: Type.OBJECT,
    properties: {
      executiveSummary: { type: Type.STRING },
      recommendedShortlist: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            bidderLabel: { type: Type.STRING },
            quotedInr: { type: Type.NUMBER },
            fitReason: { type: Type.STRING },
            cautionNote: { type: Type.STRING },
          },
          required: ["bidderLabel", "quotedInr", "fitReason", "cautionNote"],
        },
      },
      outlierAndRiskFlags: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            bidderLabel: { type: Type.STRING },
            severity: { type: Type.STRING, enum: ["high", "medium", "low"] },
            issue: { type: Type.STRING },
          },
          required: ["bidderLabel", "severity", "issue"],
        },
      },
      tradeoffHighlights: { type: Type.ARRAY, items: { type: Type.STRING } },
      verificationQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: [
      "executiveSummary",
      "recommendedShortlist",
      "outlierAndRiskFlags",
      "tradeoffHighlights",
      "verificationQuestions",
    ],
  };

  const prompt = [
    `Analyze the following real bids submitted for an Indian procurement requirement and prepare a Buyer Bid Comparison & Risk Brief.`,
    `Requirement: "${params.requirement.title}" (${params.requirement.categoryName}) in ${params.requirement.city}, ${params.requirement.state}.`,
    `Buyer ceiling budget: ₹${params.requirement.maxBudgetInr.toLocaleString("en-IN")}.`,
    `Scope summary: ${params.requirement.description.slice(0, 600)}`,
    `Visible bids summary: count=${params.sanitized.visibleBids.length}, lowest=₹${params.sanitized.lowestBidInr ?? 0}, average=₹${params.sanitized.averageBidInr ?? 0}, hiddenTwoEnvelopeCount=${params.sanitized.hiddenTwoEnvelopeCount}, identitiesMasked=${params.sanitized.identitiesMasked}.`,
    `Bids JSON:\n${JSON.stringify(params.sanitized.visibleBids, null, 2)}`,
    `Rules:`,
    `- Refer to bidders strictly by their provided "label" field (never guess real identities when masked).`,
    `- Flag any bid marked isAbnormallyLow=true or significantly below average as a potential underquoting / material-exclusion risk.`,
    `- Highlight trade-offs between price, mobilization speed, in-house vs partial subcontracting, and verification status.`,
    `- Provide 3 to 5 crisp pre-award verificationQuestions the buyer can paste straight into Negotiation Chat.`,
    `- Never invent credentials, GST numbers, or guaranteed savings.`,
  ].join("\n");

  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_COPILOT_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          "You are a senior Indian procurement advisor preparing objective bid evaluation briefs for buyers on OmniBid India. Stay grounded strictly in the provided bid records. Return valid JSON.",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema,
      },
    })
  );

  const parsed = parseGeminiJson<Partial<BuyerBidComparisonResult>>(response, "Bid Comparison Copilot");
  return {
    executiveSummary: clampString(
      parsed.executiveSummary,
      600,
      "Bids compared across price spread, timeline, and scope clarity."
    ),
    recommendedShortlist: Array.isArray(parsed.recommendedShortlist)
      ? parsed.recommendedShortlist.slice(0, 3).map((item) => ({
          bidderLabel: clampString(item?.bidderLabel, 80, "Bidder"),
          quotedInr: Math.max(0, Math.round(Number(item?.quotedInr) || 0)),
          fitReason: clampString(item?.fitReason, 220),
          cautionNote: clampString(item?.cautionNote, 200),
        }))
      : [],
    outlierAndRiskFlags: Array.isArray(parsed.outlierAndRiskFlags)
      ? parsed.outlierAndRiskFlags.slice(0, 5).map((flag) => ({
          bidderLabel: clampString(flag?.bidderLabel, 80, "Bidder"),
          severity:
            flag?.severity === "high" || flag?.severity === "medium" || flag?.severity === "low"
              ? flag.severity
              : "medium",
          issue: clampString(flag?.issue, 220),
        }))
      : [],
    tradeoffHighlights: clampStringList(parsed.tradeoffHighlights, 5, 200),
    verificationQuestions: clampStringList(parsed.verificationQuestions, 5, 200),
  };
}

/* ============================================================================
 * 4. CONTRACTOR PITCH COPILOT (Telugu / Hindi / English / Bilingual)
 * ============================================================================ */

export type PitchLanguage = "en" | "te" | "hi" | "te-en";

export interface ContractorPitchResult {
  pitch: string;
  keyInclusions: string[];
  clarificationsToAsk: string[];
  suggestedTimelineNote: string;
  detectedInputLanguage: string;
}

export function normalizeBidPitch(raw: Partial<ContractorPitchResult>): ContractorPitchResult {
  const pitch = clampString(
    raw.pitch,
    480,
    "Experienced team available for timely execution with transparent material and labour breakdown. Ready for site inspection before work starts."
  );

  return {
    pitch,
    keyInclusions: clampStringList(raw.keyInclusions, 4, 140),
    clarificationsToAsk: clampStringList(raw.clarificationsToAsk, 4, 150),
    suggestedTimelineNote: clampString(raw.suggestedTimelineNote, 160),
    detectedInputLanguage: clampString(raw.detectedInputLanguage, 40, "English / Regional"),
  };
}

export async function generateContractorBidPitch(params: {
  requirementTitle: string;
  requirementDescription: string;
  city: string;
  roughNotes: string;
  targetLanguage: PitchLanguage;
  quotedAmountInr?: number;
  estimatedCompletion?: string;
  executorType?: string;
}): Promise<ContractorPitchResult> {
  const ai = createGeminiClient();

  const languageInstructions: Record<PitchLanguage, string> = {
    en: "Write the pitch in crisp, natural Indian business English.",
    te: "Write the pitch in clear, polite Telugu script (తెలుగు) suitable for a Hyderabad buyer/contractor.",
    hi: "Write the pitch in clear, polite Hindi (हिन्दी) suitable for an Indian civil works buyer.",
    "te-en":
      "Write a concise bilingual pitch: 2 crisp English sentences followed by 1 polite Telugu summary line (in Telugu script).",
  };

  const responseSchema: Schema = {
    type: Type.OBJECT,
    properties: {
      pitch: { type: Type.STRING },
      keyInclusions: { type: Type.ARRAY, items: { type: Type.STRING } },
      clarificationsToAsk: { type: Type.ARRAY, items: { type: Type.STRING } },
      suggestedTimelineNote: { type: Type.STRING },
      detectedInputLanguage: { type: Type.STRING },
    },
    required: [
      "pitch",
      "keyInclusions",
      "clarificationsToAsk",
      "suggestedTimelineNote",
      "detectedInputLanguage",
    ],
  };

  const prompt = [
    `Draft a professional contractor bid pitch from the contractor's rough notes.`,
    `Requirement: "${params.requirementTitle}" in ${params.city}.`,
    `Requirement scope snippet: ${params.requirementDescription.slice(0, 450)}`,
    params.quotedAmountInr ? `Contractor's draft quote: ₹${params.quotedAmountInr.toLocaleString("en-IN")}.` : "",
    params.estimatedCompletion ? `Start availability: ${params.estimatedCompletion}.` : "",
    params.executorType ? `Execution mode: ${params.executorType === "partial" ? "Partial specialist sub-work" : "100% in-house team"}.` : "",
    `Contractor's rough notes:\n${params.roughNotes}`,
    `Language instruction: ${languageInstructions[params.targetLanguage]}`,
    `Strict rules:`,
    `- The "pitch" MUST be 460 characters or fewer (hard UI limit is 500 chars) and at least 40 characters.`,
    `- Use ONLY facts, experience, crew details, and material inclusions explicitly stated by the contractor. NEVER invent years of experience, GST numbers, licenses, or past client names.`,
    `- Keep tone direct, trustworthy, and practical (no marketing buzzwords).`,
  ]
    .filter(Boolean)
    .join("\n");

  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_COPILOT_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          "You help Indian civil contractors turn rough voice-style notes in Telugu, Hindi, Hinglish, or English into clear, honest bid pitches on OmniBid India. Never fabricate credentials. Return valid JSON.",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema,
      },
    })
  );

  const parsed = parseGeminiJson<Partial<ContractorPitchResult>>(response, "Contractor Pitch Copilot");
  return normalizeBidPitch(parsed);
}

/* ============================================================================
 * 5. NEGOTIATION CHAT TRANSLATOR, REPLY DRAFTER & SCOPE SUMMARIZER
 * ============================================================================ */

export type NegotiationAssistMode = "translate" | "suggest_reply" | "summarize_agreement";
export type NegotiationLanguage = "en" | "te" | "hi";

export interface NegotiationMessageInput {
  id: string;
  senderRole: string;
  text: string;
  isCounterOffer?: boolean;
  counterAmount?: number | null;
  sentAt?: string;
}

export interface NegotiationAssistResult {
  mode: NegotiationAssistMode;
  targetLanguage: NegotiationLanguage;
  translations: Array<{
    messageId: string;
    senderRole: string;
    originalSnippet: string;
    translatedText: string;
  }>;
  suggestedReply: string;
  toneNote: string;
  agreementSummary: {
    agreedPriceNote: string;
    inclusions: string[];
    exclusions: string[];
    timelineNote: string;
    openQuestions: string[];
    confirmationMessage: string;
  };
}

export async function generateNegotiationAssist(params: {
  mode: NegotiationAssistMode;
  targetLanguage: NegotiationLanguage;
  callerRole: "buyer" | "provider";
  requirementTitle: string;
  maxBudgetInr: number;
  counterOfferAmount: number | null;
  counterOfferStatus: string;
  messages: NegotiationMessageInput[];
  userIntent?: string;
}): Promise<NegotiationAssistResult> {
  const ai = createGeminiClient();
  const recentMessages = params.messages.slice(-10);

  const langLabel: Record<NegotiationLanguage, string> = {
    en: "English",
    te: "Telugu (తెలుగు)",
    hi: "Hindi (हिन्दी)",
  };

  const responseSchema: Schema = {
    type: Type.OBJECT,
    properties: {
      translations: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            messageId: { type: Type.STRING },
            senderRole: { type: Type.STRING },
            originalSnippet: { type: Type.STRING },
            translatedText: { type: Type.STRING },
          },
          required: ["messageId", "senderRole", "originalSnippet", "translatedText"],
        },
      },
      suggestedReply: { type: Type.STRING },
      toneNote: { type: Type.STRING },
      agreementSummary: {
        type: Type.OBJECT,
        properties: {
          agreedPriceNote: { type: Type.STRING },
          inclusions: { type: Type.ARRAY, items: { type: Type.STRING } },
          exclusions: { type: Type.ARRAY, items: { type: Type.STRING } },
          timelineNote: { type: Type.STRING },
          openQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
          confirmationMessage: { type: Type.STRING },
        },
        required: [
          "agreedPriceNote",
          "inclusions",
          "exclusions",
          "timelineNote",
          "openQuestions",
          "confirmationMessage",
        ],
      },
    },
    required: ["translations", "suggestedReply", "toneNote", "agreementSummary"],
  };

  const modeDirective =
    params.mode === "translate"
      ? `Primary task: Translate each message in recentMessages accurately into ${langLabel[params.targetLanguage]} preserving exact ₹ amounts, measurements, and dates. Leave suggestedReply and agreementSummary brief or empty.`
      : params.mode === "suggest_reply"
        ? `Primary task: Draft a polite, practical next message in ${langLabel[params.targetLanguage]} for the ${params.callerRole} (${params.userIntent ? `user intent: "${params.userIntent}"` : "address the latest point constructively"}). Keep suggestedReply under 420 characters. Leave translations empty.`
        : `Primary task: Summarize the negotiated scope, price, inclusions, exclusions, timeline, and unresolved items from the conversation in ${langLabel[params.targetLanguage]}, and write a clear confirmationMessage (< 480 chars) that the ${params.callerRole} can post to confirm written understanding. Never invent terms not discussed in the messages.`;

  const prompt = [
    `Requirement: "${params.requirementTitle}" (Buyer ceiling ₹${params.maxBudgetInr.toLocaleString("en-IN")}).`,
    `Current counter-offer status: ${params.counterOfferStatus}${params.counterOfferAmount ? ` (₹${params.counterOfferAmount.toLocaleString("en-IN")})` : ""}.`,
    `Caller role: ${params.callerRole}.`,
    `Recent messages JSON:\n${JSON.stringify(recentMessages, null, 2)}`,
    modeDirective,
  ].join("\n");

  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_COPILOT_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          "You are a neutral bilingual negotiation assistant for OmniBid India (English, Telugu, Hindi). Preserve exact rupee figures and never fabricate price commitments or escrow guarantees. Return valid JSON.",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema,
      },
    })
  );

  const parsed = parseGeminiJson<Partial<NegotiationAssistResult>>(response, "Negotiation Copilot");
  const rawSummary = parsed.agreementSummary ?? ({} as NegotiationAssistResult["agreementSummary"]);

  return {
    mode: params.mode,
    targetLanguage: params.targetLanguage,
    translations: Array.isArray(parsed.translations)
      ? parsed.translations.slice(0, 10).map((t) => ({
          messageId: clampString(t?.messageId, 80),
          senderRole: clampString(t?.senderRole, 20, "user"),
          originalSnippet: clampString(t?.originalSnippet, 180),
          translatedText: clampString(t?.translatedText, 450),
        }))
      : [],
    suggestedReply: clampString(parsed.suggestedReply, 500),
    toneNote: clampString(parsed.toneNote, 180),
    agreementSummary: {
      agreedPriceNote: clampString(rawSummary.agreedPriceNote, 200, "Not finalized in chat yet"),
      inclusions: clampStringList(rawSummary.inclusions, 6, 160),
      exclusions: clampStringList(rawSummary.exclusions, 6, 160),
      timelineNote: clampString(rawSummary.timelineNote, 200, "Timeline to be confirmed"),
      openQuestions: clampStringList(rawSummary.openQuestions, 5, 180),
      confirmationMessage: clampString(rawSummary.confirmationMessage, 500),
    },
  };
}

/* ============================================================================
 * 6. FOUNDER OUTREACH & PERMISSIONED CASE-STUDY DRAFTER (Admin Only)
 * ============================================================================ */

export interface GrowthDraftResult {
  headline: string;
  message: string;
  followUpNudge: string;
  complianceNotes: string[];
}

export async function generateFounderGrowthDraft(params: {
  draftType: "outreach" | "case_study";
  segment: string;
  microMarket: string;
  channel: string;
  language: "en" | "te-en";
  prospectNote?: string;
  landingUrl: string;
  realCaseMetrics?: {
    categoryName: string;
    city: string;
    maxBudgetInr: number;
    bidCount: number;
    lowestBidInr: number | null;
    status: string;
  } | null;
}): Promise<GrowthDraftResult> {
  const ai = createGeminiClient();

  const responseSchema: Schema = {
    type: Type.OBJECT,
    properties: {
      headline: { type: Type.STRING },
      message: { type: Type.STRING },
      followUpNudge: { type: Type.STRING },
      complianceNotes: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: ["headline", "message", "followUpNudge", "complianceNotes"],
  };

  const metricsBlock = params.realCaseMetrics
    ? `Real anonymized platform record (verified DB stats — do NOT alter numbers):\n${JSON.stringify(params.realCaseMetrics)}`
    : "No specific requirement selected; frame strictly as an early-stage Hyderabad zero-fee civil works pilot invitation with zero fabricated numbers.";

  const prompt = [
    `Draft a ${params.draftType === "case_study" ? "permissioned, anonymized pilot case-study update" : "short zero-rupee founder outreach message"} for OmniBid India's Hyderabad Civil Works pilot.`,
    `Target segment: ${params.segment}`,
    `Hyderabad micro-market: ${params.microMarket}`,
    `Channel: ${params.channel}`,
    `Language: ${params.language === "te-en" ? "Natural Telugu-English (Telugish + concise English) respectful to Hyderabad contractors/builders" : "Direct, warm Indian English"}`,
    `Pilot link to include if appropriate: ${params.landingUrl}`,
    params.prospectNote ? `Founder context note: ${params.prospectNote}` : "",
    metricsBlock,
    `Strict truthfulness & brand guardrails:`,
    `- NEVER invent testimonials, contractor names, buyer names, fake bid volumes, guaranteed savings percentages, or live escrow promises.`,
    `- Keep WhatsApp/DM messages concise (under 140 words) and LinkedIn case studies structured and factual (under 220 words).`,
    `- Include 2 to 3 short complianceNotes reminding the founder what to verify before posting (e.g., obtain written permission before naming any project/society).`,
  ]
    .filter(Boolean)
    .join("\n");

  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_COPILOT_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          "You are a pragmatic B2B marketplace growth writer supporting OmniBid India's zero-budget Hyderabad civil works pilot. Zero hype, zero fabricated stats, strict privacy redaction. Return valid JSON.",
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: "application/json",
        responseSchema,
      },
    })
  );

  const parsed = parseGeminiJson<Partial<GrowthDraftResult>>(response, "Growth Drafter Copilot");
  return {
    headline: clampString(parsed.headline, 140, "Hyderabad Civil Works Pilot Draft"),
    message: clampString(parsed.message, 1600),
    followUpNudge: clampString(parsed.followUpNudge, 360),
    complianceNotes: clampStringList(parsed.complianceNotes, 4, 180),
  };
}
