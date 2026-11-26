import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Bid } from "@omnibid/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Lock, TrendingDown } from "lucide-react";

interface AuctionBidTrendChartProps {
  bids: Bid[];
  maxBudget: number;
  requirementStatus?: string;
  requirementCreatedAt?: string;
  isTwoEnvelope?: boolean;
  isOwner?: boolean;
  winningBidId?: string | null;
}

type ChartViewMode = "l1_trend" | "all_bids";

interface BidTrendPoint {
  pointKey: string;
  stepLabel: string;
  timeTick: string;
  fullTimestamp: string;
  providerName: string;
  bidAmount: number;
  runningLow: number;
  isNewLow: boolean;
  dropFromPreviousLow: number;
  isBudgetAnchor?: boolean;
  isWinningBid?: boolean;
}

function formatCompactInr(value: number): string {
  if (!Number.isFinite(value)) return "₹0";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_00_00_000) {
    const cr = abs / 1_00_00_000;
    return `${sign}₹${cr % 1 === 0 ? cr.toFixed(0) : cr.toFixed(2)}Cr`;
  }
  if (abs >= 1_00_000) {
    const lakh = abs / 1_00_000;
    return `${sign}₹${lakh % 1 === 0 ? lakh.toFixed(0) : lakh.toFixed(1)}L`;
  }
  if (abs >= 1_000) {
    const k = abs / 1_000;
    return `${sign}₹${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return `${sign}₹${Math.round(abs).toLocaleString("en-IN")}`;
}

function formatAxisTime(iso: string, spansMultipleDays: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  if (spansMultipleDays) {
    return date.toLocaleString("en-IN", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return date.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function formatFullTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

export function AuctionBidTrendChart({
  bids,
  maxBudget,
  requirementStatus,
  requirementCreatedAt,
  isTwoEnvelope = false,
  isOwner = false,
  winningBidId,
}: AuctionBidTrendChartProps) {
  const [viewMode, setViewMode] = useState<ChartViewMode>("l1_trend");

  const revealedBids = useMemo(() => {
    return [...bids]
      .filter((bid) => {
        if (typeof bid.bidAmount !== "number" || !Number.isFinite(bid.bidAmount) || bid.bidAmount <= 0) {
          return false;
        }
        const showFinancial =
          !isTwoEnvelope ||
          bid.status === "envelope_a_approved" ||
          bid.status === "accepted" ||
          bid.status === "rejected" ||
          !isOwner;
        return showFinancial;
      })
      .sort((a, b) => {
        const tA = new Date(a.createdAt).getTime();
        const tB = new Date(b.createdAt).getTime();
        if (tA !== tB) return tA - tB;
        return b.bidAmount - a.bidAmount;
      });
  }, [bids, isTwoEnvelope, isOwner]);

  const sealedCount = Math.max(0, bids.length - revealedBids.length);

  const chartData = useMemo<BidTrendPoint[]>(() => {
    if (revealedBids.length === 0) return [];

    const timestamps = revealedBids
      .map((b) => new Date(b.createdAt).getTime())
      .filter((t) => !Number.isNaN(t));

    if (revealedBids.length === 1 && requirementCreatedAt) {
      const createdTs = new Date(requirementCreatedAt).getTime();
      if (!Number.isNaN(createdTs)) timestamps.unshift(createdTs);
    }

    const spansMultipleDays =
      timestamps.length >= 2 &&
      new Date(Math.min(...timestamps)).toDateString() !==
        new Date(Math.max(...timestamps)).toDateString();

    const points: BidTrendPoint[] = [];

    // When only one bid exists and a budget ceiling is defined, anchor from Max Budget so the initial downward drop is charted truthfully.
    if (revealedBids.length === 1 && maxBudget > 0) {
      const anchorIso = requirementCreatedAt || revealedBids[0].createdAt;
      points.push({
        pointKey: "budget-anchor",
        stepLabel: "Max Budget",
        timeTick: requirementCreatedAt
          ? formatAxisTime(anchorIso, spansMultipleDays)
          : "Start",
        fullTimestamp: requirementCreatedAt
          ? formatFullTimestamp(anchorIso)
          : "Auction opening ceiling",
        providerName: "Buyer ceiling",
        bidAmount: maxBudget,
        runningLow: maxBudget,
        isNewLow: false,
        dropFromPreviousLow: 0,
        isBudgetAnchor: true,
      });
    }

    let bestSoFar = points.length > 0 ? points[0].runningLow : Infinity;

    revealedBids.forEach((bid, index) => {
      const previousLow = Number.isFinite(bestSoFar) ? bestSoFar : bid.bidAmount;
      const isNewLow = !Number.isFinite(bestSoFar) || bid.bidAmount < bestSoFar;
      const nextLow = Math.min(bestSoFar, bid.bidAmount);
      const drop =
        Number.isFinite(bestSoFar) && bid.bidAmount < bestSoFar
          ? previousLow - bid.bidAmount
          : 0;
      bestSoFar = nextLow;

      points.push({
        pointKey: `${bid.id}-${index}`,
        stepLabel: `Bid #${index + 1}`,
        timeTick: formatAxisTime(bid.createdAt, spansMultipleDays) || `#${index + 1}`,
        fullTimestamp: formatFullTimestamp(bid.createdAt),
        providerName: bid.providerName,
        bidAmount: bid.bidAmount,
        runningLow: nextLow,
        isNewLow,
        dropFromPreviousLow: drop,
        isWinningBid: winningBidId === bid.id || bid.status === "accepted",
      });
    });

    return points;
  }, [revealedBids, maxBudget, requirementCreatedAt, winningBidId]);

  const metrics = useMemo(() => {
    if (revealedBids.length === 0) {
      return null;
    }
    const openingBid = revealedBids[0].bidAmount;
    const currentLowest = Math.min(...revealedBids.map((b) => b.bidAmount));
    const dropFromOpening = Math.max(0, openingBid - currentLowest);
    const dropPct = openingBid > 0 ? (dropFromOpening / openingBid) * 100 : 0;
    const savingsVsBudget = maxBudget > 0 ? Math.max(0, maxBudget - currentLowest) : 0;
    const savingsPct = maxBudget > 0 ? (savingsVsBudget / maxBudget) * 100 : 0;

    return {
      openingBid,
      currentLowest,
      dropFromOpening,
      dropPct,
      savingsVsBudget,
      savingsPct,
    };
  }, [revealedBids, maxBudget]);

  const yDomain = useMemo<[number, number]>(() => {
    if (chartData.length === 0) return [0, Math.max(maxBudget || 1000, 1000)];

    const values = chartData.flatMap((p) =>
      viewMode === "all_bids" ? [p.runningLow, p.bidAmount] : [p.runningLow]
    );
    const minObserved = Math.min(...values);
    const maxObserved = Math.max(...values);

    const includeBudgetLine =
      maxBudget > 0 && maxBudget >= minObserved && maxBudget <= maxObserved * 2.2;
    const upperRef = includeBudgetLine ? Math.max(maxObserved, maxBudget) : maxObserved;
    const span = upperRef - minObserved;
    const padding = span > 0 ? Math.ceil(span * 0.14) : Math.max(500, Math.round(minObserved * 0.08));

    return [Math.max(0, Math.floor(minObserved - padding)), Math.ceil(upperRef + padding)];
  }, [chartData, maxBudget, viewMode]);

  const showBudgetReferenceLine =
    maxBudget > 0 && maxBudget >= yDomain[0] && maxBudget <= yDomain[1];

  const hasNonLowQuotes = useMemo(
    () => chartData.some((p) => !p.isBudgetAnchor && p.bidAmount > p.runningLow),
    [chartData]
  );

  // Empty state: no bids received yet
  if (bids.length === 0) {
    return (
      <Card className="border-border bg-card" data-testid="card-bid-trend-chart">
        <CardHeader className="pb-2 pt-4 px-4 sm:px-5">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-sm font-semibold flex items-center gap-2 text-foreground">
              <TrendingDown className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              Auction Bid Trend Over Time
            </CardTitle>
            {maxBudget > 0 && (
              <span className="text-xs text-muted-foreground tabular-nums">
                Ceiling: ₹{maxBudget.toLocaleString("en-IN")}
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent className="px-4 sm:px-5 pb-4 pt-1">
          <div className="h-32 rounded-lg border border-dashed border-border/80 bg-muted/20 flex flex-col items-center justify-center text-center px-4">
            <TrendingDown className="h-5 w-5 text-muted-foreground/50 mb-1.5" />
            <p className="text-xs font-medium text-foreground/80">
              No bids plotted yet
            </p>
            <p className="text-xs text-muted-foreground mt-0.5 max-w-sm">
              As contractors submit quotes, this line chart will track the downward L1 price trend over time.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Sealed two-envelope state: bids exist but none are financially revealed to the buyer yet
  if (revealedBids.length === 0) {
    return (
      <Card className="border-border bg-card" data-testid="card-bid-trend-chart">
        <CardContent className="py-4 px-4 sm:px-5 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <Lock className="h-4 w-4 text-muted-foreground shrink-0" />
            <div>
              <p className="text-sm font-semibold text-foreground">
                Auction Bid Trend Over Time
              </p>
              <p className="text-xs text-muted-foreground">
                {sealedCount} {sealedCount === 1 ? "bid is" : "bids are"} sealed pending Envelope A technical approval. Approve technical bids below to reveal the downward price trend.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="border-border bg-card" data-testid="card-bid-trend-chart">
      <CardHeader className="pb-3 pt-4 px-4 sm:px-5 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-sm font-semibold flex items-center gap-2 text-foreground">
              <TrendingDown className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              Auction Bid Trend Over Time
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
              {revealedBids.length} {revealedBids.length === 1 ? "revealed bid" : "revealed bids"}
              {sealedCount > 0 ? ` · ${sealedCount} sealed` : ""}
              {" · "}
              {requirementStatus === "completed" || requirementStatus === "accepted"
                ? "Final price discovery"
                : "Downward L1 price discovery"}
            </p>
          </div>

          {hasNonLowQuotes && (
            <div
              className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5 text-xs"
              role="group"
              aria-label="Chart series mode"
            >
              <button
                type="button"
                onClick={() => setViewMode("l1_trend")}
                className={`px-2.5 py-1 rounded-sm font-medium transition-colors ${
                  viewMode === "l1_trend"
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                data-testid="button-chart-mode-l1"
              >
                L1 Trend
              </button>
              <button
                type="button"
                onClick={() => setViewMode("all_bids")}
                className={`px-2.5 py-1 rounded-sm font-medium transition-colors ${
                  viewMode === "all_bids"
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                data-testid="button-chart-mode-all"
              >
                All Bids
              </button>
            </div>
          )}
        </div>

        {/* Inline tabular summary strip — single elevation, no nested cards */}
        {metrics && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2 pt-2 border-t border-border/70">
            <div>
              <div className="text-[11px] text-muted-foreground">Opening Bid</div>
              <div className="text-sm font-semibold text-foreground tabular-nums">
                ₹{metrics.openingBid.toLocaleString("en-IN")}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">Current L1 Low</div>
              <div
                className="text-sm font-bold text-emerald-600 dark:text-emerald-400 tabular-nums"
                data-testid="text-trend-current-l1"
              >
                ₹{metrics.currentLowest.toLocaleString("en-IN")}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">Bid Drop</div>
              <div className="text-sm font-semibold text-foreground tabular-nums">
                {metrics.dropFromOpening > 0 ? (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    -₹{metrics.dropFromOpening.toLocaleString("en-IN")}{" "}
                    <span className="text-xs font-medium">({metrics.dropPct.toFixed(1)}%)</span>
                  </span>
                ) : (
                  <span className="text-muted-foreground font-normal">
                    {revealedBids.length === 1 ? "Opening quote" : "0%"}
                  </span>
                )}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">vs. Max Budget</div>
              <div className="text-sm font-semibold tabular-nums">
                {metrics.savingsVsBudget > 0 ? (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    -₹{metrics.savingsVsBudget.toLocaleString("en-IN")}{" "}
                    <span className="text-xs font-medium">({metrics.savingsPct.toFixed(1)}%)</span>
                  </span>
                ) : (
                  <span className="text-muted-foreground font-normal">At ceiling</span>
                )}
              </div>
            </div>
          </div>
        )}
      </CardHeader>

      <CardContent className="px-2 sm:px-5 pb-4 pt-0 space-y-2.5">
        <div className="h-64 w-full" data-testid="chart-auction-bid-trend">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={chartData}
              margin={{ top: 14, right: 16, left: 4, bottom: 4 }}
            >
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                className="stroke-border/70"
              />
              <XAxis
                dataKey="pointKey"
                tickFormatter={(_val, idx) => chartData[idx]?.timeTick ?? ""}
                tick={{ fontSize: 11, fill: "currentColor" }}
                className="text-muted-foreground"
                tickLine={false}
                axisLine={{ stroke: "currentColor", strokeOpacity: 0.15 }}
                minTickGap={24}
              />
              <YAxis
                domain={yDomain}
                tickFormatter={formatCompactInr}
                tick={{ fontSize: 11, fill: "currentColor" }}
                className="text-muted-foreground tabular-nums"
                tickLine={false}
                axisLine={false}
                width={62}
              />

              {showBudgetReferenceLine && (
                <ReferenceLine
                  y={maxBudget}
                  stroke="#d97706"
                  strokeOpacity={0.65}
                  strokeDasharray="4 4"
                  label={{
                    value: `Max Budget ${formatCompactInr(maxBudget)}`,
                    position: "insideTopRight",
                    fill: "#d97706",
                    fontSize: 10,
                    fontWeight: 600,
                  }}
                />
              )}

              <Tooltip
                cursor={{ stroke: "#10b981", strokeWidth: 1, strokeDasharray: "3 3" }}
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const point = payload[0].payload as BidTrendPoint;
                  const belowBudget =
                    maxBudget > 0 ? Math.max(0, maxBudget - point.runningLow) : 0;
                  const belowBudgetPct =
                    maxBudget > 0 ? (belowBudget / maxBudget) * 100 : 0;

                  return (
                    <div className="rounded-lg border border-border bg-popover text-popover-foreground px-3 py-2.5 text-xs shadow-md space-y-1.5 min-w-[200px]">
                      <div className="flex items-center justify-between gap-3 border-b border-border/60 pb-1">
                        <span className="font-semibold text-foreground">
                          {point.stepLabel}
                          {point.isWinningBid ? " · Accepted" : ""}
                        </span>
                        <span className="text-[11px] text-muted-foreground tabular-nums">
                          {point.timeTick}
                        </span>
                      </div>

                      <div className="text-muted-foreground font-medium">
                        {point.providerName}
                      </div>

                      <div className="space-y-0.5 tabular-nums">
                        {!point.isBudgetAnchor && (
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-muted-foreground">Submitted Bid</span>
                            <span className="font-semibold text-foreground">
                              ₹{point.bidAmount.toLocaleString("en-IN")}
                            </span>
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-4">
                          <span className="text-muted-foreground">
                            {point.isBudgetAnchor ? "Budget Ceiling" : "Running L1 Low"}
                          </span>
                          <span className="font-bold text-emerald-600 dark:text-emerald-400">
                            ₹{point.runningLow.toLocaleString("en-IN")}
                          </span>
                        </div>
                        {point.dropFromPreviousLow > 0 && (
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-muted-foreground">Drop vs. Prior L1</span>
                            <span className="font-medium text-emerald-600 dark:text-emerald-400">
                              -₹{point.dropFromPreviousLow.toLocaleString("en-IN")}
                            </span>
                          </div>
                        )}
                        {!point.isBudgetAnchor && belowBudget > 0 && (
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-muted-foreground">Below Budget</span>
                            <span className="text-foreground/80">
                              ₹{belowBudget.toLocaleString("en-IN")} ({belowBudgetPct.toFixed(1)}%)
                            </span>
                          </div>
                        )}
                      </div>

                      {point.fullTimestamp && (
                        <div className="text-[10px] text-muted-foreground/80 pt-1 border-t border-border/50 tabular-nums">
                          {point.fullTimestamp}
                        </div>
                      )}
                    </div>
                  );
                }}
              />

              {viewMode === "all_bids" && (
                <Line
                  type="linear"
                  dataKey="bidAmount"
                  name="Individual Bid"
                  stroke="#64748b"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  dot={{ r: 3, fill: "#64748b", strokeWidth: 0 }}
                  activeDot={{ r: 4.5, fill: "#475569", stroke: "#ffffff", strokeWidth: 1.5 }}
                  isAnimationActive={false}
                />
              )}

              <Line
                type="monotone"
                dataKey="runningLow"
                name="L1 Lowest Trend"
                stroke="#059669"
                strokeWidth={2.5}
                dot={(dotProps) => {
                  const { cx, cy, payload, index } = dotProps as {
                    cx?: number;
                    cy?: number;
                    payload?: BidTrendPoint;
                    index?: number;
                  };
                  if (cx == null || cy == null || !payload) {
                    return <g key={`dot-empty-${index ?? 0}`} />;
                  }
                  if (payload.isBudgetAnchor) {
                    return (
                      <circle
                        key={`dot-anchor-${index ?? 0}`}
                        cx={cx}
                        cy={cy}
                        r={3.5}
                        fill="#d97706"
                        stroke="#ffffff"
                        strokeWidth={1.5}
                      />
                    );
                  }
                  if (payload.isWinningBid) {
                    return (
                      <circle
                        key={`dot-win-${index ?? 0}`}
                        cx={cx}
                        cy={cy}
                        r={5}
                        fill="#059669"
                        stroke="#ffffff"
                        strokeWidth={2}
                      />
                    );
                  }
                  return (
                    <circle
                      key={`dot-bid-${index ?? 0}`}
                      cx={cx}
                      cy={cy}
                      r={payload.isNewLow ? 4 : 2.75}
                      fill={payload.isNewLow ? "#10b981" : "#94a3b8"}
                      stroke="#ffffff"
                      strokeWidth={1.5}
                    />
                  );
                }}
                activeDot={{ r: 5.5, fill: "#059669", stroke: "#ffffff", strokeWidth: 2 }}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>

        {/* Quiet inline legend & span metadata */}
        <div className="flex items-center justify-between gap-2 flex-wrap px-2 pt-2 border-t border-border/60 text-[11px] text-muted-foreground tabular-nums">
          <div className="flex items-center gap-4 flex-wrap">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded-full bg-emerald-600 inline-block" />
              L1 Lowest Trend
            </span>
            {viewMode === "all_bids" && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 border-t border-dashed border-slate-500 inline-block" />
                Individual Bids
              </span>
            )}
            {showBudgetReferenceLine && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 border-t border-dashed border-amber-600 inline-block" />
                Max Budget
              </span>
            )}
          </div>
          <span>
            {chartData[0]?.fullTimestamp
              ? `${chartData[0].timeTick} → ${chartData[chartData.length - 1].timeTick}`
              : `${revealedBids.length} ${revealedBids.length === 1 ? "bid" : "bids"}`}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
