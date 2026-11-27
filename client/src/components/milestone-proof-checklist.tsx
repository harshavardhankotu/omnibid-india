import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetRequirementQueryKey } from "@omnibid/api-client-react";
import { extractMilestones, type MilestoneCheckpoint } from "@/lib/auction-integrity";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  ExternalLink,
  Loader2,
  RotateCcw,
  Upload,
} from "lucide-react";

interface MilestoneProofChecklistProps {
  requirementId: string;
  customData: unknown;
  contractAmountInr?: number | null;
  isOwner: boolean;
  isAwardedProvider: boolean;
  hasAwardedBid: boolean;
}

const STATUS_META: Record<
  MilestoneCheckpoint["status"],
  { label: string; toneClass: string }
> = {
  pending: {
    label: "Awaiting Proof",
    toneClass: "text-muted-foreground",
  },
  proof_submitted: {
    label: "Proof Submitted · Pending Buyer Sign-Off",
    toneClass: "text-amber-700 dark:text-amber-400",
  },
  approved: {
    label: "Signed Off",
    toneClass: "text-emerald-600 dark:text-emerald-400",
  },
  revision_requested: {
    label: "Revision Requested",
    toneClass: "text-red-600 dark:text-red-400",
  },
};

export function MilestoneProofChecklist({
  requirementId,
  customData,
  contractAmountInr,
  isOwner,
  isAwardedProvider,
  hasAwardedBid,
}: MilestoneProofChecklistProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const milestones = useMemo(() => extractMilestones(customData), [customData]);

  const [activeSubmitId, setActiveSubmitId] = useState<string | null>(null);
  const [proofNote, setProofNote] = useState("");
  const [proofUrl, setProofUrl] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  if (milestones.length === 0) return null;

  const approvedCount = milestones.filter((m) => m.status === "approved").length;
  const approvedPct = milestones
    .filter((m) => m.status === "approved")
    .reduce((acc, m) => acc + m.percentage, 0);

  const handleSubmitProof = async (milestoneId: string) => {
    if (proofNote.trim().length < 5) {
      toast({
        title: "Add a completion note",
        description: "Describe what was completed for this milestone (at least 5 characters).",
        variant: "destructive",
      });
      return;
    }

    setBusyId(milestoneId);
    try {
      const token = localStorage.getItem("omnibid_token");
      const res = await fetch(
        `/api/requirements/${requirementId}/milestones/${milestoneId}/submit-proof`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            proofNote: proofNote.trim(),
            proofUrl: proofUrl.trim() || undefined,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to submit milestone proof");
      }
      toast({
        title: "Milestone proof submitted",
        description: "The buyer has been notified to review and sign off.",
      });
      setActiveSubmitId(null);
      setProofNote("");
      setProofUrl("");
      qc.invalidateQueries({ queryKey: getGetRequirementQueryKey(requirementId) });
      qc.invalidateQueries({ queryKey: ["requirement-activity", requirementId] });
    } catch (err) {
      toast({
        title: "Submission failed",
        description: err instanceof Error ? err.message : "Could not submit proof",
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleReview = async (
    milestoneId: string,
    decision: "approved" | "revision_requested"
  ) => {
    setBusyId(milestoneId);
    try {
      const token = localStorage.getItem("omnibid_token");
      const res = await fetch(
        `/api/requirements/${requirementId}/milestones/${milestoneId}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ decision }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to update milestone");
      }
      toast({
        title: decision === "approved" ? "Milestone signed off" : "Revision requested",
        description:
          decision === "approved"
            ? "Completion sign-off recorded in the project activity log."
            : "Contractor notified to update and resubmit proof.",
      });
      qc.invalidateQueries({ queryKey: getGetRequirementQueryKey(requirementId) });
      qc.invalidateQueries({ queryKey: ["requirement-activity", requirementId] });
    } catch (err) {
      toast({
        title: "Action failed",
        description: err instanceof Error ? err.message : "Could not update milestone",
        variant: "destructive",
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card className="border-border bg-card" data-testid="card-milestone-proof-checklist">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <ClipboardCheck className="h-4 w-4 text-primary" />
              Milestone Verification &amp; Sign-Off Checklist
            </CardTitle>
            <CardDescription className="text-xs mt-0.5 tabular-nums">
              {approvedCount} of {milestones.length} checkpoints signed off ({Math.min(100, approvedPct)}%) · Evidence-backed workflow for buyer-to-provider settlement
            </CardDescription>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden mt-2">
          <div
            className="h-full bg-emerald-600 transition-all"
            style={{ width: `${Math.min(100, approvedPct)}%` }}
          />
        </div>
      </CardHeader>

      <CardContent className="pt-0 space-y-2.5">
        {milestones.map((ms, idx) => {
          const meta = STATUS_META[ms.status];
          const milestoneAmount =
            contractAmountInr && contractAmountInr > 0
              ? Math.round((contractAmountInr * ms.percentage) / 100)
              : null;
          const canProviderSubmit =
            hasAwardedBid &&
            isAwardedProvider &&
            (ms.status === "pending" || ms.status === "revision_requested");
          const canBuyerReview =
            hasAwardedBid && isOwner && ms.status === "proof_submitted";

          return (
            <div
              key={ms.id}
              className="rounded-lg border border-border p-3 space-y-2"
              data-testid={`milestone-item-${ms.id}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                    {ms.status === "approved" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <Clock className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    )}
                    <span>
                      {idx + 1}. {ms.title}
                    </span>
                  </div>
                  <div className={`text-[11px] mt-0.5 font-medium ${meta.toneClass}`}>
                    {meta.label}
                  </div>
                </div>
                <div className="text-right shrink-0 tabular-nums">
                  <div className="text-xs font-bold text-foreground">{ms.percentage}%</div>
                  {milestoneAmount != null && (
                    <div className="text-[11px] text-muted-foreground">
                      ₹{milestoneAmount.toLocaleString("en-IN")}
                    </div>
                  )}
                </div>
              </div>

              {ms.proofNote && (
                <div className="rounded-md bg-muted/40 p-2.5 text-xs space-y-1">
                  <p className="text-foreground/90">{ms.proofNote}</p>
                  {ms.proofUrl && (
                    <a
                      href={ms.proofUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-primary hover:underline font-medium"
                    >
                      <ExternalLink className="h-3 w-3" />
                      Inspect submitted photo / document proof
                    </a>
                  )}
                </div>
              )}

              {canProviderSubmit && activeSubmitId !== ms.id && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => {
                    setActiveSubmitId(ms.id);
                    setProofNote(ms.proofNote ?? "");
                    setProofUrl(ms.proofUrl ?? "");
                  }}
                >
                  <Upload className="h-3 w-3 mr-1.5" />
                  Submit Completion Proof
                </Button>
              )}

              {canProviderSubmit && activeSubmitId === ms.id && (
                <div className="space-y-2 pt-1 border-t border-border/60">
                  <Textarea
                    rows={2}
                    placeholder="Summarize completed deliverables, quantities, or site handover details..."
                    value={proofNote}
                    onChange={(e) => setProofNote(e.target.value)}
                    className="text-xs"
                  />
                  <Input
                    placeholder="Optional photo / report link (https://...)"
                    value={proofUrl}
                    onChange={(e) => setProofUrl(e.target.value)}
                    className="h-8 text-xs"
                  />
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={busyId === ms.id}
                      onClick={() => handleSubmitProof(ms.id)}
                    >
                      {busyId === ms.id && <Loader2 className="h-3 w-3 animate-spin mr-1.5" />}
                      Submit for Buyer Review
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={() => setActiveSubmitId(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}

              {canBuyerReview && (
                <div className="flex items-center gap-2 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white"
                    disabled={busyId === ms.id}
                    onClick={() => handleReview(ms.id, "approved")}
                  >
                    {busyId === ms.id ? (
                      <Loader2 className="h-3 w-3 animate-spin mr-1.5" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3 mr-1.5" />
                    )}
                    Sign Off Milestone
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={busyId === ms.id}
                    onClick={() => handleReview(ms.id, "revision_requested")}
                  >
                    <RotateCcw className="h-3 w-3 mr-1.5" />
                    Request Revision
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
