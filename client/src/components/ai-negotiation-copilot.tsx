import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { aiCopilotPost } from "@/lib/ai-copilot-client";
import {
  AlertTriangle,
  Check,
  Copy,
  FileText,
  Languages,
  Loader2,
  MessageSquarePlus,
  X,
} from "lucide-react";

type AssistMode = "translate" | "suggest_reply" | "summarize_agreement";
type AssistLang = "en" | "te" | "hi";

interface NegotiationAssistResponse {
  assist: {
    mode: AssistMode;
    targetLanguage: AssistLang;
    translations: Array<{
      messageId: string;
      senderRole: string;
      originalSnippet: string;
      translatedText: string;
    }>;
    suggestedReply: string;
    toneNote: string;
    agreementSummary: {
      agreedPriceNote: string;
      inclusions: string[];
      exclusions: string[];
      timelineNote: string;
      openQuestions: string[];
      confirmationMessage: string;
    };
  };
}

interface AiNegotiationCopilotProps {
  requirementId: string;
  providerId?: string;
  messageCount: number;
  disabled?: boolean;
  onInsertMessage: (text: string) => void;
}

const LANGS: Array<{ id: AssistLang; label: string }> = [
  { id: "en", label: "EN" },
  { id: "te", label: "తెలుగు" },
  { id: "hi", label: "हिन्दी" },
];

export function AiNegotiationCopilot({
  requirementId,
  providerId,
  messageCount,
  disabled = false,
  onInsertMessage,
}: AiNegotiationCopilotProps) {
  const [targetLanguage, setTargetLanguage] = useState<AssistLang>("en");
  const [intent, setIntent] = useState("");
  const [showIntentInput, setShowIntentInput] = useState(false);
  const [loadingMode, setLoadingMode] = useState<AssistMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<NegotiationAssistResponse["assist"] | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);

  const runAssist = async (mode: AssistMode) => {
    setLoadingMode(mode);
    setError(null);
    try {
      const res = await aiCopilotPost<NegotiationAssistResponse>(
        `/ai/negotiations/${encodeURIComponent(requirementId)}/assist`,
        {
          mode,
          targetLanguage,
          providerId: providerId || undefined,
          userIntent: mode === "suggest_reply" && intent.trim() ? intent.trim() : undefined,
        }
      );
      setResult(res.assist);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Negotiation AI helper failed.");
    } finally {
      setLoadingMode(null);
    }
  };

  const handleCopySummary = async () => {
    if (!result) return;
    const s = result.agreementSummary;
    const text = [
      `Agreed Price: ${s.agreedPriceNote}`,
      `Timeline: ${s.timelineNote}`,
      s.inclusions.length ? `Inclusions: ${s.inclusions.join("; ")}` : "",
      s.exclusions.length ? `Exclusions: ${s.exclusions.join("; ")}` : "",
      s.openQuestions.length ? `Open Items: ${s.openQuestions.join("; ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-4 py-3 space-y-2.5"
      data-testid="ai-negotiation-copilot"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 mr-1">
            AI Helper:
          </span>
          <div className="inline-flex rounded-md border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-0.5">
            {LANGS.map((l) => (
              <button
                key={l.id}
                type="button"
                onClick={() => setTargetLanguage(l.id)}
                className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors ${
                  targetLanguage === l.id
                    ? "bg-[#1E40AF] text-white"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900"
                }`}
              >
                {l.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loadingMode !== null || messageCount === 0}
            onClick={() => runAssist("translate")}
            className="h-7 px-2.5 text-xs bg-white dark:bg-slate-900"
            data-testid="button-ai-neg-translate"
          >
            {loadingMode === "translate" ? (
              <Loader2 className="h-3 w-3 mr-1 animate-spin" />
            ) : (
              <Languages className="h-3 w-3 mr-1" />
            )}
            Translate Thread
          </Button>

          {!disabled && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loadingMode !== null}
              onClick={() => {
                if (!showIntentInput) {
                  setShowIntentInput(true);
                } else {
                  runAssist("suggest_reply");
                }
              }}
              className="h-7 px-2.5 text-xs bg-white dark:bg-slate-900"
              data-testid="button-ai-neg-reply"
            >
              {loadingMode === "suggest_reply" ? (
                <Loader2 className="h-3 w-3 mr-1 animate-spin" />
              ) : (
                <MessageSquarePlus className="h-3 w-3 mr-1" />
              )}
              Draft Reply
            </Button>
          )}

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loadingMode !== null || messageCount === 0}
            onClick={() => runAssist("summarize_agreement")}
            className="h-7 px-2.5 text-xs bg-white dark:bg-slate-900"
            data-testid="button-ai-neg-summarize"
          >
            {loadingMode === "summarize_agreement" ? (
              <Loader2 className="h-3 w-3 mr-1 animate-spin" />
            ) : (
              <FileText className="h-3 w-3 mr-1" />
            )}
            Summarize Scope
          </Button>
        </div>
      </div>

      {showIntentInput && !disabled && (
        <div className="flex items-center gap-2">
          <Input
            value={intent}
            onChange={(e) => setIntent(e.target.value)}
            placeholder="Optional reply goal (e.g. Confirm GST extra and ask for 10-day finish)"
            className="h-8 text-xs bg-white dark:bg-slate-900"
          />
          <Button
            type="button"
            size="sm"
            onClick={() => runAssist("suggest_reply")}
            disabled={loadingMode !== null}
            className="h-8 text-xs bg-[#1E40AF] hover:bg-blue-900 text-white shrink-0"
          >
            Generate
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowIntentInput(false)}
            className="h-8 w-8 p-0 text-slate-400"
            aria-label="Close reply intent input"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {error && (
        <Alert variant="destructive" className="py-2" data-testid="ai-neg-error">
          <AlertTriangle className="h-3.5 w-3.5" />
          <AlertDescription className="text-xs">{error}</AlertDescription>
        </Alert>
      )}

      {result && (
        <div
          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5 text-xs"
          data-testid="ai-neg-result"
        >
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              {result.mode === "translate"
                ? `Thread Translation (${result.targetLanguage.toUpperCase()})`
                : result.mode === "suggest_reply"
                  ? "Suggested Negotiation Reply"
                  : "Written Scope Amendment Summary"}
            </span>
            <button
              type="button"
              onClick={() => setResult(null)}
              className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              aria-label="Dismiss AI helper result"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {result.mode === "translate" && (
            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
              {result.translations.map((item, idx) => (
                <div
                  key={item.messageId || idx}
                  className="rounded border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-2 space-y-0.5"
                >
                  <p className="text-[10px] uppercase tracking-wide font-semibold text-slate-500">
                    {item.senderRole}
                  </p>
                  <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
                    {item.translatedText}
                  </p>
                </div>
              ))}
            </div>
          )}

          {result.mode === "suggest_reply" && (
            <div className="space-y-2">
              <p className="text-slate-800 dark:text-slate-200 leading-relaxed whitespace-pre-wrap">
                {result.suggestedReply}
              </p>
              {result.toneNote && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Note: {result.toneNote}
                </p>
              )}
              {!disabled && result.suggestedReply && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      onInsertMessage(result.suggestedReply);
                      setResult(null);
                    }}
                    className="h-7 px-3 text-xs bg-[#1E40AF] hover:bg-blue-900 text-white"
                    data-testid="button-insert-ai-reply"
                  >
                    Insert into Composer
                  </Button>
                </div>
              )}
            </div>
          )}

          {result.mode === "summarize_agreement" && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="rounded bg-slate-50 dark:bg-slate-950 p-2">
                  <p className="text-[10px] text-slate-500 uppercase font-semibold">Price</p>
                  <p className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                    {result.agreementSummary.agreedPriceNote}
                  </p>
                </div>
                <div className="rounded bg-slate-50 dark:bg-slate-950 p-2">
                  <p className="text-[10px] text-slate-500 uppercase font-semibold">Timeline</p>
                  <p className="text-slate-900 dark:text-slate-100 mt-0.5">
                    {result.agreementSummary.timelineNote}
                  </p>
                </div>
              </div>

              {result.agreementSummary.inclusions.length > 0 && (
                <p className="text-slate-700 dark:text-slate-300">
                  <span className="font-semibold">Inclusions:</span>{" "}
                  {result.agreementSummary.inclusions.join(" · ")}
                </p>
              )}
              {result.agreementSummary.exclusions.length > 0 && (
                <p className="text-slate-700 dark:text-slate-300">
                  <span className="font-semibold">Exclusions:</span>{" "}
                  {result.agreementSummary.exclusions.join(" · ")}
                </p>
              )}
              {result.agreementSummary.openQuestions.length > 0 && (
                <p className="text-amber-700 dark:text-amber-400">
                  <span className="font-semibold">Still Open:</span>{" "}
                  {result.agreementSummary.openQuestions.join(" · ")}
                </p>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopySummary}
                  className="h-7 px-2.5 text-xs"
                >
                  {copiedSummary ? (
                    <>
                      <Check className="h-3 w-3 mr-1 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3 mr-1" />
                      Copy Summary
                    </>
                  )}
                </Button>
                {!disabled && result.agreementSummary.confirmationMessage && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      onInsertMessage(result.agreementSummary.confirmationMessage);
                      setResult(null);
                    }}
                    className="h-7 px-3 text-xs bg-[#1E40AF] hover:bg-blue-900 text-white"
                    data-testid="button-insert-ai-summary"
                  >
                    Insert Confirmation Message
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
