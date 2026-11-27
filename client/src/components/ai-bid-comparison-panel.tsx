import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { aiCopilotPost } from "@/lib/ai-copilot-client";
import {
  AlertTriangle,
  Check,
  Copy,
  EyeOff,
  Loader2,
  Scale,
  ShieldAlert,
} from "lucide-react";

interface BuyerBidComparisonResponse {
  analyzedBidCount: number;
  hiddenTwoEnvelopeCount: number;
  identitiesMasked: boolean;
  lowestBidInr: number | null;
  averageBidInr: number | null;
  brief: {
    executiveSummary: string;
    recommendedShortlist: Array<{
      bidderLabel: string;
      quotedInr: number;
      fitReason: string;
      cautionNote: string;
    }>;
    outlierAndRiskFlags: Array<{
      bidderLabel: string;
      severity: "high" | "medium" | "low";
      issue: string;
    }>;
    tradeoffHighlights: string[];
    verificationQuestions: string[];
  };
}

interface AiBidComparisonPanelProps {
  requirementId: string;
  bidCount: number;
}

export function AiBidComparisonPanel({
  requirementId,
  bidCount,
}: AiBidComparisonPanelProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<BuyerBidComparisonResponse | null>(null);
  const [copiedQuestions, setCopiedQuestions] = useState(false);

  if (bidCount <= 0) return null;

  const handleGenerate = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await aiCopilotPost<BuyerBidComparisonResponse>(
        `/ai/requirements/${encodeURIComponent(requirementId)}/bid-comparison`,
        {}
      );
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not analyze bids right now.");
    } finally {
      setLoading(false);
    }
  };

  const handleCopyQuestions = async () => {
    if (!data?.brief.verificationQuestions.length) return;
    const text = data.brief.verificationQuestions
      .map((q, idx) => `${idx + 1}. ${q}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedQuestions(true);
      setTimeout(() => setCopiedQuestions(false), 2000);
    } catch {
      // ignore clipboard restriction
    }
  };

  return (
    <section
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4"
      data-testid="ai-bid-comparison-panel"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <Scale className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400 shrink-0" />
            <span>Buyer Decision Copilot · {bidCount} bids received</span>
          </div>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
            AI Bid Comparison &amp; Risk Brief
          </h2>
        </div>

        <Button
          type="button"
          size="sm"
          onClick={handleGenerate}
          disabled={loading}
          className="h-8 bg-[#1E40AF] hover:bg-blue-900 text-white text-xs whitespace-nowrap shrink-0"
          data-testid="button-generate-bid-risk-brief"
        >
          {loading ? (
            <>
              <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
              Comparing Bids...
            </>
          ) : data ? (
            "Refresh Brief"
          ) : (
            "Generate Bid Risk Brief"
          )}
        </Button>
      </div>

      {error && (
        <Alert variant="destructive" className="py-2.5" data-testid="ai-bid-comparison-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs leading-relaxed">{error}</AlertDescription>
        </Alert>
      )}

      {data && (
        <div className="space-y-4 pt-2 border-t border-slate-100 dark:border-slate-800">
          {/* Context Line */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            <span>Analyzed: {data.analyzedBidCount} visible bids</span>
            {data.lowestBidInr !== null && (
              <span>· L1 ₹{data.lowestBidInr.toLocaleString("en-IN")}</span>
            )}
            {data.averageBidInr !== null && (
              <span>· Avg ₹{data.averageBidInr.toLocaleString("en-IN")}</span>
            )}
            {data.identitiesMasked && (
              <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 font-sans">
                · <EyeOff className="h-3 w-3" /> Sealed aliases active
              </span>
            )}
            {data.hiddenTwoEnvelopeCount > 0 && (
              <span className="font-sans text-amber-700 dark:text-amber-400">
                · {data.hiddenTwoEnvelopeCount} Envelope A bids excluded until approved
              </span>
            )}
          </div>

          <p className="text-xs sm:text-sm text-slate-800 dark:text-slate-200 leading-relaxed">
            {data.brief.executiveSummary}
          </p>

          {/* Recommended Shortlist */}
          {data.brief.recommendedShortlist.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Shortlist Trade-Offs
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {data.brief.recommendedShortlist.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {item.bidderLabel}
                      </span>
                      <span className="font-mono tabular-nums font-bold text-[#1E40AF] dark:text-blue-400">
                        ₹{item.quotedInr.toLocaleString("en-IN")}
                      </span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                      {item.fitReason}
                    </p>
                    {item.cautionNote && (
                      <p className="text-amber-700 dark:text-amber-400 leading-relaxed">
                        Verify: {item.cautionNote}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Outlier & Risk Flags */}
          {data.brief.outlierAndRiskFlags.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5" />
                Outlier &amp; Underquoting Watchlist
              </h3>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-lg border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20">
                {data.brief.outlierAndRiskFlags.map((flag, idx) => (
                  <div key={idx} className="p-2.5 text-xs flex items-start justify-between gap-3">
                    <div>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {flag.bidderLabel}:
                      </span>{" "}
                      <span className="text-slate-700 dark:text-slate-300">{flag.issue}</span>
                    </div>
                    <span
                      className={`font-mono uppercase text-[10px] font-semibold shrink-0 ${
                        flag.severity === "high"
                          ? "text-red-600 dark:text-red-400"
                          : flag.severity === "medium"
                            ? "text-amber-700 dark:text-amber-400"
                            : "text-slate-500"
                      }`}
                    >
                      {flag.severity}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Tradeoff Highlights & Verification Questions */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            {data.brief.tradeoffHighlights.length > 0 && (
              <div className="space-y-1.5">
                <p className="font-semibold text-slate-800 dark:text-slate-200">
                  Key Trade-Offs
                </p>
                <ul className="space-y-1">
                  {data.brief.tradeoffHighlights.map((t, idx) => (
                    <li
                      key={idx}
                      className="text-slate-600 dark:text-slate-400 pl-3 relative before:content-['•'] before:absolute before:left-0 before:text-slate-400"
                    >
                      {t}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {data.brief.verificationQuestions.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-slate-800 dark:text-slate-200">
                    Ask Before Awarding
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleCopyQuestions}
                    className="h-6 px-2 text-xs"
                  >
                    {copiedQuestions ? (
                      <>
                        <Check className="h-3 w-3 mr-1 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3 mr-1" />
                        Copy All
                      </>
                    )}
                  </Button>
                </div>
                <ol className="list-decimal pl-4 space-y-1 text-slate-600 dark:text-slate-400">
                  {data.brief.verificationQuestions.map((q, idx) => (
                    <li key={idx}>{q}</li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
