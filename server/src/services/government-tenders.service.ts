import crypto from "crypto";
import { ThinkingLevel, type GenerateContentResponse } from "@google/genai";
import {
  classifyGeminiError,
  createGeminiClient,
  GEMINI_COPILOT_MODEL,
  GeminiServiceError,
  withGeminiRetry,
} from "../lib/gemini.js";
import { logger } from "../lib/logger.js";

export type GovernmentPortalName =
  | "Telangana eProcurement"
  | "CPPP (eProcure)"
  | "GeM"
  | "State eTenders"
  | "NHAI / CPWD";

export type CivilWorkCategory =
  | "Roads & Bridges"
  | "Buildings & RCC"
  | "Water & Drainage"
  | "Electrical & MEP"
  | "Structural Steel & Industrial"
  | "General Civil Works";

export type TenderRegionFocus = "all" | "telangana" | "south_india" | "national";

export type TenderSortOption = "newest" | "value_desc" | "closing_soon";

export interface GroundingSourceLink {
  uri: string;
  title: string;
  hostname: string;
}

export type TenderVerificationLevel = "direct_notice_linked" | "discovery_signal";

export interface GovernmentTenderNotice {
  id: string;
  tenderRefId: string;
  title: string;
  authority: string;
  portal: GovernmentPortalName;
  state: string;
  city: string;
  workCategory: CivilWorkCategory;
  estimatedValueInr: number | null;
  estimatedValueLabel: string;
  emdLabel: string;
  closingDate: string | null;
  closingDateConfidence: "stated" | "unverified";
  verificationLevel: TenderVerificationLevel;
  expiresAt: string;
  summary: string;
  officialUrl: string;
  hasDirectNoticeLink: boolean;
  sourceTitle: string;
  regionFocus: TenderRegionFocus;
  fetchedAt: string;
}

export interface GovernmentTenderFilters {
  search?: string;
  portal?: string;
  state?: string;
  workCategory?: string;
  minValueInr?: number;
  maxValueInr?: number;
  sortBy?: TenderSortOption;
}

export interface GovernmentTenderSyncStatus {
  state: "idle" | "syncing" | "ready" | "error";
  isSyncing: boolean;
  lastSyncedAt: string | null;
  nextSyncAt: string | null;
  pollIntervalMinutes: number;
  activeRegionFocus: TenderRegionFocus;
  lastError: string | null;
  lastErrorCode: string | null;
}

export interface GovernmentTendersSnapshot {
  tenders: GovernmentTenderNotice[];
  totalCount: number;
  filteredCount: number;
  facets: {
    portals: string[];
    states: string[];
    categories: string[];
  };
  groundingSources: GroundingSourceLink[];
  searchQueries: string[];
  syncStatus: GovernmentTenderSyncStatus;
}

interface RawGroundedTenderItem {
  tenderRefId?: unknown;
  title?: unknown;
  authority?: unknown;
  portal?: unknown;
  state?: unknown;
  city?: unknown;
  workCategory?: unknown;
  estimatedValueInr?: unknown;
  estimatedValueLabel?: unknown;
  emdLabel?: unknown;
  closingDate?: unknown;
  summary?: unknown;
  officialUrl?: unknown;
}

interface RawGroundedTenderPayload {
  tenders?: RawGroundedTenderItem[];
}

export const OFFICIAL_PORTAL_DIRECTORY_URLS: Record<GovernmentPortalName, string> = {
  "Telangana eProcurement": "https://tender.telangana.gov.in/",
  "CPPP (eProcure)": "https://eprocure.gov.in/eprocure/app",
  GeM: "https://gem.gov.in/",
  "State eTenders": "https://etenders.gov.in/eprocure/app",
  "NHAI / CPWD": "https://etender.cpwd.gov.in/",
};

const SAFETY_FINISH_REASONS = new Set([
  "SAFETY",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "IMAGE_SAFETY",
]);

const DEFAULT_POLL_INTERVAL_MS = 2 * 60 * 60 * 1000; // 2 hours (free-tier Search Grounding friendly)
const MAX_STORED_TENDERS = 60;
const FALLBACK_GROUNDING_MODEL = "gemini-3.1-flash-lite";

/**
 * Validates that a URL is an explicit http(s) URL to prevent unsafe URI schemes.
 */
export function sanitizeOfficialUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizePortal(rawPortal: unknown, urlHint?: string | null): GovernmentPortalName {
  const combined = `${String(rawPortal ?? "")} ${String(urlHint ?? "")}`.toLowerCase();
  if (
    combined.includes("telangana") ||
    combined.includes("ghmc") ||
    combined.includes("hmda") ||
    combined.includes("hmwssb")
  ) {
    return "Telangana eProcurement";
  }
  if (combined.includes("gem.gov") || /\bgem\b/.test(combined)) {
    return "GeM";
  }
  if (combined.includes("cpwd") || combined.includes("nhai") || combined.includes("morth")) {
    return "NHAI / CPWD";
  }
  if (combined.includes("eprocure.gov.in") || combined.includes("cppp")) {
    return "CPPP (eProcure)";
  }
  if (combined.includes("etenders.gov.in") || combined.includes("eproc")) {
    return "State eTenders";
  }
  return "CPPP (eProcure)";
}

export function normalizeWorkCategory(rawCategory: unknown, titleHint = ""): CivilWorkCategory {
  const combined = `${String(rawCategory ?? "")} ${titleHint}`.toLowerCase();
  if (
    combined.includes("road") ||
    combined.includes("highway") ||
    combined.includes("bridge") ||
    combined.includes("flyover") ||
    combined.includes("bt ") ||
    combined.includes("bitumen") ||
    combined.includes("culvert") ||
    combined.includes("nhai")
  ) {
    return "Roads & Bridges";
  }
  if (
    combined.includes("waterproofing") ||
    combined.includes("building") ||
    combined.includes("rcc") ||
    combined.includes("school") ||
    combined.includes("hospital") ||
    combined.includes("quarter") ||
    combined.includes("hostel") ||
    combined.includes("complex") ||
    combined.includes("compound wall") ||
    combined.includes("renovation")
  ) {
    return "Buildings & RCC";
  }
  if (
    combined.includes("drain") ||
    combined.includes("sewer") ||
    combined.includes("stp") ||
    combined.includes("pipeline") ||
    combined.includes("irrigation") ||
    combined.includes("canal") ||
    combined.includes("storm") ||
    /\bwater\b/.test(combined)
  ) {
    return "Water & Drainage";
  }
  if (
    combined.includes("electrical") ||
    combined.includes("mep") ||
    combined.includes("hvac") ||
    combined.includes("substation") ||
    combined.includes("street light") ||
    combined.includes("solar")
  ) {
    return "Electrical & MEP";
  }
  if (
    combined.includes("steel") ||
    combined.includes("shed") ||
    combined.includes("warehouse") ||
    combined.includes("peb") ||
    combined.includes("industrial") ||
    combined.includes("fabrication")
  ) {
    return "Structural Steel & Industrial";
  }
  return "General Civil Works";
}

export function formatInrCompact(amount: number | null): string {
  if (amount === null || !Number.isFinite(amount) || amount <= 0) {
    return "As per NIT";
  }
  if (amount >= 10_000_000) {
    return `₹${(amount / 10_000_000).toFixed(2)} Cr`;
  }
  if (amount >= 100_000) {
    return `₹${(amount / 100_000).toFixed(2)} Lakh`;
  }
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

function parseNumericValueInr(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  if (typeof raw === "string") {
    const cleaned = raw.replace(/[₹,\s]/g, "").trim();
    const numeric = Number(cleaned);
    if (Number.isFinite(numeric) && numeric > 0) {
      return Math.round(numeric);
    }
  }
  return null;
}

/**
 * Extracts verified clickable web source citations from Gemini Search Grounding metadata.
 */
export function extractGroundingSources(
  response: Pick<GenerateContentResponse, "candidates">
): { sources: GroundingSourceLink[]; searchQueries: string[] } {
  const metadata = response.candidates?.[0]?.groundingMetadata;
  const rawChunks = Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : [];
  const seen = new Set<string>();
  const sources: GroundingSourceLink[] = [];

  for (const chunk of rawChunks) {
    const uri = sanitizeOfficialUrl(chunk?.web?.uri);
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    let hostname = "";
    try {
      hostname = new URL(uri).hostname.replace(/^www\./i, "");
    } catch {
      hostname = "gov.in";
    }
    const title = String(chunk?.web?.title ?? "").trim() || hostname;
    sources.push({ uri, title, hostname });
  }

  const rawQueries = Array.isArray(metadata?.webSearchQueries) ? metadata.webSearchQueries : [];
  const searchQueries = rawQueries
    .map((q) => String(q ?? "").trim())
    .filter(Boolean)
    .slice(0, 12);

  return { sources, searchQueries };
}

function extractJsonObjectString(rawText: string): string {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fencedMatch && fencedMatch[1]) {
    return fencedMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

function matchBestGroundedSource(
  itemUrl: string | null,
  portal: GovernmentPortalName,
  authority: string,
  sources: GroundingSourceLink[]
): { url: string; hasDirectNoticeLink: boolean; sourceTitle: string } {
  if (itemUrl) {
    const matchingChunk = sources.find((s) => s.uri === itemUrl);
    return {
      url: itemUrl,
      hasDirectNoticeLink: true,
      sourceTitle: matchingChunk?.title || new URL(itemUrl).hostname.replace(/^www\./i, ""),
    };
  }

  const authorityLower = authority.toLowerCase();
  const portalHostHints: Record<GovernmentPortalName, string[]> = {
    "Telangana eProcurement": ["telangana.gov.in", "ghmc.gov.in", "hmda.gov.in"],
    "CPPP (eProcure)": ["eprocure.gov.in", "tenders.gov.in"],
    GeM: ["gem.gov.in"],
    "State eTenders": ["etenders.gov.in", "eproc"],
    "NHAI / CPWD": ["cpwd.gov.in", "nhai.gov.in", "etender.cpwd.gov.in"],
  };

  const hints = portalHostHints[portal];
  const matched =
    sources.find((s) =>
      hints.some((h) => s.hostname.toLowerCase().includes(h) || s.uri.toLowerCase().includes(h))
    ) ||
    sources.find(
      (s) =>
        authorityLower.length >= 3 &&
        (s.title.toLowerCase().includes(authorityLower) ||
          s.hostname.toLowerCase().includes(authorityLower))
    );

  if (matched) {
    return {
      url: matched.uri,
      hasDirectNoticeLink: true,
      sourceTitle: matched.title,
    };
  }

  return {
    url: OFFICIAL_PORTAL_DIRECTORY_URLS[portal],
    hasDirectNoticeLink: false,
    sourceTitle: `${portal} Official Portal`,
  };
}

/**
 * Parses a Gemini Search Grounding response into normalized GovernmentTenderNotice items.
 */
export function parseGroundedTenderResponse(
  response: Pick<GenerateContentResponse, "text" | "candidates">,
  regionFocus: TenderRegionFocus,
  fetchedAt = new Date().toISOString()
): {
  tenders: GovernmentTenderNotice[];
  groundingSources: GroundingSourceLink[];
  searchQueries: string[];
} {
  const finishReason = String(response.candidates?.[0]?.finishReason ?? "").toUpperCase();
  if (SAFETY_FINISH_REASONS.has(finishReason)) {
    throw new GeminiServiceError(
      "Government tender search grounding was blocked by safety filters. Please adjust your query and retry.",
      422,
      "GEMINI_SAFETY_BLOCKED"
    );
  }
  if (finishReason === "RECITATION") {
    throw new GeminiServiceError(
      "Government tender search grounding stopped due to recitation rules. Please retry.",
      422,
      "GEMINI_RECITATION_BLOCKED"
    );
  }

  const { sources: groundingSources, searchQueries } = extractGroundingSources(response);

  const rawText = String(response.text ?? "").trim();
  if (!rawText) {
    throw new GeminiServiceError(
      "Search grounding returned an empty response while fetching government tenders.",
      502,
      "GEMINI_EMPTY_RESPONSE"
    );
  }

  let parsed: RawGroundedTenderPayload;
  try {
    const jsonCandidate = extractJsonObjectString(rawText);
    parsed = JSON.parse(jsonCandidate) as RawGroundedTenderPayload;
  } catch {
    throw new GeminiServiceError(
      "Unable to parse structured government tender notices from search grounding output.",
      502,
      "GEMINI_PARSE_ERROR"
    );
  }

  const rawList = Array.isArray(parsed?.tenders) ? parsed.tenders : [];
  const seenIds = new Set<string>();
  const tenders: GovernmentTenderNotice[] = [];

  for (const item of rawList) {
    const title = String(item?.title ?? "").trim();
    const authority = String(item?.authority ?? "").trim();
    if (title.length < 8 || authority.length < 2) continue;

    const rawUrl = sanitizeOfficialUrl(item?.officialUrl);
    const portal = normalizePortal(item?.portal, rawUrl);
    const workCategory = normalizeWorkCategory(item?.workCategory, title);

    // Honest missing-field handling: never fabricate plausible NIT IDs or cities/states
    const rawRef = String(item?.tenderRefId ?? "").trim();
    const tenderRefId =
      rawRef && !/^(null|undefined|n\/a|unknown|public nit)$/i.test(rawRef)
        ? rawRef
        : "Not stated in notice";

    const rawState = String(item?.state ?? "").trim();
    const state =
      rawState && !/^(null|undefined|n\/a|unknown)$/i.test(rawState)
        ? rawState
        : "Not specified";

    const rawCity = String(item?.city ?? "").trim();
    const city =
      rawCity && !/^(null|undefined|n\/a|unknown)$/i.test(rawCity)
        ? rawCity
        : "Not specified";

    const estimatedValueInr = parseNumericValueInr(item?.estimatedValueInr);
    const rawValueLabel = String(item?.estimatedValueLabel ?? "").trim();
    const estimatedValueLabel =
      estimatedValueInr !== null
        ? formatInrCompact(estimatedValueInr)
        : rawValueLabel && !/^null|undefined|n\/a$/i.test(rawValueLabel)
          ? rawValueLabel
          : "As per NIT";

    const rawEmd = String(item?.emdLabel ?? "").trim();
    const emdLabel =
      rawEmd && !/^null|undefined|n\/a$/i.test(rawEmd) ? rawEmd : "Check Official NIT";

    const rawClosing = String(item?.closingDate ?? "").trim();
    const closingDate =
      rawClosing && !/^null|undefined|unknown|n\/a$/i.test(rawClosing) ? rawClosing : null;
    const closingDateConfidence: "stated" | "unverified" = closingDate ? "stated" : "unverified";

    const summary =
      String(item?.summary ?? "").trim() ||
      `Discovery notice indexed for ${authority} on ${portal}. Verify full NIT terms and closing dates directly on the official portal.`;

    const { url: officialUrl, hasDirectNoticeLink, sourceTitle } = matchBestGroundedSource(
      rawUrl,
      portal,
      authority,
      groundingSources
    );
    const verificationLevel: TenderVerificationLevel = hasDirectNoticeLink
      ? "direct_notice_linked"
      : "discovery_signal";

    const fetchedMs = Date.parse(fetchedAt);
    const defaultExpiryMs = (Number.isFinite(fetchedMs) ? fetchedMs : Date.now()) + MAX_TENDER_CACHE_AGE_MS;
    const parsedClosingMs = closingDate ? parseClosingEndOfDayMs(closingDate) : null;
    const expiresAtMs =
      parsedClosingMs !== null ? Math.min(defaultExpiryMs, parsedClosingMs) : defaultExpiryMs;
    const expiresAt = new Date(expiresAtMs).toISOString();

    const fingerprint = `${portal}|${tenderRefId.toLowerCase()}|${title.toLowerCase().slice(0, 72)}`;
    const id = `gov-${crypto.createHash("sha256").update(fingerprint).digest("hex").slice(0, 14)}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    tenders.push({
      id,
      tenderRefId,
      title,
      authority,
      portal,
      state,
      city,
      workCategory,
      estimatedValueInr,
      estimatedValueLabel,
      emdLabel,
      closingDate,
      closingDateConfidence,
      verificationLevel,
      expiresAt,
      summary,
      officialUrl,
      hasDirectNoticeLink,
      sourceTitle,
      regionFocus,
      fetchedAt,
    });
  }

  return {
    tenders,
    groundingSources,
    searchQueries,
  };
}

export const MAX_TENDER_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function parseClosingEndOfDayMs(closingDate: string): number | null {
  const trimmed = closingDate.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T23:59:59.999Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Determines whether a cached government tender notice is expired (past closing date or stale TTL).
 */
export function isTenderExpired(tender: GovernmentTenderNotice, nowMs = Date.now()): boolean {
  if (tender.closingDate) {
    const closingMs = parseClosingEndOfDayMs(tender.closingDate);
    if (closingMs !== null && closingMs < nowMs) {
      return true;
    }
  }
  const fetchedMs = Date.parse(tender.fetchedAt);
  if (Number.isFinite(fetchedMs) && nowMs - fetchedMs > MAX_TENDER_CACHE_AGE_MS) {
    return true;
  }
  return false;
}

/**
 * Pure filter & sort function for Government Tenders list.
 */
export function filterGovernmentTenders(
  tenders: GovernmentTenderNotice[],
  filters: GovernmentTenderFilters = {}
): GovernmentTenderNotice[] {
  const searchTerm = (filters.search ?? "").trim().toLowerCase();
  const portalFilter = (filters.portal ?? "").trim();
  const stateFilter = (filters.state ?? "").trim().toLowerCase();
  const categoryFilter = (filters.workCategory ?? "").trim();
  const minVal = typeof filters.minValueInr === "number" && Number.isFinite(filters.minValueInr) ? filters.minValueInr : undefined;
  const maxVal = typeof filters.maxValueInr === "number" && Number.isFinite(filters.maxValueInr) ? filters.maxValueInr : undefined;

  const filtered = tenders.filter((t) => {
    if (portalFilter && portalFilter !== "all" && t.portal !== portalFilter) {
      return false;
    }
    if (stateFilter && stateFilter !== "all" && t.state.toLowerCase() !== stateFilter) {
      return false;
    }
    if (categoryFilter && categoryFilter !== "all" && t.workCategory !== categoryFilter) {
      return false;
    }
    if (minVal !== undefined) {
      if (t.estimatedValueInr === null || t.estimatedValueInr < minVal) {
        return false;
      }
    }
    if (maxVal !== undefined) {
      if (t.estimatedValueInr === null || t.estimatedValueInr > maxVal) {
        return false;
      }
    }
    if (searchTerm) {
      const haystack = [
        t.title,
        t.tenderRefId,
        t.authority,
        t.portal,
        t.city,
        t.state,
        t.workCategory,
        t.summary,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(searchTerm)) {
        return false;
      }
    }
    return true;
  });

  const sortBy: TenderSortOption = filters.sortBy ?? "newest";
  return [...filtered].sort((a, b) => {
    if (sortBy === "value_desc") {
      return (b.estimatedValueInr ?? -1) - (a.estimatedValueInr ?? -1);
    }
    if (sortBy === "closing_soon") {
      const aTime = a.closingDate ? Date.parse(a.closingDate) : Number.NaN;
      const bTime = b.closingDate ? Date.parse(b.closingDate) : Number.NaN;
      const aValid = Number.isFinite(aTime);
      const bValid = Number.isFinite(bTime);
      if (aValid && bValid) return aTime - bTime;
      if (aValid) return -1;
      if (bValid) return 1;
    }
    return Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt);
  });
}

function buildSearchGroundingPrompt(regionFocus: TenderRegionFocus, focusKeywords?: string): string {
  const todayIso = new Date().toISOString().slice(0, 10);
  const regionDirective: Record<TenderRegionFocus, string> = {
    telangana:
      "Focus primarily on active civil work tenders in Telangana and Hyderabad (GHMC, HMDA, HMWSSB, Telangana R&B, Panchayat Raj, Irrigation & CAD, tender.telangana.gov.in) plus central civil works located in Telangana on CPPP (eprocure.gov.in) and GeM.",
    south_india:
      "Focus on active civil work tenders across South India (Telangana, Andhra Pradesh, Karnataka, Tamil Nadu, Kerala) from tender.telangana.gov.in, eprocure.gov.in, etenders.gov.in, CPWD, and NHAI.",
    national:
      "Focus on major active Indian civil infrastructure tenders across India from CPPP (eprocure.gov.in), CPWD (etender.cpwd.gov.in), NHAI, State eTenders (etenders.gov.in), and GeM (gem.gov.in).",
    all:
      "Cover active civil work tender notifications across Telangana & Hyderabad (tender.telangana.gov.in, GHMC, HMDA, TS R&B) alongside major pan-India civil tenders from CPPP (eprocure.gov.in), CPWD, NHAI, State eTenders (etenders.gov.in), and GeM (gem.gov.in).",
  };

  const keywordClause = focusKeywords?.trim()
    ? `\nAdditional user search focus: "${focusKeywords.trim()}". Prioritize active civil work tenders matching these terms.`
    : "";

  return [
    `Today's date is ${todayIso}.`,
    "Search official Indian government e-procurement portals (eprocure.gov.in, tender.telangana.gov.in, etenders.gov.in, gem.gov.in, cpwd.gov.in, nhai.gov.in, ghmc.gov.in, hmda.gov.in) for recent, active civil engineering & construction work tender notifications (roads, bridges, RCC buildings, drainage, water supply, waterproofing, electrical/MEP civil works, structural steel).",
    regionDirective[regionFocus],
    keywordClause,
    "",
    "Return ONLY valid JSON matching this exact structure (no prose outside JSON):",
    `{`,
    `  "tenders": [`,
    `    {`,
    `      "tenderRefId": "Official NIT or Tender Reference ID if explicitly stated, else null (never invent)",`,
    `      "title": "Concise official title of the civil work tender",`,
    `      "authority": "Issuing government department or agency (e.g., GHMC, CPWD, Telangana R&B, NHAI)",`,
    `      "portal": "One of: Telangana eProcurement | CPPP (eProcure) | GeM | State eTenders | NHAI / CPWD",`,
    `      "state": "Indian state name if explicitly stated in the notice, else null",`,
    `      "city": "City or district name if explicitly stated in the notice, else null",`,
    `      "workCategory": "One of: Roads & Bridges | Buildings & RCC | Water & Drainage | Electrical & MEP | Structural Steel & Industrial | General Civil Works",`,
    `      "estimatedValueInr": 45000000,`,
    `      "estimatedValueLabel": "₹4.50 Cr or 'As per NIT' if undisclosed",`,
    `      "emdLabel": "EMD amount if stated in search results, else 'Check Official NIT'",`,
    `      "closingDate": "YYYY-MM-DD or closing date string if stated, else null",`,
    `      "summary": "1-2 concise factual sentences describing the scope of civil work grounded in search results.",`,
    `      "officialUrl": "Exact verified https URL from search results if available, else null"`,
    `    }`,
    `  ]`,
    `}`,
    "",
    "STRICT GROUNDING RULES:",
    "1. Include 6 to 10 real, grounded civil work tender notices found via Google Search.",
    "2. Never invent or guess an estimatedValueInr — set estimatedValueInr to null and estimatedValueLabel to 'As per NIT' whenever the official notice value is not explicitly present in the search results.",
    "3. Never fabricate fake tender reference IDs or GSTINs.",
    "4. Only include officialUrl if that exact URL came from your search results; otherwise set officialUrl to null.",
  ].join("\n");
}

export type GroundedSearchExecutor = (params: {
  regionFocus: TenderRegionFocus;
  focusKeywords?: string;
  isBackground?: boolean;
}) => Promise<Pick<GenerateContentResponse, "text" | "candidates">>;

async function defaultGroundedSearchExecutor(params: {
  regionFocus: TenderRegionFocus;
  focusKeywords?: string;
  isBackground?: boolean;
}): Promise<Pick<GenerateContentResponse, "text" | "candidates">> {
  const ai = createGeminiClient();
  const prompt = buildSearchGroundingPrompt(params.regionFocus, params.focusKeywords);
  const systemInstruction =
    "You are OmniBid India's Government Procurement Intelligence aggregator. Use Google Search grounding to retrieve real, recent Indian government civil work tender notices from official e-procurement portals. Output strictly valid JSON with factual, unfabricated details.";

  const callModel = (model: string, includeThinkingLow: boolean) =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        tools: [{ googleSearch: {} }],
        ...(includeThinkingLow ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
      },
    });

  // Avoid retry amplification during automatic background polls so we never burn free-tier quota
  const maxRetries = params.isBackground ? 0 : 1;

  try {
    return await withGeminiRetry(() => callModel(GEMINI_COPILOT_MODEL, true), maxRetries);
  } catch (primaryErr) {
    const classified = classifyGeminiError(primaryErr);
    if (classified.code === "GEMINI_INVALID_REQUEST") {
      try {
        return await callModel(GEMINI_COPILOT_MODEL, false);
      } catch (retryErr) {
        const retryClassified = classifyGeminiError(retryErr);
        if (retryClassified.code === "GEMINI_QUOTA_EXHAUSTED") {
          try {
            return await callModel(FALLBACK_GROUNDING_MODEL, false);
          } catch (fallbackErr) {
            throw classifyGeminiError(fallbackErr);
          }
        }
        throw retryClassified;
      }
    }
    if (classified.code === "GEMINI_QUOTA_EXHAUSTED") {
      // Fall back once to the secondary free-tier model when primary model quota is exhausted
      try {
        return await callModel(FALLBACK_GROUNDING_MODEL, false);
      } catch (fallbackErr) {
        throw classifyGeminiError(fallbackErr);
      }
    }
    throw classified;
  }
}

export class GovernmentTendersService {
  private tendersById = new Map<string, GovernmentTenderNotice>();
  private groundingSources: GroundingSourceLink[] = [];
  private searchQueries: string[] = [];
  private state: GovernmentTenderSyncStatus["state"] = "idle";
  private lastSyncedAt: string | null = null;
  private nextSyncAt: string | null = null;
  private pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS;
  private activeRegionFocus: TenderRegionFocus = "all";
  private lastError: string | null = null;
  private lastErrorCode: string | null = null;
  private cooldownUntilMs = 0;
  private consecutiveFailures = 0;
  private inFlightSync: Promise<GovernmentTendersSnapshot> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private executor: GroundedSearchExecutor;

  constructor(executor: GroundedSearchExecutor = defaultGroundedSearchExecutor) {
    this.executor = executor;
  }

  /**
   * Starts periodic background polling using Gemini Search Grounding.
   * Safe to invoke at server boot; non-blocking and skips timers in test runs.
   */
  public startBackgroundPolling(options?: {
    intervalMs?: number;
    startupDelayMs?: number;
    regionFocus?: TenderRegionFocus;
  }): void {
    if (process.env.NODE_ENV === "test" || process.env.VITEST) {
      return;
    }

    if (this.pollTimer || this.startupTimer) {
      return;
    }

    this.pollIntervalMs = Math.max(15 * 60 * 1000, options?.intervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    this.activeRegionFocus = options?.regionFocus ?? "all";
    this.nextSyncAt = new Date(Date.now() + this.pollIntervalMs).toISOString();

    this.pollTimer = setInterval(() => {
      if (!process.env.GEMINI_API_KEY?.trim()) return;
      this.triggerBackgroundSync({ regionFocus: this.activeRegionFocus });
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();

    logger.info(
      { pollIntervalMinutes: Math.round(this.pollIntervalMs / 60000), regionFocus: this.activeRegionFocus },
      "[GovernmentTenders] Background Search Grounding scheduler started"
    );
  }

  public stopBackgroundPolling(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public isInBackgroundCooldown(nowMs = Date.now()): boolean {
    return nowMs < this.cooldownUntilMs;
  }

  private computeCooldownMs(errorCode: string): number {
    if (errorCode === "GEMINI_API_KEY_MISSING" || errorCode === "GEMINI_AUTH_ERROR") {
      return 6 * 60 * 60 * 1000; // 6 hours until key is updated or manual sync clicked
    }
    if (errorCode === "GEMINI_QUOTA_EXHAUSTED") {
      const hours = Math.min(6, Math.pow(2, Math.max(0, this.consecutiveFailures - 1)) * 2);
      return hours * 60 * 60 * 1000; // 2h -> 4h -> 6h
    }
    const minutes = Math.min(240, Math.pow(2, Math.max(0, this.consecutiveFailures - 1)) * 30);
    return minutes * 60 * 1000; // 30m -> 1h -> 2h -> 4h
  }

  /**
   * Fires a non-blocking background refresh if one is not already running and not in cooldown.
   */
  public triggerBackgroundSync(options?: {
    regionFocus?: TenderRegionFocus;
    focusKeywords?: string;
  }): void {
    if (this.inFlightSync || this.isInBackgroundCooldown()) return;
    this.refreshNow({ ...options, isBackground: true }).catch((err) => {
      const classified = classifyGeminiError(err);
      logger.debug(
        {
          reason: classified.code,
          nextSyncAt: this.nextSyncAt,
          consecutiveFailures: this.consecutiveFailures,
        },
        "[GovernmentTenders] Background search grounding deferred until next scheduled window"
      );
    });
  }

  /**
   * Executes a live Gemini Search Grounding sync against official e-procurement portals.
   * Deduplicates concurrent refreshes and surfaces genuine API errors transparently.
   */
  public async refreshNow(options?: {
    regionFocus?: TenderRegionFocus;
    focusKeywords?: string;
    isBackground?: boolean;
  }): Promise<GovernmentTendersSnapshot> {
    if (this.inFlightSync) {
      return this.inFlightSync;
    }

    const regionFocus = options?.regionFocus ?? this.activeRegionFocus;
    const focusKeywords = options?.focusKeywords?.trim() || undefined;
    const isBackground = Boolean(options?.isBackground);

    this.activeRegionFocus = regionFocus;
    this.state = "syncing";

    const runPromise = (async () => {
      try {
        const response = await this.executor({ regionFocus, focusKeywords, isBackground });
        const fetchedAt = new Date().toISOString();
        const { tenders, groundingSources, searchQueries } = parseGroundedTenderResponse(
          response,
          regionFocus,
          fetchedAt
        );

        // Prune expired/closed cached notices before merging newest grounded results
        this.pruneExpiredTenders();

        for (const tender of tenders) {
          if (!isTenderExpired(tender)) {
            this.tendersById.set(tender.id, tender);
          }
        }

        if (this.tendersById.size > MAX_STORED_TENDERS) {
          const sorted = Array.from(this.tendersById.values()).sort(
            (a, b) => Date.parse(b.fetchedAt) - Date.parse(a.fetchedAt)
          );
          this.tendersById = new Map(sorted.slice(0, MAX_STORED_TENDERS).map((t) => [t.id, t]));
        }

        if (groundingSources.length > 0) {
          const mergedSources = new Map<string, GroundingSourceLink>();
          for (const src of [...groundingSources, ...this.groundingSources]) {
            if (!mergedSources.has(src.uri)) {
              mergedSources.set(src.uri, src);
            }
          }
          this.groundingSources = Array.from(mergedSources.values()).slice(0, 20);
        }

        if (searchQueries.length > 0) {
          this.searchQueries = searchQueries;
        }

        this.lastSyncedAt = fetchedAt;
        this.nextSyncAt = new Date(Date.now() + this.pollIntervalMs).toISOString();
        this.state = "ready";
        this.lastError = null;
        this.lastErrorCode = null;
        this.cooldownUntilMs = 0;
        this.consecutiveFailures = 0;
        this.inFlightSync = null;

        logger.info(
          {
            fetchedCount: tenders.length,
            totalCached: this.tendersById.size,
            sourcesCount: groundingSources.length,
            regionFocus,
          },
          "[GovernmentTenders] Grounded civil tenders synced"
        );

        return this.getSnapshot();
      } catch (err) {
        const classified = classifyGeminiError(err);
        this.consecutiveFailures += 1;
        const cooldownMs = this.computeCooldownMs(classified.code);
        this.cooldownUntilMs = Date.now() + cooldownMs;
        this.state = this.tendersById.size > 0 ? "ready" : "error";
        this.lastError = classified.message;
        this.lastErrorCode = classified.code;
        this.nextSyncAt = new Date(this.cooldownUntilMs).toISOString();
        throw classified;
      } finally {
        this.inFlightSync = null;
      }
    })();

    this.inFlightSync = runPromise;
    return runPromise;
  }

  public pruneExpiredTenders(nowMs = Date.now()): number {
    let removed = 0;
    for (const [id, tender] of this.tendersById.entries()) {
      if (isTenderExpired(tender, nowMs)) {
        this.tendersById.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  public getSnapshot(filters: GovernmentTenderFilters = {}): GovernmentTendersSnapshot {
    this.pruneExpiredTenders();
    const allTenders = Array.from(this.tendersById.values());
    const filteredTenders = filterGovernmentTenders(allTenders, filters);

    const portals = Array.from(new Set(allTenders.map((t) => t.portal))).sort();
    const states = Array.from(new Set(allTenders.map((t) => t.state))).sort();
    const categories = Array.from(new Set(allTenders.map((t) => t.workCategory))).sort();

    return {
      tenders: filteredTenders,
      totalCount: allTenders.length,
      filteredCount: filteredTenders.length,
      facets: {
        portals,
        states,
        categories,
      },
      groundingSources: this.groundingSources,
      searchQueries: this.searchQueries,
      syncStatus: {
        state: this.inFlightSync ? "syncing" : this.state,
        isSyncing: Boolean(this.inFlightSync),
        lastSyncedAt: this.lastSyncedAt,
        nextSyncAt: this.nextSyncAt,
        pollIntervalMinutes: Math.round(this.pollIntervalMs / 60000),
        activeRegionFocus: this.activeRegionFocus,
        lastError: this.lastError,
        lastErrorCode: this.lastErrorCode,
      },
    };
  }

  public getSyncState(): GovernmentTenderSyncStatus["state"] {
    return this.inFlightSync ? "syncing" : this.state;
  }

  public resetForTests(): void {
    this.stopBackgroundPolling();
    this.tendersById.clear();
    this.groundingSources = [];
    this.searchQueries = [];
    this.state = "idle";
    this.lastSyncedAt = null;
    this.nextSyncAt = null;
    this.activeRegionFocus = "all";
    this.lastError = null;
    this.lastErrorCode = null;
    this.cooldownUntilMs = 0;
    this.consecutiveFailures = 0;
    this.inFlightSync = null;
  }
}

export const governmentTendersService = new GovernmentTendersService();
