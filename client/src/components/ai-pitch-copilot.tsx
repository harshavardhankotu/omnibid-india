import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { aiCopilotPost } from "@/lib/ai-copilot-client";
import {
  AlertTriangle,
  Check,
  Languages,
  Loader2,
  Sparkles,
} from "lucide-react";

type PitchLang = "en" | "te" | "hi" | "te-en";

interface ContractorPitchResponse {
  result: {
    pitch: string;
    keyInclusions: string[];
    clarificationsToAsk: string[];
    suggestedTimelineNote: string;
    detectedInputLanguage: string;
  };
}

interface AiPitchCopilotProps {
  requirementId: string;
  quotedAmount?: number;
  estimatedCompletion?: string;
  executorType?: "self" | "partial";
  onApplyPitch: (pitch: string) => void;
}

const LANG_OPTIONS: Array<{ id: PitchLang; label: string }> = [
  { id: "en", label: "English" },
  { id: "te", label: "తెలుగు (Telugu)" },
  { id: "hi", label: "हिन्दी (Hindi)" },
  { id: "te-en", label: "EN + తెలుగు" },
];

export function AiPitchCopilot({
  requirementId,
  quotedAmount,
  estimatedCompletion,
  executorType,
  onApplyPitch,
}: AiPitchCopilotProps) {
  const [roughNotes, setRoughNotes] = useState("");
  const [targetLanguage, setTargetLanguage] = useState<PitchLang>("en");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ContractorPitchResponse["result"] | null>(null);
  const [applied, setApplied] = useState(false);

  const handleDraft = async () => {
    if (roughNotes.trim().length < 6) {
      setError("Type 1–2 rough lines in Telugu, Hindi, Hinglish, or English first.");
      return;
    }
    setLoading(true);
    setError(null);
    setApplied(false);
    try {
      const res = await aiCopilotPost<ContractorPitchResponse>("/ai/bid-pitch", {
        requirementId,
        roughNotes: roughNotes.trim(),
        targetLanguage,
        quotedAmount: quotedAmount && quotedAmount > 0 ? quotedAmount : undefined,
        estimatedCompletion: estimatedCompletion || undefined,
        executorType,
      });
      setData(res.result);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not draft bid pitch.");
    } finally {
      setLoading(false);
    }
  };

  const handleApply = () => {
    if (!data?.pitch) return;
    onApplyPitch(data.pitch.slice(0, 500));
    setApplied(true);
    setTimeout(() => setApplied(false), 2000);
  };

  return (
    <div
      className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-3"
      data-testid="ai-pitch-copilot"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
          <Languages className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400" />
          <span>AI Pitch Copilot (Telugu / Hindi / English)</span>
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {LANG_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setTargetLanguage(opt.id)}
              className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap ${
                targetLanguage === opt.id
                  ? "border-[#1E40AF] bg-blue-50 dark:bg-blue-950/50 text-[#1E40AF] dark:text-blue-300"
                  : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <Textarea
        value={roughNotes}
        onChange={(e) => setRoughNotes(e.target.value)}
        rows={2}
        placeholder="Type rough notes in any language, e.g. 'nenu 8 yrs waterproofing experience, own 6 workers, material + labour include, 10 days lo finish chesta'"
        className="text-xs bg-white dark:bg-slate-900 resize-y"
        data-testid="input-ai-pitch-notes"
      />

      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-slate-500 dark:text-slate-400">
          Uses only your stated facts · fits within 500-char bid limit
        </span>
        <Button
          type="button"
          size="sm"
          onClick={handleDraft}
          disabled={loading || roughNotes.trim().length < 6}
          className="h-7 px-3 text-xs bg-[#1E40AF] hover:bg-blue-900 text-white whitespace-nowrap"
          data-testid="button-draft-ai-pitch"
        >
          {loading ? (
            <>
              <Loader2 className="h-3 w-3 mr-1.5 animate-spin" />
              Drafting...
            </>
          ) : (
            <>
              <Sparkles className="h-3 w-3 mr-1.5" />
              Draft Clean Pitch
            </>
          )}
        </Button>
      </div>

      {error && (
        <Alert variant="destructive" className="py-2" data-testid="ai-pitch-error">
          <AlertTriangle className="h-3.5 w-3.5" />
          <AlertDescription className="text-xs">{error}</AlertDescription>
        </Alert>
      )}

      {data && (
        <div
          className="rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5 text-xs"
          data-testid="ai-pitch-preview"
        >
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>Detected: {data.detectedInputLanguage}</span>
            <span className="font-mono tabular-nums">{data.pitch.length}/500 chars</span>
          </div>

          <p className="text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
            {data.pitch}
          </p>

          {(data.keyInclusions.length > 0 || data.clarificationsToAsk.length > 0) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
              {data.keyInclusions.length > 0 && (
                <div>
                  <p className="font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Highlighted Inclusions
                  </p>
                  <ul className="space-y-0.5 text-slate-600 dark:text-slate-400">
                    {data.keyInclusions.map((inc, idx) => (
                      <li key={idx}>• {inc}</li>
                    ))}
                  </ul>
                </div>
              )}
              {data.clarificationsToAsk.length > 0 && (
                <div>
                  <p className="font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Clarify on Site Visit
                  </p>
                  <ul className="space-y-0.5 text-slate-600 dark:text-slate-400">
                    {data.clarificationsToAsk.map((q, idx) => (
                      <li key={idx}>• {q}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            {data.suggestedTimelineNote ? (
              <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {data.suggestedTimelineNote}
              </span>
            ) : (
              <span />
            )}
            <Button
              type="button"
              size="sm"
              onClick={handleApply}
              className="h-7 px-3 text-xs bg-[#1E40AF] hover:bg-blue-900 text-white shrink-0"
              data-testid="button-apply-ai-pitch"
            >
              {applied ? (
                <>
                  <Check className="h-3 w-3 mr-1" />
                  Inserted
                </>
              ) : (
                "Use This Pitch"
              )}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
