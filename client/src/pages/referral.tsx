import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import Layout from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import {
  Award,
  CheckCheck,
  CheckCircle2,
  Copy,
  Link2,
  MessageSquare,
  Plus,
  Search,
  Share2,
  Users,
} from "lucide-react";

const TOKEN_KEY = "omnibid_token";

function authFetch(path: string, options: RequestInit = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  return fetch(`/api${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
}

type InviteChannel = "whatsapp" | "linkedin" | "direct" | "site_visit";
type TradeFocus =
  | "general_civil"
  | "rcc_structural"
  | "waterproofing"
  | "painting_finishing"
  | "plumbing_mep"
  | "industrial_shed";

type ViralRewardTierProgress = {
  id: string;
  level: number;
  name: string;
  audienceTag: string;
  minBidsInitiated: number;
  perks: string[];
  unlocked: boolean;
  isCurrent: boolean;
  bidsRemaining: number;
  progressPct: number;
};

type ViralRewardTierDashboard = {
  successfulBidsInitiated: number;
  currentTier: {
    id: string;
    level: number;
    name: string;
    audienceTag: string;
    minBidsInitiated: number;
    perks: string[];
  };
  nextTier: {
    id: string;
    level: number;
    name: string;
    audienceTag: string;
    minBidsInitiated: number;
    perks: string[];
  } | null;
  bidsNeededForNext: number;
  nextTierProgressPct: number;
  overallProgressPct: number;
  tiers: ViralRewardTierProgress[];
};

type NetworkContractorEntry = {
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
};

type NetworkSummaryMetrics = {
  totalLinksCreated: number;
  totalClicks: number;
  verifiedSignups: number;
  activeBiddingContractors: number;
  successfulBidsInitiated: number;
  awardedBidsCount: number;
  networkBidVolumeInr: number;
  signupToBidRatePct: number;
};

type ReferralStats = {
  referralCode: string;
  referralLink: string;
  shareMessages?: {
    english: string;
    teluguEnglish: string;
  };
  totalReferrals: number;
  convertedReferrals: number;
  totalRewardEarned: number;
  pendingReward: number;
  summary?: NetworkSummaryMetrics;
  rewardTierDashboard?: ViralRewardTierDashboard;
  contractorNetwork?: NetworkContractorEntry[];
};

type CreatedLinkResponse = {
  id: string;
  code: string;
  inviteLink: string;
  campaignLabel: string;
  channel: InviteChannel;
  tradeFocus: TradeFocus;
  refereeEmail: string | null;
  shareMessages: {
    english: string;
    teluguEnglish: string;
  };
};

const CHANNEL_OPTIONS: { value: InviteChannel; label: string }[] = [
  { value: "whatsapp", label: "WhatsApp" },
  { value: "linkedin", label: "LinkedIn" },
  { value: "direct", label: "Direct / SMS" },
  { value: "site_visit", label: "Site Visit" },
];

const TRADE_OPTIONS: { value: TradeFocus; label: string }[] = [
  { value: "general_civil", label: "General Civil Works" },
  { value: "rcc_structural", label: "RCC & Structural" },
  { value: "waterproofing", label: "Waterproofing & Repair" },
  { value: "painting_finishing", label: "Painting & Finishing" },
  { value: "plumbing_mep", label: "Plumbing & MEP" },
  { value: "industrial_shed", label: "Industrial Shed & Fabrication" },
];

const CHANNEL_LABEL_MAP: Record<InviteChannel, string> = {
  whatsapp: "WhatsApp",
  linkedin: "LinkedIn",
  direct: "Direct / SMS",
  site_visit: "Site Visit",
};

const TRADE_LABEL_MAP: Record<TradeFocus, string> = {
  general_civil: "General Civil",
  rcc_structural: "RCC & Structural",
  waterproofing: "Waterproofing",
  painting_finishing: "Painting & Finishing",
  plumbing_mep: "Plumbing & MEP",
  industrial_shed: "Industrial Shed",
};

const STATUS_LABELS: Record<string, string> = {
  pending: "Link Active",
  clicked: "Link Visited",
  signed_up: "Signed Up",
  converted: "Bidding Active",
  rewarded: "Reward Credited",
};

type FilterTab = "all" | "bidding" | "signed_up" | "pending";

function formatInr(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "₹0";
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

function formatCompactInr(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "₹0";
  if (amount >= 10_000_000) return `₹${(amount / 10_000_000).toFixed(2)} Cr`;
  if (amount >= 100_000) return `₹${(amount / 100_000).toFixed(2)} L`;
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}

export default function Referral() {
  const { user } = useAuth();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [campaignLabel, setCampaignLabel] = useState("");
  const [channel, setChannel] = useState<InviteChannel>("whatsapp");
  const [tradeFocus, setTradeFocus] = useState<TradeFocus>("rcc_structural");
  const [refereeEmail, setRefereeEmail] = useState("");
  const [latestCreatedLink, setLatestCreatedLink] = useState<CreatedLinkResponse | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<FilterTab>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const { data: stats, isLoading, isError, refetch } = useQuery<ReferralStats>({
    queryKey: ["/referrals/my"],
    queryFn: async () => {
      const res = await authFetch("/referrals/my");
      if (!res.ok) throw new Error("Failed to load viral referral data");
      return res.json();
    },
    enabled: !!user,
  });

  const createLink = useMutation({
    mutationFn: async () => {
      const res = await authFetch("/referrals/links", {
        method: "POST",
        body: JSON.stringify({
          campaignLabel: campaignLabel.trim(),
          channel,
          tradeFocus,
          refereeEmail: refereeEmail.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Failed to generate link" }));
        throw new Error(err.error ?? "Failed to generate unique invitation link");
      }
      return (await res.json()) as CreatedLinkResponse;
    },
    onSuccess: (created) => {
      setLatestCreatedLink(created);
      setCampaignLabel("");
      setRefereeEmail("");
      toast({
        title: "Unique contractor link generated",
        description: `Code ${created.code} is live and tracking clicks, signups, and initiated bids.`,
      });
      queryClient.invalidateQueries({ queryKey: ["/referrals/my"] });
    },
    onError: (err: Error) => {
      toast({
        title: "Could not create link",
        description: err.message,
        variant: "destructive",
      });
    },
  });

  async function copyToClipboard(text: string, key: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 2000);
      toast({ title: label });
    } catch {
      toast({ title: "Clipboard unavailable", variant: "destructive" });
    }
  }

  async function handleNativeShare(url: string, text: string) {
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({
          title: "Join OmniBid India Contractor Network",
          text,
          url,
        });
        return;
      } catch {
        // user cancelled or browser unsupported
      }
    }
    await copyToClipboard(text, "native_share", "Invite message copied to clipboard");
  }

  const networkEntries = stats?.contractorNetwork ?? [];
  const summary = stats?.summary;
  const tierDashboard = stats?.rewardTierDashboard;

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return networkEntries.filter((entry) => {
      if (statusFilter === "bidding" && entry.bidsInitiated === 0) return false;
      if (
        statusFilter === "signed_up" &&
        !(entry.bidsInitiated === 0 && (entry.status === "signed_up" || Boolean(entry.refereeId)))
      ) {
        return false;
      }
      if (
        statusFilter === "pending" &&
        !(entry.status === "pending" || entry.status === "clicked")
      ) {
        return false;
      }
      if (!q) return true;
      return (
        entry.campaignLabel.toLowerCase().includes(q) ||
        entry.code.toLowerCase().includes(q) ||
        (entry.contractorName ?? "").toLowerCase().includes(q) ||
        (entry.refereeEmail ?? "").toLowerCase().includes(q) ||
        (entry.contractorCity ?? "").toLowerCase().includes(q)
      );
    });
  }, [networkEntries, statusFilter, searchQuery]);

  const topContributors = useMemo(() => {
    return [...networkEntries]
      .filter((e) => e.bidsInitiated > 0 || e.clicks > 0)
      .sort((a, b) => b.bidsInitiated - a.bidsInitiated || b.totalBidValueInr - a.totalBidValueInr)
      .slice(0, 5);
  }, [networkEntries]);

  const maxContributorBids = Math.max(
    1,
    ...topContributors.map((c) => c.bidsInitiated)
  );

  if (!user) {
    return (
      <Layout>
        <div className="max-w-lg mx-auto text-center py-16 px-4 space-y-4 font-['DM_Sans',sans-serif]">
          <h1 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-bold text-slate-900 dark:text-slate-100">
            Viral Contractor Referral Dashboard
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Sign in to generate unique tracked invitation links for your contractor network and visualize every bid your circle initiates toward operational reward tiers.
          </p>
          <Link
            href="/login"
            className="inline-flex items-center rounded-lg bg-[#1E40AF] hover:bg-blue-900 text-white text-sm font-semibold px-4 py-2 transition-colors whitespace-nowrap"
          >
            Sign In to Open Dashboard
          </Link>
        </div>
      </Layout>
    );
  }

  const masterShareText =
    stats?.shareMessages?.english ??
    `Join the OmniBid India Hyderabad Civil Works pilot — submit free itemized contractor quotes on structured BOQs: ${stats?.referralLink ?? ""}`;

  const masterWhatsappHref = stats?.referralLink
    ? `https://wa.me/?text=${encodeURIComponent(masterShareText)}`
    : "#";

  const masterTeluguHref = stats?.shareMessages?.teluguEnglish
    ? `https://wa.me/?text=${encodeURIComponent(stats.shareMessages.teluguEnglish)}`
    : masterWhatsappHref;

  const funnelSteps = summary
    ? [
        { label: "Unique Links Created", count: summary.totalLinksCreated },
        { label: "Contractor Link Visits", count: summary.totalClicks },
        { label: "Verified Signups", count: summary.verifiedSignups },
        { label: "Active Bidding Contractors", count: summary.activeBiddingContractors },
        { label: "Successful Bids Initiated", count: summary.successfulBidsInitiated },
      ]
    : [];
  const maxFunnelCount = Math.max(1, ...funnelSteps.map((s) => s.count));

  return (
    <Layout>
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8 font-['DM_Sans',sans-serif]">
        {/* Page Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-200 dark:border-slate-800">
          <div className="space-y-1.5 max-w-2xl">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Viral Referral Tracking · Contractor Network Attribution · Hyderabad &amp; Telangana Pilot
            </p>
            <h1 className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50 text-balance">
              Contractor Network &amp; Reward-Tier Dashboard
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Generate unique tracked invitation links for WhatsApp contractor circles, hardware dealers, or individual subcontractors, and track every successful bid your network initiates.
            </p>
          </div>
          {stats?.referralLink && (
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                size="sm"
                onClick={() => copyToClipboard(stats.referralLink, "header_master", "Master referral link copied")}
                className="bg-[#1E40AF] hover:bg-blue-900 text-white whitespace-nowrap shrink-0"
              >
                {copiedId === "header_master" ? (
                  <CheckCheck className="h-4 w-4 mr-1.5" />
                ) : (
                  <Copy className="h-4 w-4 mr-1.5" />
                )}
                {copiedId === "header_master" ? "Copied Master Link" : "Copy Master Link"}
              </Button>
            </div>
          )}
        </div>

        {/* Error State */}
        {isError && (
          <div className="rounded-lg border border-red-200 dark:border-red-900 bg-white dark:bg-slate-900 p-5 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-red-700 dark:text-red-400">
                Could not load referral network metrics
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                Please check your connection and try refreshing your contractor network stats.
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
              Retry
            </Button>
          </div>
        )}

        {/* 4-Column Summary KPI Strip */}
        {isLoading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-28 rounded-lg" />
            ))}
          </div>
        ) : summary && tierDashboard ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Successful Bids Initiated
              </p>
              <p
                data-testid="kpi-bids-initiated"
                className="font-mono tabular-nums text-3xl font-bold text-[#1E40AF] dark:text-blue-400 mt-1.5"
              >
                {summary.successfulBidsInitiated}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 font-mono tabular-nums">
                {summary.awardedBidsCount} awarded · {summary.signupToBidRatePct}% signup-to-bid
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Active Bidding Contractors
              </p>
              <p
                data-testid="kpi-active-contractors"
                className="font-mono tabular-nums text-3xl font-bold text-slate-900 dark:text-slate-100 mt-1.5"
              >
                {summary.activeBiddingContractors}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 font-mono tabular-nums">
                {summary.verifiedSignups} signups · {summary.totalClicks} link visits
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Network Bid Volume
              </p>
              <p
                data-testid="kpi-bid-volume"
                className="font-mono tabular-nums text-3xl font-bold text-slate-900 dark:text-slate-100 mt-1.5"
              >
                {formatCompactInr(summary.networkBidVolumeInr)}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 font-mono tabular-nums">
                {formatInr(summary.networkBidVolumeInr)} total quoted
              </p>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Current Reward Tier
              </p>
              <p
                data-testid="kpi-current-tier"
                className="font-['Plus_Jakarta_Sans',sans-serif] text-lg font-bold text-slate-900 dark:text-slate-100 mt-2 leading-snug"
              >
                {tierDashboard.currentTier.name}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 font-mono tabular-nums">
                {tierDashboard.nextTier
                  ? `${tierDashboard.bidsNeededForNext} more ${tierDashboard.bidsNeededForNext === 1 ? "bid" : "bids"} to ${tierDashboard.nextTier.name}`
                  : "Top founding tier unlocked"}
              </p>
            </div>
          </div>
        ) : null}

        {/* Reward-Tier Progression & Network Bid Visualization */}
        {isLoading ? (
          <Skeleton className="h-80 rounded-lg" />
        ) : tierDashboard && summary ? (
          <section
            aria-label="Reward-Tier Progress Dashboard"
            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-7"
          >
            {/* Section Title & Progress Summary */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-lg font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Award className="h-4 w-4 text-[#D97706] shrink-0" />
                  Reward-Tier Progression by Successful Network Bids
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Every valid bid initiated by a contractor who joined via your invitation links advances your operational reward tier.
                </p>
              </div>
              <div className="text-left sm:text-right font-mono tabular-nums shrink-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {tierDashboard.successfulBidsInitiated} / 25 bids
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {tierDashboard.overallProgressPct}% of Founding Syndicate milestone
                </p>
              </div>
            </div>

            {/* Stepped Tier Progress Bar */}
            <div className="space-y-3">
              <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-[#1E40AF] dark:bg-blue-500 transition-all duration-300"
                  style={{ width: `${Math.max(4, tierDashboard.overallProgressPct)}%` }}
                  role="progressbar"
                  aria-valuenow={tierDashboard.successfulBidsInitiated}
                  aria-valuemin={0}
                  aria-valuemax={25}
                  aria-label="Successful network bids progress"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-1">
                {tierDashboard.tiers.map((tier) => (
                  <div
                    key={tier.id}
                    className={`pt-2 border-t-2 transition-colors ${
                      tier.unlocked
                        ? "border-emerald-600 dark:border-emerald-500"
                        : tier.isCurrent
                          ? "border-[#1E40AF] dark:border-blue-500"
                          : "border-slate-200 dark:border-slate-800"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono tabular-nums text-xs font-semibold text-slate-700 dark:text-slate-300">
                        {tier.minBidsInitiated} {tier.minBidsInitiated === 1 ? "bid" : "bids"}
                      </span>
                      <span
                        className={`text-xs font-medium ${
                          tier.unlocked
                            ? "text-emerald-700 dark:text-emerald-400"
                            : "text-slate-400 dark:text-slate-500"
                        }`}
                      >
                        {tier.unlocked ? "Unlocked" : `${tier.bidsRemaining} left`}
                      </span>
                    </div>
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                      {tier.name}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* 2-Column Visual Analytics: Bid Initiation Bars + Viral Funnel */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 pt-6 border-t border-slate-200 dark:border-slate-800">
              {/* Left: Bid Initiation by Referred Contractor / Link */}
              <div className="space-y-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Bids Initiated by Referred Network
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    Top {topContributors.length} links
                  </span>
                </div>

                {topContributors.length === 0 ? (
                  <div className="py-8 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-lg px-4">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                      No network bids recorded yet
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Generate a contractor link below and share it in your Hyderabad civil WhatsApp group to see live bid bars here.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    {topContributors.map((entry) => {
                      const pct = Math.max(
                        entry.bidsInitiated > 0 ? 12 : 4,
                        Math.round((entry.bidsInitiated / maxContributorBids) * 100)
                      );
                      return (
                        <div key={entry.id} className="space-y-1.5">
                          <div className="flex items-baseline justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <span className="font-medium text-slate-900 dark:text-slate-100 truncate block">
                                {entry.contractorName || entry.campaignLabel}
                              </span>
                              <span className="text-slate-500 dark:text-slate-400">
                                {CHANNEL_LABEL_MAP[entry.channel]} · {TRADE_LABEL_MAP[entry.tradeFocus]}
                              </span>
                            </div>
                            <div className="text-right font-mono tabular-nums shrink-0">
                              <span className="font-semibold text-slate-900 dark:text-slate-100">
                                {entry.bidsInitiated} {entry.bidsInitiated === 1 ? "bid" : "bids"}
                              </span>
                              <span className="text-slate-500 dark:text-slate-400 ml-2">
                                {formatCompactInr(entry.totalBidValueInr)}
                              </span>
                            </div>
                          </div>
                          <div className="w-full h-2 rounded-sm bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full transition-all duration-300 ${
                                entry.bidsInitiated > 0
                                  ? "bg-[#1E40AF] dark:bg-blue-500"
                                  : "bg-slate-300 dark:bg-slate-700"
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Right: Viral Conversion Funnel */}
              <div className="space-y-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Network Conversion Funnel
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Link Visit → Signup → Active Bid
                  </span>
                </div>

                <div className="space-y-3">
                  {funnelSteps.map((step, idx) => {
                    const widthPct = Math.max(
                      step.count > 0 ? 10 : 3,
                      Math.round((step.count / maxFunnelCount) * 100)
                    );
                    const isFinal = idx === funnelSteps.length - 1;
                    return (
                      <div key={step.label} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-slate-600 dark:text-slate-300">
                            {step.label}
                          </span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                            {step.count}
                          </span>
                        </div>
                        <div className="w-full h-2 rounded-sm bg-slate-100 dark:bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full transition-all duration-300 ${
                              isFinal
                                ? "bg-emerald-600 dark:bg-emerald-500"
                                : "bg-slate-700 dark:bg-slate-400"
                            }`}
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 4 Unlockable Reward Tiers Comparison Grid */}
            <div className="pt-6 border-t border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
                <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Reward Tiers &amp; Operational Perks
                </h3>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Unlocked automatically as referred contractors submit verified bids
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                {tierDashboard.tiers
                  .filter((t) => t.level > 0)
                  .map((tier) => (
                    <div
                      key={tier.id}
                      className={`rounded-lg border p-4 flex flex-col justify-between gap-3 ${
                        tier.isCurrent
                          ? "border-[#1E40AF] dark:border-blue-500 bg-blue-50/30 dark:bg-blue-950/20"
                          : "border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/40"
                      }`}
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-500 dark:text-slate-400">
                            {tier.audienceTag}
                          </span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {tier.minBidsInitiated}+ bids
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <CheckCircle2
                            className={`h-4 w-4 shrink-0 ${
                              tier.unlocked
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-slate-300 dark:text-slate-700"
                            }`}
                          />
                          <h4 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-bold text-slate-900 dark:text-slate-100">
                            {tier.name}
                          </h4>
                        </div>

                        <ul className="space-y-1.5 pt-1 text-xs text-slate-600 dark:text-slate-300">
                          {tier.perks.map((perk) => (
                            <li key={perk} className="leading-snug">
                              · {perk}
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 flex items-center justify-between text-xs">
                        <span
                          className={
                            tier.unlocked
                              ? "font-semibold text-emerald-700 dark:text-emerald-400"
                              : "text-slate-500 dark:text-slate-400"
                          }
                        >
                          {tier.unlocked
                            ? tier.isCurrent
                              ? "Current active tier"
                              : "Unlocked"
                            : `${tier.bidsRemaining} ${tier.bidsRemaining === 1 ? "bid" : "bids"} to unlock`}
                        </span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {tier.progressPct}%
                        </span>
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          </section>
        ) : null}

        {/* Unique Contractor Network Link Generator + Master Share Link */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Left (7 cols): Generate Unique Contractor Network Link */}
          <div className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div>
              <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Link2 className="h-4 w-4 text-[#1E40AF] dark:text-blue-400 shrink-0" />
                Generate Unique Contractor Network Link
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Create separate tracked links for each WhatsApp group, hardware dealer counter, or subcontractor so you can see which circle initiates the most bids.
              </p>
            </div>

            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="campaign-label" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Contractor Group or Contact Name
                </Label>
                <Input
                  id="campaign-label"
                  data-testid="input-campaign-label"
                  placeholder="e.g., Kondapur RCC Contractors Group or Sri Balaji Civil"
                  value={campaignLabel}
                  onChange={(e) => setCampaignLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && campaignLabel.trim().length >= 2) {
                      createLink.mutate();
                    }
                  }}
                />
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300 block">
                  Distribution Channel
                </span>
                <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                  {CHANNEL_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setChannel(opt.value)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        channel === opt.value
                          ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm"
                          : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="trade-focus" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Trade Focus
                  </Label>
                  <select
                    id="trade-focus"
                    value={tradeFocus}
                    onChange={(e) => setTradeFocus(e.target.value as TradeFocus)}
                    className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1E40AF]"
                  >
                    {TRADE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="referee-email" className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Contractor Email (optional)
                  </Label>
                  <Input
                    id="referee-email"
                    type="email"
                    placeholder="contractor@firm.in"
                    value={refereeEmail}
                    onChange={(e) => setRefereeEmail(e.target.value)}
                  />
                </div>
              </div>

              <div className="pt-1 flex items-center justify-between gap-3">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Supports multiple contractor signups per group link
                </span>
                <Button
                  type="button"
                  data-testid="button-generate-link"
                  disabled={campaignLabel.trim().length < 2 || createLink.isPending}
                  onClick={() => createLink.mutate()}
                  className="bg-[#1E40AF] hover:bg-blue-900 text-white whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4 mr-1.5" />
                  {createLink.isPending ? "Generating..." : "Generate Unique Link"}
                </Button>
              </div>
            </div>

            {/* Freshly Generated Unique Link Result */}
            {latestCreatedLink && (
              <div
                data-testid="generated-link-output"
                className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    Ready to share · {latestCreatedLink.campaignLabel}
                  </span>
                  <code className="font-mono text-slate-700 dark:text-slate-300">
                    {latestCreatedLink.code}
                  </code>
                </div>

                <div className="flex gap-2">
                  <Input
                    value={latestCreatedLink.inviteLink}
                    readOnly
                    className="text-xs font-mono bg-slate-50 dark:bg-slate-950"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 whitespace-nowrap"
                    onClick={() =>
                      copyToClipboard(
                        latestCreatedLink.inviteLink,
                        latestCreatedLink.code,
                        "Unique contractor link copied"
                      )
                    }
                  >
                    {copiedId === latestCreatedLink.code ? (
                      <CheckCheck className="h-4 w-4 text-emerald-600 mr-1.5" />
                    ) : (
                      <Copy className="h-4 w-4 mr-1.5" />
                    )}
                    {copiedId === latestCreatedLink.code ? "Copied" : "Copy"}
                  </Button>
                </div>

                <div className="flex flex-wrap gap-2">
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(latestCreatedLink.shareMessages.english)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center rounded-md border border-emerald-600/30 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 transition-colors whitespace-nowrap"
                  >
                    <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
                    WhatsApp (English)
                  </a>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(latestCreatedLink.shareMessages.teluguEnglish)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                  >
                    <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
                    WhatsApp (Telugu-English)
                  </a>
                </div>
              </div>
            )}
          </div>

          {/* Right (5 cols): Master Shareable Link */}
          <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              <div>
                <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100">
                  Your Master Registration Link
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Permanent personal code for quick forwarding. Any contractor who registers through this URL is linked to your bid tier automatically.
                </p>
              </div>

              {isLoading ? (
                <Skeleton className="h-10 w-full" />
              ) : (
                <div className="space-y-3">
                  <div className="flex gap-2">
                    <Input
                      value={stats?.referralLink ?? ""}
                      readOnly
                      className="text-xs font-mono bg-slate-50 dark:bg-slate-950"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0 whitespace-nowrap"
                      onClick={() =>
                        stats?.referralLink &&
                        copyToClipboard(stats.referralLink, "master", "Master link copied")
                      }
                    >
                      {copiedId === "master" ? (
                        <CheckCheck className="h-4 w-4 text-emerald-600 mr-1.5" />
                      ) : (
                        <Copy className="h-4 w-4 mr-1.5" />
                      )}
                      {copiedId === "master" ? "Copied" : "Copy"}
                    </Button>
                  </div>

                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Master code:{" "}
                    <code className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {stats?.referralCode}
                    </code>
                  </p>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                1-tap contractor invite messages
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    stats?.referralLink && handleNativeShare(stats.referralLink, masterShareText)
                  }
                  className="whitespace-nowrap"
                >
                  <Share2 className="h-3.5 w-3.5 mr-1.5" />
                  Share
                </Button>
                <a
                  href={masterWhatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center rounded-md border border-emerald-600/30 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 transition-colors whitespace-nowrap"
                >
                  <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
                  WhatsApp (EN)
                </a>
                <a
                  href={masterTeluguHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
                  WhatsApp (Telugu-EN)
                </a>
              </div>
            </div>
          </div>
        </section>

        {/* Tracked Contractor Network & Invitation Links Table */}
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-slate-500 shrink-0" />
              <div>
                <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100">
                  Tracked Contractor Network &amp; Invite Links
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Live attribution of clicks, verified contractor registrations, and bids initiated per link.
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search contractor or campaign..."
                  className="pl-8 h-8 text-xs w-full sm:w-56"
                />
              </div>

              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "bidding", label: "Bidding Active" },
                    { id: "signed_up", label: "Signed Up" },
                    { id: "pending", label: "Pending" },
                  ] as { id: FilterTab; label: string }[]
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      statusFilter === tab.id
                        ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm"
                        : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {isLoading ? (
            <div className="p-5 space-y-3">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="py-12 px-6 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                {networkEntries.length === 0
                  ? "No contractor invitation links created yet"
                  : "No links match this filter"}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                {networkEntries.length === 0
                  ? "Use the link generator above to create a unique WhatsApp or LinkedIn invite link for your civil contractor network."
                  : "Try switching back to All or clearing your search query."}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-4 font-medium">Campaign / Contractor</th>
                    <th className="py-2.5 px-4 font-medium">Channel · Trade</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Visits</th>
                    <th className="py-2.5 px-4 font-medium text-right">Bids Initiated</th>
                    <th className="py-2.5 px-4 font-medium text-right">Bid Volume</th>
                    <th className="py-2.5 px-4 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredEntries.map((entry) => {
                    const statusLabel =
                      entry.bidsInitiated > 0
                        ? "Bidding Active"
                        : STATUS_LABELS[entry.status] ?? entry.status;
                    const statusTone =
                      entry.bidsInitiated > 0
                        ? "text-emerald-700 dark:text-emerald-400 font-semibold"
                        : entry.status === "signed_up"
                          ? "text-[#1E40AF] dark:text-blue-400 font-medium"
                          : "text-slate-600 dark:text-slate-400";

                    return (
                      <tr
                        key={entry.id}
                        className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900 dark:text-slate-100">
                            {entry.contractorName || entry.campaignLabel}
                          </p>
                          <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                            {entry.contractorName ? `${entry.campaignLabel} · ` : ""}
                            {entry.refereeEmail ? `${entry.refereeEmail} · ` : ""}
                            <span className="font-mono">{entry.code}</span>
                          </p>
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {CHANNEL_LABEL_MAP[entry.channel]} · {TRADE_LABEL_MAP[entry.tradeFocus]}
                        </td>
                        <td className={`py-3 px-4 whitespace-nowrap ${statusTone}`}>
                          {statusLabel}
                          {entry.kycVerified && (
                            <span className="text-slate-400 dark:text-slate-500 font-normal">
                              {" "}· KYC
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {entry.clicks}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                          {entry.bidsInitiated}
                          {entry.awardedBids > 0 && (
                            <span className="text-emerald-700 dark:text-emerald-400 font-normal ml-1">
                              ({entry.awardedBids} won)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {formatCompactInr(entry.totalBidValueInr)}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              copyToClipboard(
                                entry.inviteLink,
                                entry.id,
                                `Copied link for ${entry.campaignLabel}`
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#1E40AF] dark:text-blue-400 hover:underline whitespace-nowrap"
                          >
                            {copiedId === entry.id ? (
                              <>
                                <CheckCheck className="h-3.5 w-3.5 text-emerald-600" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" />
                                Copy Link
                              </>
                            )}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </Layout>
  );
}
