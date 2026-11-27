import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { buildRfqInviteMessage } from "@/lib/growth-marketing";
import { Check, Copy, ExternalLink, MessageSquare, Share2 } from "lucide-react";

interface RfqShareKitProps {
  requirementId: string;
  title: string;
  city?: string | null;
  categoryName?: string | null;
  maxBudgetInr?: number | null;
  deadlineIso?: string | null;
  refCode?: string;
  triggerLabel?: string;
  triggerVariant?: "default" | "outline" | "secondary" | "ghost";
  triggerSize?: "default" | "sm" | "lg";
}

export function RfqShareKit({
  requirementId,
  title,
  city,
  categoryName,
  maxBudgetInr,
  deadlineIso,
  refCode,
  triggerLabel = "Share RFQ Invite",
  triggerVariant = "outline",
  triggerSize = "sm",
}: RfqShareKitProps) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [audience, setAudience] = useState<"contractors" | "buyers">("contractors");
  const [language, setLanguage] = useState<"en" | "te_en">("en");
  const [copiedText, setCopiedText] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://omnibid.in";

  const invite = useMemo(
    () =>
      buildRfqInviteMessage({
        requirementId,
        title,
        city,
        categoryName,
        maxBudgetInr,
        deadlineIso,
        origin,
        audience,
        language,
        refCode,
      }),
    [requirementId, title, city, categoryName, maxBudgetInr, deadlineIso, origin, audience, language, refCode]
  );

  const handleCopyMessage = async () => {
    try {
      await navigator.clipboard.writeText(invite.message);
      setCopiedText(true);
      toast({
        title: "Invite text copied",
        description: "Paste directly into your WhatsApp group or contractor chat.",
      });
      setTimeout(() => setCopiedText(false), 2000);
    } catch {
      toast({
        title: "Clipboard unavailable",
        description: "Select and copy the message text manually.",
        variant: "destructive",
      });
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(invite.shareUrl);
      setCopiedLink(true);
      toast({ title: "Tracked RFQ link copied" });
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      toast({
        title: "Clipboard unavailable",
        description: "Copy the URL from the preview box.",
        variant: "destructive",
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant={triggerVariant}
          size={triggerSize}
          className="gap-1.5 whitespace-nowrap shrink-0"
          data-testid="button-open-rfq-share-kit"
        >
          <Share2 className="h-3.5 w-3.5" />
          {triggerLabel}
        </Button>
      </DialogTrigger>

      <DialogContent className="sm:max-w-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <DialogHeader>
          <DialogTitle className="font-['Plus_Jakarta_Sans',sans-serif] text-lg font-semibold text-slate-900 dark:text-slate-100">
            Zero-Cost WhatsApp &amp; LinkedIn RFQ Share Kit
          </DialogTitle>
          <DialogDescription className="text-sm text-slate-600 dark:text-slate-400">
            Invite your trusted local contractors or Hyderabad builder groups to bid on this BOQ with built-in UTM tracking.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-2">
          {/* Segmented Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                Target Audience
              </p>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setAudience("contractors")}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    audience === "contractors"
                      ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                  }`}
                >
                  Civil Contractors
                </button>
                <button
                  type="button"
                  onClick={() => setAudience("buyers")}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    audience === "buyers"
                      ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                  }`}
                >
                  Fellow Buyers
                </button>
              </div>
            </div>

            <div>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                Message Language
              </p>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => setLanguage("en")}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    language === "en"
                      ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                  }`}
                >
                  English
                </button>
                <button
                  type="button"
                  onClick={() => setLanguage("te_en")}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    language === "te_en"
                      ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                  }`}
                >
                  Telugu-English
                </button>
              </div>
            </div>
          </div>

          {/* Message Preview */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Formatted Invite Preview
              </p>
              <span className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                utm_source=whatsapp
              </span>
            </div>
            <pre className="whitespace-pre-wrap break-words rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5 text-xs leading-relaxed text-slate-800 dark:text-slate-200 font-['DM_Sans',sans-serif] max-h-56 overflow-y-auto">
              {invite.message}
            </pre>
          </div>

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              onClick={handleCopyMessage}
              className="flex-1 bg-blue-800 hover:bg-blue-900 text-white whitespace-nowrap"
            >
              {copiedText ? <Check className="h-4 w-4 mr-1.5" /> : <Copy className="h-4 w-4 mr-1.5" />}
              {copiedText ? "Copied Message" : "Copy Invite Text"}
            </Button>

            <a
              href={invite.whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center rounded-md border border-emerald-600/30 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 transition-colors whitespace-nowrap"
            >
              <MessageSquare className="h-3.5 w-3.5 mr-1.5" />
              Open WhatsApp
            </a>

            <a
              href={invite.linkedinHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center rounded-md border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
              LinkedIn
            </a>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800 gap-2">
            <span className="text-xs text-slate-500 dark:text-slate-400 truncate font-mono">
              {invite.shareUrl}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleCopyLink}
              className="h-7 px-2 text-xs whitespace-nowrap shrink-0"
            >
              {copiedLink ? "Link Copied" : "Copy Link"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
