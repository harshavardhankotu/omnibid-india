import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import {
  aiCopilotPost,
  fileToBase64Attachment,
  type Base64AttachmentPayload,
} from "@/lib/ai-copilot-client";
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  FileSearch,
  FileText,
  FileWarning,
  Loader2,
  ShieldAlert,
  Upload,
  X,
} from "lucide-react";

interface ScopeOfWorkItem {
  item: string;
  specification: string;
}

interface ContractRiskFlag {
  clause: string;
  severity: "high" | "medium" | "low";
  explanation: string;
}

type RiskClauseCategory =
  | "liquidated_damages"
  | "payment_delays"
  | "retention_and_dlp"
  | "scope_creep_and_variations"
  | "termination_and_indemnity"
  | "tax_and_price_escalation"
  | "other";

interface FlaggedClauseAssessment {
  category: RiskClauseCategory;
  categoryLabel: string;
  detected: boolean;
  severity: "high" | "medium" | "low";
  clauseQuoteOrLocation: string;
  riskExplanation: string;
  mitigationAction: string;
}

interface TenderRiskAssessment {
  overallRiskLevel: "high" | "medium" | "low";
  overallVerdict: string;
  flaggedClauses: FlaggedClauseAssessment[];
}

interface MissingClauseFlag {
  clauseName: string;
  whyItMatters: string;
}

export interface TenderDocumentAnalysis {
  documentType: string;
  scopeSummary: string;
  scopeOfWorkItems: ScopeOfWorkItem[];
  detectedTrades: string[];
  estimatedMaterialsAndGst: string[];
  riskAssessment: TenderRiskAssessment;
  contractRisks: ContractRiskFlag[];
  missingClauses: MissingClauseFlag[];
  riskFlags: string[];
  clarificationQuestions: string[];
  suggestedBoqNotes: string;
}

interface AnalyzeTenderDocumentCopilotProps {
  requirementId: string;
  isAuthenticated: boolean;
}

const CLAUSE_FILTERS: Array<{ id: "all" | RiskClauseCategory; label: string }> = [
  { id: "all", label: "All Clauses" },
  { id: "liquidated_damages", label: "Liquidated Damages" },
  { id: "payment_delays", label: "Payment Delays" },
  { id: "retention_and_dlp", label: "Retention & DLP" },
  { id: "scope_creep_and_variations", label: "Scope / Variations" },
  { id: "tax_and_price_escalation", label: "GST & Escalation" },
  { id: "termination_and_indemnity", label: "Termination" },
];

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function AnalyzeTenderDocumentCopilot({
  requirementId,
  isAuthenticated,
}: AnalyzeTenderDocumentCopilotProps) {
  const [attachment, setAttachment] = useState<Base64AttachmentPayload | null>(null);
  const [fileSizeBytes, setFileSizeBytes] = useState<number>(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [contextNote, setContextNote] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TenderDocumentAnalysis | null>(null);
  const [selectedRiskCategory, setSelectedRiskCategory] = useState<"all" | RiskClauseCategory>("all");
  const [copiedMode, setCopiedMode] = useState<"report" | "questions" | null>(null);

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const clearAttachment = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setAttachment(null);
    setFileSizeBytes(0);
    setError(null);
  };

  const ingestFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const encoded = await fileToBase64Attachment(file);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      const nextPreview = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
      setPreviewUrl(nextPreview);
      setAttachment(encoded);
      setFileSizeBytes(file.size);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not process selected file.");
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    await ingestFile(file);
    e.target.value = "";
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (!isAuthenticated || loading) return;
    const file = e.dataTransfer.files?.[0];
    await ingestFile(file);
  };

  const handleAnalyze = async () => {
    if (!isAuthenticated) {
      setError("Sign in to analyze tender documents with Gemini Flash.");
      return;
    }
    if (!attachment) {
      setError("Upload a tender PDF/image or snap a photo of the tender page first.");
      return;
    }

    setLoading(true);
    setError(null);
    setSelectedRiskCategory("all");
    try {
      const res = await aiCopilotPost<{ analysis: TenderDocumentAnalysis }>(
        "/ai/document-analyze",
        {
          attachment,
          contextNote: contextNote.trim() || undefined,
          requirementId,
        }
      );
      setResult(res.analysis);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Tender document analysis failed.");
    } finally {
      setLoading(false);
    }
  };

  const flaggedClauses = result?.riskAssessment?.flaggedClauses ?? [];
  const detectedFlagCount = useMemo(
    () => flaggedClauses.filter((c) => c.detected).length,
    [flaggedClauses]
  );

  const visibleFlaggedClauses = useMemo(() => {
    if (selectedRiskCategory === "all") return flaggedClauses;
    return flaggedClauses.filter((c) => c.category === selectedRiskCategory);
  }, [flaggedClauses, selectedRiskCategory]);

  const availableFilterIds = useMemo(() => {
    const present = new Set<string>(["all"]);
    for (const item of flaggedClauses) {
      present.add(item.category);
    }
    return present;
  }, [flaggedClauses]);

  const handleCopy = async (mode: "report" | "questions") => {
    if (!result) return;
    const text =
      mode === "questions"
        ? result.clarificationQuestions.map((q, i) => `${i + 1}. ${q}`).join("\n")
        : [
            `Document: ${result.documentType}`,
            `\nSCOPE OF WORK:\n${result.scopeSummary}`,
            result.scopeOfWorkItems.length
              ? result.scopeOfWorkItems
                  .map((s, i) => `${i + 1}. ${s.item} — ${s.specification}`)
                  .join("\n")
              : "",
            `\nRISK ASSESSMENT (${(result.riskAssessment?.overallRiskLevel ?? "medium").toUpperCase()} RISK):\n${result.riskAssessment?.overallVerdict ?? ""}`,
            flaggedClauses.length
              ? flaggedClauses
                  .map(
                    (c) =>
                      `[${c.severity.toUpperCase()}${c.detected ? "" : " · NOT FOUND"}] ${c.categoryLabel} (${c.clauseQuoteOrLocation}): ${c.riskExplanation} -> Mitigation: ${c.mitigationAction}`
                  )
                  .join("\n")
              : "",
            result.missingClauses.length
              ? `\nMISSING CLAUSES:\n${result.missingClauses
                  .map((m) => `• ${m.clauseName}: ${m.whyItMatters}`)
                  .join("\n")}`
              : "",
          ]
            .filter(Boolean)
            .join("\n");

    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      setTimeout(() => setCopiedMode(null), 2000);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const overallLevel = result?.riskAssessment?.overallRiskLevel ?? "medium";
  const overallBadgeStyle =
    overallLevel === "high"
      ? "border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-400"
      : overallLevel === "medium"
        ? "border-amber-300 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-400"
        : "border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400";

  return (
    <section
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4"
      data-testid="analyze-tender-document-copilot"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            <FileSearch className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400 shrink-0" />
            <span>Inline Gemini Flash Copilot · Tender &amp; Contract Review</span>
          </div>
          <h2 className="font-['Plus_Jakarta_Sans',sans-serif] text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
            Analyze Tender Document
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Upload a tender PDF/image or snap a photo of printed pages to extract the Scope of Work, flag liquidated damages or payment delay clauses, and spot missing protections.
          </p>
        </div>
      </div>

      {/* Sign-in gate for logged-out visitors */}
      {!isAuthenticated ? (
        <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Sign in as a buyer or contractor to upload or snap a tender document photo for AI Scope &amp; Risk Assessment.
          </p>
          <Link
            href="/login"
            className="inline-flex items-center justify-center rounded-md bg-[#1E40AF] hover:bg-blue-900 text-white text-xs font-medium px-3.5 py-2 whitespace-nowrap shrink-0"
          >
            Sign In to Analyze
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Hidden inputs: standard upload (PDF + image) + mobile rear-camera capture */}
          <input
            ref={uploadInputRef}
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            onChange={handleFileChange}
            className="hidden"
            data-testid="input-tender-file-upload"
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            onChange={handleFileChange}
            className="hidden"
            data-testid="input-tender-camera-capture"
          />

          {/* Capture & Drop Zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`rounded-lg border border-dashed p-3.5 transition-colors ${
              isDragging
                ? "border-[#1E40AF] bg-blue-50/60 dark:bg-blue-950/30"
                : "border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950/50"
            }`}
          >
            {!attachment ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  <p className="font-medium text-slate-800 dark:text-slate-200">
                    Drop a tender PDF or photo here, or choose an input method
                  </p>
                  <p className="text-[11px] mt-0.5 font-mono">
                    PDF, JPEG, PNG, WebP · Max 4 MB
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => uploadInputRef.current?.click()}
                    disabled={loading}
                    className="h-8 text-xs bg-white dark:bg-slate-900 whitespace-nowrap"
                    data-testid="button-tender-upload"
                  >
                    <Upload className="h-3.5 w-3.5 mr-1.5" />
                    Upload PDF / Image
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => cameraInputRef.current?.click()}
                    disabled={loading}
                    className="h-8 text-xs bg-white dark:bg-slate-900 whitespace-nowrap"
                    data-testid="button-tender-snap-photo"
                  >
                    <Camera className="h-3.5 w-3.5 mr-1.5" />
                    Snap Photo
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {previewUrl ? (
                    <img
                      src={previewUrl}
                      alt="Selected tender document preview"
                      className="h-12 w-12 rounded-md object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                    />
                  ) : (
                    <div className="h-12 w-12 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex items-center justify-center shrink-0">
                      <FileText className="h-5 w-5 text-[#1E40AF] dark:text-blue-400" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {attachment.fileName}
                    </p>
                    <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {attachment.mimeType === "application/pdf" ? "PDF Document" : "Image"} ·{" "}
                      {formatFileSize(fileSizeBytes)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => uploadInputRef.current?.click()}
                    disabled={loading}
                    className="h-7 px-2 text-xs text-slate-600 dark:text-slate-400"
                  >
                    Replace
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={clearAttachment}
                    disabled={loading}
                    className="h-7 w-7 p-0 text-slate-400 hover:text-red-600"
                    aria-label="Remove tender document"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Optional Focus & Analyze Trigger */}
          <div className="flex flex-col sm:flex-row gap-2">
            <Input
              value={contextNote}
              onChange={(e) => setContextNote(e.target.value)}
              placeholder="Optional focus (e.g. Check liquidated damages cap, payment delay terms & retention money)"
              className="h-9 text-xs flex-1"
              data-testid="input-tender-context"
            />
            <Button
              type="button"
              size="sm"
              onClick={handleAnalyze}
              disabled={loading || !attachment}
              className="h-9 px-4 bg-[#1E40AF] hover:bg-blue-900 text-white text-xs font-medium whitespace-nowrap shrink-0"
              data-testid="button-run-tender-analysis"
            >
              {loading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  Running Risk Assessment...
                </>
              ) : (
                <>
                  <FileSearch className="h-3.5 w-3.5 mr-1.5" />
                  Analyze Tender Document
                </>
              )}
            </Button>
          </div>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && (
        <div
          className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800"
          data-testid="tender-analysis-loading"
        >
          <Skeleton className="h-14 w-full rounded-lg" />
          <Skeleton className="h-32 w-full rounded-lg" />
          <Skeleton className="h-24 w-full rounded-lg" />
        </div>
      )}

      {/* Error State */}
      {error && !loading && (
        <Alert variant="destructive" className="py-2.5" data-testid="tender-analysis-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription className="text-xs leading-relaxed">{error}</AlertDescription>
        </Alert>
      )}

      {/* Structured Tender Extraction Output */}
      {result && !loading && (
        <div
          className="space-y-4 pt-3 border-t border-slate-200 dark:border-slate-800"
          data-testid="tender-analysis-result"
        >
          {/* Result Meta & Export Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                {result.documentType}
              </span>
              {result.detectedTrades.length > 0 && (
                <span> · Trades: {result.detectedTrades.join(", ")}</span>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => handleCopy("report")}
              className="h-7 px-2.5 text-xs"
            >
              {copiedMode === "report" ? (
                <>
                  <Check className="h-3 w-3 mr-1 text-emerald-600" />
                  Copied Brief
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3 mr-1" />
                  Copy Full Brief
                </>
              )}
            </Button>
          </div>

          {/* 1. Extracted Scope of Work */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <ClipboardList className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400" />
              Extracted Scope of Work
            </h3>
            <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              {result.scopeSummary}
            </p>

            {result.scopeOfWorkItems.length > 0 && (
              <div className="overflow-x-auto pt-1">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                      <th className="py-1.5 pr-3 font-medium">Deliverable / Work Item</th>
                      <th className="py-1.5 pl-3 font-medium">Specification &amp; Quantity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                    {result.scopeOfWorkItems.map((row, idx) => (
                      <tr key={idx}>
                        <td className="py-1.5 pr-3 font-medium text-slate-900 dark:text-slate-100 align-top">
                          {row.item}
                        </td>
                        <td className="py-1.5 pl-3 text-slate-600 dark:text-slate-400 align-top">
                          {row.specification}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {result.estimatedMaterialsAndGst.length > 0 && (
              <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Materials &amp; GST/Billing:{" "}
                </span>
                {result.estimatedMaterialsAndGst.join(" · ")}
              </div>
            )}
          </div>

          {/* 2. Dedicated Risk Assessment Section (Liquidated Damages, Payment Delays & Core Clauses) */}
          <div
            className="rounded-lg border border-amber-200/90 dark:border-amber-900/70 bg-amber-50/35 dark:bg-amber-950/15 p-3.5 sm:p-4 space-y-3"
            data-testid="tender-risk-assessment-section"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-amber-200/70 dark:border-amber-900/50">
              <div className="space-y-0.5">
                <h3 className="font-['Plus_Jakarta_Sans',sans-serif] text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <ShieldAlert className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0" />
                  Risk Assessment
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Automated Gemini Flash clause scan for liquidated damages, payment delays, retention, and liability traps.
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                  {detectedFlagCount} flagged
                </span>
                <span
                  className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-bold uppercase tracking-wide ${overallBadgeStyle}`}
                  data-testid="tender-overall-risk-level"
                >
                  {overallLevel} risk
                </span>
              </div>
            </div>

            {result.riskAssessment?.overallVerdict && (
              <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                {result.riskAssessment.overallVerdict}
              </p>
            )}

            {/* Category Filter Controls */}
            {flaggedClauses.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {CLAUSE_FILTERS.filter((f) => availableFilterIds.has(f.id)).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setSelectedRiskCategory(f.id)}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap ${
                      selectedRiskCategory === f.id
                        ? "border-[#1E40AF] bg-white dark:bg-slate-900 text-[#1E40AF] dark:text-blue-400"
                        : "border-slate-200/90 dark:border-slate-800 bg-white/70 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            )}

            {/* Flagged Clauses List */}
            {visibleFlaggedClauses.length > 0 ? (
              <div className="divide-y divide-amber-200/70 dark:divide-amber-900/50 rounded-md border border-amber-200/70 dark:border-amber-900/50 bg-white dark:bg-slate-900">
                {visibleFlaggedClauses.map((clause, idx) => (
                  <div
                    key={`${clause.category}-${idx}`}
                    className="p-3 space-y-1.5 text-xs"
                    data-testid={`risk-clause-${clause.category}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {clause.detected ? (
                          <AlertTriangle
                            className={`h-3.5 w-3.5 shrink-0 ${
                              clause.severity === "high"
                                ? "text-red-600 dark:text-red-400"
                                : clause.severity === "medium"
                                  ? "text-amber-600 dark:text-amber-400"
                                  : "text-slate-500"
                            }`}
                          />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        )}
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {clause.categoryLabel}
                        </span>
                        {!clause.detected && (
                          <span className="text-[10px] font-mono uppercase text-emerald-700 dark:text-emerald-400">
                            Not explicitly adverse
                          </span>
                        )}
                      </div>

                      <span
                        className={`font-mono uppercase text-[10px] font-bold shrink-0 ${
                          clause.severity === "high"
                            ? "text-red-600 dark:text-red-400"
                            : clause.severity === "medium"
                              ? "text-amber-700 dark:text-amber-400"
                              : "text-slate-500"
                        }`}
                      >
                        {clause.severity}
                      </span>
                    </div>

                    {clause.clauseQuoteOrLocation && (
                      <p className="text-[11px] font-mono text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-950 border-l-2 border-slate-300 dark:border-slate-700 pl-2.5 py-1">
                        {clause.clauseQuoteOrLocation}
                      </p>
                    )}

                    <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                      {clause.riskExplanation}
                    </p>

                    {clause.mitigationAction && (
                      <p className="text-[11px] text-[#1E40AF] dark:text-blue-400 leading-relaxed">
                        <span className="font-semibold">Suggested Action:</span>{" "}
                        {clause.mitigationAction}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                No risky clauses flagged under this filter.
              </p>
            )}
          </div>

          {/* 3. Missing Clauses & Pre-Bid Questions */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Missing Clauses */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-3.5 space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <FileWarning className="h-3.5 w-3.5 text-[#1E40AF] dark:text-blue-400 shrink-0" />
                Missing Clauses to Add
              </h3>
              {result.missingClauses.length > 0 ? (
                <div className="divide-y divide-slate-200/70 dark:divide-slate-800">
                  {result.missingClauses.map((mc, idx) => (
                    <div key={idx} className="py-2 first:pt-0 last:pb-0 space-y-0.5 text-xs">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        {mc.clauseName}
                      </p>
                      <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                        {mc.whyItMatters}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Standard commercial protection clauses appear covered in the uploaded document.
                </p>
              )}
            </div>

            {/* Pre-Bid Clarification Questions */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60 p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700 dark:text-slate-300">
                  Pre-Bid Questions
                </h3>
                {result.clarificationQuestions.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => handleCopy("questions")}
                    className="h-6 px-2 text-xs"
                  >
                    {copiedMode === "questions" ? (
                      <>
                        <Check className="h-3 w-3 mr-1 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3 mr-1" />
                        Copy
                      </>
                    )}
                  </Button>
                )}
              </div>
              {result.clarificationQuestions.length > 0 ? (
                <ol className="list-decimal pl-4 space-y-1.5 text-slate-600 dark:text-slate-400 leading-relaxed">
                  {result.clarificationQuestions.map((q, idx) => (
                    <li key={idx}>{q}</li>
                  ))}
                </ol>
              ) : (
                <p className="text-slate-500 dark:text-slate-400">
                  No additional clarification questions generated.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
