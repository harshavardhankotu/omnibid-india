import crypto from "crypto";
import { ThinkingLevel, type GenerateContentResponse } from "@google/genai";
import {
  classifyGeminiError,
  createGeminiClient,
  GEMINI_COPILOT_MODEL,
  GeminiServiceError,
  withGeminiRetry,
} from "../lib/gemini.js";
import {
  extractGroundingSources,
  sanitizeOfficialUrl,
  type GroundingSourceLink,
} from "./government-tenders.service.js";
import { logger } from "../lib/logger.js";

export type SocialSourceChannel =
  | "LinkedIn"
  | "Civil Engineering Groups"
  | "Infra Trade & Local Media";

export type HyderabadCorridor =
  | "Metro Phase 2 & Airport"
  | "HMDA / GHMC Roads & Flyovers"
  | "Musi Riverfront & Water"
  | "Regional Ring Road (RRR)"
  | "Kokapet / Gachibowli / HITEC"
  | "Future City & Industrial"
  | "Hyderabad General Infra";

export type DiscussionSignalType =
  | "Demand Surge"
  | "Tender Watch"
  | "Execution Bottleneck"
  | "Policy & Approval";

export interface SocialDiscussionTrend {
  id: string;
  title: string;
  summary: string;
  channel: SocialSourceChannel;
  communityName: string;
  corridor: HyderabadCorridor;
  signalType: DiscussionSignalType;
  publishedAt: string;
  sourceUrl: string;
  sourceTitle: string;
  isAiGrounded: boolean;
  tags: string[];
}

export interface TrendingCorridorSummary {
  corridor: HyderabadCorridor;
  discussionCount: number;
  dominantSignal: DiscussionSignalType;
  sharePct: number;
}

export interface ChannelBreakdownItem {
  channel: SocialSourceChannel;
  count: number;
}

export interface SocialInsightsFilters {
  search?: string;
  channel?: string;
  corridor?: string;
  signalType?: string;
}

export interface SocialMediaInsightsSnapshot {
  trends: SocialDiscussionTrend[];
  totalCount: number;
  filteredCount: number;
  topCorridors: TrendingCorridorSummary[];
  trendingHashtags: Array<{ tag: string; count: number }>;
  channelBreakdown: ChannelBreakdownItem[];
  groundingSources: GroundingSourceLink[];
  lastUpdatedAt: string | null;
  aiScanStatus: {
    lastScannedAt: string | null;
    lastError: string | null;
    lastErrorCode: string | null;
  };
}

interface RawRssItem {
  title: string;
  link: string;
  pubDate: string;
  source: string;
  description: string;
}

const FALLBACK_GROUNDING_MODEL = "gemini-3.1-flash-lite";
const FEED_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_FEED_TRENDS = 36;
const MAX_ITEMS_PER_FEED = 12;

const HYDERABAD_INFRA_RSS_FEEDS: Array<{
  label: string;
  url: string;
  hintChannel?: SocialSourceChannel;
}> = [
  {
    label: "LinkedIn Hyderabad Civil & Infra",
    url: "https://news.google.com/rss/search?q=(site:linkedin.com/posts+OR+site:linkedin.com/pulse+OR+LinkedIn)+Hyderabad+(%22civil+engineering%22+OR+%22Metro+Phase+2%22+OR+HMDA+OR+GHMC+OR+flyover+OR+%22Musi+Riverfront%22+OR+%22Regional+Ring+Road%22+OR+construction)-jobs&hl=en-IN&gl=IN&ceid=IN:en",
    hintChannel: "LinkedIn",
  },
  {
    label: "Hyderabad Civil Engineering & Contractor Communities",
    url: "https://news.google.com/rss/search?q=Hyderabad+(%22civil+engineering%22+OR+%22civil+contractors%22+OR+%22Metro+Phase+2%22+OR+%22Musi+Riverfront%22+OR+%22Regional+Ring+Road%22+OR+%22Future+City%22)&hl=en-IN&gl=IN&ceid=IN:en",
    hintChannel: "Civil Engineering Groups",
  },
  {
    label: "Hyderabad Corridor Works & Flyovers",
    url: "https://news.google.com/rss/search?q=(Kokapet+OR+Neopolis+OR+Gachibowli+OR+HITEC+OR+HMDA+OR+GHMC)+Hyderabad+(flyover+OR+underpass+OR+metro+OR+drainage+OR+road+widening+OR+construction)&hl=en-IN&gl=IN&ceid=IN:en",
    hintChannel: "Infra Trade & Local Media",
  },
];

const CIVIL_RELEVANCE_TERMS = [
  "infrastructure",
  "civil",
  "construction",
  "metro",
  "flyover",
  "underpass",
  "bridge",
  "road",
  "highway",
  "ring road",
  "rrr",
  "hmda",
  "ghmc",
  "hmwssb",
  "musi",
  "riverfront",
  "drainage",
  "storm water",
  "water supply",
  "pipeline",
  "stp",
  "future city",
  "fourth city",
  "neopolis",
  "kokapet",
  "gachibowli",
  "hitec",
  "corridor",
  "foot over bridge",
  "elevated",
  "tender",
  "dpr",
  "real estate",
  "township",
  "expressway",
  "rcc",
  "structural",
  "contractor",
  "builder",
  "cement",
  "steel",
  "urban planning",
];

const HYDERABAD_GEO_TERMS = [
  "hyderabad",
  "telangana",
  "ghmc",
  "hmda",
  "hmwssb",
  "secunderabad",
  "cyberabad",
  "gachibowli",
  "kokapet",
  "neopolis",
  "hitec",
  "musi",
  "shamshabad",
  "orr",
  "nampally",
  "uppal",
  "lb nagar",
  "miyapur",
  "medchal",
  "future city",
];

const EXCLUDED_NOISE_PATTERNS = [
  /linkedin\s*jobs/i,
  /\/jobs\/view\//i,
  /security operations centre/i,
  /cyber\s*security/i,
  /electoral roll/i,
  /constituency/i,
  /cricket/i,
  /ipl\b/i,
  /tollywood/i,
  /box office/i,
  /specialist manager - security infrastructure/i,
  /it infrastructure|cloud infrastructure|network infrastructure/i,
  /senior infrastructure engineer|infrastructure analyst/i,
  /wells fargo|deloitte|accenture|infosys|cognizant|jpmorgan|goldman sachs|vmware|citrix/i,
  /devops/i,
  /kubernetes/i,
  /software engineer/i,
];

function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x2019;|&#8217;/g, "'")
    .replace(/&#x2018;|&#8216;/g, "'")
    .replace(/&#x201C;|&#x201D;|&#8220;|&#8221;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts normalized RSS items from XML response text.
 */
export function parseRssXmlItems(xml: string): RawRssItem[] {
  const items: RawRssItem[] = [];
  const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);

  for (const match of itemMatches) {
    const block = match[1] ?? "";
    const rawTitle = block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "";
    const rawLink = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? "";
    const rawPubDate = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] ?? "";
    const rawSource = block.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] ?? "";
    const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? "";

    const safeLink = sanitizeOfficialUrl(decodeXmlEntities(rawLink));
    const title = decodeXmlEntities(rawTitle);
    if (!title || !safeLink) continue;

    // Google News titles often end with " - Publisher"; strip duplicate suffix cleanly
    const source = decodeXmlEntities(rawSource);
    const cleanedTitle =
      source && title.endsWith(` - ${source}`)
        ? title.slice(0, -(` - ${source}`.length)).trim()
        : title;

    items.push({
      title: cleanedTitle,
      link: safeLink,
      pubDate: decodeXmlEntities(rawPubDate),
      source: source || "Hyderabad Infra Network",
      description: decodeXmlEntities(rawDesc),
    });
  }

  return items;
}

/**
 * Ensures only Hyderabad/Telangana civil infrastructure & construction discussions pass through.
 */
export function isRelevantHyderabadCivilDiscussion(title: string, summary: string): boolean {
  const combined = `${title} ${summary}`.toLowerCase();
  if (EXCLUDED_NOISE_PATTERNS.some((pattern) => pattern.test(combined))) {
    return false;
  }
  const hasGeo = HYDERABAD_GEO_TERMS.some((term) => combined.includes(term));
  const hasCivil = CIVIL_RELEVANCE_TERMS.some((term) => combined.includes(term));
  return hasGeo && hasCivil;
}

export function classifyHyderabadCorridor(text: string): HyderabadCorridor {
  const lower = text.toLowerCase();
  if (
    lower.includes("metro") ||
    lower.includes("airport") ||
    lower.includes("shamshabad") ||
    lower.includes("nampally") ||
    lower.includes("foot over bridge")
  ) {
    return "Metro Phase 2 & Airport";
  }
  if (lower.includes("musi") || lower.includes("riverfront")) {
    return "Musi Riverfront & Water";
  }
  if (
    lower.includes("regional ring road") ||
    /\brrr\b/.test(lower) ||
    lower.includes("outer ring road") ||
    /\borr\b/.test(lower)
  ) {
    return "Regional Ring Road (RRR)";
  }
  if (
    lower.includes("future city") ||
    lower.includes("fourth city") ||
    lower.includes("pharma city") ||
    lower.includes("industrial") ||
    lower.includes("dry port")
  ) {
    return "Future City & Industrial";
  }
  if (
    lower.includes("kokapet") ||
    lower.includes("neopolis") ||
    lower.includes("gachibowli") ||
    lower.includes("hitec") ||
    lower.includes("financial district") ||
    lower.includes("kondapur") ||
    lower.includes("madhapur")
  ) {
    return "Kokapet / Gachibowli / HITEC";
  }
  if (
    lower.includes("storm water") ||
    lower.includes("drainage") ||
    lower.includes("hmwssb") ||
    lower.includes("stp") ||
    lower.includes("water supply")
  ) {
    return "Musi Riverfront & Water";
  }
  if (
    lower.includes("flyover") ||
    lower.includes("underpass") ||
    lower.includes("ghmc") ||
    lower.includes("hmda") ||
    lower.includes("road") ||
    lower.includes("bridge") ||
    lower.includes("srdp") ||
    lower.includes("elevated corridor")
  ) {
    return "HMDA / GHMC Roads & Flyovers";
  }
  return "Hyderabad General Infra";
}

export function classifySignalType(text: string): DiscussionSignalType {
  const lower = text.toLowerCase();
  if (
    lower.includes("tender") ||
    lower.includes("bid") ||
    lower.includes("e-auction") ||
    lower.includes("auction") ||
    lower.includes("contract") ||
    lower.includes("epc") ||
    lower.includes("rfq")
  ) {
    return "Tender Watch";
  }
  if (
    lower.includes("diversion") ||
    lower.includes("delay") ||
    lower.includes("traffic") ||
    lower.includes("bottleneck") ||
    lower.includes("shortage") ||
    lower.includes("risk") ||
    lower.includes("protest") ||
    lower.includes("flood") ||
    lower.includes("fail") ||
    lower.includes("stall")
  ) {
    return "Execution Bottleneck";
  }
  if (
    lower.includes("approve") ||
    lower.includes("cabinet") ||
    lower.includes("cm ") ||
    lower.includes("chief minister") ||
    lower.includes("dpr") ||
    lower.includes("report") ||
    lower.includes("policy") ||
    lower.includes("budget") ||
    lower.includes("sanction") ||
    lower.includes("master plan") ||
    lower.includes("clearance")
  ) {
    return "Policy & Approval";
  }
  return "Demand Surge";
}

export function classifySourceChannel(
  sourceName: string,
  url: string,
  text: string,
  hintChannel?: SocialSourceChannel
): { channel: SocialSourceChannel; communityName: string } {
  const combined = `${sourceName} ${url} ${text}`.toLowerCase();

  if (combined.includes("linkedin.com") || /\blinkedin\b/.test(combined)) {
    return {
      channel: "LinkedIn",
      communityName: sourceName.toLowerCase().includes("linkedin")
        ? sourceName
        : `LinkedIn · ${sourceName || "Hyderabad Infra Leaders"}`,
    };
  }

  if (
    combined.includes("reddit.com") ||
    combined.includes("skyscrapercity") ||
    combined.includes("civil engineering") ||
    combined.includes("civil contractor") ||
    combined.includes("builders association") ||
    combined.includes("creda") ||
    combined.includes("credai") ||
    combined.includes("mitkat") ||
    combined.includes("forum") ||
    hintChannel === "Civil Engineering Groups"
  ) {
    return {
      channel: "Civil Engineering Groups",
      communityName:
        sourceName && !/google/i.test(sourceName)
          ? `Civil & Urban Group · ${sourceName}`
          : "Hyderabad Civil Engineering Community",
    };
  }

  return {
    channel: "Infra Trade & Local Media",
    communityName: sourceName || "Hyderabad Infra Watch",
  };
}

export function extractDiscussionTags(text: string, corridor: HyderabadCorridor): string[] {
  const lower = text.toLowerCase();
  const tags = new Set<string>();

  const tagMap: Array<[RegExp, string]> = [
    [/metro/, "#HyderabadMetro"],
    [/flyover|underpass|srdp/, "#GHMCFlyovers"],
    [/hmda/, "#HMDA"],
    [/ghmc/, "#GHMC"],
    [/musi|riverfront/, "#MusiRiverfront"],
    [/regional ring road|\brrr\b/, "#TelanganaRRR"],
    [/future city|fourth city/, "#FutureCityHyd"],
    [/kokapet|neopolis/, "#NeopolisKokapet"],
    [/gachibowli|hitec|financial district/, "#WestHyderabadInfra"],
    [/tender|bid|dpr|epc/, "#CivilTenders"],
    [/water|drainage|hmwssb|stp/, "#UrbanDrainage"],
    [/bridge|elevated/, "#ElevatedCorridors"],
    [/linkedin/, "#LinkedInInfra"],
  ];

  for (const [pattern, tag] of tagMap) {
    if (pattern.test(lower)) {
      tags.add(tag);
    }
  }

  if (tags.size === 0) {
    if (corridor === "Metro Phase 2 & Airport") tags.add("#HyderabadMetro");
    else if (corridor === "HMDA / GHMC Roads & Flyovers") tags.add("#GHMCInfra");
    else tags.add("#HyderabadInfra");
  }

  return Array.from(tags).slice(0, 4);
}

/**
 * Computes top discussed corridors, trending hashtags, and source channel breakdown.
 */
export function computeCorridorMomentum(trends: SocialDiscussionTrend[]): {
  topCorridors: TrendingCorridorSummary[];
  trendingHashtags: Array<{ tag: string; count: number }>;
  channelBreakdown: ChannelBreakdownItem[];
} {
  const corridorMap = new Map<
    HyderabadCorridor,
    { count: number; signals: Map<DiscussionSignalType, number> }
  >();
  const tagCounts = new Map<string, number>();
  const channelCounts = new Map<SocialSourceChannel, number>([
    ["LinkedIn", 0],
    ["Civil Engineering Groups", 0],
    ["Infra Trade & Local Media", 0],
  ]);

  for (const t of trends) {
    const entry = corridorMap.get(t.corridor) ?? {
      count: 0,
      signals: new Map<DiscussionSignalType, number>(),
    };
    entry.count += 1;
    entry.signals.set(t.signalType, (entry.signals.get(t.signalType) ?? 0) + 1);
    corridorMap.set(t.corridor, entry);

    channelCounts.set(t.channel, (channelCounts.get(t.channel) ?? 0) + 1);

    for (const tag of t.tags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }

  const total = Math.max(trends.length, 1);
  const topCorridors: TrendingCorridorSummary[] = Array.from(corridorMap.entries())
    .map(([corridor, info]) => {
      let dominantSignal: DiscussionSignalType = "Demand Surge";
      let maxSig = 0;
      for (const [sig, cnt] of info.signals.entries()) {
        if (cnt > maxSig) {
          maxSig = cnt;
          dominantSignal = sig;
        }
      }
      return {
        corridor,
        discussionCount: info.count,
        dominantSignal,
        sharePct: Math.round((info.count / total) * 100),
      };
    })
    .sort((a, b) => b.discussionCount - a.discussionCount)
    .slice(0, 6);

  const trendingHashtags = Array.from(tagCounts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const channelBreakdown: ChannelBreakdownItem[] = Array.from(channelCounts.entries()).map(
    ([channel, count]) => ({ channel, count })
  );

  return { topCorridors, trendingHashtags, channelBreakdown };
}

export function filterSocialTrends(
  trends: SocialDiscussionTrend[],
  filters: SocialInsightsFilters = {}
): SocialDiscussionTrend[] {
  const searchTerm = (filters.search ?? "").trim().toLowerCase();
  const channelFilter = (filters.channel ?? "").trim();
  const corridorFilter = (filters.corridor ?? "").trim();
  const signalFilter = (filters.signalType ?? "").trim();

  return trends
    .filter((t) => {
      if (channelFilter && channelFilter !== "all" && t.channel !== channelFilter) {
        return false;
      }
      if (corridorFilter && corridorFilter !== "all" && t.corridor !== corridorFilter) {
        return false;
      }
      if (signalFilter && signalFilter !== "all" && t.signalType !== signalFilter) {
        return false;
      }
      if (searchTerm) {
        const haystack = [
          t.title,
          t.summary,
          t.communityName,
          t.channel,
          t.corridor,
          t.signalType,
          ...t.tags,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(searchTerm)) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => {
      // Prioritize AI-grounded LinkedIn/community insights slightly when dates are close, else newest first
      const aTime = Date.parse(a.publishedAt) || 0;
      const bTime = Date.parse(b.publishedAt) || 0;
      return bTime - aTime;
    });
}

function extractJsonObjectString(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first !== -1 && last > first) return trimmed.slice(first, last + 1);
  return trimmed;
}

/**
 * Parses Gemini Search Grounding output specifically targeting LinkedIn and Hyderabad civil engineering communities.
 */
export function parseAiGroundedSocialResponse(
  response: Pick<GenerateContentResponse, "text" | "candidates">,
  nowIso = new Date().toISOString()
): {
  trends: SocialDiscussionTrend[];
  groundingSources: GroundingSourceLink[];
} {
  const finishReason = String(response.candidates?.[0]?.finishReason ?? "").toUpperCase();
  if (
    ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY"].includes(finishReason)
  ) {
    throw new GeminiServiceError(
      "Social media search grounding was blocked by safety filters.",
      422,
      "GEMINI_SAFETY_BLOCKED"
    );
  }

  const { sources: groundingSources } = extractGroundingSources(response);
  const rawText = String(response.text ?? "").trim();
  if (!rawText) {
    throw new GeminiServiceError(
      "Search grounding returned an empty social insights response.",
      502,
      "GEMINI_EMPTY_RESPONSE"
    );
  }

  let parsed: { discussions?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(extractJsonObjectString(rawText));
  } catch {
    throw new GeminiServiceError(
      "Unable to parse structured social discussion insights from search grounding.",
      502,
      "GEMINI_PARSE_ERROR"
    );
  }

  const list = Array.isArray(parsed?.discussions) ? parsed.discussions : [];
  const trends: SocialDiscussionTrend[] = [];
  const seenIds = new Set<string>();

  for (const item of list) {
    const title = String(item?.title ?? "").trim();
    const summary = String(item?.summary ?? "").trim();
    if (title.length < 8) continue;

    const rawChannel = String(item?.channel ?? "").toLowerCase();
    const rawCommunity = String(item?.communityName ?? "").trim();
    const rawUrl = sanitizeOfficialUrl(item?.sourceUrl);

    const channel: SocialSourceChannel = rawChannel.includes("linkedin") || rawUrl?.includes("linkedin.com")
      ? "LinkedIn"
      : rawChannel.includes("civil") ||
          rawChannel.includes("group") ||
          rawChannel.includes("reddit") ||
          rawChannel.includes("skyscraper")
        ? "Civil Engineering Groups"
        : "Infra Trade & Local Media";

    const combinedText = `${title} ${summary} ${rawCommunity}`;
    const corridor = classifyHyderabadCorridor(
      `${String(item?.corridor ?? "")} ${combinedText}`
    );
    const signalType = classifySignalType(
      `${String(item?.signalType ?? "")} ${combinedText}`
    );

    const matchedSource =
      (rawUrl && groundingSources.find((s) => s.uri === rawUrl)) ||
      groundingSources.find((s) =>
        channel === "LinkedIn" ? s.hostname.includes("linkedin") : true
      );

    const sourceUrl = rawUrl || matchedSource?.uri || "https://www.linkedin.com/search/results/content/?keywords=Hyderabad%20infrastructure%20civil";
    const sourceTitle = matchedSource?.title || rawCommunity || channel;

    const fingerprint = `ai|${channel}|${title.toLowerCase().slice(0, 72)}`;
    const id = `soc-${crypto.createHash("sha256").update(fingerprint).digest("hex").slice(0, 14)}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const parsedDate = item?.publishedAt ? Date.parse(String(item.publishedAt)) : Number.NaN;
    const publishedAt = Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : nowIso;

    trends.push({
      id,
      title,
      summary:
        summary ||
        `Active discussion across ${rawCommunity || channel} covering ${corridor} civil works in Hyderabad.`,
      channel,
      communityName:
        rawCommunity ||
        (channel === "LinkedIn"
          ? "LinkedIn · Hyderabad Civil & Infra Network"
          : "Hyderabad Civil Engineering Forum"),
      corridor,
      signalType,
      publishedAt,
      sourceUrl,
      sourceTitle,
      isAiGrounded: true,
      tags: extractDiscussionTags(combinedText, corridor),
    });
  }

  return { trends, groundingSources };
}

export type RssFeedFetcher = (url: string) => Promise<string>;
export type AiSocialSearchExecutor = (
  focusCorridor?: string
) => Promise<Pick<GenerateContentResponse, "text" | "candidates">>;

async function defaultRssFetcher(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": "OmniBidIndia-MarketIntel/1.0" },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) {
    throw new Error(`Feed returned HTTP ${res.status}`);
  }
  return res.text();
}

async function defaultAiSocialSearchExecutor(
  focusCorridor?: string
): Promise<Pick<GenerateContentResponse, "text" | "candidates">> {
  const ai = createGeminiClient();
  const todayIso = new Date().toISOString().slice(0, 10);
  const corridorClause =
    focusCorridor && focusCorridor !== "all"
      ? `Prioritize discussions specifically about "${focusCorridor}" in Hyderabad.`
      : "Cover Metro Phase 2, HMDA/GHMC flyovers & elevated corridors, Musi Riverfront, Regional Ring Road (RRR), Kokapet/Neopolis/Gachibowli, and Future City.";

  const prompt = [
    `Today's date is ${todayIso}.`,
    "Search LinkedIn posts/articles (site:linkedin.com/posts, site:linkedin.com/pulse) and local civil engineering / urban infrastructure community groups (Reddit r/hyderabad, SkyscraperCity Hyderabad Infrastructure, Builders Association of India / CREDAI / Telangana civil engineering forums) for recent active discussions about Hyderabad infrastructure and civil construction projects.",
    corridorClause,
    "",
    "Return ONLY valid JSON matching this schema:",
    "{",
    '  "discussions": [',
    "    {",
    '      "title": "Concise discussion topic or headline",',
    '      "summary": "1-2 factual sentences summarizing the contractor/engineering takeaway from the discussion",',
    '      "channel": "LinkedIn | Civil Engineering Groups | Infra Trade & Local Media",',
    '      "communityName": "e.g., LinkedIn · Hyderabad Infra & Civil Network, r/hyderabad, SkyscraperCity Hyderabad, BAI Telangana",',
    '      "corridor": "Metro Phase 2 & Airport | HMDA / GHMC Roads & Flyovers | Musi Riverfront & Water | Regional Ring Road (RRR) | Kokapet / Gachibowli / HITEC | Future City & Industrial | Hyderabad General Infra",',
    '      "signalType": "Demand Surge | Tender Watch | Execution Bottleneck | Policy & Approval",',
    '      "publishedAt": "ISO date if known, else null",',
    '      "sourceUrl": "Exact verified https URL from Google Search results if available, else null"',
    "    }",
    "  ]",
    "}",
    "Include 6 to 8 real grounded discussions. Never invent fake posts or fake URLs.",
  ].join("\n");

  const systemInstruction =
    "You are OmniBid India's Hyderabad Civil Market Intelligence analyst. Use Google Search grounding to track real LinkedIn and civil engineering community discussions on Hyderabad infrastructure projects. Return strictly valid JSON.";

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

  try {
    return await withGeminiRetry(() => callModel(GEMINI_COPILOT_MODEL, true), 1);
  } catch (err) {
    const classified = classifyGeminiError(err);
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
      try {
        return await callModel(FALLBACK_GROUNDING_MODEL, false);
      } catch (fallbackErr) {
        throw classifyGeminiError(fallbackErr);
      }
    }
    throw classified;
  }
}

export class SocialInsightsService {
  private feedTrends = new Map<string, SocialDiscussionTrend>();
  private aiTrends = new Map<string, SocialDiscussionTrend>();
  private groundingSources: GroundingSourceLink[] = [];
  private lastUpdatedAt: string | null = null;
  private lastFeedFetchMs = 0;
  private lastAiScannedAt: string | null = null;
  private lastAiError: string | null = null;
  private lastAiErrorCode: string | null = null;
  private inFlightFeedRefresh: Promise<void> | null = null;
  private inFlightAiScan: Promise<void> | null = null;

  private rssFetcher: RssFeedFetcher;
  private aiExecutor: AiSocialSearchExecutor;

  constructor(
    rssFetcher: RssFeedFetcher = defaultRssFetcher,
    aiExecutor: AiSocialSearchExecutor = defaultAiSocialSearchExecutor
  ) {
    this.rssFetcher = rssFetcher;
    this.aiExecutor = aiExecutor;
  }

  public async refreshLiveFeeds(): Promise<SocialMediaInsightsSnapshot> {
    if (!this.inFlightFeedRefresh) {
      this.inFlightFeedRefresh = (async () => {
        const results = await Promise.allSettled(
          HYDERABAD_INFRA_RSS_FEEDS.map(async (feed) => {
            const xml = await this.rssFetcher(feed.url);
            return { feed, items: parseRssXmlItems(xml) };
          })
        );

        const freshMap = new Map<string, SocialDiscussionTrend>();
        const nowIso = new Date().toISOString();

        for (const outcome of results) {
          if (outcome.status !== "fulfilled") continue;
          const { feed, items } = outcome.value;
          let addedFromFeed = 0;

          for (const item of items) {
            if (addedFromFeed >= MAX_ITEMS_PER_FEED || freshMap.size >= MAX_FEED_TRENDS) {
              break;
            }
            if (!isRelevantHyderabadCivilDiscussion(item.title, item.description)) {
              continue;
            }

            const combinedText = `${item.title} ${item.description} ${item.source}`;
            const corridor = classifyHyderabadCorridor(combinedText);
            const signalType = classifySignalType(combinedText);
            const { channel, communityName } = classifySourceChannel(
              item.source,
              item.link,
              combinedText,
              feed.hintChannel
            );

            const fingerprint = `rss|${item.title.toLowerCase().slice(0, 72)}`;
            const id = `soc-${crypto.createHash("sha256").update(fingerprint).digest("hex").slice(0, 14)}`;
            if (freshMap.has(id)) continue;

            const parsedDate = Date.parse(item.pubDate);
            const publishedAt = Number.isFinite(parsedDate)
              ? new Date(parsedDate).toISOString()
              : nowIso;

            const cleanSummary =
              item.description && item.description.length > 25 && item.description !== item.title
                ? item.description.slice(0, 220)
                : `Active ${corridor} discussion tracked via ${communityName} — signal: ${signalType}.`;

            freshMap.set(id, {
              id,
              title: item.title,
              summary: cleanSummary,
              channel,
              communityName,
              corridor,
              signalType,
              publishedAt,
              sourceUrl: item.link,
              sourceTitle: item.source,
              isAiGrounded: false,
              tags: extractDiscussionTags(combinedText, corridor),
            });
            addedFromFeed += 1;
          }
        }

        if (freshMap.size > 0) {
          this.feedTrends = freshMap;
          this.lastUpdatedAt = nowIso;
          this.lastFeedFetchMs = Date.now();
        }
      })()
        .catch((err) => {
          logger.warn(
            { err: err instanceof Error ? err.message : String(err) },
            "[SocialInsights] Live feed refresh encountered an error"
          );
        })
        .finally(() => {
          this.inFlightFeedRefresh = null;
        });
    }

    await this.inFlightFeedRefresh;
    return this.getSnapshot();
  }

  public async runAiGroundedScan(focusCorridor?: string): Promise<SocialMediaInsightsSnapshot> {
    if (!this.inFlightAiScan) {
      this.inFlightAiScan = (async () => {
        try {
          const response = await this.aiExecutor(focusCorridor);
          const nowIso = new Date().toISOString();
          const { trends, groundingSources } = parseAiGroundedSocialResponse(response, nowIso);

          for (const trend of trends) {
            this.aiTrends.set(trend.id, trend);
          }

          if (groundingSources.length > 0) {
            const merged = new Map<string, GroundingSourceLink>();
            for (const src of [...groundingSources, ...this.groundingSources]) {
              if (!merged.has(src.uri)) merged.set(src.uri, src);
            }
            this.groundingSources = Array.from(merged.values()).slice(0, 16);
          }

          this.lastAiScannedAt = nowIso;
          this.lastUpdatedAt = nowIso;
          this.lastAiError = null;
          this.lastAiErrorCode = null;
        } catch (err) {
          const classified = classifyGeminiError(err);
          this.lastAiError = classified.message;
          this.lastAiErrorCode = classified.code;
          throw classified;
        }
      })().finally(() => {
        this.inFlightAiScan = null;
      });
    }

    await this.inFlightAiScan;
    return this.getSnapshot();
  }

  public async getInsights(
    filters: SocialInsightsFilters = {}
  ): Promise<SocialMediaInsightsSnapshot> {
    const isStale = Date.now() - this.lastFeedFetchMs > FEED_CACHE_TTL_MS;
    if (this.feedTrends.size === 0 || isStale) {
      await this.refreshLiveFeeds();
    }
    return this.getSnapshot(filters);
  }

  public getSnapshot(filters: SocialInsightsFilters = {}): SocialMediaInsightsSnapshot {
    const combinedMap = new Map<string, SocialDiscussionTrend>();
    for (const trend of this.aiTrends.values()) {
      combinedMap.set(trend.id, trend);
    }
    for (const trend of this.feedTrends.values()) {
      if (!combinedMap.has(trend.id)) {
        combinedMap.set(trend.id, trend);
      }
    }

    const allTrends = Array.from(combinedMap.values());
    const filteredTrends = filterSocialTrends(allTrends, filters);
    const { topCorridors, trendingHashtags, channelBreakdown } = computeCorridorMomentum(allTrends);

    return {
      trends: filteredTrends,
      totalCount: allTrends.length,
      filteredCount: filteredTrends.length,
      topCorridors,
      trendingHashtags,
      channelBreakdown,
      groundingSources: this.groundingSources,
      lastUpdatedAt: this.lastUpdatedAt,
      aiScanStatus: {
        lastScannedAt: this.lastAiScannedAt,
        lastError: this.lastAiError,
        lastErrorCode: this.lastAiErrorCode,
      },
    };
  }

  public resetForTests(): void {
    this.feedTrends.clear();
    this.aiTrends.clear();
    this.groundingSources = [];
    this.lastUpdatedAt = null;
    this.lastFeedFetchMs = 0;
    this.lastAiScannedAt = null;
    this.lastAiError = null;
    this.lastAiErrorCode = null;
    this.inFlightFeedRefresh = null;
    this.inFlightAiScan = null;
  }
}

export const socialInsightsService = new SocialInsightsService();
