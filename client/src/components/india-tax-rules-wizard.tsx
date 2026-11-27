import { useMemo, useState } from "react";
import {
  INDIA_JURISDICTIONS,
  SECTOR_PRESETS,
  calculateIndiaTaxComplianceReport,
  extractFromGstin,
  formatPaiseInr,
  formatTaxReportAsText,
  getSectorPreset,
  type GstRatePercent,
  type SectorPresetKey,
  type SupplierGstStatus,
  type TaxRuleSelectionInput,
  type TdsRegimeOption,
  type VendorEntityType,
} from "@/lib/india-tax-rules";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Calculator,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  Landmark,
  MapPin,
  Scale,
  ShieldAlert,
} from "lucide-react";

const GST_SLABS: readonly GstRatePercent[] = [0, 5, 12, 18, 28];

const WIZARD_STEPS = [
  { id: 1, label: "1. State & UT Jurisdiction", shortLabel: "Jurisdiction", icon: MapPin },
  { id: 2, label: "2. Scope & GST Rules", shortLabel: "GST Rules", icon: Building2 },
  { id: 3, label: "3. Central TDS & Levies", shortLabel: "Central & ECO", icon: Landmark },
  { id: 4, label: "4. Full Report", shortLabel: "Full Report", icon: FileText },
] as const;

export function IndiaTaxRulesWizard() {
  const { toast } = useToast();
  const [activeStep, setActiveStep] = useState<1 | 2 | 3 | 4>(1);
  const [copied, setCopied] = useState(false);

  const [input, setInput] = useState<TaxRuleSelectionInput>({
    contractValueInr: 250_000,
    buyerStateCode: "27", // Maharashtra
    providerStateCode: "29", // Karnataka
    platformStateCode: "29", // Karnataka
    buyerGstin: "",
    providerGstin: "",
    sectorPreset: "civil_works_9954",
    gstRatePercent: 18,
    supplierGstStatus: "regular",
    reverseChargeMechanism: false,
    vendorEntityType: "company_llp_firm",
    hasValidPan: true,
    tdsRegime: "auto",
    customTdsRatePercent: 1,
    exceedsAnnualAggregateThreshold: false,
    platformFeePercent: 2,
    enableEco194OTds: false,
    eco194OBasisPoints: 10,
    eco194OExceedsIndividualThreshold: false,
    enableEcoSec52Tcs: false,
    ecoSec52BasisPoints: 50,
    enableBocwCess: false,
  });

  const report = useMemo(() => calculateIndiaTaxComplianceReport(input), [input]);

  const handleSectorChange = (sectorKey: SectorPresetKey) => {
    const preset = getSectorPreset(sectorKey);
    setInput((prev) => ({
      ...prev,
      sectorPreset: sectorKey,
      gstRatePercent: preset.defaultGstRatePercent,
      tdsRegime: "auto",
      reverseChargeMechanism: sectorKey === "logistics_gta_9965",
    }));
  };

  const handleBuyerGstinChange = (raw: string) => {
    const cleaned = raw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 15);
    const extracted = cleaned.length === 15 ? extractFromGstin(cleaned) : null;
    setInput((prev) => ({
      ...prev,
      buyerGstin: cleaned,
      buyerStateCode: extracted?.stateCode ?? prev.buyerStateCode,
    }));
  };

  const handleProviderGstinChange = (raw: string) => {
    const cleaned = raw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 15);
    const extracted = cleaned.length === 15 ? extractFromGstin(cleaned) : null;
    setInput((prev) => ({
      ...prev,
      providerGstin: cleaned,
      providerStateCode: extracted?.stateCode ?? prev.providerStateCode,
      vendorEntityType: extracted?.entityType ?? prev.vendorEntityType,
      hasValidPan: extracted?.pan ? true : prev.hasValidPan,
    }));
  };

  const handleCopyReport = async () => {
    const text = formatTaxReportAsText(report);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
      toast({
        title: "Full report copied",
        description: "The State & Central tax compliance report has been copied to your clipboard.",
      });
    } catch {
      toast({
        title: "Copy failed",
        description: "Clipboard access was blocked by the browser.",
        variant: "destructive",
      });
    }
  };

  return (
    <div className="space-y-5" data-testid="india-tax-rules-wizard">
      {/* Unreviewed Tax Notice Banner */}
      <div className="rounded-xl border border-amber-300/70 bg-amber-50/70 dark:bg-amber-950/20 dark:border-amber-800/60 px-4 py-3 flex items-start gap-3">
        <ShieldAlert className="h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
        <div className="text-xs text-amber-950 dark:text-amber-200 leading-relaxed">
          <span className="font-semibold">NEEDS PROFESSIONAL REVIEW:</span>{" "}
          This step-by-step calculator models Indian State/UT (SGST, UTGST, BOCW) and Central (CGST, IGST, Sec 194C/194J/206AA, optional ECO Sec 194O &amp; CGST Sec 52) rules using exact integer-paise arithmetic. Confirm final tax applicability and permitted payment-provider funds flow with a qualified Indian Chartered Accountant (CA) and legal counsel before automated production enforcement.
        </div>
      </div>

      {/* Live Numeric Summary Strip (Single Elevation, Tabular Numerals) */}
      <Card className="border-border bg-card">
        <CardContent className="p-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 divide-y sm:divide-y-0 sm:divide-x divide-border/70">
            <div className="pt-1 sm:pt-0">
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Place of Supply
              </div>
              <div className="text-sm font-semibold text-foreground mt-0.5">
                {report.contractGst.supplyType === "inter_state"
                  ? "Inter-State (IGST)"
                  : report.contractGst.supplyType === "intra_ut"
                  ? "Intra-UT (CGST + UTGST)"
                  : "Intra-State (CGST + SGST)"}
              </div>
              <div className="text-[11px] text-muted-foreground truncate">
                {report.jurisdictions.provider.code} {report.jurisdictions.provider.name} →{" "}
                {report.jurisdictions.buyer.code} {report.jurisdictions.buyer.name}
              </div>
            </div>

            <div className="pt-2 sm:pt-0 sm:pl-4">
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Buyer Total Outlay
              </div>
              <div
                className="text-base font-bold text-foreground tabular-nums mt-0.5"
                data-testid="summary-buyer-outlay"
              >
                {formatPaiseInr(report.totals.buyerTotalEconomicOutlayPaise, true)}
              </div>
              <div className="text-[11px] text-muted-foreground tabular-nums">
                Incl. {formatPaiseInr(report.contractGst.totalGstPaise)} GST
              </div>
            </div>

            <div className="pt-2 sm:pt-0 sm:pl-4">
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Central TDS ({(report.tds.rateBps / 100).toFixed(1)}%)
              </div>
              <div
                className="text-base font-bold text-amber-700 dark:text-amber-400 tabular-nums mt-0.5"
                data-testid="summary-tds-amount"
              >
                -{formatPaiseInr(report.tds.amountPaise, true)}
              </div>
              <div className="text-[11px] text-muted-foreground truncate">
                {report.tds.sectionLabel}
              </div>
            </div>

            <div className="pt-2 sm:pt-0 sm:pl-4">
              <div className="text-[11px] uppercase tracking-wider text-muted-foreground">
                Provider Est. Net
              </div>
              <div
                className="text-base font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5"
                data-testid="summary-provider-net"
              >
                {formatPaiseInr(report.totals.providerEstimatedNetPaise, true)}
              </div>
              <div className="text-[11px] text-muted-foreground tabular-nums">
                After platform fee &amp; statutory deductions
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Stepper Navigation */}
      <div
        className="grid grid-cols-2 sm:grid-cols-4 gap-2"
        role="tablist"
        aria-label="Tax and compliance steps"
      >
        {WIZARD_STEPS.map((step) => {
          const Icon = step.icon;
          const isActive = activeStep === step.id;
          const isCompleted = activeStep > step.id;
          return (
            <button
              key={step.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveStep(step.id)}
              data-testid={`wizard-step-tab-${step.id}`}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                isActive
                  ? "border-primary bg-primary/10 text-primary"
                  : isCompleted
                  ? "border-emerald-500/40 bg-emerald-500/5 text-foreground hover:bg-muted/50"
                  : "border-border bg-card text-muted-foreground hover:text-foreground hover:bg-muted/40"
              }`}
            >
              {isCompleted ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <Icon className="h-4 w-4 shrink-0" />
              )}
              <span className="truncate">{step.label}</span>
            </button>
          );
        })}
      </div>

      {/* STEP 1: State / UT Jurisdiction & GSTINs */}
      {activeStep === 1 && (
        <Card className="border-border bg-card">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <MapPin className="h-4 w-4 text-primary" />
              Step 1: Choose State / Union Territory Jurisdictions
            </CardTitle>
            <CardDescription className="text-xs">
              Select Buyer, Provider, and Platform states across all 28 Indian States and 8 Union Territories (or paste 15-digit GSTINs to auto-detect state &amp; entity type).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="buyer-state">Buyer State / Union Territory (Place of Supply)</Label>
                <Select
                  value={input.buyerStateCode}
                  onValueChange={(v) => setInput((prev) => ({ ...prev, buyerStateCode: v }))}
                >
                  <SelectTrigger id="buyer-state" data-testid="select-buyer-state">
                    <SelectValue placeholder="Select Buyer State" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {INDIA_JURISDICTIONS.map((j) => (
                      <SelectItem key={j.code} value={j.code}>
                        {j.code} — {j.name} ({j.intraTaxLabel})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground">
                  {report.jurisdictions.buyer.stateComplianceNotes}
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="provider-state">Provider / Contractor State / Union Territory</Label>
                <Select
                  value={input.providerStateCode}
                  onValueChange={(v) => setInput((prev) => ({ ...prev, providerStateCode: v }))}
                >
                  <SelectTrigger id="provider-state" data-testid="select-provider-state">
                    <SelectValue placeholder="Select Provider State" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {INDIA_JURISDICTIONS.map((j) => (
                      <SelectItem key={j.code} value={j.code}>
                        {j.code} — {j.name} ({j.intraTaxLabel})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground">
                  {report.jurisdictions.provider.stateComplianceNotes}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-border/70">
              <div className="space-y-2">
                <Label htmlFor="platform-state">Platform Registration State (for Platform Fee GST)</Label>
                <Select
                  value={input.platformStateCode}
                  onValueChange={(v) => setInput((prev) => ({ ...prev, platformStateCode: v }))}
                >
                  <SelectTrigger id="platform-state" data-testid="select-platform-state">
                    <SelectValue placeholder="Select Platform State" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {INDIA_JURISDICTIONS.map((j) => (
                      <SelectItem key={j.code} value={j.code}>
                        {j.code} — {j.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="buyer-gstin">Buyer GSTIN (Optional Auto-Detect)</Label>
                <Input
                  id="buyer-gstin"
                  value={input.buyerGstin ?? ""}
                  onChange={(e) => handleBuyerGstinChange(e.target.value)}
                  placeholder="e.g. 27AAACA1234A1Z5"
                  className="font-mono uppercase text-xs"
                  data-testid="input-buyer-gstin"
                />
                {report.gstinChecks.buyerGstinValid !== null && (
                  <p
                    className={`text-[11px] ${
                      report.gstinChecks.buyerGstinValid
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-amber-600 dark:text-amber-400"
                    }`}
                  >
                    {report.gstinChecks.buyerGstinValid
                      ? "Valid GSTIN format & checksum"
                      : "GSTIN checksum/format mismatch — state code still applied if recognized"}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="provider-gstin">Provider GSTIN (Optional Auto-Detect)</Label>
                <Input
                  id="provider-gstin"
                  value={input.providerGstin ?? ""}
                  onChange={(e) => handleProviderGstinChange(e.target.value)}
                  placeholder="e.g. 29AABCS5678B1Z8"
                  className="font-mono uppercase text-xs"
                  data-testid="input-provider-gstin"
                />
                {report.gstinChecks.providerGstinValid !== null && (
                  <p
                    className={`text-[11px] ${
                      report.gstinChecks.providerGstinValid
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-amber-600 dark:text-amber-400"
                    }`}
                  >
                    {report.gstinChecks.providerGstinValid
                      ? "Valid GSTIN — State & entity type synced"
                      : "GSTIN checksum/format mismatch — verify manually"}
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <Button type="button" onClick={() => setActiveStep(2)} data-testid="button-next-step-2">
                Next: Scope &amp; GST Rules
                <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* STEP 2: Contract Value, Sector & GST Rules */}
      {activeStep === 2 && (
        <Card className="border-border bg-card">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Building2 className="h-4 w-4 text-primary" />
              Step 2: Choose Contract Value, Sector &amp; GST Rule
            </CardTitle>
            <CardDescription className="text-xs">
              Pick a procurement sector preset or customize the GST slab, supplier registration status, and Reverse Charge Mechanism (RCM).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="contract-value">Taxable Base Contract Value (INR)</Label>
                <Input
                  id="contract-value"
                  type="number"
                  min={0}
                  step="100"
                  value={input.contractValueInr || ""}
                  onChange={(e) =>
                    setInput((prev) => ({
                      ...prev,
                      contractValueInr: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="tabular-nums font-semibold"
                  data-testid="input-contract-value"
                />
                <p className="text-[11px] text-muted-foreground tabular-nums">
                  Converted internally to {report.baseAmountPaise.toLocaleString("en-IN")} integer paise.
                </p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="supplier-gst-status">Supplier GST Registration Status</Label>
                <Select
                  value={input.supplierGstStatus}
                  onValueChange={(v) =>
                    setInput((prev) => ({
                      ...prev,
                      supplierGstStatus: v as SupplierGstStatus,
                    }))
                  }
                >
                  <SelectTrigger id="supplier-gst-status" data-testid="select-supplier-gst-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="regular">Regular GST Registered (Tax Invoice)</SelectItem>
                    <SelectItem value="composition">Composition Dealer (Bill of Supply — 0% GST)</SelectItem>
                    <SelectItem value="unregistered">Unregistered Person / URP (0% Forward GST)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label>Procurement Sector / SAC-HSN Preset</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {SECTOR_PRESETS.map((preset) => {
                  const selected = input.sectorPreset === preset.key;
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      onClick={() => handleSectorChange(preset.key)}
                      data-testid={`preset-sector-${preset.key}`}
                      className={`rounded-lg border p-3 text-left transition-colors ${
                        selected
                          ? "border-primary bg-primary/8 text-foreground"
                          : "border-border bg-background hover:bg-muted/40 text-foreground"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold">{preset.label}</span>
                        <span className="text-[10px] font-mono text-muted-foreground shrink-0">
                          {preset.sacOrHsn}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-1 leading-snug">
                        {preset.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-border/70">
              <div className="space-y-2">
                <Label>GST Rate Slab (Override if Applicable)</Label>
                <div className="flex flex-wrap gap-2">
                  {GST_SLABS.map((slab) => (
                    <button
                      key={slab}
                      type="button"
                      disabled={input.supplierGstStatus !== "regular"}
                      onClick={() => setInput((prev) => ({ ...prev, gstRatePercent: slab }))}
                      data-testid={`button-gst-slab-${slab}`}
                      className={`px-3 py-1.5 rounded-md border text-xs font-semibold tabular-nums transition-colors disabled:opacity-40 ${
                        input.gstRatePercent === slab && input.supplierGstStatus === "regular"
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-foreground hover:bg-muted"
                      }`}
                    >
                      {slab}%
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Active split: {report.contractGst.taxLabel}
                </p>
              </div>

              <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3 bg-muted/20">
                <div className="space-y-0.5">
                  <Label htmlFor="rcm-switch" className="text-xs font-semibold cursor-pointer">
                    Reverse Charge Mechanism (RCM)
                  </Label>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    Enable for notified RCM supplies (e.g. 5% GTA or specified legal services) where the Buyer deposits GST directly to Government.
                  </p>
                </div>
                <Switch
                  id="rcm-switch"
                  checked={input.reverseChargeMechanism}
                  disabled={input.supplierGstStatus !== "regular"}
                  onCheckedChange={(checked) =>
                    setInput((prev) => ({ ...prev, reverseChargeMechanism: checked }))
                  }
                  data-testid="switch-rcm"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <Button type="button" variant="outline" onClick={() => setActiveStep(1)}>
                <ArrowLeft className="h-4 w-4 mr-1.5" />
                Back
              </Button>
              <Button type="button" onClick={() => setActiveStep(3)} data-testid="button-next-step-3">
                Next: Central TDS &amp; Levies
                <ArrowRight className="h-4 w-4 ml-1.5" />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* STEP 3: Central (Federal) TDS, ECO & State-Administered Rules */}
      {activeStep === 3 && (
        <Card className="border-border bg-card">
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Landmark className="h-4 w-4 text-primary" />
              Step 3: Choose Central (Federal) TDS, ECO &amp; State Cess Options
            </CardTitle>
            <CardDescription className="text-xs">
              Configure Income Tax Act (Central) withholding rules, platform fee, and opt-in E-Commerce Operator / BOCW toggles for CA review.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label htmlFor="vendor-entity">Provider Legal Entity</Label>
                <Select
                  value={input.vendorEntityType}
                  onValueChange={(v) =>
                    setInput((prev) => ({ ...prev, vendorEntityType: v as VendorEntityType }))
                  }
                >
                  <SelectTrigger id="vendor-entity" data-testid="select-vendor-entity">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="individual_huf">Individual / Proprietor / HUF</SelectItem>
                    <SelectItem value="company_llp_firm">Company / LLP / Partnership Firm</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="tds-regime">Central Income Tax TDS Regime</Label>
                <Select
                  value={input.tdsRegime}
                  onValueChange={(v) =>
                    setInput((prev) => ({ ...prev, tdsRegime: v as TdsRegimeOption }))
                  }
                >
                  <SelectTrigger id="tds-regime" data-testid="select-tds-regime">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto by Sector ({report.sector.defaultTdsSection})</SelectItem>
                    <SelectItem value="194C">Sec 194C — Works Contract (1% Ind / 2% Corp)</SelectItem>
                    <SelectItem value="194J_tech">Sec 194J(a) — Technical Services (2%)</SelectItem>
                    <SelectItem value="194J_prof">Sec 194J(b) — Professional / Legal (10%)</SelectItem>
                    <SelectItem value="197_custom">Sec 197 — Lower / Nil Deduction Certificate</SelectItem>
                    <SelectItem value="exempt">Exempt / Not Applicable (0%)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="platform-fee">Platform Fee (%)</Label>
                <Input
                  id="platform-fee"
                  type="number"
                  min={0}
                  max={25}
                  step="0.25"
                  value={input.platformFeePercent}
                  onChange={(e) =>
                    setInput((prev) => ({
                      ...prev,
                      platformFeePercent: Math.max(0, Math.min(25, Number(e.target.value) || 0)),
                    }))
                  }
                  className="tabular-nums"
                  data-testid="input-platform-fee"
                />
                <p className="text-[11px] text-muted-foreground">
                  18% {report.platformFee.gstSplit.taxLabel} applies on fee.
                </p>
              </div>
            </div>

            {input.tdsRegime === "197_custom" && (
              <div className="max-w-xs space-y-1.5">
                <Label htmlFor="custom-tds">Section 197 Certificate Rate (%)</Label>
                <Input
                  id="custom-tds"
                  type="number"
                  min={0}
                  max={20}
                  step="0.1"
                  value={input.customTdsRatePercent ?? 0}
                  onChange={(e) =>
                    setInput((prev) => ({
                      ...prev,
                      customTdsRatePercent: Math.max(0, Math.min(20, Number(e.target.value) || 0)),
                    }))
                  }
                  className="tabular-nums"
                />
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-border/70">
              <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
                <div className="space-y-0.5">
                  <Label htmlFor="valid-pan-switch" className="text-xs font-semibold cursor-pointer">
                    Provider Has Valid PAN
                  </Label>
                  <p className="text-[11px] text-muted-foreground">
                    If turned OFF, Section 206AA triggers 20% higher TDS rate on applicable payments.
                  </p>
                </div>
                <Switch
                  id="valid-pan-switch"
                  checked={input.hasValidPan}
                  onCheckedChange={(checked) => setInput((prev) => ({ ...prev, hasValidPan: checked }))}
                  data-testid="switch-valid-pan"
                />
              </div>

              <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
                <div className="space-y-0.5">
                  <Label htmlFor="agg-threshold-switch" className="text-xs font-semibold cursor-pointer">
                    FY Aggregate Payments &gt; ₹1,00,000
                  </Label>
                  <p className="text-[11px] text-muted-foreground">
                    Triggers Sec 194C TDS even when a single contract is ≤ ₹30,000.
                  </p>
                </div>
                <Switch
                  id="agg-threshold-switch"
                  checked={input.exceedsAnnualAggregateThreshold}
                  onCheckedChange={(checked) =>
                    setInput((prev) => ({ ...prev, exceedsAnnualAggregateThreshold: checked }))
                  }
                  data-testid="switch-annual-aggregate"
                />
              </div>
            </div>

            {/* Opt-In ECO & State Construction Levies (Explicitly Labeled NEEDS PROFESSIONAL REVIEW) */}
            <div className="space-y-3 pt-3 border-t border-border/70">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-semibold text-foreground uppercase tracking-wide">
                  Optional E-Commerce Operator (ECO) &amp; State Levies
                </span>
                <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400">
                  Off by default · NEEDS PROFESSIONAL REVIEW
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="flex flex-col justify-between gap-2 rounded-lg border border-border p-3 bg-muted/15">
                  <div className="flex items-start justify-between gap-2">
                    <Label htmlFor="eco-194o-switch" className="text-xs font-semibold cursor-pointer">
                      Sec 194O ECO TDS (0.1%)
                    </Label>
                    <Switch
                      id="eco-194o-switch"
                      checked={input.enableEco194OTds}
                      onCheckedChange={(checked) =>
                        setInput((prev) => ({ ...prev, enableEco194OTds: checked }))
                      }
                      data-testid="switch-eco-194o"
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    Central Income Tax ECO withholding. Confirm applicability &amp; overlap with Sec 194C/194J with CA.
                  </p>
                </div>

                <div className="flex flex-col justify-between gap-2 rounded-lg border border-border p-3 bg-muted/15">
                  <div className="flex items-start justify-between gap-2">
                    <Label htmlFor="eco-sec52-switch" className="text-xs font-semibold cursor-pointer">
                      CGST Sec 52 ECO TCS (0.5%)
                    </Label>
                    <Switch
                      id="eco-sec52-switch"
                      checked={input.enableEcoSec52Tcs}
                      onCheckedChange={(checked) =>
                        setInput((prev) => ({ ...prev, enableEcoSec52Tcs: checked }))
                      }
                      data-testid="switch-eco-sec52"
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    GST TCS split into CGST+SGST/UTGST or IGST if platform collects consideration on behalf of suppliers.
                  </p>
                </div>

                <div className="flex flex-col justify-between gap-2 rounded-lg border border-border p-3 bg-muted/15">
                  <div className="flex items-start justify-between gap-2">
                    <Label htmlFor="bocw-switch" className="text-xs font-semibold cursor-pointer">
                      BOCW Construction Cess (1%)
                    </Label>
                    <Switch
                      id="bocw-switch"
                      checked={input.enableBocwCess}
                      onCheckedChange={(checked) =>
                        setInput((prev) => ({ ...prev, enableBocwCess: checked }))
                      }
                      data-testid="switch-bocw-cess"
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-snug">
                    State-administered construction workers welfare cess for qualifying civil works projects.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <Button type="button" variant="outline" onClick={() => setActiveStep(2)}>
                <ArrowLeft className="h-4 w-4 mr-1.5" />
                Back
              </Button>
              <Button type="button" onClick={() => setActiveStep(4)} data-testid="button-generate-report">
                <Calculator className="h-4 w-4 mr-1.5" />
                View Full State &amp; Central Report
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* STEP 4: Full Calculated State-Wise & Central Compliance Report */}
      {activeStep === 4 && (
        <div className="space-y-4" data-testid="full-compliance-report">
          <Card className="border-border bg-card">
            <CardHeader className="pb-3">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Scale className="h-4 w-4 text-primary" />
                    Full State-Wise &amp; Central (Federal) Calculation Report
                  </CardTitle>
                  <CardDescription className="text-xs mt-0.5">
                    {report.jurisdictions.provider.code} {report.jurisdictions.provider.name} →{" "}
                    {report.jurisdictions.buyer.code} {report.jurisdictions.buyer.name} ·{" "}
                    {report.sector.label} ({report.sector.sacOrHsn})
                  </CardDescription>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopyReport}
                  data-testid="button-copy-tax-report"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 mr-1.5 text-emerald-600" />
                      Copied Report
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5 mr-1.5" />
                      Copy Full Report
                    </>
                  )}
                </Button>
              </div>
            </CardHeader>

            <CardContent className="space-y-5">
              {report.totals.deductionsExceedGross && (
                <div className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-800 p-3 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    Warning: Combined statutory deductions and platform charges exceed gross invoice value. Review your selected rates.
                  </span>
                </div>
              )}

              {/* Financial Ledger Table */}
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-muted/50 border-b border-border text-muted-foreground">
                      <th className="text-left font-semibold px-3 py-2.5">Component</th>
                      <th className="text-left font-semibold px-3 py-2.5">Jurisdiction / Authority</th>
                      <th className="text-right font-semibold px-3 py-2.5">Rate</th>
                      <th className="text-right font-semibold px-3 py-2.5">Amount (INR)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70 tabular-nums">
                    <tr>
                      <td className="px-3 py-2.5 font-medium text-foreground">Taxable Base Value</td>
                      <td className="px-3 py-2.5 text-muted-foreground">{report.sector.sacOrHsn}</td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">—</td>
                      <td className="px-3 py-2.5 text-right font-semibold text-foreground">
                        {formatPaiseInr(report.baseAmountPaise, true)}
                      </td>
                    </tr>

                    {report.contractGst.cgstPaise > 0 && (
                      <tr>
                        <td className="px-3 py-2 text-foreground">Central GST (CGST)</td>
                        <td className="px-3 py-2 text-muted-foreground">
                          Central ({report.contractGst.gstPayableBy === "buyer_rcm" ? "Buyer RCM" : "Forward Charge"})
                        </td>
                        <td className="px-3 py-2 text-right text-muted-foreground">
                          {(report.contractGst.totalRateBps / 200).toFixed(2)}%
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-foreground">
                          {formatPaiseInr(report.contractGst.cgstPaise, true)}
                        </td>
                      </tr>
                    )}

                    {report.contractGst.sgstPaise > 0 && (
                      <tr>
                        <td className="px-3 py-2 text-foreground">
                          State GST (SGST — {report.jurisdictions.buyer.name})
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          State ({report.contractGst.gstPayableBy === "buyer_rcm" ? "Buyer RCM" : "Forward Charge"})
                        </td>
                        <td className="px-3 py-2 text-right text-muted-foreground">
                          {(report.contractGst.totalRateBps / 200).toFixed(2)}%
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-foreground">
                          {formatPaiseInr(report.contractGst.sgstPaise, true)}
                        </td>
                      </tr>
                    )}

                    {report.contractGst.utgstPaise > 0 && (
                      <tr>
                        <td className="px-3 py-2 text-foreground">
                          Union Territory GST (UTGST — {report.jurisdictions.buyer.name})
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          UT without Legislature ({report.contractGst.gstPayableBy === "buyer_rcm" ? "Buyer RCM" : "Forward Charge"})
                        </td>
                        <td className="px-3 py-2 text-right text-muted-foreground">
                          {(report.contractGst.totalRateBps / 200).toFixed(2)}%
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-foreground">
                          {formatPaiseInr(report.contractGst.utgstPaise, true)}
                        </td>
                      </tr>
                    )}

                    {report.contractGst.igstPaise > 0 && (
                      <tr>
                        <td className="px-3 py-2 text-foreground">Integrated GST (IGST)</td>
                        <td className="px-3 py-2 text-muted-foreground">
                          Central Inter-State ({report.contractGst.gstPayableBy === "buyer_rcm" ? "Buyer RCM" : "Forward Charge"})
                        </td>
                        <td className="px-3 py-2 text-right text-muted-foreground">
                          {(report.contractGst.totalRateBps / 100).toFixed(2)}%
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-foreground">
                          {formatPaiseInr(report.contractGst.igstPaise, true)}
                        </td>
                      </tr>
                    )}

                    <tr className="bg-muted/25 font-semibold">
                      <td className="px-3 py-2.5 text-foreground">Gross Invoice Value</td>
                      <td className="px-3 py-2.5 text-muted-foreground font-normal">
                        {report.contractGst.gstPayableBy === "buyer_rcm"
                          ? "Excludes RCM GST (paid by Buyer to Govt)"
                          : "Base + Forward-Charge GST"}
                      </td>
                      <td className="px-3 py-2.5 text-right">—</td>
                      <td className="px-3 py-2.5 text-right text-foreground">
                        {formatPaiseInr(report.grossInvoicePaise, true)}
                      </td>
                    </tr>

                    <tr>
                      <td className="px-3 py-2 text-foreground">
                        Less: Income Tax TDS ({report.tds.sectionLabel})
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">Central (Income Tax Act)</td>
                      <td className="px-3 py-2 text-right text-muted-foreground">
                        {(report.tds.rateBps / 100).toFixed(2)}%
                      </td>
                      <td className="px-3 py-2 text-right font-medium text-amber-700 dark:text-amber-400">
                        -{formatPaiseInr(report.tds.amountPaise, true)}
                      </td>
                    </tr>

                    <tr>
                      <td className="px-3 py-2 text-foreground">Less: Platform Service Fee</td>
                      <td className="px-3 py-2 text-muted-foreground">
                        OmniBid ({report.jurisdictions.platform.name})
                      </td>
                      <td className="px-3 py-2 text-right text-muted-foreground">
                        {(report.platformFee.rateBps / 100).toFixed(2)}%
                      </td>
                      <td className="px-3 py-2 text-right font-medium text-foreground">
                        -{formatPaiseInr(report.platformFee.feePaise, true)}
                      </td>
                    </tr>

                    <tr>
                      <td className="px-3 py-2 text-foreground">
                        Less: GST on Platform Fee ({report.platformFee.gstSplit.taxLabel})
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {report.platformFee.gstSplit.supplyType === "inter_state"
                          ? "Central (Inter-State)"
                          : "Central + State/UT"}
                      </td>
                      <td className="px-3 py-2 text-right text-muted-foreground">18.00%</td>
                      <td className="px-3 py-2 text-right font-medium text-foreground">
                        -{formatPaiseInr(report.platformFee.gstSplit.totalGstPaise, true)}
                      </td>
                    </tr>

                    {report.eco194O.enabled && (
                      <tr>
                        <td className="px-3 py-2 text-foreground">Less: ECO TDS (Sec 194O)</td>
                        <td className="px-3 py-2 text-muted-foreground">Central ECO (Review Required)</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">
                          {(report.eco194O.rateBps / 100).toFixed(2)}%
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-amber-700 dark:text-amber-400">
                          -{formatPaiseInr(report.eco194O.amountPaise, true)}
                        </td>
                      </tr>
                    )}

                    {report.ecoSec52Tcs.enabled && (
                      <tr>
                        <td className="px-3 py-2 text-foreground">
                          Less: ECO GST TCS ({report.ecoSec52Tcs.split.taxLabel})
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">CGST Sec 52 (Review Required)</td>
                        <td className="px-3 py-2 text-right text-muted-foreground">
                          {(report.ecoSec52Tcs.split.totalRateBps / 100).toFixed(2)}%
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-amber-700 dark:text-amber-400">
                          -{formatPaiseInr(report.ecoSec52Tcs.split.totalGstPaise, true)}
                        </td>
                      </tr>
                    )}

                    {report.bocwCess.enabled && (
                      <tr>
                        <td className="px-3 py-2 text-foreground">Less: BOCW Construction Cess</td>
                        <td className="px-3 py-2 text-muted-foreground">
                          State Board ({report.jurisdictions.buyer.name})
                        </td>
                        <td className="px-3 py-2 text-right text-muted-foreground">1.00%</td>
                        <td className="px-3 py-2 text-right font-medium text-amber-700 dark:text-amber-400">
                          -{formatPaiseInr(report.bocwCess.amountPaise, true)}
                        </td>
                      </tr>
                    )}

                    <tr className="bg-muted/30 font-semibold">
                      <td className="px-3 py-2.5 text-foreground">Buyer Invoice Remittance</td>
                      <td className="px-3 py-2.5 text-muted-foreground font-normal">
                        Direct Govt Deposit (TDS + RCM): {formatPaiseInr(report.totals.buyerDirectGovtDepositPaise, true)}
                      </td>
                      <td className="px-3 py-2.5 text-right">—</td>
                      <td className="px-3 py-2.5 text-right text-foreground">
                        {formatPaiseInr(report.totals.buyerNetInvoiceRemittancePaise, true)}
                      </td>
                    </tr>

                    <tr className="bg-emerald-500/8 font-bold">
                      <td className="px-3 py-3 text-emerald-700 dark:text-emerald-400">
                        Provider Estimated Net Disbursement
                      </td>
                      <td className="px-3 py-3 text-muted-foreground font-normal">
                        Exact integer-paise calculation
                      </td>
                      <td className="px-3 py-3 text-right">—</td>
                      <td className="px-3 py-3 text-right text-emerald-700 dark:text-emerald-400 text-sm">
                        {formatPaiseInr(report.totals.providerEstimatedNetPaise, true)}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Step-by-Step Audit Trail */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Step-by-Step Rule Application
                </h3>
                <div className="divide-y divide-border/70 rounded-lg border border-border">
                  {report.steps.map((step) => (
                    <div key={step.stepNumber} className="p-3 flex items-start justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold text-foreground flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-primary">0{step.stepNumber}.</span>
                          <span>{step.title}</span>
                          <span className="text-[10px] font-mono uppercase text-muted-foreground">
                            · {step.scope}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {step.summary}
                        </p>
                      </div>
                      {step.amountPaise !== null && (
                        <div className="text-xs font-semibold tabular-nums text-foreground shrink-0">
                          {formatPaiseInr(step.amountPaise, true)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* E-Way Bill & Local Jurisdiction Check */}
              <div className="rounded-lg border border-border bg-muted/20 p-3 text-xs space-y-1">
                <div className="font-semibold text-foreground">
                  E-Way Bill &amp; Movement Check ({report.ewayBillRequiredCheck.triggeredCentralThreshold ? "Threshold Exceeded" : "Within Base Limit"})
                </div>
                <p className="text-muted-foreground leading-relaxed">
                  {report.ewayBillRequiredCheck.note}
                </p>
              </div>

              {/* Mandatory NEEDS PROFESSIONAL REVIEW Gate Items */}
              <div className="rounded-lg border border-amber-300/70 bg-amber-50/50 dark:bg-amber-950/15 dark:border-amber-800/50 p-3.5 space-y-2">
                <div className="text-xs font-semibold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Items Flagged NEEDS PROFESSIONAL REVIEW (External Launch Gates)
                </div>
                <ul className="space-y-1.5 text-xs text-amber-950/90 dark:text-amber-200/90 list-disc pl-4">
                  {report.reviewFlags.map((flag, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {flag}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex items-center justify-between pt-2">
                <Button type="button" variant="outline" onClick={() => setActiveStep(3)}>
                  <ArrowLeft className="h-4 w-4 mr-1.5" />
                  Edit Rules
                </Button>
                <Button type="button" variant="outline" onClick={() => setActiveStep(1)}>
                  Start New Jurisdiction Check
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
