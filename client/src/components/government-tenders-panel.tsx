import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  Building2,
  Calendar,
  ExternalLink,
  Filter,
  Globe,
  IndianRupee,
  Landmark,
  Loader2,
  MapPin,
  PlusCircle,
  RefreshCw,
  Search,
  ShieldCheck,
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

export interface GovernmentTenderNotice {
  id: string;
  tenderRefId: string;
  title: string;
  authority: string;
  portal: string;
  state: string;
  city: string;
  workCategory: string;
  estimatedValueInr: number | null;
  estimatedValueLabel: string;
  emdLabel: string;
  closingDate: string | null;
  summary: string;
  officialUrl: string;
  hasDirectNoticeLink: boolean;
  sourceTitle: string;
  regionFocus: string;
  fetchedAt: string;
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
  syncStatus: {
    state: "idle" | "syncing" | "ready" | "error";
    isSyncing: boolean;
    lastSyncedAt: string | null;
    nextSyncAt: string | null;
    pollIntervalMinutes: number;
    activeRegionFocus: string;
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

const PORTAL_OPTIONS = [
  "Telangana eProcurement",
  "CPPP (eProcure)",
  "GeM",
  "NHAI / CPWD",
  "State eTenders",
];

const WORK_CATEGORY_OPTIONS = [
  "Roads & Bridges",
  "Buildings & RCC",
  "Water & Drainage",
  "Electrical & MEP",
  "Structural Steel & Industrial",
  "General Civil Works",
];

const REGION_FOCUS_OPTIONS = [
  { value: "all", label: "Telangana + Pan-India" },
  { value: "telangana", label: "Telangana & Hyderabad" },
  { value: "south_india", label: "South India Civil" },
  { value: "national", label: "National Infrastructure" },
];

const portalAccentClasses: Record<string, string> = {
  "Telangana eProcurement":
    "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300",
  "CPPP (eProcure)":
    "border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300",
  GeM: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300",
  "NHAI / CPWD":
    "border-indigo-200 bg-indigo-50 text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300",
  "State eTenders":
    "border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-700 dark:bg-slate-900/50 dark:text-slate-300",
};

function formatLastSynced(iso: string | null): string {
  if (!iso) return "Awaiting initial sync";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Recently updated";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function GovernmentTendersPanel({ enabled = true }: { enabled?: boolean }) {
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [portal, setPortal] = useState("all");
  const [stateFilter, setStateFilter] = useState("all");
  const [workCategory, setWorkCategory] = useState("all");
  const [sortBy, setSortBy] = useState<"newest" | "value_desc" | "closing_soon">("newest");
  const [regionFocus, setRegionFocus] = useState("all");
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set("search", search.trim());
    if (portal !== "all") params.set("portal", portal);
    if (stateFilter !== "all") params.set("state", stateFilter);
    if (workCategory !== "all") params.set("workCategory", workCategory);
    if (sortBy !== "newest") params.set("sortBy", sortBy);
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }, [search, portal, stateFilter, workCategory, sortBy]);

  const { data, isLoading, error } = useQuery<GovernmentTendersSnapshot>({
    queryKey: ["government-tenders", queryString],
    queryFn: () =>
      authedRequest<GovernmentTendersSnapshot>(
        `/api/market/government-tenders${queryString}`
      ),
    enabled,
    refetchInterval: (query) =>
      query.state.data?.syncStatus?.isSyncing ? 3000 : false,
  });

  const refreshMutation = useMutation({
    mutationFn: () =>
      authedRequest<GovernmentTendersSnapshot>(
        "/api/market/government-tenders/refresh",
        {
          method: "POST",
          body: JSON.stringify({
            regionFocus,
            focusKeywords: search.trim() || undefined,
          }),
        }
      ),
    onMutate: () => {
      setRefreshError(null);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["government-tenders"] });
    },
    onError: (err: Error) => {
      setRefreshError(err.message);
      queryClient.invalidateQueries({ queryKey: ["government-tenders"] });
    },
  });

  const availableStates = useMemo(() => {
    const merged = new Set<string>(["Telangana", ...(data?.facets?.states ?? [])]);
    return Array.from(merged).sort();
  }, [data?.facets?.states]);

  const availablePortals = useMemo(() => {
    const merged = new Set<string>([
      ...PORTAL_OPTIONS,
      ...(data?.facets?.portals ?? []),
    ]);
    return Array.from(merged);
  }, [data?.facets?.portals]);

  const availableCategories = useMemo(() => {
    const merged = new Set<string>([
      ...WORK_CATEGORY_OPTIONS,
      ...(data?.facets?.categories ?? []),
    ]);
    return Array.from(merged);
  }, [data?.facets?.categories]);

  const hasActiveFilters =
    Boolean(search.trim()) ||
    portal !== "all" ||
    stateFilter !== "all" ||
    workCategory !== "all" ||
    sortBy !== "newest";

  const clearFilters = () => {
    setSearch("");
    setPortal("all");
    setStateFilter("all");
    setWorkCategory("all");
    setSortBy("newest");
  };

  const isSyncing = Boolean(data?.syncStatus?.isSyncing) || refreshMutation.isPending;
  const activeError =
    refreshError ||
    (error instanceof Error ? error.message : null) ||
    data?.syncStatus?.lastError ||
    null;

  const tenders = data?.tenders ?? [];
  const groundingSources = data?.groundingSources ?? [];

  return (
    <Card className="border-slate-200 dark:border-slate-800">
      <CardHeader className="pb-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div className="space-y-1">
            <CardTitle className="text-lg flex items-center gap-2">
              <Landmark className="h-5 w-5 text-primary shrink-0" />
              Government Civil Tender Discovery Feed
            </CardTitle>
            <CardDescription>
              Search-grounded civil work discovery across Telangana eProcurement, CPPP, GeM, CPWD &amp; NHAI. Always verify final NIT details and closing dates on the issuing portal.
            </CardDescription>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Select value={regionFocus} onValueChange={setRegionFocus}>
              <SelectTrigger className="w-48 h-9 text-xs" aria-label="Region sync focus">
                <Globe className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
                <SelectValue placeholder="Region focus" />
              </SelectTrigger>
              <SelectContent>
                {REGION_FOCUS_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              size="sm"
              variant="default"
              onClick={() => refreshMutation.mutate()}
              disabled={isSyncing}
              className="h-9 gap-1.5"
            >
              {isSyncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {isSyncing ? "Syncing Portals..." : "Sync Live Portals"}
            </Button>
          </div>
        </div>

        {/* Filter toolbar */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 pt-2 border-t border-border/60">
          <div className="relative lg:col-span-4">
            <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search department, NIT ID, city, or scope..."
              className="pl-9 h-9 text-sm"
              aria-label="Search government tenders"
            />
          </div>

          <div className="lg:col-span-2">
            <Select value={portal} onValueChange={setPortal}>
              <SelectTrigger className="h-9 text-xs" aria-label="Filter by portal">
                <SelectValue placeholder="All Portals" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Portals</SelectItem>
                {availablePortals.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="lg:col-span-2">
            <Select value={stateFilter} onValueChange={setStateFilter}>
              <SelectTrigger className="h-9 text-xs" aria-label="Filter by state">
                <SelectValue placeholder="All States" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All States</SelectItem>
                {availableStates.map((st) => (
                  <SelectItem key={st} value={st}>
                    {st}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="lg:col-span-2">
            <Select value={workCategory} onValueChange={setWorkCategory}>
              <SelectTrigger className="h-9 text-xs" aria-label="Filter by civil work category">
                <SelectValue placeholder="All Categories" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {availableCategories.map((cat) => (
                  <SelectItem key={cat} value={cat}>
                    {cat}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="lg:col-span-2">
            <Select
              value={sortBy}
              onValueChange={(v) =>
                setSortBy(v as "newest" | "value_desc" | "closing_soon")
              }
            >
              <SelectTrigger className="h-9 text-xs" aria-label="Sort tenders">
                <SelectValue placeholder="Sort by" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="newest">Newest Indexed</SelectItem>
                <SelectItem value="value_desc">Highest Value</SelectItem>
                <SelectItem value="closing_soon">Closing Soonest</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Summary meta line */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 font-medium text-foreground">
              <Filter className="h-3.5 w-3.5 text-muted-foreground" />
              Showing {data?.filteredCount ?? 0} of {data?.totalCount ?? 0} notices
            </span>
            <span>·</span>
            <span>Updated: {formatLastSynced(data?.syncStatus?.lastSyncedAt ?? null)}</span>
          </div>

          {hasActiveFilters && (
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
        {activeError && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Government Portal Sync Notice</AlertTitle>
            <AlertDescription className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mt-1">
              <span>{activeError}</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => refreshMutation.mutate()}
                disabled={isSyncing}
                className="shrink-0 bg-background text-foreground"
              >
                Retry Sync
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {isLoading || (isSyncing && tenders.length === 0) ? (
          <div className="space-y-3 py-2">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              Searching official Indian &amp; Telangana government e-procurement portals...
            </div>
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-32 rounded-xl border border-border/50 bg-muted/30 animate-pulse"
              />
            ))}
          </div>
        ) : tenders.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center space-y-3">
            <Landmark className="h-8 w-8 mx-auto text-muted-foreground/60" />
            <div className="space-y-1">
              <p className="text-sm font-medium">
                {hasActiveFilters
                  ? "No government civil tenders match your current filters."
                  : "No active government civil tenders indexed yet."}
              </p>
              <p className="text-xs text-muted-foreground">
                {hasActiveFilters
                  ? "Try clearing filters or running a fresh portal sync for your search terms."
                  : "Click Sync Live Portals to query Telangana eProcurement, CPPP, GeM, and CPWD."}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2">
              {hasActiveFilters && (
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  Clear Filters
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => refreshMutation.mutate()}
                disabled={isSyncing}
              >
                Sync Live Portals
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {tenders.map((tender) => (
              <div
                key={tender.id}
                className="rounded-xl border border-border/80 bg-card p-4 hover:border-primary/40 transition-colors space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant="outline"
                        className={`text-[11px] font-medium ${
                          portalAccentClasses[tender.portal] ?? ""
                        }`}
                      >
                        {tender.portal}
                      </Badge>
                      <Badge variant="secondary" className="text-[11px] font-normal">
                        {tender.workCategory}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={`text-[11px] font-medium ${
                          tender.hasDirectNoticeLink
                            ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                            : "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                        }`}
                      >
                        {tender.hasDirectNoticeLink ? "Direct Notice Linked" : "Discovery Signal · Verify on Portal"}
                      </Badge>
                      <span className="text-[11px] font-mono text-muted-foreground">
                        {tender.tenderRefId}
                      </span>
                    </div>

                    <h3 className="text-sm sm:text-base font-semibold leading-snug text-foreground">
                      {tender.title}
                    </h3>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <Building2 className="h-3.5 w-3.5 shrink-0" />
                        {tender.authority}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 shrink-0" />
                        {tender.city === "Not specified" && tender.state === "Not specified"
                          ? "Location per official NIT"
                          : tender.city === "Not specified"
                            ? tender.state
                            : tender.state === "Not specified"
                              ? tender.city
                              : `${tender.city}, ${tender.state}`}
                      </span>
                    </div>
                  </div>

                  <div className="flex sm:flex-col items-start sm:items-end gap-2 shrink-0">
                    <div className="text-left sm:text-right">
                      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                        Est. Value
                      </p>
                      <p className="text-sm font-semibold text-foreground inline-flex items-center gap-0.5">
                        {tender.estimatedValueInr === null && (
                          <IndianRupee className="h-3 w-3 text-muted-foreground hidden" />
                        )}
                        {tender.estimatedValueLabel}
                      </p>
                    </div>
                  </div>
                </div>

                <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  {tender.summary}
                </p>

                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2.5 border-t border-border/50">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      <ShieldCheck className="h-3.5 w-3.5 text-muted-foreground" />
                      EMD: <strong className="font-medium text-foreground">{tender.emdLabel}</strong>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5 text-muted-foreground" />
                      Closing:{" "}
                      <strong className="font-medium text-foreground">
                        {tender.closingDate ?? "Check Official Portal"}
                      </strong>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button asChild size="sm" variant="outline" className="h-8 text-xs gap-1.5">
                      <a
                        href={tender.officialUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {tender.hasDirectNoticeLink ? "View Notice" : "Open Official Portal"}
                      </a>
                    </Button>

                    <Button asChild size="sm" variant="secondary" className="h-8 text-xs gap-1.5">
                      <Link href="/requirements/new">
                        <PlusCircle className="h-3.5 w-3.5" />
                        Float Subcontract RFQ
                      </Link>
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Grounded Source Links from Gemini Search Grounding */}
        {groundingSources.length > 0 && (
          <div className="rounded-lg bg-muted/40 border border-border/60 p-3 space-y-2">
            <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
              <Globe className="h-3.5 w-3.5 text-primary" />
              Verified Search Grounding Sources ({groundingSources.length})
            </p>
            <div className="flex flex-wrap gap-2">
              {groundingSources.slice(0, 10).map((src) => (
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

        {/* Official portal compliance reminder */}
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          Official government bids must be submitted with a valid Digital Signature Certificate (DSC) directly on the issuing government e-procurement portal. Use OmniBid to discover public civil works, analyze downloaded NIT documents, and source local subcontractors via private reverse auctions.
        </p>
      </CardContent>
    </Card>
  );
}
