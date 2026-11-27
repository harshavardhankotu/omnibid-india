import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { aiCopilotGet, aiCopilotPost } from "@/lib/ai-copilot-client";
import { HYDERABAD_ZONES } from "@/lib/growth-marketing";
import {
  AlertTriangle,
  Check,
  Copy,
  Loader2,
  MessageSquare,
  Sparkles,
} from "lucide-react";

interface CaseCandidate {
  id: string;
  title: string;
  city: string;
  categoryName: string;
  maxBudgetInr: number;
  bidCount: number;
  lowestBidInr: number | null;
  status: string;
}

interface GrowthDraftResponse {
  draft: {
    headline: string;
    message: string;
    followUpNudge: string;
    complianceNotes: string[];
  };
  groundedMetrics: {
    categoryName: string;
    city: string;
    maxBudgetInr: number;
    bidCount: number;
    lowestBidInr: number | null;
    status: string;
  } | null;
}

interface AiGrowthDrafterProps {
  defaultMode: "outreach" | "case_study";
  defaultZone?: string;
}

const SEGMENTS = [
  "Civil Contractor (Hyderabad)",
  "Apartment RWA / Facility Manager",
  "Independent Home Builder / Plot Owner",
  "Architect / PMC Firm",
  "Building Material Dealer",
];

const CHANNELS = [
  "WhatsApp",
  "LinkedIn DM",
  "LinkedIn Public Post",
  "Phone Follow-Up Note",
];

export function AiGrowthDrafter({
  defaultMode,
  defaultZone,
}: AiGrowthDrafterProps) {
  const [draftType, setDraftType] = useState<"outreach" | "case_study">(defaultMode);
  const [segment, setSegment] = useState(SEGMENTS[0]);
  const [microMarket, setMicroMarket] = useState(defaultZone || HYDERABAD_ZONES[0]);
  const [channel, setChannel] = useState(
    defaultMode === "case_study" ? "LinkedIn Public Post" : "WhatsApp"
  );
  const [language, setLanguage] = useState<"en" | "te-en">("te-en");
  const [prospectNote, setProspectNote] = useState("");
  const [candidates, setCandidates] = useState<CaseCandidate[]>([]);
  const [selectedReqId, setSelectedReqId] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GrowthDraftResponse | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (draftType !== "case_study" || candidates.length > 0) return;
    aiCopilotGet<{ candidates: CaseCandidate[] }>("/ai/growth/case-candidates")
      .then((res) => {
        setCandidates(res.candidates || []);
        if (res.candidates?.length && !selectedReqId) {
          setSelectedReqId(res.candidates[0].id);
        }
      })
      .catch(() => {
        // non-blocking; founder can still draft pilot invitation
      });
  }, [draftType, candidates.length, selectedReqId]);

  const handleGenerate = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await aiCopilotPost<GrowthDraftResponse>("/ai/growth/draft", {
        draftType,
        segment,
        microMarket,
        channel,
        language,
        prospectNote: prospectNote.trim() || undefined,
        requirementId: draftType === "case_study" && selectedReqId ? selectedReqId : undefined,
        landingOrigin: typeof window !== "undefined" ? window.location.origin : "https://omnibid.in",
      });
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not generate growth draft.");
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!result?.draft.message) return;
    try {
      await navigator.clipboard.writeText(result.draft.message);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <section
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
      data-testid="ai-growth-drafter"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <Sparkles className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400" />
            <span>Founder AI Copilot · Zero-Rupee Hyderabad GTM</span>
          </div>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
            {draftType === "case_study"
              ? "AI Permissioned Case-Study Drafter (Real DB Stats)"
              : "AI Hyper-Local Outreach Drafter"}
          </h2>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 p-0.5 bg-slate-50 dark:bg-slate-950 w-fit">
          <button
            type="button"
            onClick={() => setDraftType("outreach")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              draftType === "outreach"
                ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
                : "text-slate-500 dark:text-slate-400"
            }`}
          >
            Outreach Message
          </button>
          <button
            type="button"
            onClick={() => setDraftType("case_study")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              draftType === "case_study"
                ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
                : "text-slate-500 dark:text-slate-400"
            }`}
          >
            Anonymized Case Study
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="space-y-1">
          <Label className="text-xs">Target Segment</Label>
          <select
            value={segment}
            onChange={(e) => setSegment(e.target.value)}
            className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2.5 text-xs"
          >
            {SEGMENTS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label className="text-xs">Hyderabad Micro-Market</Label>
          <select
            value={microMarket}
            onChange={(e) => setMicroMarket(e.target.value)}
            className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2.5 text-xs"
          >
            {HYDERABAD_ZONES.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label className="text-xs">Channel</Label>
          <select
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2.5 text-xs"
          >
            {CHANNELS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label className="text-xs">Language Style</Label>
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value as "en" | "te-en")}
            className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2.5 text-xs"
          >
            <option value="te-en">Telugu-English (Local Hyd)</option>
            <option value="en">Clean Indian English</option>
          </select>
        </div>
      </div>

      {draftType === "case_study" && (
        <div className="space-y-1">
          <Label className="text-xs">Ground Case Study in Real Requirement Record (Anonymized)</Label>
          <select
            value={selectedReqId}
            onChange={(e) => setSelectedReqId(e.target.value)}
            className="w-full h-9 rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-2.5 text-xs"
          >
            <option value="">Pilot invitation only (no specific project metrics)</option>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.city} · {c.categoryName} · Max ₹{c.maxBudgetInr.toLocaleString("en-IN")} · {c.bidCount} bids
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="space-y-2">
        <Label className="text-xs">Optional Specific Context</Label>
        <Textarea
          value={prospectNote}
          onChange={(e) => setProspectNote(e.target.value)}
          rows={2}
          placeholder="e.g. Met hardware dealer near Kukatpally Y-junction who supplies 15 waterproofing contractors"
          className="text-xs resize-y"
        />
      </div>

      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          onClick={handleGenerate}
          disabled={loading}
          className="h-8 bg-[#1E40AF] hover:bg-blue-900 text-white text-xs"
          data-testid="button-generate-growth-draft"
        >
          {loading ? (
            <>
              <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
              Drafting...
            </>
          ) : (
            <>
              <Sparkles className="h-3.5 w-3.5 mr-1.5" />
              Generate Grounded Draft
            </>
          )}
        </Button>
      </div>

      {error && (
        <Alert variant="destructive" className="py-2.5" data-testid="ai-growth-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs">{error}</AlertDescription>
        </Alert>
      )}

      {result && (
        <div
          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3 text-xs"
          data-testid="ai-growth-result"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100">
              {result.draft.headline}
            </h3>
            {result.groundedMetrics && (
              <span className="font-mono tabular-nums text-[11px] text-slate-500">
                Grounded: {result.groundedMetrics.bidCount} bids · Max ₹
                {result.groundedMetrics.maxBudgetInr.toLocaleString("en-IN")}
              </span>
            )}
          </div>

          <pre className="whitespace-pre-wrap break-words rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 text-xs leading-relaxed text-slate-800 dark:text-slate-200 font-['DM_Sans',sans-serif]">
            {result.draft.message}
          </pre>

          {result.draft.followUpNudge && (
            <p className="text-slate-600 dark:text-slate-400">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                48h Follow-Up Nudge:
              </span>{" "}
              {result.draft.followUpNudge}
            </p>
          )}

          {result.draft.complianceNotes.length > 0 && (
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
              <p className="font-semibold text-amber-700 dark:text-amber-400">
                Truth &amp; Permission Checks Before Sending
              </p>
              <ul className="space-y-0.5 text-slate-600 dark:text-slate-400">
                {result.draft.complianceNotes.map((n, idx) => (
                  <li key={idx}>• {n}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              onClick={handleCopy}
              className="h-8 bg-[#1E40AF] hover:bg-blue-900 text-white text-xs"
            >
              {copied ? <Check className="h-3.5 w-3.5 mr-1.5" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
              {copied ? "Copied" : "Copy Draft"}
            </Button>

            {channel === "WhatsApp" && (
              <a
                href={`https://wa.me/?text=${encodeURIComponent(result.draft.message)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center rounded-md border border-emerald-600/30 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
              >
                <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
                Open in WhatsApp
              </a>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
