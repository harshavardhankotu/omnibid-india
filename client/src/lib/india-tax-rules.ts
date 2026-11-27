/**
 * Isolated India State-Wise & Central (Federal) Tax & Procurement Rules Engine
 *
 * IMPORTANT SAFETY & COMPLIANCE NOTICE:
 * - All monetary calculations strictly use integer paise (1 INR = 100 paise) with
 *   explicit BigInt half-up rounding to avoid IEEE-754 floating-point drift.
 * - Tax, GST, TDS, E-Commerce Operator (Sec 194O / CGST Sec 52), BOCW Cess, and
 *   state-specific threshold calculations in this module are planning/estimation
 *   models and are explicitly labeled "NEEDS PROFESSIONAL REVIEW" until verified
 *   by a qualified Indian Chartered Accountant (CA) and legal counsel for OmniBid's
 *   exact business and funds-flow model.
 */

import { validateGSTIN, validatePAN } from "./gstin-tds";

export type JurisdictionType =
  | "state"
  | "ut_with_legislature"
  | "ut_without_legislature"
  | "other_territory";

export interface IndiaJurisdiction {
  code: string;
  name: string;
  type: JurisdictionType;
  intraTaxLabel: "SGST" | "UTGST";
  isSpecialCategoryGstState: boolean;
  region: "North" | "South" | "East" | "West" | "Central" | "Northeast" | "UT";
  stateComplianceNotes: string;
}

/**
 * Complete 36 GST Jurisdictions (28 States + 8 Union Territories) + Other Territory (97).
 * Legacy codes 25 (Daman & Diu -> merged into 26) and 28 (Old Andhra Pradesh -> 37)
 * are normalized automatically by normalizeStateCode().
 */
export const INDIA_JURISDICTIONS: readonly IndiaJurisdiction[] = [
  { code: "01", name: "Jammu & Kashmir", type: "ut_with_legislature", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "North", stateComplianceNotes: "UT with Legislature (CGST + SGST for intra-UT supply). Verify local works contract & e-way thresholds (NEEDS PROFESSIONAL REVIEW)." },
  { code: "02", name: "Himachal Pradesh", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "North", stateComplianceNotes: "State jurisdiction (CGST + SGST). Confirm intra-state e-way bill & stamp duty rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "03", name: "Punjab", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "North", stateComplianceNotes: "State jurisdiction (CGST + SGST). Confirm state works contract & labour cess applicability (NEEDS PROFESSIONAL REVIEW)." },
  { code: "04", name: "Chandigarh", type: "ut_without_legislature", intraTaxLabel: "UTGST", isSpecialCategoryGstState: false, region: "UT", stateComplianceNotes: "UT without Legislature: intra-UT supply uses CGST + UTGST (NEEDS PROFESSIONAL REVIEW)." },
  { code: "05", name: "Uttarakhand", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "North", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify state GST registration & e-way thresholds (NEEDS PROFESSIONAL REVIEW)." },
  { code: "06", name: "Haryana", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "North", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify local stamp duty & BOCW cess rules for civil contracts (NEEDS PROFESSIONAL REVIEW)." },
  { code: "07", name: "Delhi", type: "ut_with_legislature", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "North", stateComplianceNotes: "NCT of Delhi (UT with Legislature): intra-UT supply uses CGST + SGST. Confirm Delhi e-way & stamp rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "08", name: "Rajasthan", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "West", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify Rajasthan stamp duty on works agreements (NEEDS PROFESSIONAL REVIEW)." },
  { code: "09", name: "Uttar Pradesh", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "North", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify UP intra-state e-way threshold & BOCW cess rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "10", name: "Bihar", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "East", stateComplianceNotes: "State jurisdiction (CGST + SGST). Confirm Bihar intra-state e-way & labour cess rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "11", name: "Sikkim", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "Northeast", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify special registration threshold rules for goods vs services (NEEDS PROFESSIONAL REVIEW)." },
  { code: "12", name: "Arunachal Pradesh", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "Northeast", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify regional GST threshold & local works norms (NEEDS PROFESSIONAL REVIEW)." },
  { code: "13", name: "Nagaland", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: true, region: "Northeast", stateComplianceNotes: "Special Category GST State (lower statutory registration threshold may apply — NEEDS PROFESSIONAL REVIEW)." },
  { code: "14", name: "Manipur", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: true, region: "Northeast", stateComplianceNotes: "Special Category GST State (lower statutory registration threshold may apply — NEEDS PROFESSIONAL REVIEW)." },
  { code: "15", name: "Mizoram", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: true, region: "Northeast", stateComplianceNotes: "Special Category GST State (lower statutory registration threshold may apply — NEEDS PROFESSIONAL REVIEW)." },
  { code: "16", name: "Tripura", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: true, region: "Northeast", stateComplianceNotes: "Special Category GST State (lower statutory registration threshold may apply — NEEDS PROFESSIONAL REVIEW)." },
  { code: "17", name: "Meghalaya", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "Northeast", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify state GST registration & e-way thresholds (NEEDS PROFESSIONAL REVIEW)." },
  { code: "18", name: "Assam", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "Northeast", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify Assam works contract & BOCW rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "19", name: "West Bengal", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "East", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify WB intra-state e-way & professional tax rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "20", name: "Jharkhand", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "East", stateComplianceNotes: "State jurisdiction (CGST + SGST). Confirm state works contract & labour cess rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "21", name: "Odisha", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "East", stateComplianceNotes: "State jurisdiction (CGST + SGST). Confirm Odisha works contract & stamp duty rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "22", name: "Chhattisgarh", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "Central", stateComplianceNotes: "State jurisdiction (CGST + SGST). Confirm state labour cess & e-way norms (NEEDS PROFESSIONAL REVIEW)." },
  { code: "23", name: "Madhya Pradesh", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "Central", stateComplianceNotes: "State jurisdiction (CGST + SGST). Confirm MP intra-state e-way & stamp duty rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "24", name: "Gujarat", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "West", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify Gujarat stamp duty & industrial works norms (NEEDS PROFESSIONAL REVIEW)." },
  { code: "26", name: "Dadra & Nagar Haveli and Daman & Diu", type: "ut_without_legislature", intraTaxLabel: "UTGST", isSpecialCategoryGstState: false, region: "UT", stateComplianceNotes: "Merged UT without Legislature (code 26; legacy 25 normalized here): intra-UT supply uses CGST + UTGST (NEEDS PROFESSIONAL REVIEW)." },
  { code: "27", name: "Maharashtra", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "West", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify Maharashtra Stamp Act, PT & intra-state e-way thresholds (NEEDS PROFESSIONAL REVIEW)." },
  { code: "29", name: "Karnataka", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "South", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify Karnataka Stamp Act, PT & works contract norms (NEEDS PROFESSIONAL REVIEW)." },
  { code: "30", name: "Goa", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "West", stateComplianceNotes: "State jurisdiction (CGST + SGST). Confirm Goa works contract & stamp duty rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "31", name: "Lakshadweep", type: "ut_without_legislature", intraTaxLabel: "UTGST", isSpecialCategoryGstState: false, region: "UT", stateComplianceNotes: "UT without Legislature: intra-UT supply uses CGST + UTGST (NEEDS PROFESSIONAL REVIEW)." },
  { code: "32", name: "Kerala", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "South", stateComplianceNotes: "State jurisdiction (CGST + SGST). Confirm Kerala works contract & stamp rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "33", name: "Tamil Nadu", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "South", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify TN intra-state e-way threshold & BOCW rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "34", name: "Puducherry", type: "ut_with_legislature", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "UT", stateComplianceNotes: "UT with Legislature: intra-UT supply uses CGST + SGST (NEEDS PROFESSIONAL REVIEW)." },
  { code: "35", name: "Andaman & Nicobar Islands", type: "ut_without_legislature", intraTaxLabel: "UTGST", isSpecialCategoryGstState: false, region: "UT", stateComplianceNotes: "UT without Legislature: intra-UT supply uses CGST + UTGST (NEEDS PROFESSIONAL REVIEW)." },
  { code: "36", name: "Telangana", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "South", stateComplianceNotes: "State jurisdiction (CGST + SGST). Verify Telangana stamp duty, PT & BOCW rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "37", name: "Andhra Pradesh", type: "state", intraTaxLabel: "SGST", isSpecialCategoryGstState: false, region: "South", stateComplianceNotes: "State jurisdiction (code 37; legacy 28 normalized here): CGST + SGST. Confirm AP stamp & BOCW rules (NEEDS PROFESSIONAL REVIEW)." },
  { code: "38", name: "Ladakh", type: "ut_without_legislature", intraTaxLabel: "UTGST", isSpecialCategoryGstState: false, region: "UT", stateComplianceNotes: "UT without Legislature: intra-UT supply uses CGST + UTGST (NEEDS PROFESSIONAL REVIEW)." },
  { code: "97", name: "Other Territory", type: "other_territory", intraTaxLabel: "UTGST", isSpecialCategoryGstState: false, region: "UT", stateComplianceNotes: "Special GST jurisdiction code 97 (territorial waters / other territory — NEEDS PROFESSIONAL REVIEW)." },
];

export type SectorPresetKey =
  | "civil_works_9954"
  | "it_technical_9983"
  | "professional_legal_9982"
  | "logistics_gta_9965"
  | "goods_materials"
  | "custom";

export interface SectorPreset {
  key: SectorPresetKey;
  label: string;
  sacOrHsn: string;
  defaultGstRatePercent: GstRatePercent;
  defaultTdsSection: "194C" | "194J_tech" | "194J_prof" | "exempt";
  suggestsBocwCess: boolean;
  suggestsEwayCheck: boolean;
  description: string;
}

export type GstRatePercent = 0 | 5 | 12 | 18 | 28;
export type SupplierGstStatus = "regular" | "composition" | "unregistered";
export type VendorEntityType = "individual_huf" | "company_llp_firm";
export type TdsRegimeOption =
  | "auto"
  | "194C"
  | "194J_tech"
  | "194J_prof"
  | "197_custom"
  | "exempt";

export const SECTOR_PRESETS: readonly SectorPreset[] = [
  {
    key: "civil_works_9954",
    label: "Civil & Construction Works Contract",
    sacOrHsn: "SAC 9954",
    defaultGstRatePercent: 18,
    defaultTdsSection: "194C",
    suggestsBocwCess: true,
    suggestsEwayCheck: true,
    description: "Composite works contracts, civil repairs, structural fabrication, site works.",
  },
  {
    key: "it_technical_9983",
    label: "IT, Software & Technical Services",
    sacOrHsn: "SAC 9983",
    defaultGstRatePercent: 18,
    defaultTdsSection: "194J_tech",
    suggestsBocwCess: false,
    suggestsEwayCheck: false,
    description: "Software development, systems integration, technical support, AMC.",
  },
  {
    key: "professional_legal_9982",
    label: "Legal, Accounting & Professional Consultancy",
    sacOrHsn: "SAC 9982 / 9983",
    defaultGstRatePercent: 18,
    defaultTdsSection: "194J_prof",
    suggestsBocwCess: false,
    suggestsEwayCheck: false,
    description: "Legal counsel, architectural, engineering advisory, chartered consultancy.",
  },
  {
    key: "logistics_gta_9965",
    label: "Logistics, Transport & Freight (GTA)",
    sacOrHsn: "SAC 9965",
    defaultGstRatePercent: 5,
    defaultTdsSection: "194C",
    suggestsBocwCess: false,
    suggestsEwayCheck: true,
    description: "Goods transport agency (5% RCM or 12% forward charge — verify GTA election).",
  },
  {
    key: "goods_materials",
    label: "Industrial Goods & Raw Materials Supply",
    sacOrHsn: "HSN (Goods)",
    defaultGstRatePercent: 18,
    defaultTdsSection: "exempt",
    suggestsBocwCess: false,
    suggestsEwayCheck: true,
    description: "Pure supply of steel, cement, electricals, machinery (check Sec 194Q separately).",
  },
  {
    key: "custom",
    label: "Custom Scope & Rates",
    sacOrHsn: "Custom SAC/HSN",
    defaultGstRatePercent: 18,
    defaultTdsSection: "194C",
    suggestsBocwCess: false,
    suggestsEwayCheck: false,
    description: "Manually select GST slab, TDS section, and optional statutory toggles.",
  },
];

export interface TaxRuleSelectionInput {
  /** Taxable base contract value in INR (converted to integer paise internally). */
  contractValueInr: number;
  buyerStateCode: string;
  providerStateCode: string;
  platformStateCode: string;
  buyerGstin?: string;
  providerGstin?: string;
  sectorPreset: SectorPresetKey;
  gstRatePercent: GstRatePercent;
  supplierGstStatus: SupplierGstStatus;
  reverseChargeMechanism: boolean;
  vendorEntityType: VendorEntityType;
  hasValidPan: boolean;
  tdsRegime: TdsRegimeOption;
  /** Used only when tdsRegime === "197_custom" (0 to 20%). */
  customTdsRatePercent?: number;
  /** Triggers Section 194C TDS even if single contract <= ₹30,000 when FY aggregate > ₹1,00,000. */
  exceedsAnnualAggregateThreshold: boolean;
  /** Platform service fee percentage (default 2%). */
  platformFeePercent: number;
  /** Optional Central ECO TDS under Sec 194O — NEEDS PROFESSIONAL REVIEW (off by default). */
  enableEco194OTds: boolean;
  /** Basis points for Sec 194O (default 10 bps = 0.1%). */
  eco194OBasisPoints?: number;
  /** For Individual/HUF sellers under Sec 194O, threshold is ₹5,00,000 annual gross sales. */
  eco194OExceedsIndividualThreshold?: boolean;
  /** Optional CGST Sec 52 ECO TCS — NEEDS PROFESSIONAL REVIEW (off by default). */
  enableEcoSec52Tcs: boolean;
  /** Basis points for Sec 52 TCS (default 50 bps = 0.5%). */
  ecoSec52BasisPoints?: number;
  /** Optional BOCW 1% Construction Workers Cess — NEEDS PROFESSIONAL REVIEW (off by default). */
  enableBocwCess: boolean;
}

export type SupplyType = "intra_state" | "intra_ut" | "inter_state";

export interface GstSplitPaise {
  supplyType: SupplyType;
  taxLabel: string;
  totalRateBps: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  totalGstPaise: number;
}

export interface ComplianceStepItem {
  stepNumber: number;
  title: string;
  scope: "state" | "central" | "ut" | "combined";
  summary: string;
  amountPaise: number | null;
  reviewStatus: "STANDARD_MATH" | "NEEDS_PROFESSIONAL_REVIEW";
}

export interface TriggeredRuleItem {
  id: string;
  scope: "state" | "central" | "ut";
  authority: string;
  ruleName: string;
  appliedTreatment: string;
  reviewStatus: "STANDARD_MATH" | "NEEDS_PROFESSIONAL_REVIEW";
}

export interface TaxComplianceReport {
  generatedAtIso: string;
  roundingRule: string;
  jurisdictions: {
    buyer: IndiaJurisdiction;
    provider: IndiaJurisdiction;
    platform: IndiaJurisdiction;
  };
  gstinChecks: {
    buyerGstinValid: boolean | null;
    providerGstinValid: boolean | null;
    providerPanValid: boolean | null;
  };
  sector: SectorPreset;
  baseAmountPaise: number;
  contractGst: GstSplitPaise & {
    gstPayableBy: "supplier_forward_charge" | "buyer_rcm" | "not_applicable";
  };
  grossInvoicePaise: number;
  tds: {
    sectionLabel: string;
    rateBps: number;
    amountPaise: number;
    rationale: string;
  };
  eco194O: {
    enabled: boolean;
    rateBps: number;
    amountPaise: number;
    rationale: string;
  };
  ecoSec52Tcs: {
    enabled: boolean;
    split: GstSplitPaise;
    rationale: string;
  };
  bocwCess: {
    enabled: boolean;
    rateBps: number;
    amountPaise: number;
    rationale: string;
  };
  platformFee: {
    rateBps: number;
    feePaise: number;
    gstSplit: GstSplitPaise;
    totalPlatformChargePaise: number;
  };
  totals: {
    /** Amount buyer remits against invoice (Base + Forward GST - Buyer TDS). */
    buyerNetInvoiceRemittancePaise: number;
    /** Statutory tax buyer deposits directly to Government (Buyer TDS + RCM GST if applicable). */
    buyerDirectGovtDepositPaise: number;
    /** Total buyer cash outlay (Invoice remittance + Direct Govt deposit). */
    buyerTotalEconomicOutlayPaise: number;
    /** Estimated net amount to provider after deductions (platform fee + platform GST + TDS + ECO/BOCW). */
    providerEstimatedNetPaise: number;
    /** True if configured deductions exceed gross payable (warning state). */
    deductionsExceedGross: boolean;
  };
  ewayBillRequiredCheck: {
    triggeredCentralThreshold: boolean;
    note: string;
  };
  steps: ComplianceStepItem[];
  triggeredRules: TriggeredRuleItem[];
  reviewFlags: string[];
}

// ---------------------------------------------------------------------------
// Integer-Paise Money Utilities (Rule 7: Zero Floating-Point Money Math)
// ---------------------------------------------------------------------------

/**
 * Converts a finite non-negative rupee figure into integer paise.
 */
export function rupeesToPaise(amountInr: number): number {
  if (!Number.isFinite(amountInr) || amountInr <= 0) return 0;
  return Math.round(amountInr * 100);
}

/**
 * Converts integer paise back to rupees for display only.
 */
export function paiseToRupees(paise: number): number {
  return Math.trunc(paise) / 100;
}

/**
 * Explicit deterministic half-up rounding in integer paise using BigInt.
 * 100 basis points = 1.00% (e.g., 18% = 1800 bps, 0.1% = 10 bps, 0.5% = 50 bps).
 */
export function applyBasisPointsPaise(amountPaise: number, basisPoints: number): number {
  const safePaise = Math.max(0, Math.trunc(amountPaise));
  const safeBps = Math.max(0, Math.trunc(basisPoints));
  if (safePaise === 0 || safeBps === 0) return 0;
  const numerator = BigInt(safePaise) * BigInt(safeBps);
  const rounded = (numerator + 5000n) / 10000n;
  return Number(rounded);
}

/**
 * Formats integer paise in Indian numbering format (e.g. ₹1,25,000.50).
 */
export function formatPaiseInr(paise: number, alwaysShowDecimals = false): string {
  const isNegative = paise < 0;
  const absPaise = Math.abs(Math.trunc(paise));
  const rupees = Math.floor(absPaise / 100);
  const remPaise = absPaise % 100;
  const rupeePart = rupees.toLocaleString("en-IN");
  const prefix = isNegative ? "-₹" : "₹";
  if (!alwaysShowDecimals && remPaise === 0) {
    return `${prefix}${rupeePart}`;
  }
  return `${prefix}${rupeePart}.${String(remPaise).padStart(2, "0")}`;
}

export function normalizeStateCode(code: string | undefined | null): string {
  const trimmed = (code || "").trim();
  if (trimmed === "25") return "26"; // Legacy Daman & Diu merged into 26
  if (trimmed === "28") return "37"; // Legacy Andhra Pradesh -> 37
  const exists = INDIA_JURISDICTIONS.some((j) => j.code === trimmed);
  return exists ? trimmed : "29"; // Default Karnataka if invalid
}

export function getJurisdictionByCode(code: string): IndiaJurisdiction {
  const normalized = normalizeStateCode(code);
  return (
    INDIA_JURISDICTIONS.find((j) => j.code === normalized) ??
    INDIA_JURISDICTIONS.find((j) => j.code === "29")!
  );
}

export function getSectorPreset(key: SectorPresetKey): SectorPreset {
  return SECTOR_PRESETS.find((s) => s.key === key) ?? SECTOR_PRESETS[0];
}

/**
 * Computes exact integer-paise GST split (CGST + SGST, CGST + UTGST, or IGST).
 * Guarantees cgstPaise + sgstPaise + utgstPaise + igstPaise === totalGstPaise.
 */
export function computeGstSplitPaise(
  basePaise: number,
  supplierStateCode: string,
  recipientStateCode: string,
  totalRateBps: number
): GstSplitPaise {
  const supplier = getJurisdictionByCode(supplierStateCode);
  const recipient = getJurisdictionByCode(recipientStateCode);
  const isSameJurisdiction = supplier.code === recipient.code;
  const totalGstPaise = applyBasisPointsPaise(basePaise, totalRateBps);

  if (!isSameJurisdiction) {
    return {
      supplyType: "inter_state",
      taxLabel: `IGST (${(totalRateBps / 100).toFixed(totalRateBps % 100 === 0 ? 0 : 2)}%)`,
      totalRateBps,
      cgstPaise: 0,
      sgstPaise: 0,
      utgstPaise: 0,
      igstPaise: totalGstPaise,
      totalGstPaise,
    };
  }

  const halfRateDisplay = (totalRateBps / 200).toFixed((totalRateBps / 2) % 100 === 0 ? 0 : 2);
  const cgstPaise = Math.floor(totalGstPaise / 2);
  const secondHalfPaise = totalGstPaise - cgstPaise;

  if (supplier.intraTaxLabel === "UTGST") {
    return {
      supplyType: "intra_ut",
      taxLabel: `CGST ${halfRateDisplay}% + UTGST ${halfRateDisplay}%`,
      totalRateBps,
      cgstPaise,
      sgstPaise: 0,
      utgstPaise: secondHalfPaise,
      igstPaise: 0,
      totalGstPaise,
    };
  }

  return {
    supplyType: "intra_state",
    taxLabel: `CGST ${halfRateDisplay}% + SGST ${halfRateDisplay}%`,
    totalRateBps,
    cgstPaise,
    sgstPaise: secondHalfPaise,
    utgstPaise: 0,
    igstPaise: 0,
    totalGstPaise,
  };
}

/**
 * Auto-detects state code & entity category from a 15-character GSTIN if valid.
 */
export function extractFromGstin(rawGstin: string): {
  isValid: boolean;
  stateCode?: string;
  entityType?: VendorEntityType;
  pan?: string;
  error?: string;
} {
  if (!rawGstin.trim()) return { isValid: false };
  const result = validateGSTIN(rawGstin);
  if (!result.stateCode) {
    return { isValid: false, error: result.error };
  }
  const normalizedCode = normalizeStateCode(result.stateCode);
  const entityType: VendorEntityType =
    result.entityCategory === "individual" ? "individual_huf" : "company_llp_firm";
  return {
    isValid: result.isValid,
    stateCode: normalizedCode,
    entityType,
    pan: result.pan,
    error: result.error,
  };
}

/**
 * Computes the complete State-Wise + Central (Federal) Tax & Procurement Compliance Report.
 */
export function calculateIndiaTaxComplianceReport(
  input: TaxRuleSelectionInput
): TaxComplianceReport {
  const buyer = getJurisdictionByCode(input.buyerStateCode);
  const provider = getJurisdictionByCode(input.providerStateCode);
  const platform = getJurisdictionByCode(input.platformStateCode);
  const sector = getSectorPreset(input.sectorPreset);

  const buyerGstinValid = input.buyerGstin?.trim()
    ? validateGSTIN(input.buyerGstin).isValid
    : null;
  const providerGstinRes = input.providerGstin?.trim()
    ? validateGSTIN(input.providerGstin)
    : null;
  const providerGstinValid = providerGstinRes ? providerGstinRes.isValid : null;
  const providerPanValid = providerGstinRes?.pan
    ? validatePAN(providerGstinRes.pan).isValid
    : input.hasValidPan;

  const baseAmountPaise = rupeesToPaise(input.contractValueInr);

  // 1. Contract GST Calculation (Place of Supply: Provider State vs. Buyer State)
  const effectiveGstBps =
    input.supplierGstStatus === "regular"
      ? Math.round(input.gstRatePercent * 100)
      : 0;

  const rawContractGst = computeGstSplitPaise(
    baseAmountPaise,
    provider.code,
    buyer.code,
    effectiveGstBps
  );

  const gstPayableBy: "supplier_forward_charge" | "buyer_rcm" | "not_applicable" =
    effectiveGstBps === 0
      ? "not_applicable"
      : input.reverseChargeMechanism
      ? "buyer_rcm"
      : "supplier_forward_charge";

  const forwardChargeGstPaise =
    gstPayableBy === "supplier_forward_charge" ? rawContractGst.totalGstPaise : 0;
  const rcmGstPaise =
    gstPayableBy === "buyer_rcm" ? rawContractGst.totalGstPaise : 0;

  const grossInvoicePaise = baseAmountPaise + forwardChargeGstPaise;

  // 2. Central Income Tax TDS (Sec 194C / 194J / 206AA / 197)
  // Note: TDS is computed on the taxable base value (excluding GST indicated separately on invoice).
  const resolvedRegime =
    input.tdsRegime === "auto" ? sector.defaultTdsSection : input.tdsRegime;

  const singleThresholdPaise = rupeesToPaise(30_000);
  let tdsSectionLabel = "Not Applicable";
  let tdsRateBps = 0;
  let tdsRationale = "TDS marked exempt / not applicable for this contract selection.";

  if (resolvedRegime === "exempt") {
    tdsSectionLabel = "No TDS Selected";
    tdsRateBps = 0;
    tdsRationale =
      sector.key === "goods_materials"
        ? "Pure goods supply selected (Sec 194C/194J not applied; verify Sec 194Q threshold separately — NEEDS PROFESSIONAL REVIEW)."
        : "TDS manually set to exempt.";
  } else if (resolvedRegime === "197_custom") {
    const customPct = Math.max(0, Math.min(20, Number(input.customTdsRatePercent) || 0));
    tdsSectionLabel = "Sec 197 (Lower/Nil Cert)";
    tdsRateBps = Math.round(customPct * 100);
    tdsRationale = `Custom rate of ${customPct}% applied based on user-selected Section 197 certificate (verify original certificate validity).`;
  } else if (resolvedRegime === "194C") {
    const belowThreshold =
      baseAmountPaise <= singleThresholdPaise && !input.exceedsAnnualAggregateThreshold;
    if (belowThreshold) {
      tdsSectionLabel = "Sec 194C (Threshold Exempt)";
      tdsRateBps = 0;
      tdsRationale =
        "Single contract ≤ ₹30,000 and FY aggregate ≤ ₹1,00,000: 0% TDS under Section 194C.";
    } else if (!input.hasValidPan) {
      tdsSectionLabel = "Sec 194C + Sec 206AA (No PAN)";
      tdsRateBps = 2000;
      tdsRationale =
        "No valid PAN supplied: higher 20% rate applied under Section 206AA (NEEDS PROFESSIONAL REVIEW).";
    } else {
      tdsSectionLabel = "Sec 194C (Works Contract)";
      tdsRateBps = input.vendorEntityType === "individual_huf" ? 100 : 200;
      tdsRationale =
        input.vendorEntityType === "individual_huf"
          ? "1% TDS for Individual/HUF contractor under Section 194C."
          : "2% TDS for Company/LLP/Firm contractor under Section 194C.";
    }
  } else if (resolvedRegime === "194J_tech" || resolvedRegime === "194J_prof") {
    const belowThreshold = baseAmountPaise <= singleThresholdPaise;
    if (belowThreshold) {
      tdsSectionLabel =
        resolvedRegime === "194J_tech"
          ? "Sec 194J(a) (Threshold Exempt)"
          : "Sec 194J(b) (Threshold Exempt)";
      tdsRateBps = 0;
      tdsRationale =
        "Base value ≤ ₹30,000 (confirm current FY Sec 194J threshold with CA — NEEDS PROFESSIONAL REVIEW).";
    } else if (!input.hasValidPan) {
      tdsSectionLabel = "Sec 194J + Sec 206AA (No PAN)";
      tdsRateBps = 2000;
      tdsRationale =
        "No valid PAN supplied: higher 20% rate applied under Section 206AA (NEEDS PROFESSIONAL REVIEW).";
    } else if (resolvedRegime === "194J_tech") {
      tdsSectionLabel = "Sec 194J(a) (Technical)";
      tdsRateBps = 200;
      tdsRationale = "2% TDS for technical services under Section 194J(a).";
    } else {
      tdsSectionLabel = "Sec 194J(b) (Professional)";
      tdsRateBps = 1000;
      tdsRationale = "10% TDS for legal/professional consultancy under Section 194J(b).";
    }
  }

  const tdsPaise = applyBasisPointsPaise(baseAmountPaise, tdsRateBps);

  // 3. Optional Central E-Commerce Operator (ECO) TDS — Section 194O (NEEDS PROFESSIONAL REVIEW)
  const eco194OConfiguredBps = Math.max(0, Math.min(500, Math.trunc(input.eco194OBasisPoints ?? 10)));
  const eco194OExemptIndividual =
    input.vendorEntityType === "individual_huf" &&
    input.hasValidPan &&
    !input.eco194OExceedsIndividualThreshold &&
    baseAmountPaise <= rupeesToPaise(5_00_000);

  let eco194ORateBps = 0;
  let eco194OPaise = 0;
  let eco194ORationale =
    "Disabled (NEEDS PROFESSIONAL REVIEW: confirm with CA whether OmniBid qualifies as an ECO under Section 194O).";

  if (input.enableEco194OTds) {
    if (eco194OExemptIndividual) {
      eco194ORationale =
        "Enabled, but Individual/HUF with valid PAN and annual gross sales ≤ ₹5,00,000 qualifies for Sec 194O threshold exemption (NEEDS PROFESSIONAL REVIEW).";
    } else {
      eco194ORateBps = input.hasValidPan ? eco194OConfiguredBps : 500; // 5% without PAN under 206AA proviso for 194O
      eco194OPaise = applyBasisPointsPaise(baseAmountPaise, eco194ORateBps);
      eco194ORationale = input.hasValidPan
        ? `ECO TDS modeled at ${(eco194ORateBps / 100).toFixed(2)}% on gross taxable value (NEEDS PROFESSIONAL REVIEW — verify interaction with Sec 194C/194J to avoid double deduction).`
        : "No PAN provided: Sec 194O modeled at 5% under Sec 206AA proviso (NEEDS PROFESSIONAL REVIEW).";
    }
  }

  // 4. Optional Central CGST Section 52 ECO TCS (NEEDS PROFESSIONAL REVIEW)
  const ecoSec52ConfiguredBps = Math.max(0, Math.min(200, Math.trunc(input.ecoSec52BasisPoints ?? 50)));
  const ecoSec52ActiveBps =
    input.enableEcoSec52Tcs && input.supplierGstStatus === "regular"
      ? ecoSec52ConfiguredBps
      : 0;
  const ecoSec52Split = computeGstSplitPaise(
    baseAmountPaise,
    provider.code,
    buyer.code,
    ecoSec52ActiveBps
  );
  const ecoSec52Rationale = !input.enableEcoSec52Tcs
    ? "Disabled (NEEDS PROFESSIONAL REVIEW: confirm whether OmniBid collects consideration on behalf of suppliers under CGST Sec 52)."
    : input.supplierGstStatus !== "regular"
    ? "Enabled, but supplier is not a regular GST taxable person — verify Sec 52 applicability with CA (NEEDS PROFESSIONAL REVIEW)."
    : `Modeled at ${(ecoSec52ActiveBps / 100).toFixed(2)}% net taxable value (${ecoSec52Split.taxLabel}) — NEEDS PROFESSIONAL REVIEW.`;

  // 5. Optional State-Administered BOCW Labour Cess (1% on Construction Works — NEEDS PROFESSIONAL REVIEW)
  const bocwRateBps = input.enableBocwCess ? 100 : 0;
  const bocwCessPaise = applyBasisPointsPaise(baseAmountPaise, bocwRateBps);
  const bocwRationale = input.enableBocwCess
    ? `1% BOCW Welfare Cess modeled on construction cost in ${buyer.name} (NEEDS PROFESSIONAL REVIEW — confirm project threshold and state board remittance workflow).`
    : "Disabled (enable only for qualifying civil/construction projects subject to state BOCW Cess).";

  // 6. Platform Fee & 18% GST on Platform Fee (Platform State vs. Provider State)
  const safePlatformFeeBps = Math.max(0, Math.min(2500, Math.round((Number(input.platformFeePercent) || 0) * 100)));
  const platformFeePaise = applyBasisPointsPaise(baseAmountPaise, safePlatformFeeBps);
  const platformFeeGstSplit = computeGstSplitPaise(
    platformFeePaise,
    platform.code,
    provider.code,
    platformFeePaise > 0 ? 1800 : 0
  );
  const totalPlatformChargePaise = platformFeePaise + platformFeeGstSplit.totalGstPaise;

  // 7. Settlement Summary Totals (Strictly Integer Paise)
  const buyerNetInvoiceRemittancePaise = Math.max(0, grossInvoicePaise - tdsPaise);
  const buyerDirectGovtDepositPaise = tdsPaise + rcmGstPaise;
  const buyerTotalEconomicOutlayPaise =
    buyerNetInvoiceRemittancePaise + buyerDirectGovtDepositPaise;

  const totalProviderDeductionsPaise =
    tdsPaise +
    totalPlatformChargePaise +
    eco194OPaise +
    ecoSec52Split.totalGstPaise +
    bocwCessPaise;

  const rawProviderNetPaise = grossInvoicePaise - totalProviderDeductionsPaise;
  const deductionsExceedGross = rawProviderNetPaise < 0;
  const providerEstimatedNetPaise = Math.max(0, rawProviderNetPaise);

  // 8. E-Way Bill Check
  const centralEwayThresholdPaise = rupeesToPaise(50_000);
  const triggeredCentralThreshold =
    sector.suggestsEwayCheck && grossInvoicePaise > centralEwayThresholdPaise;
  const ewayNote = triggeredCentralThreshold
    ? `Consignment value (${formatPaiseInr(grossInvoicePaise)}) exceeds ₹50,000 central E-Way Bill threshold for goods/works movement (${provider.name} → ${buyer.name}). Verify state-specific intra-state exemptions (NEEDS PROFESSIONAL REVIEW).`
    : sector.suggestsEwayCheck
    ? "Value is ≤ ₹50,000 central E-Way Bill threshold; confirm if multiple consignments aggregate above limit."
    : "Pure services contract selected — E-Way Bill typically applies only when physical goods are transported.";

  // 9. Ordered Step-by-Step Report Trail
  const steps: ComplianceStepItem[] = [
    {
      stepNumber: 1,
      title: "Jurisdiction & Place of Supply (State / UT Resolution)",
      scope: rawContractGst.supplyType === "inter_state" ? "central" : provider.intraTaxLabel === "UTGST" ? "ut" : "state",
      summary:
        rawContractGst.supplyType === "inter_state"
          ? `Provider (${provider.code} ${provider.name}) → Buyer (${buyer.code} ${buyer.name}): Inter-State supply under IGST Act.`
          : rawContractGst.supplyType === "intra_ut"
          ? `Provider & Buyer both in ${provider.code} ${provider.name} (UT without Legislature): Intra-UT supply under CGST + UTGST.`
          : `Provider & Buyer both in ${provider.code} ${provider.name}: Intra-State supply under CGST + SGST.`,
      amountPaise: baseAmountPaise,
      reviewStatus: "STANDARD_MATH",
    },
    {
      stepNumber: 2,
      title: "Contract GST & Reverse Charge (RCM) Calculation",
      scope: rawContractGst.supplyType === "inter_state" ? "central" : "combined",
      summary:
        gstPayableBy === "not_applicable"
          ? `Supplier marked "${input.supplierGstStatus}" — ₹0 GST charged on invoice.`
          : gstPayableBy === "buyer_rcm"
          ? `Reverse Charge (RCM) selected: ${rawContractGst.taxLabel} (${formatPaiseInr(rcmGstPaise)}) deposited directly by Buyer to Govt, not added to supplier payout.`
          : `Forward Charge ${rawContractGst.taxLabel} = ${formatPaiseInr(forwardChargeGstPaise)} added to taxable base (${sector.sacOrHsn}).`,
      amountPaise: rawContractGst.totalGstPaise,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    },
    {
      stepNumber: 3,
      title: "Central Direct Tax — Income Tax TDS Deduction",
      scope: "central",
      summary: `${tdsSectionLabel} (${(tdsRateBps / 100).toFixed(2)}%): ${tdsRationale}`,
      amountPaise: tdsPaise,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    },
    {
      stepNumber: 4,
      title: "Platform Fee & GST on Platform Service",
      scope: platformFeeGstSplit.supplyType === "inter_state" ? "central" : "combined",
      summary: `Platform (${platform.code} ${platform.name}) → Provider (${provider.code} ${provider.name}): ${(safePlatformFeeBps / 100).toFixed(2)}% fee (${formatPaiseInr(platformFeePaise)}) + 18% ${platformFeeGstSplit.taxLabel} (${formatPaiseInr(platformFeeGstSplit.totalGstPaise)}).`,
      amountPaise: totalPlatformChargePaise,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    },
    {
      stepNumber: 5,
      title: "Optional ECO (Sec 194O / CGST Sec 52) & State BOCW Levies",
      scope: "combined",
      summary:
        eco194OPaise + ecoSec52Split.totalGstPaise + bocwCessPaise > 0
          ? `ECO 194O: ${formatPaiseInr(eco194OPaise)} · ECO Sec 52 TCS: ${formatPaiseInr(ecoSec52Split.totalGstPaise)} · BOCW Cess: ${formatPaiseInr(bocwCessPaise)}.`
          : "All optional ECO (Sec 194O / Sec 52 TCS) and BOCW Cess deductions are disabled pending CA/legal confirmation.",
      amountPaise: eco194OPaise + ecoSec52Split.totalGstPaise + bocwCessPaise,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    },
    {
      stepNumber: 6,
      title: "Final Integer-Paise Settlement Summary",
      scope: "combined",
      summary: `Buyer Total Outlay: ${formatPaiseInr(buyerTotalEconomicOutlayPaise)} (Invoice: ${formatPaiseInr(buyerNetInvoiceRemittancePaise)} + Direct Govt Tax: ${formatPaiseInr(buyerDirectGovtDepositPaise)}) · Provider Est. Net: ${formatPaiseInr(providerEstimatedNetPaise)}.`,
      amountPaise: providerEstimatedNetPaise,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    },
  ];

  // 10. Triggered State & Central Rules Register
  const triggeredRules: TriggeredRuleItem[] = [
    {
      id: "pos_gst",
      scope: rawContractGst.supplyType === "inter_state" ? "central" : provider.intraTaxLabel === "UTGST" ? "ut" : "state",
      authority: rawContractGst.supplyType === "inter_state" ? "IGST Act, 2017 (Central)" : `CGST Act + ${provider.name} ${provider.intraTaxLabel} Act`,
      ruleName: "Place of Supply & GST Split",
      appliedTreatment:
        gstPayableBy === "not_applicable"
          ? `0% (${input.supplierGstStatus} supplier)`
          : `${rawContractGst.taxLabel} (${gstPayableBy === "buyer_rcm" ? "Buyer RCM" : "Forward Charge"})`,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    },
    {
      id: "it_tds",
      scope: "central",
      authority: "Income Tax Act, 1961 (Central)",
      ruleName: tdsSectionLabel,
      appliedTreatment: `${(tdsRateBps / 100).toFixed(2)}% = ${formatPaiseInr(tdsPaise)} (Form 16A / Challan 281 required if deducted)`,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    },
    {
      id: "platform_gst",
      scope: platformFeeGstSplit.supplyType === "inter_state" ? "central" : platform.intraTaxLabel === "UTGST" ? "ut" : "state",
      authority: "CGST / IGST Rules (Rule 46 Tax Invoice)",
      ruleName: "Platform Service Fee GST (SAC 998599)",
      appliedTreatment: `${platformFeeGstSplit.taxLabel} = ${formatPaiseInr(platformFeeGstSplit.totalGstPaise)}`,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    },
    {
      id: "state_local_notes",
      scope: buyer.type === "ut_without_legislature" ? "ut" : "state",
      authority: `${buyer.name} State / UT Authorities`,
      ruleName: "State Stamp Duty, E-Way & Registration Check",
      appliedTreatment: buyer.stateComplianceNotes,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    },
  ];

  if (input.enableEco194OTds) {
    triggeredRules.push({
      id: "eco_194o",
      scope: "central",
      authority: "Income Tax Act — Section 194O (Central)",
      ruleName: "E-Commerce Operator (ECO) TDS",
      appliedTreatment: `${(eco194ORateBps / 100).toFixed(2)}% = ${formatPaiseInr(eco194OPaise)}`,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    });
  }

  if (input.enableEcoSec52Tcs) {
    triggeredRules.push({
      id: "eco_sec52",
      scope: ecoSec52Split.supplyType === "inter_state" ? "central" : provider.intraTaxLabel === "UTGST" ? "ut" : "state",
      authority: "CGST Act — Section 52 (Central + State/UT)",
      ruleName: "E-Commerce Operator (ECO) GST TCS",
      appliedTreatment: `${ecoSec52Split.taxLabel} = ${formatPaiseInr(ecoSec52Split.totalGstPaise)} (GSTR-8)`,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    });
  }

  if (input.enableBocwCess) {
    triggeredRules.push({
      id: "state_bocw",
      scope: "state",
      authority: `BOCW Cess Act (Administered by ${buyer.name})`,
      ruleName: "Building & Other Construction Workers Cess",
      appliedTreatment: `1.00% = ${formatPaiseInr(bocwCessPaise)}`,
      reviewStatus: "NEEDS_PROFESSIONAL_REVIEW",
    });
  }

  // 11. Explicit Professional Review Gate Flags (Rule 13)
  const reviewFlags: string[] = [
    "NEEDS PROFESSIONAL REVIEW: Confirm with a qualified Indian Chartered Accountant (CA) whether OmniBid's exact payment flow triggers E-Commerce Operator obligations (Income Tax Sec 194O TDS and CGST Sec 52 TCS) and how Sec 194O interacts with Buyer Sec 194C/194J deductions.",
    "NEEDS PROFESSIONAL REVIEW: Confirm exact SAC/HSN classification, GST rate slab, and whether any works contract or GTA service falls under Reverse Charge Mechanism (RCM) or composite vs. pure labour rate notifications.",
    "NEEDS PROFESSIONAL REVIEW: Confirm permitted Razorpay / payment-aggregator funds flow and milestone settlement terms in writing before enabling live automated payout holds or deductions.",
    `NEEDS PROFESSIONAL REVIEW: Verify ${buyer.name} (${buyer.code}) and ${provider.name} (${provider.code}) state-specific stamp duty on contract execution, intra-state E-Way Bill limits, and BOCW construction cess applicability.`,
  ];

  if (provider.isSpecialCategoryGstState || buyer.isSpecialCategoryGstState) {
    reviewFlags.push(
      "NEEDS PROFESSIONAL REVIEW: One or more selected jurisdictions is a Special Category GST State (Nagaland, Manipur, Mizoram, or Tripura) where lower statutory GST registration thresholds may apply."
    );
  }

  return {
    generatedAtIso: new Date().toISOString(),
    roundingRule: "Integer paise (1 INR = 100 paise) with BigInt half-up rounding on basis points; CGST/SGST split preserves exact 1-paisa sum.",
    jurisdictions: { buyer, provider, platform },
    gstinChecks: {
      buyerGstinValid,
      providerGstinValid,
      providerPanValid,
    },
    sector,
    baseAmountPaise,
    contractGst: {
      ...rawContractGst,
      gstPayableBy,
    },
    grossInvoicePaise,
    tds: {
      sectionLabel: tdsSectionLabel,
      rateBps: tdsRateBps,
      amountPaise: tdsPaise,
      rationale: tdsRationale,
    },
    eco194O: {
      enabled: input.enableEco194OTds,
      rateBps: eco194ORateBps,
      amountPaise: eco194OPaise,
      rationale: eco194ORationale,
    },
    ecoSec52Tcs: {
      enabled: input.enableEcoSec52Tcs,
      split: ecoSec52Split,
      rationale: ecoSec52Rationale,
    },
    bocwCess: {
      enabled: input.enableBocwCess,
      rateBps: bocwRateBps,
      amountPaise: bocwCessPaise,
      rationale: bocwRationale,
    },
    platformFee: {
      rateBps: safePlatformFeeBps,
      feePaise: platformFeePaise,
      gstSplit: platformFeeGstSplit,
      totalPlatformChargePaise,
    },
    totals: {
      buyerNetInvoiceRemittancePaise,
      buyerDirectGovtDepositPaise,
      buyerTotalEconomicOutlayPaise,
      providerEstimatedNetPaise,
      deductionsExceedGross,
    },
    ewayBillRequiredCheck: {
      triggeredCentralThreshold,
      note: ewayNote,
    },
    steps,
    triggeredRules,
    reviewFlags,
  };
}

/**
 * Formats the complete calculated report as a structured plain-text summary for export or CA review.
 */
export function formatTaxReportAsText(report: TaxComplianceReport): string {
  const lines: string[] = [
    "OMNIBID INDIA — STATE-WISE & CENTRAL (FEDERAL) COMPLIANCE REPORT",
    "STATUS: ESTIMATION MODEL — ALL TAX & LEGAL RULES REQUIRE CA / LEGAL REVIEW",
    "------------------------------------------------------------------------",
    `Buyer Jurisdiction:    [${report.jurisdictions.buyer.code}] ${report.jurisdictions.buyer.name}`,
    `Provider Jurisdiction: [${report.jurisdictions.provider.code}] ${report.jurisdictions.provider.name}`,
    `Platform Jurisdiction: [${report.jurisdictions.platform.code}] ${report.jurisdictions.platform.name}`,
    `Scope / Code:          ${report.sector.label} (${report.sector.sacOrHsn})`,
    `Rounding Method:       ${report.roundingRule}`,
    "",
    "STEP-BY-STEP CALCULATION BREAKDOWN:",
    ...report.steps.map(
      (s) =>
        `Step ${s.stepNumber}. ${s.title} [${s.scope.toUpperCase()} | ${s.reviewStatus}]\n   ${s.summary}`
    ),
    "",
    "FINANCIAL LEDGER (INTEGER-PAISE ACCURATE):",
    `  Taxable Base Value:            ${formatPaiseInr(report.baseAmountPaise, true)}`,
    `  Contract GST (${report.contractGst.taxLabel}): ${formatPaiseInr(report.contractGst.totalGstPaise, true)} (${report.contractGst.gstPayableBy})`,
    `    - CGST:                      ${formatPaiseInr(report.contractGst.cgstPaise, true)}`,
    `    - SGST:                      ${formatPaiseInr(report.contractGst.sgstPaise, true)}`,
    `    - UTGST:                     ${formatPaiseInr(report.contractGst.utgstPaise, true)}`,
    `    - IGST:                      ${formatPaiseInr(report.contractGst.igstPaise, true)}`,
    `  Gross Invoice Value:           ${formatPaiseInr(report.grossInvoicePaise, true)}`,
    `  Central TDS (${report.tds.sectionLabel}): -${formatPaiseInr(report.tds.amountPaise, true)}`,
    `  Platform Fee (${(report.platformFee.rateBps / 100).toFixed(2)}%):          -${formatPaiseInr(report.platformFee.feePaise, true)}`,
    `  Platform Fee GST (${report.platformFee.gstSplit.taxLabel}): -${formatPaiseInr(report.platformFee.gstSplit.totalGstPaise, true)}`,
    `  ECO Sec 194O TDS:              -${formatPaiseInr(report.eco194O.amountPaise, true)}`,
    `  ECO CGST Sec 52 TCS:           -${formatPaiseInr(report.ecoSec52Tcs.split.totalGstPaise, true)}`,
    `  State BOCW Cess (1%):          -${formatPaiseInr(report.bocwCess.amountPaise, true)}`,
    "------------------------------------------------------------------------",
    `  Buyer Invoice Remittance:      ${formatPaiseInr(report.totals.buyerNetInvoiceRemittancePaise, true)}`,
    `  Buyer Direct Govt Deposit:     ${formatPaiseInr(report.totals.buyerDirectGovtDepositPaise, true)}`,
    `  Buyer Total Outlay:            ${formatPaiseInr(report.totals.buyerTotalEconomicOutlayPaise, true)}`,
    `  Provider Estimated Net:        ${formatPaiseInr(report.totals.providerEstimatedNetPaise, true)}`,
    "",
    "E-WAY BILL CHECK:",
    `  ${report.ewayBillRequiredCheck.note}`,
    "",
    "ITEMS FLAGGED 'NEEDS PROFESSIONAL REVIEW':",
    ...report.reviewFlags.map((flag, i) => `  ${i + 1}. ${flag}`),
  ];
  return lines.join("\n");
}
