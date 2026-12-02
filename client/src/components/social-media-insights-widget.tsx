import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Clock,
  ExternalLink,
  Flame,
  Globe,
  HardHat,
  Hash,
  Linkedin,
  Loader2,
  MapPin,
  MessageSquareText,
  Newspaper,
  PlusCircle,
  RefreshCw,
  Search,
  Sparkles,
  TrendingUp,
  X,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export interface GroundingSourceLink {
  uri: string;
  title: string;
  hostname: string;
}

export interface SocialDiscussionTrend {
  id: string;
  title: string;
  summary: string;
  channel: "LinkedIn" | "Civil Engineering Groups" | "Infra Trade & Local Media";
  communityName: string;
  corridor: string;
  signalType: "Demand Surge" | "Tender Watch" | "Execution Bottleneck" | "Policy & Approval";
  publishedAt: string;
  sourceUrl: string;
  sourceTitle: string;
  isAiGrounded: boolean;
  tags: string[];
}

export interface TrendingCorridorSummary {
  corridor: string;
  discussionCount: number;
  dominantSignal: string;
  sharePct: number;
}

export interface SocialMediaInsightsSnapshot {
  trends: SocialDiscussionTrend[];
  totalCount: number;
  filteredCount: number;
  topCorridors: TrendingCorridorSummary[];
  trendingHashtags: Array<{ tag: string; count: number }>;
  channelBreakdown: Array<{ channel: string; count: number }>;
  groundingSources: GroundingSourceLink[];
  lastUpdatedAt: string | null;
  aiScanStatus: {
    lastScannedAt: string | null;
    lastError: string | null;
    lastErrorCode: string | null;
  };
}

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

async function authedRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const token = localStorage.getItem("omnibid_token");
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof payload?.error === "string"
        ? payload.error
        : `Request failed with status ${res.status}`
    );
  }
  return payload as T;
}

const CHANNELS = [
  "LinkedIn",
  "Civil Engineering Groups",
  "Infra Trade & Local Media",
];

const CORRIDORS = [
  "Metro Phase 2 & Airport",
  "HMDA / GHMC Roads & Flyovers",
  "Musi Riverfront & Water",
  "Regional Ring Road (RRR)",
  "Kokapet / Gachibowli / HITEC",
  "Future City & Industrial",
  "Hyderabad General Infra",
];

const SIGNALS = [
  "Demand Surge",
  "Tender Watch",
  "Execution Bottleneck",
  "Policy & Approval",
];

const channelStyles: Record<string, string> = {
  LinkedIn:
    "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300",
  "Civil Engineering Groups":
    "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300",
  "Infra Trade & Local Media":
    "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-900/50 dark:text-slate-300",
};

const signalStyles: Record<string, string> = {
  "Demand Surge":
    "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300",
  "Tender Watch":
    "bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300",
  "Execution Bottleneck":
    "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
  "Policy & Approval":
    "bg-violet-100 text-violet-800 dark:bg-violet-950/50 dark:text-violet-300",
};

function ChannelIcon({ channel }: { channel: string }) {
  if (channel === "LinkedIn") return <Linkedin className="h-3 w-3 shrink-0" />;
  if (channel === "Civil Engineering Groups") return <HardHat className="h-3 w-3 shrink-0" />;
  return <Newspaper className="h-3 w-3 shrink-0" />;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "Recent";
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 60) return `${Math.max(1, diffMin)}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays <= 7) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
  });
}

export function SocialMediaInsightsWidget({ enabled = true }: { enabled?: boolean }) {
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [channel, setChannel] = useState("all");
  const [corridor, setCorridor] = useState("all");
  const [signalType, setSignalType] = useState("all");
  const [aiError, setAiError] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(8);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (channel !== "all") params.set("channel", channel);
    if (corridor !== "all") params.set("corridor", corridor);
    if (signalType !== "all") params.set("signalType", signalType);
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }, [search, channel, corridor, signalType]);

  const { data, isLoading, error } = useQuery<SocialMediaInsightsSnapshot>({
    queryKey: ["market-social-insights", queryString],
    queryFn: () =>
      authedRequest<SocialMediaInsightsSnapshot>(
        `/api/market/social-insights${queryString}`
      ),
    enabled,
  });

  const refreshFeedsMutation = useMutation({
    mutationFn: () =>
      authedRequest<SocialMediaInsightsSnapshot>("/api/market/social-insights/refresh", {
        method: "POST",
        body: JSON.stringify({ mode: "feeds" }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["market-social-insights"] });
    },
  });

  const aiScanMutation = useMutation({
    mutationFn: () =>
      authedRequest<SocialMediaInsightsSnapshot>("/api/market/social-insights/refresh", {
        method: "POST",
        body: JSON.stringify({
          mode: "ai_grounded",
          focusCorridor: corridor !== "all" ? corridor : undefined,
        }),
      }),
    onMutate: () => {
      setAiError(null);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["market-social-insights"] });
    },
    onError: (err: Error) => {
      setAiError(err.message);
    },
  });

  const hasFilters =
    Boolean(search.trim()) ||
    channel !== "all" ||
    corridor !== "all" ||
    signalType !== "all";

  const clearFilters = () => {
    setSearch("");
    setChannel("all");
    setCorridor("all");
    setSignalType("all");
    setVisibleCount(8);
  };

  const trends = data?.trends ?? [];
  const topCorridors = data?.topCorridors ?? [];
  const trendingHashtags = data?.trendingHashtags ?? [];
  const groundingSources = data?.groundingSources ?? [];

  return (
    <Card className="border-slate-200 dark:border-slate-800">
      <CardHeader className="pb-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="space-y-1">
            <CardTitle className="text-lg flex items-center gap-2">
              <MessageSquareText className="h-5 w-5 text-primary shrink-0" />
              Social Media Insights — Hyderabad Infrastructure
            </CardTitle>
            <CardDescription>
              Active discussion trends from LinkedIn, local civil engineering communities, and Hyderabad infrastructure circles.
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => refreshFeedsMutation.mutate()}
              disabled={refreshFeedsMutation.isPending}
              className="h-9 gap-1.5 text-xs"
            >
              {refreshFeedsMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Refresh Feed
            </Button>

            <Button
              size="sm"
              variant="default"
              onClick={() => aiScanMutation.mutate()}
              disabled={aiScanMutation.isPending}
              className="h-9 gap-1.5 text-xs"
            >
              {aiScanMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {aiScanMutation.isPending ? "Scanning Groups..." : "AI LinkedIn & Group Scan"}
            </Button>
          </div>
        </div>

        {/* Corridor Momentum Cards — clickable to filter */}
        {topCorridors.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
            {topCorridors.slice(0, 4).map((item) => {
              const isSelected = corridor === item.corridor;
              return (
                <button
                  key={item.corridor}
                  type="button"
                  onClick={() =>
                    setCorridor(isSelected ? "all" : item.corridor)
                  }
                  className={`text-left rounded-xl border p-3 transition-colors ${
                    isSelected
                      ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                      : "border-border/70 bg-muted/20 hover:border-primary/40 hover:bg-muted/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground truncate">
                      {item.corridor}
                    </span>
                    <span className="text-xs font-semibold text-primary shrink-0">
                      {item.sharePct}%
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
                      style={{ width: `${Math.max(12, item.sharePct)}%` }}
                    />
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>{item.discussionCount} discussions</span>
                    <span className="truncate font-medium text-foreground/80">
                      {item.dominantSignal}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {/* Trending Topics / Hashtags */}
        {trendingHashtags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-muted-foreground inline-flex items-center gap-1 mr-1">
              <Flame className="h-3.5 w-3.5 text-amber-500" />
              Trending:
            </span>
            {trendingHashtags.map((item) => {
              const keyword = item.tag.replace(/^#/, "");
              const isSelected = search.toLowerCase() === keyword.toLowerCase();
              return (
                <button
                  key={item.tag}
                  type="button"
                  onClick={() => setSearch(isSelected ? "" : keyword)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground"
                  }`}
                >
                  <Hash className="h-2.5 w-2.5 opacity-70" />
                  <span>{keyword}</span>
                  <span className="opacity-70">({item.count})</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Filter toolbar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 pt-2 border-t border-border/60">
          <div className="relative lg:col-span-4">
            <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Metro Phase 2, HMDA, flyovers, Musi..."
              className="pl-9 h-9 text-sm"
              aria-label="Search social media insights"
            />
          </div>

          <div className="lg:col-span-3">
            <Select value={channel} onValueChange={setChannel}>
              <SelectTrigger className="h-9 text-xs" aria-label="Filter by source channel">
                <SelectValue placeholder="All Channels" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Channels</SelectItem>
                {CHANNELS.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="lg:col-span-3">
            <Select value={corridor} onValueChange={setCorridor}>
              <SelectTrigger className="h-9 text-xs" aria-label="Filter by Hyderabad corridor">
                <SelectValue placeholder="All Corridors" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Hyderabad Corridors</SelectItem>
                {CORRIDORS.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="lg:col-span-2">
            <Select value={signalType} onValueChange={setSignalType}>
              <SelectTrigger className="h-9 text-xs" aria-label="Filter by signal type">
                <SelectValue placeholder="All Signals" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Signals</SelectItem>
                {SIGNALS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Count + Clear Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground inline-flex items-center gap-1">
              <TrendingUp className="h-3.5 w-3.5 text-primary" />
              Showing {data?.filteredCount ?? 0} of {data?.totalCount ?? 0} active discussions
            </span>
            {data?.channelBreakdown && data.channelBreakdown.length > 0 && (
              <span className="hidden sm:inline text-muted-foreground">
                ·{" "}
                {data.channelBreakdown
                  .filter((b) => b.count > 0)
                  .map((b) => `${b.channel}: ${b.count}`)
                  .join(" · ")}
              </span>
            )}
          </div>

          {hasFilters && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={clearFilters}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground gap-1"
            >
              <X className="h-3 w-3" />
              Clear filters
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {aiError && (
          <Alert>
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>AI Deep Scan Notice</AlertTitle>
            <AlertDescription className="text-xs mt-1">
              {aiError} Live Hyderabad discussion feeds remain active below.
            </AlertDescription>
          </Alert>
        )}

        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Unable to load social insights</AlertTitle>
            <AlertDescription className="text-xs mt-1">
              {error instanceof Error ? error.message : "Please try refreshing the feed."}
            </AlertDescription>
          </Alert>
        )}

        {isLoading ? (
          <div className="space-y-3 py-2">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-28 rounded-xl border border-border/50 bg-muted/30 animate-pulse"
              />
            ))}
          </div>
        ) : trends.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center space-y-3">
            <MessageSquareText className="h-8 w-8 mx-auto text-muted-foreground/60" />
            <div className="space-y-1">
              <p className="text-sm font-medium">
                {hasFilters
                  ? "No Hyderabad infrastructure discussions match your filters."
                  : "No active discussions loaded yet."}
              </p>
              <p className="text-xs text-muted-foreground">
                {hasFilters
                  ? "Try clearing filters or running an AI LinkedIn & Group Scan."
                  : "Click Refresh Feed to fetch current Hyderabad infrastructure trends."}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2">
              {hasFilters && (
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  Clear Filters
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => refreshFeedsMutation.mutate()}
                disabled={refreshFeedsMutation.isPending}
              >
                Refresh Feed
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {trends.slice(0, visibleCount).map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-border/80 bg-card p-4 hover:border-primary/40 transition-colors space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className={`text-[11px] font-medium gap-1 ${
                        channelStyles[item.channel] ?? ""
                      }`}
                    >
                      <ChannelIcon channel={item.channel} />
                      {item.channel}
                    </Badge>
                    <Badge variant="secondary" className="text-[11px] font-normal gap-1">
                      <MapPin className="h-3 w-3 opacity-70" />
                      {item.corridor}
                    </Badge>
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-md font-medium ${
                        signalStyles[item.signalType] ?? "bg-muted text-foreground"
                      }`}
                    >
                      {item.signalType}
                    </span>
                    {item.isAiGrounded && (
                      <Badge variant="outline" className="text-[10px] gap-1">
                        <Sparkles className="h-2.5 w-2.5 text-primary" />
                        Search Grounded
                      </Badge>
                    )}
                  </div>

                  <span className="text-xs text-muted-foreground inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {formatRelativeTime(item.publishedAt)}
                  </span>
                </div>

                <h3 className="text-sm sm:text-base font-semibold leading-snug text-foreground">
                  {item.title}
                </h3>

                <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed line-clamp-2">
                  {item.summary}
                </p>

                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-2 border-t border-border/50">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground/80">
                      {item.communityName}
                    </span>
                    {item.tags.slice(0, 3).map((tag) => (
                      <span
                        key={tag}
                        className="text-[11px] text-muted-foreground/90"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Button asChild size="sm" variant="outline" className="h-8 text-xs gap-1.5">
                      <a
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        View Source
                      </a>
                    </Button>
                    <Button asChild size="sm" variant="secondary" className="h-8 text-xs gap-1.5">
                      <Link href="/requirements/new">
                        <PlusCircle className="h-3.5 w-3.5" />
                        Post Related RFQ
                      </Link>
                    </Button>
                  </div>
                </div>
              </div>
            ))}

            {trends.length > visibleCount && (
              <div className="pt-1 text-center">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setVisibleCount((c) => c + 8)}
                >
                  Show more discussions ({trends.length - visibleCount} remaining)
                </Button>
              </div>
            )}
          </div>
        )}

        {groundingSources.length > 0 && (
          <div className="rounded-lg bg-muted/40 border border-border/60 p-3 space-y-2">
            <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
              <Globe className="h-3.5 w-3.5 text-primary" />
              Verified LinkedIn &amp; Community Grounding Sources ({groundingSources.length})
            </p>
            <div className="flex flex-wrap gap-2">
              {groundingSources.slice(0, 8).map((src) => (
                <a
                  key={src.uri}
                  href={src.uri}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-md border border-border bg-background hover:border-primary/50 hover:text-primary transition-colors max-w-xs truncate"
                  title={src.title}
                >
                  <ExternalLink className="h-3 w-3 shrink-0" />
                  <span className="truncate">{src.title || src.hostname}</span>
                </a>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
