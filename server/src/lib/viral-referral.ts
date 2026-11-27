export type InviteChannel = "whatsapp" | "linkedin" | "direct" | "site_visit";

export type TradeFocus =
  | "general_civil"
  | "rcc_structural"
  | "waterproofing"
  | "painting_finishing"
  | "plumbing_mep"
  | "industrial_shed";

export interface ViralRewardTierDefinition {
  id: string;
  level: number;
  name: string;
  audienceTag: string;
  minBidsInitiated: number;
  perks: string[];
}

export interface ViralRewardTierProgress extends ViralRewardTierDefinition {
  unlocked: boolean;
  isCurrent: boolean;
  bidsRemaining: number;
  progressPct: number;
}

export interface ViralRewardTierDashboard {
  successfulBidsInitiated: number;
  currentTier: ViralRewardTierDefinition;
  nextTier: ViralRewardTierDefinition | null;
  bidsNeededForNext: number;
  nextTierProgressPct: number;
  overallProgressPct: number;
  tiers: ViralRewardTierProgress[];
}

export const VIRAL_REWARD_TIERS: ViralRewardTierDefinition[] = [
  {
    id: "starter",
    level: 0,
    name: "Network Starter",
    audienceTag: "New referrer",
    minBidsInitiated: 0,
    perks: [
      "Unlimited unique tracked contractor invite links",
      "Real-time link visit, signup, and bid attribution",
    ],
  },
  {
    id: "catalyst",
    level: 1,
    name: "Bid Catalyst",
    audienceTag: "First active contractor bids",
    minBidsInitiated: 1,
    perks: [
      "Priority manual BOQ digitization & quote formatting",
      "Verified Referrer badge on contractor & buyer profile",
    ],
  },
  {
    id: "connector",
    level: 2,
    name: "Corridor Connector",
    audienceTag: "Growing Hyderabad trade circle",
    minBidsInitiated: 5,
    perks: [
      "Early WhatsApp alerts when matching Hyderabad civil BOQs open",
      "Priority escrow milestone review & support desk",
    ],
  },
  {
    id: "leader",
    level: 3,
    name: "Trade Network Leader",
    audienceTag: "Multi-trade contractor hub",
    minBidsInitiated: 12,
    perks: [
      "0% platform fee pass on awarded pilot contracts",
      "Expanded daily AI Bid Range & Tender Risk Analyzer scans",
      "Founder-screened Hyderabad Civil Works Directory placement",
    ],
  },
  {
    id: "syndicate",
    level: 4,
    name: "Founding Syndicate Partner",
    audienceTag: "City-wide contractor network",
    minBidsInitiated: 25,
    perks: [
      "50% permanent Founding Partner discount on Pro Contractor Pass",
      "Direct introductions to Hyderabad RWA & commercial procurement committees",
      "Co-branded partner spotlight across weekly tender broadcasts",
    ],
  },
];

export const TRADE_FOCUS_LABELS: Record<TradeFocus, string> = {
  general_civil: "General Civil Works",
  rcc_structural: "RCC & Structural",
  waterproofing: "Waterproofing & Repair",
  painting_finishing: "Painting & Finishing",
  plumbing_mep: "Plumbing & MEP",
  industrial_shed: "Industrial Shed & Fabrication",
};

export const INVITE_CHANNEL_LABELS: Record<InviteChannel, string> = {
  whatsapp: "WhatsApp",
  linkedin: "LinkedIn",
  direct: "Direct / SMS",
  site_visit: "Site / Hardware Dealer",
};

const SUCCESSFUL_BID_STATUSES = new Set([
  "active",
  "envelope_a_pending",
  "envelope_a_approved",
  "accepted",
]);

export function isSuccessfulBidStatus(status: string | null | undefined): boolean {
  if (!status) return false;
  return SUCCESSFUL_BID_STATUSES.has(status.toLowerCase());
}

export function sanitizeCampaignSlug(label: string): string {
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || "contractor-network";
}

export function buildContractorInviteLink(params: {
  origin: string;
  referralCode: string;
  campaignLabel?: string;
  channel?: InviteChannel;
  tradeFocus?: TradeFocus;
}): string {
  const cleanOrigin = params.origin.replace(/\/$/, "");
  const channel = params.channel ?? "whatsapp";
  const slug = params.campaignLabel
    ? sanitizeCampaignSlug(params.campaignLabel)
    : "hyd_civil_pilot";

  const query = new URLSearchParams({
    ref: params.referralCode,
    utm_source: channel,
    utm_medium: "contractor_referral",
    utm_campaign: slug,
  });

  if (params.tradeFocus && params.tradeFocus !== "general_civil") {
    query.set("trade", params.tradeFocus);
  }

  return `${cleanOrigin}/register?${query.toString()}`;
}

export function buildContractorInviteMessages(params: {
  link: string;
  campaignLabel: string;
  tradeFocus: TradeFocus;
  referrerName?: string;
}): { english: string; teluguEnglish: string } {
  const tradeLabel = TRADE_FOCUS_LABELS[params.tradeFocus] || "Civil Works";
  const sender = params.referrerName ? `${params.referrerName} invited you` : "You are invited";

  const english = `${sender} to join OmniBid India (${tradeLabel} — ${params.campaignLabel}). Bid directly on structured Hyderabad BOQs with ₹0 upfront listing fees and transparent milestone payouts. Register free here: ${params.link}`;

  const teluguEnglish = `Namaskaram! ${sender} to OmniBid India (${tradeLabel} — ${params.campaignLabel}). Hyderabad lo verified civil works & BOQ tenders ki ₹0 fee tho direct ga bid cheyachu, middleman cut ledu. Free signup link: ${params.link}`;

  return { english, teluguEnglish };
}

export function computeViralRewardTier(
  successfulBidsInitiated: number
): ViralRewardTierDashboard {
  const safeCount = Math.max(0, Math.floor(Number.isFinite(successfulBidsInitiated) ? successfulBidsInitiated : 0));

  let currentIndex = 0;
  for (let i = 0; i < VIRAL_REWARD_TIERS.length; i++) {
    if (safeCount >= VIRAL_REWARD_TIERS[i].minBidsInitiated) {
      currentIndex = i;
    }
  }

  const currentTier = VIRAL_REWARD_TIERS[currentIndex];
  const nextTier =
    currentIndex < VIRAL_REWARD_TIERS.length - 1
      ? VIRAL_REWARD_TIERS[currentIndex + 1]
      : null;

  const bidsNeededForNext = nextTier
    ? Math.max(0, nextTier.minBidsInitiated - safeCount)
    : 0;

  let nextTierProgressPct = 100;
  if (nextTier) {
    const span = Math.max(1, nextTier.minBidsInitiated - currentTier.minBidsInitiated);
    const gained = Math.max(0, safeCount - currentTier.minBidsInitiated);
    nextTierProgressPct = Math.min(100, Math.round((gained / span) * 100));
  }

  const topThreshold = VIRAL_REWARD_TIERS[VIRAL_REWARD_TIERS.length - 1].minBidsInitiated;
  const overallProgressPct = Math.min(
    100,
    Math.round((safeCount / Math.max(1, topThreshold)) * 100)
  );

  const tiers: ViralRewardTierProgress[] = VIRAL_REWARD_TIERS.map((tier, idx) => {
    const unlocked = safeCount >= tier.minBidsInitiated;
    const bidsRemaining = Math.max(0, tier.minBidsInitiated - safeCount);
    let progressPct = 100;
    if (!unlocked) {
      const prevThreshold = idx > 0 ? VIRAL_REWARD_TIERS[idx - 1].minBidsInitiated : 0;
      const span = Math.max(1, tier.minBidsInitiated - prevThreshold);
      const gained = Math.max(0, safeCount - prevThreshold);
      progressPct = Math.min(100, Math.round((gained / span) * 100));
    }

    return {
      ...tier,
      unlocked,
      isCurrent: idx === currentIndex,
      bidsRemaining,
      progressPct,
    };
  });

  return {
    successfulBidsInitiated: safeCount,
    currentTier,
    nextTier,
    bidsNeededForNext,
    nextTierProgressPct,
    overallProgressPct,
    tiers,
  };
}

export interface NetworkContractorEntry {
  id: string;
  code: string;
  inviteLink: string;
  campaignLabel: string;
  channel: InviteChannel;
  tradeFocus: TradeFocus;
  clicks: number;
  refereeId: string | null;
  refereeEmail: string | null;
  contractorName: string | null;
  contractorCity: string | null;
  contractorRole: string | null;
  kycVerified: boolean;
  status: string;
  bidsInitiated: number;
  awardedBids: number;
  totalBidValueInr: number;
  lastBidAt: string | null;
  createdAt: string;
  convertedAt: string | null;
}

export interface NetworkSummaryMetrics {
  totalLinksCreated: number;
  totalClicks: number;
  verifiedSignups: number;
  activeBiddingContractors: number;
  successfulBidsInitiated: number;
  awardedBidsCount: number;
  networkBidVolumeInr: number;
  signupToBidRatePct: number;
}

export function summarizeContractorNetwork(
  entries: NetworkContractorEntry[]
): NetworkSummaryMetrics {
  const totalLinksCreated = entries.length;
  const totalClicks = entries.reduce((sum, e) => sum + Math.max(0, e.clicks), 0);
  const verifiedSignups = entries.filter(
    (e) =>
      Boolean(e.refereeId) ||
      ["signed_up", "converted", "rewarded"].includes(e.status)
  ).length;
  const activeBiddingContractors = entries.filter((e) => e.bidsInitiated > 0).length;
  const successfulBidsInitiated = entries.reduce((sum, e) => sum + e.bidsInitiated, 0);
  const awardedBidsCount = entries.reduce((sum, e) => sum + e.awardedBids, 0);
  const networkBidVolumeInr = Math.round(
    entries.reduce((sum, e) => sum + e.totalBidValueInr, 0)
  );
  const signupToBidRatePct =
    verifiedSignups > 0
      ? Math.round((activeBiddingContractors / verifiedSignups) * 100)
      : 0;

  return {
    totalLinksCreated,
    totalClicks,
    verifiedSignups,
    activeBiddingContractors,
    successfulBidsInitiated,
    awardedBidsCount,
    networkBidVolumeInr,
    signupToBidRatePct,
  };
}
