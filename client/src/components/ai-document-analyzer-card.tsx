import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  aiCopilotPost,
  fileToBase64Attachment,
  type Base64AttachmentPayload,
} from "@/lib/ai-copilot-client";
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileSearch,
  Loader2,
  Paperclip,
  X,
} from "lucide-react";

export interface DocumentAnalysisData {
  documentType: string;
  scopeSummary: string;
  detectedTrades: string[];
  estimatedMaterialsAndGst: string[];
  riskFlags: string[];
  clarificationQuestions: string[];
  suggestedBoqNotes: string;
}

interface AiDocumentAnalyzerCardProps {
  requirementId?: string;
  defaultOpen?: boolean;
  onSendNotesToBoq?: (notes: string) => void;
}

export function AiDocumentAnalyzerCard({
  requirementId,
  defaultOpen = false,
  onSendNotesToBoq,
}: AiDocumentAnalyzerCardProps) {
  const [expanded, setExpanded] = useState(defaultOpen);
  const [attachment, setAttachment] = useState<Base64AttachmentPayload | null>(null);
  const [contextNote, setContextNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DocumentAnalysisData | null>(null);
  const [copiedQuestions, setCopiedQuestions] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const encoded = await fileToBase64Attachment(file);
      setAttachment(encoded);
      setExpanded(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not read file.");
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleAnalyze = async () => {
    if (!attachment) {
      setError("Upload a site photo (JPEG/PNG/WebP) or tender PDF first.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await aiCopilotPost<{ analysis: DocumentAnalysisData }>(
        "/ai/document-analyze",
        {
          attachment,
          contextNote: contextNote.trim() || undefined,
          requirementId: requirementId || undefined,
        }
      );
      setResult(res.analysis);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Document analysis failed.");
    } finally {
      setLoading(false);
    }
  };

  const handleCopyQuestions = async () => {
    if (!result?.clarificationQuestions.length) return;
    const text = result.clarificationQuestions
      .map((q, idx) => `${idx + 1}. ${q}`)
      .join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedQuestions(true);
      setTimeout(() => setCopiedQuestions(false), 2000);
    } catch {
      // Clipboard may be restricted in headless contexts
    }
  };

  return (
    <section
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3"
      data-testid="ai-document-analyzer-card"
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between gap-3 text-left"
      >
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <Camera className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400 shrink-0" />
            <span>Multimodal AI · Site Photo &amp; Tender PDF Analyzer</span>
          </div>
          <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
            Inspect a Site Photo, Handwritten Measurement Sheet, or Tender PDF
          </h3>
        </div>
        {expanded ? (
          <ChevronUp className="h-4 w-4 text-slate-400 shrink-0" />
        ) : (
          <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-col sm:flex-row gap-2">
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
              onClick={() => fileInputRef.current?.click()}
              disabled={loading}
              className="h-9 text-xs shrink-0"
              data-testid="button-doc-analyzer-upload"
            >
              <FileSearch className="h-3.5 w-3.5 mr-1.5" />
              Choose Photo / PDF (≤ 4 MB)
            </Button>

            <Input
              value={contextNote}
              onChange={(e) => setContextNote(e.target.value)}
              placeholder="Optional focus (e.g. Check waterproofing layers & GST scope)"
              className="h-9 text-xs flex-1"
            />

            <Button
              type="button"
              size="sm"
              onClick={handleAnalyze}
              disabled={loading || !attachment}
              className="h-9 bg-[#1E40AF] hover:bg-blue-900 text-white text-xs shrink-0 whitespace-nowrap"
              data-testid="button-doc-analyzer-run"
            >
              {loading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  Inspecting...
                </>
              ) : (
                "Analyze File"
              )}
            </Button>
          </div>

          {attachment && (
            <div className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded-md px-2.5 py-1 bg-slate-50 dark:bg-slate-950">
              <Paperclip className="h-3 w-3 text-slate-500" />
              <span>{attachment.fileName}</span>
              <button
                type="button"
                onClick={() => setAttachment(null)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Remove file"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {error && (
            <Alert variant="destructive" className="py-2.5" data-testid="ai-doc-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs leading-relaxed">{error}</AlertDescription>
            </Alert>
          )}

          {result && (
            <div
              className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3 text-xs"
              data-testid="ai-doc-result"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {result.documentType}
                </span>
                {result.detectedTrades.length > 0 && (
                  <span className="text-slate-500 dark:text-slate-400">
                    Trades: {result.detectedTrades.join(" · ")}
                  </span>
                )}
              </div>

              <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                {result.scopeSummary}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                {result.estimatedMaterialsAndGst.length > 0 && (
                  <div className="space-y-1">
                    <p className="font-semibold text-slate-800 dark:text-slate-200">
                      Materials &amp; Billing Checkpoints
                    </p>
                    <ul className="space-y-1">
                      {result.estimatedMaterialsAndGst.map((item, idx) => (
                        <li
                          key={idx}
                          className="text-slate-600 dark:text-slate-400 pl-3 relative before:content-['•'] before:absolute before:left-0 before:text-slate-400"
                        >
                          {item}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {result.riskFlags.length > 0 && (
                  <div className="space-y-1">
                    <p className="font-semibold text-amber-700 dark:text-amber-400">
                      Site &amp; Tender Risk Flags
                    </p>
                    <ul className="space-y-1">
                      {result.riskFlags.map((flag, idx) => (
                        <li
                          key={idx}
                          className="text-slate-600 dark:text-slate-400 pl-3 relative before:content-['•'] before:absolute before:left-0 before:text-amber-500"
                        >
                          {flag}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {result.clarificationQuestions.length > 0 && (
                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <p className="font-semibold text-slate-800 dark:text-slate-200">
                      Site-Visit / Pre-Bid Questions
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleCopyQuestions}
                      className="h-7 px-2 text-xs"
                    >
                      {copiedQuestions ? (
                        <>
                          <Check className="h-3 w-3 mr-1 text-emerald-600" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3 mr-1" />
                          Copy Questions
                        </>
                      )}
                    </Button>
                  </div>
                  <ol className="list-decimal pl-4 space-y-1 text-slate-600 dark:text-slate-400">
                    {result.clarificationQuestions.map((q, idx) => (
                      <li key={idx}>{q}</li>
                    ))}
                  </ol>
                </div>
              )}

              {onSendNotesToBoq && result.suggestedBoqNotes && (
                <div className="flex justify-end pt-2 border-t border-slate-200 dark:border-slate-800">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onSendNotesToBoq(result.suggestedBoqNotes)}
                    className="h-8 text-xs border-[#1E40AF]/40 text-[#1E40AF] dark:text-blue-400"
                  >
                    Send Extracted Notes to BOQ Generator
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
