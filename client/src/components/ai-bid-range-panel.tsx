import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertTriangle,
  ArrowDownRight,
  BarChart3,
  Check,
  MapPin,
  RefreshCw,
  TrendingDown,
} from "lucide-react";

const TOKEN_KEY = "omnibid_token";

interface PastBidSummary {
  visibleBidCount: number;
  hiddenSealedBidCount: number;
  lowestBidInr: number | null;
  averageBidInr: number | null;
  medianBidInr: number | null;
  highestBidInr: number | null;
  downwardTrendPct: number | null;
  requiredDecrementInr: number;
  maxAllowedNextL1Inr: number | null;
  bidTimelineInr: number[];
}

interface HyderabadMarketBenchmark {
  categoryName: string;
  marketScope:
    | "hyderabad_exact_category"
    | "hyderabad_civil_cluster"
    | "category_wide_fallback"
    | "no_historical_samples";
  scopeLabel: string;
  sampleRequirementsCount: number;
  sampleBidsCount: number;
  marketAverageBidInr: number | null;
  marketMedianBidInr: number | null;
  averageDiscountBelowBudgetPct: number | null;
  budgetScaledMarketEstimateInr: number | null;
}

interface AiBidSuggestionPayload {
  model: string;
  generatedAt: string;
  suggestion: {
    suggestedMinInr: number;
    suggestedOptimalInr: number;
    suggestedMaxInr: number;
    optimalPctOfBudget: number;
    vsHyderabadMarketPct: number | null;
    confidenceLevel: "high" | "medium" | "low";
    strategyHeadline: string;
    rationale: string;
    keyFactors: string[];
  };
  pastBids: PastBidSummary;
  hyderabadMarket: HyderabadMarketBenchmark;
  requirementSummary: {
    maxBudgetInr: number;
    priceFloorInr: number | null;
    categoryName: string;
    city: string;
    state: string;
  };
}

interface AiBidRangePanelProps {
  requirementId: string;
  isBoqAutoComputed: boolean;
  currentBidAmount: number;
  onApplyBid: (amountInr: number) => void;
}

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, value));
}

export function AiBidRangePanel({
  requirementId,
  isBoqAutoComputed,
  currentBidAmount,
  onApplyBid,
}: AiBidRangePanelProps) {
  const [data, setData] = useState<AiBidSuggestionPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appliedTier, setAppliedTier] = useState<"min" | "optimal" | "max" | null>(null);

  const fetchSuggestion = useCallback(async () => {
    if (!requirementId) return;
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) {
      setError("Sign in as a contractor to run AI bid range analysis.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/requirements/${encodeURIComponent(requirementId)}/ai-bid-suggestion`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
        }
      );

      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          payload.error || "Could not generate AI suggested bid range right now."
        );
      }

      setData(payload as AiBidSuggestionPayload);
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : "Could not generate AI suggested bid range.";
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [requirementId]);

  useEffect(() => {
    fetchSuggestion();
  }, [fetchSuggestion]);

  const handleApply = (tier: "min" | "optimal" | "max", amount: number) => {
    if (isBoqAutoComputed) return;
    onApplyBid(amount);
    setAppliedTier(tier);
    setTimeout(() => setAppliedTier(null), 1800);
  };

  const maxBudget = data?.requirementSummary.maxBudgetInr ?? 0;
  const minPosPct =
    data && maxBudget > 0
      ? clampPct((data.suggestion.suggestedMinInr / maxBudget) * 100)
      : 0;
  const optPosPct =
    data && maxBudget > 0
      ? clampPct((data.suggestion.suggestedOptimalInr / maxBudget) * 100)
      : 0;
  const maxPosPct =
    data && maxBudget > 0
      ? clampPct((data.suggestion.suggestedMaxInr / maxBudget) * 100)
      : 0;
  const rangeWidthPct = Math.max(2, maxPosPct - minPosPct);

  const confidenceText =
    data?.suggestion.confidenceLevel === "high"
      ? "High confidence"
      : data?.suggestion.confidenceLevel === "medium"
        ? "Medium confidence"
        : "Low sample confidence";

  return (
    <section
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4"
      data-testid="ai-bid-range-panel"
    >
      {/* Header Row */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <BarChart3 className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400 shrink-0" />
            <span>AI Pricing Intelligence</span>
            {data && (
              <>
                <span aria-hidden="true">·</span>
                <span>{confidenceText}</span>
              </>
            )}
          </div>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
            Suggested Bid Range (Hyderabad Market &amp; Past Bids)
          </h2>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={fetchSuggestion}
          disabled={loading}
          className="h-8 px-2.5 text-xs whitespace-nowrap shrink-0"
          data-testid="button-refresh-ai-bid-range"
        >
          <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
          {loading ? "Analyzing..." : "Refresh"}
        </Button>
      </div>

      {/* Loading State */}
      {loading && !data && (
        <div className="space-y-3" data-testid="ai-bid-range-loading">
          <div className="grid grid-cols-3 gap-3">
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
          </div>
          <Skeleton className="h-3 w-full rounded-full" />
          <Skeleton className="h-12 w-full rounded-lg" />
        </div>
      )}

      {/* Error State */}
      {error && !loading && (
        <Alert variant="destructive" className="py-2.5" data-testid="ai-bid-range-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs leading-relaxed">
            {error}
          </AlertDescription>
        </Alert>
      )}

      {/* Populated AI Suggestion */}
      {data && (
        <div className="space-y-4">
          {/* 3-Tier Suggested Bid Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Aggressive Low */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 flex flex-col justify-between gap-2">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Aggressive Floor
                </p>
                <p
                  className="font-mono tabular-nums text-base font-bold text-slate-900 dark:text-slate-100 mt-0.5"
                  data-testid="ai-suggested-min"
                >
                  ₹{data.suggestion.suggestedMinInr.toLocaleString("en-IN")}
                </p>
              </div>
              {!isBoqAutoComputed && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleApply("min", data.suggestion.suggestedMinInr)}
                  className="h-7 text-xs w-full whitespace-nowrap"
                  data-testid="button-apply-ai-min"
                >
                  {appliedTier === "min" ? (
                    <>
                      <Check className="h-3 w-3 mr-1 text-emerald-600" />
                      Applied
                    </>
                  ) : (
                    "Use Floor"
                  )}
                </Button>
              )}
            </div>

            {/* Recommended Optimal Target */}
            <div className="rounded-lg border border-[#1E40AF]/40 dark:border-blue-500/40 bg-blue-50/60 dark:bg-blue-950/30 p-3 flex flex-col justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-[#1E40AF] dark:text-blue-300">
                  Recommended Target
                </p>
                <p
                  className="font-mono tabular-nums text-lg font-bold text-[#1E40AF] dark:text-blue-300 mt-0.5"
                  data-testid="ai-suggested-optimal"
                >
                  ₹{data.suggestion.suggestedOptimalInr.toLocaleString("en-IN")}
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                  {data.suggestion.optimalPctOfBudget}% of max budget
                </p>
              </div>
              {!isBoqAutoComputed && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => handleApply("optimal", data.suggestion.suggestedOptimalInr)}
                  className="h-7 text-xs w-full bg-[#1E40AF] hover:bg-blue-900 text-white whitespace-nowrap"
                  data-testid="button-apply-ai-optimal"
                >
                  {appliedTier === "optimal" ? (
                    <>
                      <Check className="h-3 w-3 mr-1" />
                      Applied
                    </>
                  ) : (
                    "Apply Target"
                  )}
                </Button>
              )}
            </div>

            {/* Upper Competitive Ceiling */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 flex flex-col justify-between gap-2">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Upper Ceiling
                </p>
                <p
                  className="font-mono tabular-nums text-base font-bold text-slate-900 dark:text-slate-100 mt-0.5"
                  data-testid="ai-suggested-max"
                >
                  ₹{data.suggestion.suggestedMaxInr.toLocaleString("en-IN")}
                </p>
              </div>
              {!isBoqAutoComputed && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => handleApply("max", data.suggestion.suggestedMaxInr)}
                  className="h-7 text-xs w-full whitespace-nowrap"
                  data-testid="button-apply-ai-max"
                >
                  {appliedTier === "max" ? (
                    <>
                      <Check className="h-3 w-3 mr-1 text-emerald-600" />
                      Applied
                    </>
                  ) : (
                    "Use Ceiling"
                  )}
                </Button>
              )}
            </div>
          </div>

          {isBoqAutoComputed && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Your total bid is auto-computed from the structured BOQ table below. Adjust your line-item unit rates to land near ₹
              {data.suggestion.suggestedOptimalInr.toLocaleString("en-IN")}.
            </p>
          )}

          {/* Visual Range Position Bar */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              <span>₹0</span>
              <span>
                Suggested band: ₹{data.suggestion.suggestedMinInr.toLocaleString("en-IN")} – ₹
                {data.suggestion.suggestedMaxInr.toLocaleString("en-IN")}
              </span>
              <span>Max ₹{maxBudget.toLocaleString("en-IN")}</span>
            </div>
            <div className="relative h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="absolute top-0 bottom-0 bg-[#1E40AF]/25 dark:bg-blue-500/35"
                style={{ left: `${minPosPct}%`, width: `${rangeWidthPct}%` }}
              />
              <div
                className="absolute top-0 bottom-0 w-1.5 bg-[#1E40AF] dark:bg-blue-400 rounded-full"
                style={{ left: `calc(${optPosPct}% - 3px)` }}
                title={`Recommended target: ₹${data.suggestion.suggestedOptimalInr.toLocaleString("en-IN")}`}
              />
              {currentBidAmount > 0 && maxBudget > 0 && (
                <div
                  className="absolute top-0 bottom-0 w-1 bg-amber-500"
                  style={{
                    left: `calc(${clampPct((currentBidAmount / maxBudget) * 100)}% - 2px)`,
                  }}
                  title={`Your current input: ₹${currentBidAmount.toLocaleString("en-IN")}`}
                />
              )}
            </div>
          </div>

          {/* Ground-Truth Analytics Breakdown: Past Bids + Hyderabad Category Market Average */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
                <TrendingDown className="h-3.5 w-3.5 text-slate-500" />
                <span>Past Bids on This Requirement</span>
              </div>
              {data.pastBids.visibleBidCount > 0 ? (
                <p className="text-slate-600 dark:text-slate-400 font-mono tabular-nums leading-relaxed">
                  {data.pastBids.visibleBidCount} bids · L1 ₹
                  {data.pastBids.lowestBidInr?.toLocaleString("en-IN")} · Avg ₹
                  {data.pastBids.averageBidInr?.toLocaleString("en-IN")}
                  {data.pastBids.downwardTrendPct !== null &&
                  data.pastBids.downwardTrendPct > 0
                    ? ` · -${data.pastBids.downwardTrendPct}% drop`
                    : ""}
                </p>
              ) : (
                <p className="text-slate-500 dark:text-slate-400">
                  No open bids yet — priced from budget ceiling &amp; Hyderabad category rates.
                </p>
              )}
              {data.pastBids.maxAllowedNextL1Inr && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  To beat L1: ≤ ₹{data.pastBids.maxAllowedNextL1Inr.toLocaleString("en-IN")}
                </p>
              )}
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
                <MapPin className="h-3.5 w-3.5 text-slate-500" />
                <span>Hyderabad Market Average</span>
              </div>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                <span>{data.hyderabadMarket.scopeLabel}</span>
                {data.hyderabadMarket.marketAverageBidInr !== null ? (
                  <>
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                      ₹{data.hyderabadMarket.marketAverageBidInr.toLocaleString("en-IN")}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      {" "}({data.hyderabadMarket.sampleBidsCount} bids)
                    </span>
                  </>
                ) : null}
              </p>
              {data.hyderabadMarket.averageDiscountBelowBudgetPct !== null && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  Typical bid is {data.hyderabadMarket.averageDiscountBelowBudgetPct}% below budget ceiling
                  {data.hyderabadMarket.budgetScaledMarketEstimateInr
                    ? ` (~₹${data.hyderabadMarket.budgetScaledMarketEstimateInr.toLocaleString("en-IN")} scaled)`
                    : ""}
                </p>
              )}
            </div>
          </div>

          {/* Strategy Rationale & Factors */}
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <ArrowDownRight className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400 shrink-0" />
              <span>{data.suggestion.strategyHeadline}</span>
            </p>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {data.suggestion.rationale}
            </p>
            {data.suggestion.keyFactors.length > 0 && (
              <ul className="space-y-1 pt-1">
                {data.suggestion.keyFactors.map((factor, idx) => (
                  <li
                    key={idx}
                    className="text-xs text-slate-600 dark:text-slate-400 pl-3 relative before:content-['•'] before:absolute before:left-0 before:text-slate-400"
                  >
                    {factor}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
