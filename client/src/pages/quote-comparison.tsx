import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Layout from "@/components/layout";
import { BoqComparativeMatrix } from "@/components/boq-comparative-matrix";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth";
import { useToast } from "@/hooks/use-toast";
import {
  buildQuoteComparisonRows,
  countUniqueVisibleSuppliers,
  type ComparableBidInput,
} from "@/lib/auction-integrity";
import {
  getGetRequirementQueryKey,
  useAcceptBid,
  type Requirement,
  type RequirementDetail,
} from "@omnibid/api-client-react";
import { ArrowRight, ExternalLink, Flame, Gavel } from "lucide-react";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

async function fetchJson<T>(path: string): Promise<T> {
  const token = typeof window !== "undefined" ? localStorage.getItem("omnibid_token") : null;
  const res = await fetch(`${BASE}${path}`, {
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!res.ok) {
    throw new Error(`Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export default function QuoteComparisonPage() {
  const { requirementId: routeRequirementId } = useParams<{ requirementId?: string }>();
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const acceptBidMutation = useAcceptBid();

  const { data: listData, isLoading: isListLoading } = useQuery({
    queryKey: ["quote-comparison-requirements"],
    queryFn: async () => {
      const data = await fetchJson<{ requirements?: Requirement[] } | Requirement[]>(
        "/api/requirements?limit=50"
      );
      if (Array.isArray(data)) return data;
      return Array.isArray(data?.requirements) ? data.requirements : [];
    },
  });

  const sortedAuctions = useMemo(() => {
    const items = listData ?? [];
    return [...items].sort((a, b) => {
      const aOpen = a.status === "open" ? 1 : 0;
      const bOpen = b.status === "open" ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      if (a.bidCount !== b.bidCount) return b.bidCount - a.bidCount;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [listData]);

  const [selectedId, setSelectedId] = useState<string>(routeRequirementId ?? "");

  useEffect(() => {
    if (routeRequirementId) {
      setSelectedId(routeRequirementId);
      return;
    }
    if (!selectedId && sortedAuctions.length > 0) {
      setSelectedId(sortedAuctions[0].id);
    }
  }, [routeRequirementId, selectedId, sortedAuctions]);

  const activeId = routeRequirementId || selectedId;

  const {
    data: reqDetail,
    isLoading: isDetailLoading,
    isError: isDetailError,
    refetch: refetchDetail,
  } = useQuery({
    queryKey: ["quote-comparison-detail", activeId],
    queryFn: () => fetchJson<RequirementDetail>(`/api/requirements/${activeId}`),
    enabled: Boolean(activeId),
  });

  const isOwner = Boolean(user?.id && reqDetail?.buyerId === user.id);
  const isTwoEnvelope = reqDetail?.bidType === "two_envelope";

  const comparisonRows = useMemo(() => {
    if (!reqDetail) return [];
    return buildQuoteComparisonRows({
      bids: (reqDetail.bids ?? []) as ComparableBidInput[],
      maxBudget: reqDetail.maxBudget,
      isTwoEnvelope,
      isOwner,
    });
  }, [reqDetail, isTwoEnvelope, isOwner]);

  const l1Row = comparisonRows.find((r) => r.isL1 && !r.isFinancialHidden) ?? null;
  const uniqueSupplierCount = useMemo(
    () => countUniqueVisibleSuppliers(comparisonRows),
    [comparisonRows]
  );

  const handleSelectAuction = (nextId: string) => {
    setSelectedId(nextId);
    setLocation(`/quote-comparison/${nextId}`);
  };

  const handleAcceptBid = (bidId: string) => {
    if (!activeId) return;
    acceptBidMutation.mutate(
      { id: activeId, data: { bidId } },
      {
        onSuccess: () => {
          toast({ title: "Bid awarded", description: "The selected supplier has been notified." });
          qc.invalidateQueries({ queryKey: ["quote-comparison-detail", activeId] });
          qc.invalidateQueries({ queryKey: getGetRequirementQueryKey(activeId) });
        },
        onError: () =>
          toast({
            title: "Unable to award bid",
            description: "Please verify you are signed in as the auction buyer.",
            variant: "destructive",
          }),
      }
    );
  };

  return (
    <Layout>
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Top Bar / Auction Switcher */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-border pb-4">
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground flex items-center gap-2">
              <Link href="/requirements" className="hover:text-foreground transition-colors">
                Reverse Auctions
              </Link>
              <span aria-hidden="true">/</span>
              <span className="text-foreground font-medium">Quote Comparison Matrix</span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              {reqDetail?.title || "Active Reverse Auction Quote Matrix"}
            </h1>
            {reqDetail && (
              <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                <span>{reqDetail.categoryName}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {reqDetail.city}, {reqDetail.state}
                </span>
                <span aria-hidden="true">·</span>
                <span>Buyer: {reqDetail.buyerName}</span>
                <span aria-hidden="true">·</span>
                <span className="capitalize">Status: {reqDetail.status.replace("_", " ")}</span>
              </div>
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0">
            {sortedAuctions.length > 0 && (
              <Select value={activeId} onValueChange={handleSelectAuction}>
                <SelectTrigger
                  className="w-full sm:w-[290px] h-9 text-xs"
                  data-testid="select-active-auction"
                >
                  <SelectValue placeholder="Select active reverse auction" />
                </SelectTrigger>
                <SelectContent>
                  {sortedAuctions.map((auction) => (
                    <SelectItem key={auction.id} value={auction.id} className="text-xs">
                      {auction.title.length > 44
                        ? `${auction.title.slice(0, 44)}...`
                        : auction.title}{" "}
                      ({auction.bidCount} {auction.bidCount === 1 ? "bid" : "bids"})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {activeId && (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 text-xs whitespace-nowrap shrink-0"
                  onClick={() => setLocation(`/requirements/${activeId}`)}
                >
                  <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
                  Auction Page
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 text-xs whitespace-nowrap shrink-0"
                  onClick={() => setLocation(`/auction/${activeId}?tab=quote-comparison`)}
                >
                  <Flame className="h-3.5 w-3.5 mr-1.5 text-red-500" />
                  War Room
                </Button>
              </div>
            )}
          </div>
        </div>

        {/* Summary KPI Strip */}
        {isListLoading || (Boolean(activeId) && isDetailLoading) ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-20 rounded-lg" />
              ))}
            </div>
            <Skeleton className="h-72 rounded-lg" />
          </div>
        ) : isDetailError ? (
          <Card className="border-border bg-card">
            <CardContent className="py-10 text-center space-y-3">
              <p className="text-sm font-medium text-foreground">
                Unable to load the selected reverse auction.
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => refetchDetail()}>
                Retry
              </Button>
            </CardContent>
          </Card>
        ) : !reqDetail ? (
          <Card className="border-border bg-card">
            <CardContent className="py-12 text-center space-y-3">
              <Gavel className="h-8 w-8 mx-auto text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                No active reverse auctions found right now.
              </p>
              <Button type="button" size="sm" onClick={() => setLocation("/requirements")}>
                Browse Requirements <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
              </Button>
            </CardContent>
          </Card>
        ) : (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-xs text-muted-foreground">Buyer Max Budget</div>
                <div className="text-xl font-bold text-foreground mt-1">
                  ₹{reqDetail.maxBudget.toLocaleString("en-IN")}
                </div>
              </div>

              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-xs text-muted-foreground">Current L1 Lowest Quote</div>
                <div className="text-xl font-bold text-emerald-700 dark:text-emerald-400 mt-1">
                  {l1Row ? `₹${l1Row.bid.bidAmount.toLocaleString("en-IN")}` : "Sealed / Pending"}
                </div>
              </div>

              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-xs text-muted-foreground">Savings vs. Max Budget</div>
                <div className="text-xl font-bold text-foreground mt-1">
                  {l1Row && l1Row.savingsVsBudgetInr != null
                    ? `₹${Math.max(0, l1Row.savingsVsBudgetInr).toLocaleString("en-IN")} (${Math.max(
                        0,
                        l1Row.savingsVsBudgetPct ?? 0
                      ).toFixed(1)}%)`
                    : "—"}
                </div>
              </div>

              <div className="rounded-lg border border-border bg-card p-4">
                <div className="text-xs text-muted-foreground">Comparable Quotes</div>
                <div className="text-xl font-bold text-foreground mt-1">
                  {comparisonRows.length} {comparisonRows.length === 1 ? "bid" : "bids"}
                  {uniqueSupplierCount != null && uniqueSupplierCount < comparisonRows.length && (
                    <span className="text-sm font-medium text-muted-foreground ml-1.5">
                      · {uniqueSupplierCount} {uniqueSupplierCount === 1 ? "supplier" : "suppliers"}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <BoqComparativeMatrix
              requirementTitle={reqDetail.title}
              customData={reqDetail.customData}
              bids={reqDetail.bids ?? []}
              maxBudget={reqDetail.maxBudget}
              isTwoEnvelope={isTwoEnvelope}
              isOwner={isOwner}
              showEmptyState
              canAward={isOwner && reqDetail.status === "open"}
              isAccepting={acceptBidMutation.isPending}
              onAcceptBid={handleAcceptBid}
            />
          </>
        )}
      </div>
    </Layout>
  );
}
