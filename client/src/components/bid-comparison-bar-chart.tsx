import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Bid } from "@omnibid/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { BarChart3, Gavel, IndianRupee, Lock } from "lucide-react";
import {
  computeBidComparisonMetrics,
  formatCompactInr,
  type BidComparisonBarPoint,
} from "@/lib/bid-comparison";

export interface BidComparisonBarChartProps {
  bids: Bid[];
  currentUserId?: string | null;
  maxBudget: number;
  isTwoEnvelope?: boolean;
  isOwner?: boolean;
  canBid?: boolean;
  onPlaceBid?: () => void;
}

export function BidComparisonBarChart({
  bids,
  currentUserId,
  maxBudget,
  isTwoEnvelope = false,
  isOwner = false,
  canBid = false,
  onPlaceBid,
}: BidComparisonBarChartProps) {
  const [previewInput, setPreviewInput] = useState("");

  const parsedPreview = useMemo(() => {
    const trimmed = previewInput.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [previewInput]);

  const metrics = useMemo(
    () =>
      computeBidComparisonMetrics({
        bids,
        currentUserId,
        isTwoEnvelope,
        isOwner,
        previewBidInr: parsedPreview,
      }),
    [bids, currentUserId, isTwoEnvelope, isOwner, parsedPreview]
  );

  const yDomain = useMemo<[number, number]>(() => {
    if (metrics.bars.length === 0) return [0, Math.max(maxBudget || 1000, 1000)];
    const values = metrics.bars.map((b) => b.amount);
    const maxVal = Math.max(...values);
    const includeBudget = maxBudget > 0 && maxBudget <= maxVal * 1.8;
    const ceiling = includeBudget ? Math.max(maxVal, maxBudget) : maxVal;
    return [0, Math.ceil(ceiling * 1.18)];
  }, [metrics.bars, maxBudget]);

  const showBudgetReferenceLine =
    maxBudget > 0 && maxBudget >= yDomain[0] && maxBudget <= yDomain[1];

  if (bids.length === 0) {
    return (
      <Card className="border-border bg-card" data-testid="card-bid-comparison-chart">
        <CardHeader className="pb-2 pt-4 px-4 sm:px-5">
          <CardTitle className="text-sm font-semibold flex items-center gap-2 text-foreground">
            <BarChart3 className="h-4 w-4 text-primary" />
            Bid Benchmark Comparison
          </CardTitle>
        </CardHeader>
        <CardContent className="px-4 sm:px-5 pb-4 pt-1">
          <div className="h-28 rounded-lg border border-dashed border-border/80 bg-muted/20 flex flex-col items-center justify-center text-center px-4">
            <p className="text-xs font-medium text-foreground/80">
              No bids available to benchmark yet
            </p>
            <p className="text-xs text-muted-foreground mt-0.5 max-w-sm">
              Once bids are submitted, this bar chart compares your quote against the lowest (L1) and average bids.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (metrics.revealedCount === 0) {
    return (
      <Card className="border-border bg-card" data-testid="card-bid-comparison-chart">
        <CardContent className="py-4 px-4 sm:px-5 flex items-center gap-2.5">
          <Lock className="h-4 w-4 text-muted-foreground shrink-0" />
          <div>
            <p className="text-sm font-semibold text-foreground">Bid Benchmark Comparison</p>
            <p className="text-xs text-muted-foreground">
              {metrics.sealedCount} {metrics.sealedCount === 1 ? "bid is" : "bids are"} sealed pending technical review. Financial comparison unlocks after Envelope A approval.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const statusLine = (() => {
    if (metrics.comparedUserBidInr != null && metrics.deltaVsLowestInr != null && metrics.deltaVsAverageInr != null) {
      const prefix = metrics.isPreviewMode ? "Preview bid" : "Your bid";
      if (metrics.isUserLowest) {
        const belowAvg = Math.abs(metrics.deltaVsAverageInr);
        const belowAvgPct = Math.abs(metrics.deltaVsAveragePct ?? 0);
        return metrics.revealedCount > 1 && belowAvg > 0
          ? `${prefix} leads at L1 · ₹${belowAvg.toLocaleString("en-IN")} (${belowAvgPct.toFixed(1)}%) below average`
          : `${prefix} holds the lowest L1 position`;
      }
      return `${prefix} is ₹${metrics.deltaVsLowestInr.toLocaleString("en-IN")} (+${(metrics.deltaVsLowestPct ?? 0).toFixed(1)}%) above L1 · Rank #${metrics.userRank} of ${metrics.revealedCount + (metrics.isPreviewMode ? 1 : 0)}`;
    }
    return `Comparing lowest (L1) and average across ${metrics.revealedCount} revealed ${metrics.revealedCount === 1 ? "bid" : "bids"}${metrics.sealedCount > 0 ? ` · ${metrics.sealedCount} sealed` : ""}`;
  })();

  return (
    <Card className="border-border bg-card" data-testid="card-bid-comparison-chart">
      <CardHeader className="pb-3 pt-4 px-4 sm:px-5 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-sm font-semibold flex items-center gap-2 text-foreground">
              <BarChart3 className="h-4 w-4 text-primary" />
              {metrics.userBidInr != null
                ? "Your Bid vs. Lowest & Average"
                : "Bid Benchmark Comparison"}
            </CardTitle>
            <p
              className="text-xs text-muted-foreground mt-0.5 tabular-nums"
              data-testid="text-bid-comparison-status"
            >
              {statusLine}
            </p>
          </div>

          {/* Interactive target preview for providers who haven't placed a bid yet */}
          {metrics.userBidInr == null && canBid && (
            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative">
                <IndianRupee className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  type="number"
                  min={1}
                  value={previewInput}
                  onChange={(e) => setPreviewInput(e.target.value)}
                  placeholder="Test your quote"
                  aria-label="Preview your bid amount in INR"
                  className="h-8 w-36 pl-7 pr-2 text-xs tabular-nums"
                  data-testid="input-preview-bid-benchmark"
                />
              </div>
              {onPlaceBid && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs font-medium whitespace-nowrap shrink-0"
                  onClick={onPlaceBid}
                  data-testid="button-benchmark-place-bid"
                >
                  <Gavel className="h-3.5 w-3.5 mr-1" />
                  Place Bid
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Clean single-elevation tabular metric strip */}
        <div className="grid grid-cols-3 gap-x-4 gap-y-2 pt-2 border-t border-border/70">
          <div>
            <div className="text-[11px] text-muted-foreground">
              {metrics.userBidInr != null
                ? "Your Current Bid"
                : metrics.isPreviewMode
                ? "Your Preview Bid"
                : "Your Position"}
            </div>
            <div
              className={`text-sm font-bold tabular-nums ${
                metrics.comparedUserBidInr != null
                  ? metrics.isUserLowest
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-blue-600 dark:text-blue-400"
                  : "text-muted-foreground font-medium"
              }`}
              data-testid="text-comparison-user-bid"
            >
              {metrics.comparedUserBidInr != null
                ? `₹${metrics.comparedUserBidInr.toLocaleString("en-IN")}`
                : "Not placed"}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-muted-foreground">Lowest Bid (L1)</div>
            <div
              className="text-sm font-bold text-emerald-600 dark:text-emerald-400 tabular-nums"
              data-testid="text-comparison-lowest-bid"
            >
              ₹{(metrics.lowestBidInr ?? 0).toLocaleString("en-IN")}
            </div>
          </div>

          <div>
            <div className="text-[11px] text-muted-foreground">Average Bid</div>
            <div
              className="text-sm font-semibold text-foreground tabular-nums"
              data-testid="text-comparison-average-bid"
            >
              ₹{(metrics.averageBidInr ?? 0).toLocaleString("en-IN")}
            </div>
          </div>
        </div>
      </CardHeader>

      <CardContent className="px-2 sm:px-5 pb-4 pt-0 space-y-2.5">
        <div className="h-56 w-full" data-testid="chart-bid-comparison-bars">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={metrics.bars}
              margin={{ top: 22, right: 16, left: 4, bottom: 4 }}
              barCategoryGap="24%"
            >
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                className="stroke-border/70"
              />
              <XAxis
                dataKey="shortLabel"
                tick={{ fontSize: 11, fill: "currentColor" }}
                className="text-muted-foreground"
                tickLine={false}
                axisLine={{ stroke: "currentColor", strokeOpacity: 0.15 }}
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
                  strokeOpacity={0.7}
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
                cursor={{ fill: "currentColor", fillOpacity: 0.05 }}
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const bar = payload[0].payload as BidComparisonBarPoint;
                  const diffVsLowest =
                    metrics.lowestBidInr != null ? bar.amount - metrics.lowestBidInr : 0;
                  const diffVsAvg =
                    metrics.averageBidInr != null ? bar.amount - metrics.averageBidInr : 0;

                  return (
                    <div className="rounded-lg border border-border bg-popover text-popover-foreground px-3 py-2.5 text-xs shadow-md space-y-1.5 min-w-[205px]">
                      <div className="border-b border-border/60 pb-1">
                        <div className="font-semibold text-foreground">{bar.label}</div>
                        <div className="text-[11px] text-muted-foreground">{bar.subtitle}</div>
                      </div>
                      <div className="space-y-0.5 tabular-nums">
                        <div className="flex items-center justify-between gap-4">
                          <span className="text-muted-foreground">Amount</span>
                          <span className="font-bold text-foreground">
                            ₹{bar.amount.toLocaleString("en-IN")}
                          </span>
                        </div>
                        {bar.key !== "lowest" && metrics.lowestBidInr != null && (
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-muted-foreground">vs. Lowest (L1)</span>
                            <span
                              className={`font-medium ${
                                diffVsLowest <= 0
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-amber-600 dark:text-amber-400"
                              }`}
                            >
                              {diffVsLowest === 0
                                ? "Matched L1"
                                : `${diffVsLowest > 0 ? "+" : "-"}₹${Math.abs(diffVsLowest).toLocaleString("en-IN")}`}
                            </span>
                          </div>
                        )}
                        {bar.key !== "average" && metrics.averageBidInr != null && (
                          <div className="flex items-center justify-between gap-4">
                            <span className="text-muted-foreground">vs. Average</span>
                            <span
                              className={`font-medium ${
                                diffVsAvg <= 0
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-foreground/80"
                              }`}
                            >
                              {diffVsAvg === 0
                                ? "At average"
                                : `${diffVsAvg > 0 ? "+" : "-"}₹${Math.abs(diffVsAvg).toLocaleString("en-IN")}`}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }}
              />

              <Bar
                dataKey="amount"
                radius={[6, 6, 0, 0]}
                maxBarSize={68}
                isAnimationActive={false}
              >
                {metrics.bars.map((entry) => (
                  <Cell key={entry.key} fill={entry.fill} />
                ))}
                <LabelList
                  dataKey="amount"
                  position="top"
                  formatter={(v: unknown) => formatCompactInr(Number(v))}
                  style={{
                    fontSize: 11,
                    fontWeight: 600,
                    fill: "currentColor",
                  }}
                />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>

        {/* Quiet inline legend & quick feedback footer */}
        <div className="flex items-center justify-between gap-2 flex-wrap px-2 pt-2 border-t border-border/60 text-[11px] text-muted-foreground tabular-nums">
          <div className="flex items-center gap-4 flex-wrap">
            {metrics.comparedUserBidInr != null && (
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-xs inline-block"
                  style={{ backgroundColor: metrics.isUserLowest ? "#059669" : "#2563eb" }}
                />
                {metrics.isPreviewMode ? "Your Preview" : "Your Bid"}
              </span>
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500 inline-block" />
              Lowest (L1)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-slate-500 inline-block" />
              Average Bid
            </span>
            {showBudgetReferenceLine && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 border-t border-dashed border-amber-600 inline-block" />
                Max Budget
              </span>
            )}
          </div>

          {metrics.comparedUserBidInr != null && metrics.deltaVsAverageInr != null && (
            <span className="font-medium text-foreground/80">
              {metrics.deltaVsAverageInr < 0
                ? `₹${Math.abs(metrics.deltaVsAverageInr).toLocaleString("en-IN")} (${Math.abs(metrics.deltaVsAveragePct ?? 0).toFixed(1)}%) below average`
                : metrics.deltaVsAverageInr > 0
                ? `₹${metrics.deltaVsAverageInr.toLocaleString("en-IN")} (+${(metrics.deltaVsAveragePct ?? 0).toFixed(1)}%) above average`
                : "Exactly at average bid"}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
