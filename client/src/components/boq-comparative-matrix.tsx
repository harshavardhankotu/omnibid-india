import { useMemo } from "react";
import type { Bid } from "@omnibid/api-client-react";
import {
  extractBoqItems,
  extractBoqQuotesMap,
  type BoqQuoteItem,
} from "@/lib/auction-integrity";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Download, Table2 } from "lucide-react";

interface BoqComparativeMatrixProps {
  requirementTitle: string;
  customData: unknown;
  bids: Bid[];
  isTwoEnvelope?: boolean;
  isOwner?: boolean;
}

type BidWithBoq = Bid & { boqQuotes?: BoqQuoteItem[] };

function csvEscape(val: string | number): string {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function BoqComparativeMatrix({
  requirementTitle,
  customData,
  bids,
  isTwoEnvelope = false,
  isOwner = false,
}: BoqComparativeMatrixProps) {
  const boqItems = useMemo(() => extractBoqItems(customData), [customData]);
  const boqQuotesMap = useMemo(() => extractBoqQuotesMap(customData), [customData]);

  const rankedBidders = useMemo(() => {
    const eligible = (bids as BidWithBoq[])
      .filter((bid) => {
        const showFinancial =
          !isTwoEnvelope ||
          bid.status === "envelope_a_approved" ||
          bid.status === "accepted" ||
          bid.status === "rejected" ||
          !isOwner;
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

  if (boqItems.length === 0) return null;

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
      .map((line) => line.map(csvEscape).join(","))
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
    <Card className="border-border bg-card" data-testid="card-boq-comparative-matrix">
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
              className="h-8 text-xs"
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
