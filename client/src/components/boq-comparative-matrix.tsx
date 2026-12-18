import { useMemo, useState } from "react";
import { Link } from "wouter";
import type { Bid } from "@omnibid/api-client-react";
import {
  buildQuoteComparisonRows,
  countUniqueVisibleSuppliers,
  escapeCsvCell,
  extractBoqItems,
  extractBoqQuotesMap,
  generateQuoteComparisonCsv,
  type BoqQuoteItem,
  type ComparableBidInput,
} from "@/lib/auction-integrity";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CheckCircle2, Download, EyeOff, Lock, Search, ShieldCheck, Table2 } from "lucide-react";

interface BoqComparativeMatrixProps {
  requirementTitle: string;
  customData: unknown;
  bids: Bid[];
  maxBudget?: number;
  isTwoEnvelope?: boolean;
  isOwner?: boolean;
  showEmptyState?: boolean;
  canAward?: boolean;
  isAccepting?: boolean;
  onAcceptBid?: (bidId: string) => void;
}

type BidWithBoq = Bid & {
  boqQuotes?: BoqQuoteItem[];
  bidAmountSealed?: boolean;
  isIdentityMasked?: boolean;
};

type QuoteFilterMode = "all" | "latest" | "verified" | "self";

export function BoqComparativeMatrix({
  requirementTitle,
  customData,
  bids,
  maxBudget = 0,
  isTwoEnvelope = false,
  isOwner = false,
  showEmptyState = false,
  canAward = false,
  isAccepting = false,
  onAcceptBid,
}: BoqComparativeMatrixProps) {
  const [filterMode, setFilterMode] = useState<QuoteFilterMode>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const boqItems = useMemo(() => extractBoqItems(customData), [customData]);
  const boqQuotesMap = useMemo(() => extractBoqQuotesMap(customData), [customData]);

  const rankedBidders = useMemo(() => {
    const eligible = (bids as BidWithBoq[])
      .filter((bid) => {
        const showFinancial =
          !bid.bidAmountSealed &&
          (!isTwoEnvelope ||
            bid.status === "envelope_a_approved" ||
            bid.status === "accepted" ||
            bid.status === "rejected" ||
            !isOwner);
        if (!showFinancial || !(bid.bidAmount > 0)) return false;
        const quotes =
          Array.isArray(bid.boqQuotes) && bid.boqQuotes.length > 0
            ? bid.boqQuotes
            : boqQuotesMap[bid.id] ?? [];
        return quotes.length > 0;
      })
      .sort((a, b) => a.bidAmount - b.bidAmount)
      .slice(0, 5);

    return eligible.map((bid, idx) => {
      const quotes =
        Array.isArray(bid.boqQuotes) && bid.boqQuotes.length > 0
          ? bid.boqQuotes
          : boqQuotesMap[bid.id] ?? [];
      const byItemId = new Map<string, BoqQuoteItem>();
      quotes.forEach((q) => byItemId.set(q.itemId, q));
      return {
        rankLabel: `L${idx + 1}`,
        bid,
        byItemId,
      };
    });
  }, [bids, boqQuotesMap, isTwoEnvelope, isOwner]);

  const allComparisonRows = useMemo(
    () =>
      buildQuoteComparisonRows({
        bids: bids as ComparableBidInput[],
        maxBudget,
        isTwoEnvelope,
        isOwner,
      }),
    [bids, maxBudget, isTwoEnvelope, isOwner]
  );

  const uniqueSupplierCount = useMemo(
    () => countUniqueVisibleSuppliers(allComparisonRows),
    [allComparisonRows]
  );

  const hasDuplicateProviderQuotes = useMemo(
    () => allComparisonRows.some((r) => !r.isIdentityMasked && r.providerQuoteCount > 1),
    [allComparisonRows]
  );

  const filteredComparisonRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allComparisonRows.filter((row) => {
      if (filterMode === "latest" && !row.isLatestFromProvider) return false;
      if (filterMode === "verified" && !row.bid.providerIsVerified) return false;
      if (filterMode === "self" && row.bid.executorType === "partial") return false;
      if (!q) return true;
      return (
        row.bid.providerName.toLowerCase().includes(q) ||
        (!row.isIdentityMasked && (row.bid.providerCity || "").toLowerCase().includes(q)) ||
        row.bid.estimatedCompletion.toLowerCase().includes(q) ||
        (row.bid.message || "").toLowerCase().includes(q)
      );
    });
  }, [allComparisonRows, filterMode, searchQuery]);

  if (boqItems.length === 0) {
    if (allComparisonRows.length === 0) {
      if (!showEmptyState) return null;
      return (
        <Card id="quote-comparison-matrix" className="border-border bg-card" data-testid="card-quote-comparison-empty">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Table2 className="h-4 w-4 text-primary" />
              Supplier Quote Comparison Matrix
            </CardTitle>
            <CardDescription className="text-xs">
              Side-by-side bid ranking, budget variance, KYC status, and delivery timelines
            </CardDescription>
          </CardHeader>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No supplier quotes have been submitted for this auction yet. Once contractors submit bids, their comparative L1–L5 breakdown will appear here.
          </CardContent>
        </Card>
      );
    }

    const revealedCount = allComparisonRows.filter((r) => !r.isFinancialHidden).length;
    const sealedCount = allComparisonRows.length - revealedCount;
    const l1Row = allComparisonRows.find((r) => r.isL1 && !r.isFinancialHidden) ?? null;

    const handleExportQuoteMatrixCsv = () => {
      const csv = generateQuoteComparisonCsv(requirementTitle, maxBudget, filteredComparisonRows);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Quote_Comparison_Matrix_${requirementTitle.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    };

    return (
      <Card
        id="quote-comparison-matrix"
        className="border-border bg-card"
        data-testid="card-quote-comparison-matrix"
      >
        <CardHeader className="pb-3 space-y-3">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Table2 className="h-4 w-4 text-primary" />
                Supplier Quote Comparison Matrix
              </CardTitle>
              <CardDescription className="text-xs mt-1 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>
                  {allComparisonRows.length} {allComparisonRows.length === 1 ? "quote" : "quotes"}
                  {uniqueSupplierCount != null
                    ? ` · ${uniqueSupplierCount} ${uniqueSupplierCount === 1 ? "supplier" : "suppliers"}`
                    : ""}
                </span>
                {l1Row && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-emerald-700 dark:text-emerald-400">
                      L1 ₹{l1Row.bid.bidAmount.toLocaleString("en-IN")}
                    </span>
                  </>
                )}
                {l1Row?.savingsVsBudgetPct != null && maxBudget > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {l1Row.savingsVsBudgetPct >= 0
                        ? `${l1Row.savingsVsBudgetPct}% under max budget`
                        : `${Math.abs(l1Row.savingsVsBudgetPct)}% over max budget`}
                    </span>
                  </>
                )}
                {sealedCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{sealedCount} sealed / pending Envelope A</span>
                  </>
                )}
              </CardDescription>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs whitespace-nowrap shrink-0"
              onClick={handleExportQuoteMatrixCsv}
              data-testid="button-export-quote-matrix-csv"
            >
              <Download className="h-3.5 w-3.5 mr-1.5" />
              Export Comparison CSV
            </Button>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1 border-t border-border/60">
            <div className="inline-flex items-center gap-1 p-1 bg-muted/70 rounded-lg w-fit flex-wrap">
              <button
                type="button"
                onClick={() => setFilterMode("all")}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filterMode === "all"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                data-testid="filter-quotes-all"
              >
                All ({allComparisonRows.length})
              </button>
              {hasDuplicateProviderQuotes && uniqueSupplierCount != null && (
                <button
                  type="button"
                  onClick={() => setFilterMode("latest")}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    filterMode === "latest"
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                  data-testid="filter-quotes-latest"
                >
                  Latest / Supplier ({uniqueSupplierCount})
                </button>
              )}
              <button
                type="button"
                onClick={() => setFilterMode("verified")}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filterMode === "verified"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                data-testid="filter-quotes-verified"
              >
                KYC Verified
              </button>
              <button
                type="button"
                onClick={() => setFilterMode("self")}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filterMode === "self"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                data-testid="filter-quotes-self"
              >
                Self-Executing
              </button>
            </div>

            <div className="relative w-full sm:w-56">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter supplier, city, timeline..."
                className="h-8 pl-8 text-xs"
                data-testid="input-search-quote-matrix"
              />
            </div>
          </div>
        </CardHeader>

        <CardContent className="pt-0">
          {filteredComparisonRows.length === 0 ? (
            <div className="py-8 text-center text-xs text-muted-foreground border border-dashed border-border rounded-lg">
              No quotes match your active filter.{" "}
              <button
                type="button"
                onClick={() => {
                  setFilterMode("all");
                  setSearchQuery("");
                }}
                className="underline font-medium text-foreground hover:text-primary"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-xs" data-testid="table-quote-comparison-matrix">
                <thead>
                  <tr className="bg-muted/50 border-b border-border text-muted-foreground">
                    <th className="text-left font-semibold px-3 py-2.5 whitespace-nowrap">Rank</th>
                    <th className="text-left font-semibold px-3 py-2.5 min-w-[200px]">Supplier &amp; Trust</th>
                    <th className="text-right font-semibold px-3 py-2.5 whitespace-nowrap">Quoted Price</th>
                    <th className="text-right font-semibold px-3 py-2.5 whitespace-nowrap">vs. Max Budget</th>
                    <th className="text-right font-semibold px-3 py-2.5 whitespace-nowrap">vs. L1</th>
                    <th className="text-left font-semibold px-3 py-2.5 min-w-[150px]">Delivery &amp; Execution</th>
                    {canAward && onAcceptBid && (
                      <th className="text-right font-semibold px-3 py-2.5 whitespace-nowrap">Action</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70 tabular-nums">
                  {filteredComparisonRows.map((row) => {
                    const { bid } = row;
                    const isAccepted = bid.status === "accepted";
                    const canAwardThisRow =
                      canAward &&
                      onAcceptBid &&
                      !row.isFinancialHidden &&
                      (bid.status === "active" || bid.status === "envelope_a_approved");

                    return (
                      <tr
                        key={bid.id}
                        className={`transition-colors ${
                          row.isL1
                            ? "bg-emerald-50/50 dark:bg-emerald-950/15"
                            : "hover:bg-muted/30"
                        }`}
                        data-testid={`quote-matrix-row-${bid.id}`}
                      >
                        <td className="px-3 py-2.5 align-top whitespace-nowrap">
                          <div
                            className={`font-semibold ${
                              row.isL1
                                ? "text-emerald-700 dark:text-emerald-400"
                                : row.isFinancialHidden
                                ? "text-muted-foreground"
                                : "text-foreground"
                            }`}
                          >
                            {row.rankLabel}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {isAccepted
                              ? "Awarded"
                              : row.isL1
                              ? "Lowest Quote"
                              : row.isFinancialHidden
                              ? "Locked"
                              : "Ranked"}
                          </div>
                        </td>

                        <td className="px-3 py-2.5 align-top">
                          <div className="font-semibold text-foreground flex items-center gap-1.5 flex-wrap">
                            {bid.providerId && !row.isIdentityMasked ? (
                              <Link
                                href={`/profile/${bid.providerId}`}
                                className="hover:text-primary hover:underline"
                              >
                                {bid.providerName}
                              </Link>
                            ) : (
                              <span className="inline-flex items-center gap-1">
                                <EyeOff className="h-3 w-3 text-muted-foreground shrink-0" />
                                {bid.providerName}
                              </span>
                            )}
                            {bid.providerIsVerified && (
                              <ShieldCheck
                                className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0"
                                aria-label="KYC Verified"
                              />
                            )}
                            {!row.isIdentityMasked && row.providerQuoteCount > 1 && (
                              <span
                                className={`text-[10px] font-medium px-1.5 py-0.5 rounded border ${
                                  row.isLatestFromProvider
                                    ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-800"
                                    : "bg-muted text-muted-foreground border-border"
                                }`}
                              >
                                {row.isLatestFromProvider
                                  ? `Latest (${row.providerQuoteSequence}/${row.providerQuoteCount})`
                                  : `Earlier quote (${row.providerQuoteSequence}/${row.providerQuoteCount})`}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-1.5">
                            <span>{row.isIdentityMasked ? "Identity Sealed" : bid.providerCity || "India"}</span>
                            <span aria-hidden="true">·</span>
                            <span>Trust {bid.providerTrustScore ?? 0}/100</span>
                            <span aria-hidden="true">·</span>
                            <span>{bid.providerIsVerified ? "Verified" : "KYC Pending"}</span>
                            {bid.providerAvgRating != null && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {bid.providerAvgRating.toFixed(1)}★ ({bid.providerReviewCount ?? 0})
                                </span>
                              </>
                            )}
                          </div>
                        </td>

                        <td className="px-3 py-2.5 align-top text-right whitespace-nowrap">
                          {row.isFinancialHidden ? (
                            <span className="inline-flex items-center gap-1 text-muted-foreground font-medium">
                              <Lock className="h-3 w-3 shrink-0" />
                              {bid.status === "envelope_a_pending" ? "Pending Tech Approval" : "Sealed"}
                            </span>
                          ) : (
                            <div
                              className={`font-semibold text-sm ${
                                row.isL1
                                  ? "text-emerald-700 dark:text-emerald-400"
                                  : "text-foreground"
                              }`}
                            >
                              ₹{bid.bidAmount.toLocaleString("en-IN")}
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-2.5 align-top text-right whitespace-nowrap">
                          {row.isFinancialHidden || row.savingsVsBudgetInr == null ? (
                            <span className="text-muted-foreground">—</span>
                          ) : row.savingsVsBudgetInr >= 0 ? (
                            <div>
                              <div className="font-medium text-emerald-700 dark:text-emerald-400">
                                -₹{row.savingsVsBudgetInr.toLocaleString("en-IN")}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {row.savingsVsBudgetPct?.toFixed(1)}% saved
                              </div>
                            </div>
                          ) : (
                            <div>
                              <div className="font-medium text-amber-700 dark:text-amber-400">
                                +₹{Math.abs(row.savingsVsBudgetInr).toLocaleString("en-IN")}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {Math.abs(row.savingsVsBudgetPct ?? 0).toFixed(1)}% above cap
                              </div>
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-2.5 align-top text-right whitespace-nowrap">
                          {row.isFinancialHidden || row.deltaVsL1Inr == null ? (
                            <span className="text-muted-foreground">—</span>
                          ) : row.isL1 ? (
                            <span className="font-medium text-emerald-700 dark:text-emerald-400">
                              L1 Baseline
                            </span>
                          ) : (
                            <div>
                              <div className="font-medium text-foreground">
                                +₹{row.deltaVsL1Inr.toLocaleString("en-IN")}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                +{row.deltaVsL1Pct?.toFixed(1)}% vs L1
                              </div>
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-2.5 align-top">
                          <div className="font-medium text-foreground">{bid.estimatedCompletion}</div>
                          <div className="text-[11px] text-muted-foreground mt-0.5">
                            {bid.executorType === "partial" ? "Partial subcontract" : "Self-executing"}
                            {bid.isBackhaul ? " · Cancellation slot" : ""}
                            {bid.isHighlighted ? " · Highlighted" : ""}
                          </div>
                        </td>

                        {canAward && onAcceptBid && (
                          <td className="px-3 py-2.5 align-top text-right whitespace-nowrap">
                            {isAccepted ? (
                              <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Awarded
                              </span>
                            ) : canAwardThisRow ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={row.isL1 ? "default" : "outline"}
                                className="h-7 px-2.5 text-xs whitespace-nowrap shrink-0"
                                disabled={isAccepting}
                                onClick={() => onAcceptBid(bid.id)}
                                data-testid={`button-award-matrix-${bid.id}`}
                              >
                                Award {row.rankLabel}
                              </Button>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  const handleExportCsv = () => {
    const header = [
      "Item #",
      "Description",
      "Unit",
      "Qty",
      "Target Rate (INR)",
      ...rankedBidders.flatMap((rb) => [
        `${rb.rankLabel} ${rb.bid.providerName} Unit Rate`,
        `${rb.rankLabel} ${rb.bid.providerName} Total`,
      ]),
    ];

    const rows = boqItems.map((item, idx) => [
      idx + 1,
      item.description,
      item.unit,
      item.quantity,
      item.targetUnitRateInr ?? "",
      ...rankedBidders.flatMap((rb) => {
        const q = rb.byItemId.get(item.id);
        return [q ? q.unitRateInr : "", q ? q.lineTotalInr : ""];
      }),
    ]);

    const totalRow = [
      "",
      "GRAND TOTAL (INR)",
      "",
      "",
      boqItems.reduce((acc, i) => acc + (i.targetUnitRateInr ?? 0) * i.quantity, 0) || "",
      ...rankedBidders.flatMap((rb) => ["", rb.bid.bidAmount]),
    ];

    const csv = [header, ...rows, totalRow]
      .map((line) => line.map(escapeCsvCell).join(","))
      .join("\n");

    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Comparative_Statement_${requirementTitle.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card id="quote-comparison-matrix" className="border-border bg-card" data-testid="card-boq-comparative-matrix">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Table2 className="h-4 w-4 text-primary" />
              Structured BOQ &amp; Comparative Statement (CS)
            </CardTitle>
            <CardDescription className="text-xs mt-0.5 tabular-nums">
              {boqItems.length} line {boqItems.length === 1 ? "item" : "items"}
              {rankedBidders.length > 0
                ? ` · Comparing top ${rankedBidders.length} itemized quotes (L1–L${rankedBidders.length})`
                : " · Contractors submit unit rates per item when bidding"}
            </CardDescription>
          </div>
          {rankedBidders.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs whitespace-nowrap shrink-0"
              onClick={handleExportCsv}
              data-testid="button-export-boq-csv"
            >
              <Download className="h-3.5 w-3.5 mr-1.5" />
              Export CS (CSV)
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="pt-0">
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-muted/50 border-b border-border text-muted-foreground">
                <th className="text-left font-semibold px-3 py-2">#</th>
                <th className="text-left font-semibold px-3 py-2 min-w-[180px]">Item Description</th>
                <th className="text-right font-semibold px-3 py-2">Qty</th>
                {rankedBidders.length === 0 ? (
                  <th className="text-right font-semibold px-3 py-2">Target Rate</th>
                ) : (
                  rankedBidders.map((rb) => (
                    <th key={rb.bid.id} className="text-right font-semibold px-3 py-2 min-w-[120px]">
                      <div className="text-foreground">{rb.rankLabel}</div>
                      <div className="text-[10px] font-normal text-muted-foreground truncate max-w-[120px]">
                        {rb.bid.providerName}
                      </div>
                    </th>
                  ))
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70 tabular-nums">
              {boqItems.map((item, idx) => {
                const lineRates = rankedBidders
                  .map((rb) => rb.byItemId.get(item.id)?.lineTotalInr)
                  .filter((v): v is number => typeof v === "number" && v > 0);
                const lowestLine = lineRates.length > 0 ? Math.min(...lineRates) : null;

                return (
                  <tr key={item.id}>
                    <td className="px-3 py-2 text-muted-foreground">{idx + 1}</td>
                    <td className="px-3 py-2 font-medium text-foreground">{item.description}</td>
                    <td className="px-3 py-2 text-right text-muted-foreground whitespace-nowrap">
                      {item.quantity} {item.unit}
                    </td>
                    {rankedBidders.length === 0 ? (
                      <td className="px-3 py-2 text-right text-muted-foreground">
                        {item.targetUnitRateInr
                          ? `₹${item.targetUnitRateInr.toLocaleString("en-IN")}/${item.unit}`
                          : "—"}
                      </td>
                    ) : (
                      rankedBidders.map((rb) => {
                        const q = rb.byItemId.get(item.id);
                        const isBestLine =
                          q != null && lowestLine != null && q.lineTotalInr === lowestLine;
                        return (
                          <td key={rb.bid.id} className="px-3 py-2 text-right">
                            {q ? (
                              <div>
                                <div
                                  className={`font-semibold ${
                                    isBestLine
                                      ? "text-emerald-600 dark:text-emerald-400"
                                      : "text-foreground"
                                  }`}
                                >
                                  ₹{q.lineTotalInr.toLocaleString("en-IN")}
                                </div>
                                <div className="text-[10px] text-muted-foreground">
                                  ₹{q.unitRateInr.toLocaleString("en-IN")}/{item.unit}
                                </div>
                              </div>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        );
                      })
                    )}
                  </tr>
                );
              })}

              {rankedBidders.length > 0 && (
                <tr className="bg-muted/30 font-bold">
                  <td colSpan={3} className="px-3 py-2.5 text-foreground">
                    Grand Total (Server-Verified)
                  </td>
                  {rankedBidders.map((rb, idx) => (
                    <td
                      key={rb.bid.id}
                      className={`px-3 py-2.5 text-right ${
                        idx === 0 ? "text-emerald-600 dark:text-emerald-400" : "text-foreground"
                      }`}
                    >
                      ₹{rb.bid.bidAmount.toLocaleString("en-IN")}
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
