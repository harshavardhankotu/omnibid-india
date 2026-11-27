import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  aiCopilotPost,
  fileToBase64Attachment,
  type Base64AttachmentPayload,
} from "@/lib/ai-copilot-client";
import {
  AlertTriangle,
  Check,
  FileSpreadsheet,
  FileUp,
  Loader2,
  Paperclip,
  Sparkles,
  X,
} from "lucide-react";

export interface StructuredBoqDraft {
  title: string;
  description: string;
  categorySlug: string;
  city: string;
  state: string;
  maxBudget: number;
  deadlineHours: number;
  boqItems: Array<{
    description: string;
    unit: string;
    quantity: number;
    targetUnitRateInr: number;
  }>;
  milestones: Array<{
    title: string;
    percentage: number;
  }>;
  missingClarifications: string[];
  assumptions: string[];
}

interface AiBoqDraftPanelProps {
  defaultCity?: string;
  defaultState?: string;
  externalSeedNotes?: string;
  onApplyDraft: (draft: StructuredBoqDraft) => void;
}

const SAMPLE_PROMPT =
  "Need 1,800 sqft terrace waterproofing + parapet crack repair in Kondapur, Hyderabad. Material + labour, Dr Fixit or Fosroc preferred, finish in 12 days, max budget 2.4 lakhs.";

export function AiBoqDraftPanel({
  defaultCity,
  defaultState,
  externalSeedNotes,
  onApplyDraft,
}: AiBoqDraftPanelProps) {
  const [rawText, setRawText] = useState(externalSeedNotes ?? "");
  const [attachment, setAttachment] = useState<Base64AttachmentPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<StructuredBoqDraft | null>(null);
  const [applied, setApplied] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Sync external seed notes when user hands off extracted document notes
  const handlePullExtractedNotes = () => {
    if (externalSeedNotes?.trim()) {
      setRawText(externalSeedNotes.trim());
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const encoded = await fileToBase64Attachment(file);
      setAttachment(encoded);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not attach file.");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleGenerate = async () => {
    if (rawText.trim().length < 8 && !attachment) {
      setError("Paste rough scope notes (at least 8 characters) or attach a site photo / BOQ PDF.");
      return;
    }
    setLoading(true);
    setError(null);
    setApplied(false);
    try {
      const res = await aiCopilotPost<{ draft: StructuredBoqDraft }>("/ai/boq-draft", {
        rawText: rawText.trim(),
        city: defaultCity || undefined,
        state: defaultState || undefined,
        attachment: attachment ?? undefined,
      });
      setDraft(res.draft);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not generate BOQ draft.");
    } finally {
      setLoading(false);
    }
  };

  const handleApply = () => {
    if (!draft) return;
    onApplyDraft(draft);
    setApplied(true);
    setTimeout(() => setApplied(false), 2500);
  };

  return (
    <section
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4"
      data-testid="ai-boq-draft-panel"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <Sparkles className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400 shrink-0" />
            <span>Inline AI Copilot · Rough Scope to Structured BOQ</span>
          </div>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
            Paste WhatsApp Scope or Attach a Site Photo / BOQ Sheet
          </h2>
        </div>

        <button
          type="button"
          onClick={() => setRawText(SAMPLE_PROMPT)}
          className="text-xs font-medium text-[#1E40AF] dark:text-blue-400 hover:underline whitespace-nowrap shrink-0"
        >
          Try Hyderabad example
        </button>
      </div>

      {externalSeedNotes && externalSeedNotes.trim() && rawText !== externalSeedNotes.trim() && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/60 dark:bg-blue-950/30 px-3 py-2 text-xs">
          <span className="text-slate-700 dark:text-slate-300">
            Extracted notes from your site photo / PDF are ready.
          </span>
          <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={handlePullExtractedNotes}>
            Load Extracted Notes
          </Button>
        </div>
      )}

      <div className="space-y-2.5">
        <Textarea
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          rows={3}
          placeholder="e.g. Need compound wall masonry 180 rft in Miyapur with plastering & gate fixing, material + labour, target budget 3.2L..."
          className="text-sm resize-y"
          data-testid="input-ai-boq-raw-text"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading}
              data-testid="button-ai-boq-attach"
            >
              <FileUp className="h-3.5 w-3.5 mr-1.5" />
              Attach Photo / PDF (Max 4 MB)
            </Button>

            {attachment && (
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 bg-slate-50 dark:bg-slate-950">
                <Paperclip className="h-3 w-3 text-slate-500" />
                <span className="max-w-[160px] truncate">{attachment.fileName}</span>
                <button
                  type="button"
                  onClick={() => setAttachment(null)}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  aria-label="Remove attachment"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>

          <Button
            type="button"
            size="sm"
            onClick={handleGenerate}
            disabled={loading || (rawText.trim().length < 8 && !attachment)}
            className="h-8 bg-[#1E40AF] hover:bg-blue-900 text-white text-xs whitespace-nowrap"
            data-testid="button-ai-boq-generate"
          >
            {loading ? (
              <>
                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                Drafting BOQ...
              </>
            ) : (
              <>
                <FileSpreadsheet className="h-3.5 w-3.5 mr-1.5" />
                Draft Structured RFQ
              </>
            )}
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="destructive" className="py-2.5" data-testid="ai-boq-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs leading-relaxed">{error}</AlertDescription>
        </Alert>
      )}

      {draft && (
        <div
          className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3"
          data-testid="ai-boq-preview"
        >
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 pb-2.5 border-b border-slate-200 dark:border-slate-800">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {draft.city}, {draft.state} · {draft.deadlineHours}h auction · Category: {draft.categorySlug}
              </p>
              <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {draft.title}
              </h3>
            </div>
            <div className="sm:text-right shrink-0">
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Suggested Ceiling</p>
              <p className="font-mono tabular-nums text-base font-bold text-[#1E40AF] dark:text-blue-400">
                ₹{draft.maxBudget.toLocaleString("en-IN")}
              </p>
            </div>
          </div>

          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
            {draft.description}
          </p>

          {draft.boqItems.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                    <th className="py-1.5 pr-2 font-medium">BOQ Item</th>
                    <th className="py-1.5 px-2 font-medium text-right">Qty</th>
                    <th className="py-1.5 pl-2 font-medium text-right">Est. Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                  {draft.boqItems.map((item, idx) => (
                    <tr key={idx}>
                      <td className="py-1.5 pr-2 text-slate-800 dark:text-slate-200">
                        {item.description}
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {item.quantity} {item.unit}
                      </td>
                      <td className="py-1.5 pl-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                        ₹{item.targetUnitRateInr.toLocaleString("en-IN")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {draft.milestones.length > 0 && (
            <div className="text-xs text-slate-600 dark:text-slate-400">
              <span className="font-medium text-slate-800 dark:text-slate-200">Milestones: </span>
              {draft.milestones.map((m) => `${m.title} (${m.percentage}%)`).join(" · ")}
            </div>
          )}

          {draft.missingClarifications.length > 0 && (
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
              <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">
                Clarifications to Confirm Before Posting
              </p>
              <ul className="space-y-1">
                {draft.missingClarifications.map((item, idx) => (
                  <li
                    key={idx}
                    className="text-xs text-slate-600 dark:text-slate-400 pl-3 relative before:content-['•'] before:absolute before:left-0 before:text-amber-500"
                  >
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              type="button"
              size="sm"
              onClick={handleApply}
              className="h-8 bg-[#1E40AF] hover:bg-blue-900 text-white text-xs"
              data-testid="button-apply-ai-boq"
            >
              {applied ? (
                <>
                  <Check className="h-3.5 w-3.5 mr-1.5" />
                  Applied to Form
                </>
              ) : (
                "Apply to Requirement Form"
              )}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
