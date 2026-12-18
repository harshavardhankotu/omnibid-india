/**
 * Canonical GSTIN Validation, Jurisdiction Place-of-Supply, Section 194C/194J TDS
 * & Integer-Paise Escrow Breakdown Engine for OmniBid India.
 *
 * SAFETY & COMPLIANCE NOTICE:
 * - All monetary math strictly uses integer paise (1 INR = 100 paise) with
 *   deterministic BigInt half-up rounding to prevent floating-point drift.
 * - Statutory rates, thresholds, Sec 206AA fallbacks, and SAC classifications are
 *   estimation defaults (NEEDS PROFESSIONAL REVIEW by a qualified Indian CA before
 *   live statutory GST/TDS filings).
 */

export const TAX_RULE_VERSION = "IN-FY2026-27-v1";
export const TAX_PROFESSIONAL_REVIEW_DISCLAIMER =
  "Estimated GST (CGST/SGST/UTGST/IGST) and Income Tax TDS (Sec 194C/194J/206AA) figures only — NEEDS PROFESSIONAL REVIEW by a qualified Chartered Accountant prior to statutory filing.";

export const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export const GSTIN_STATE_CODES: Record<string, string> = {
  "01": "Jammu & Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "25": "Daman and Diu",
  "26": "Dadra and Nagar Haveli",
  "27": "Maharashtra",
  "28": "Andhra Pradesh (Old)",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman & Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
  "97": "Other Territory",
  "99": "Centre Jurisdiction",
};

/** Union Territories without Legislature use CGST + UTGST instead of CGST + SGST */
export const UT_WITHOUT_LEGISLATURE_CODES = new Set(["04", "25", "26", "31", "35", "38", "97"]);

export const PAN_ENTITY_TYPES: Record<string, string> = {
  P: "Individual / Proprietor / HUF",
  C: "Company",
  H: "Hindu Undivided Family (HUF)",
  F: "Firm / Limited Liability Partnership (LLP)",
  A: "Association of Persons (AOP)",
  T: "Trust",
  B: "Body of Individuals (BOI)",
  L: "Local Authority",
  J: "Artificial Juridical Person",
  G: "Government Entity",
};

export interface TaxRulesConfig {
  ruleVersion: string;
  platformFeeBps: number; // default 200 (2.00%)
  platformGstRateBps: number; // default 1800 (18.00% on SAC 998599)
  defaultContractGstRateBps: number; // default 1800 (18.00%)
  logisticsGstRateBps: number; // default 500 (5.00% GTA)
  tdsSingleContractThresholdPaise: number; // default 3_000_000 (₹30,000)
  tds194CIndividualBps: number; // default 100 (1.00%)
  tds194CCompanyBps: number; // default 200 (2.00%)
  tds194JTechBps: number; // default 200 (2.00%)
  tds194JProfBps: number; // default 1000 (10.00%)
  tds206AANoPanBps: number; // default 2000 (20.00%)
}

export const DEFAULT_TAX_RULES_CONFIG: TaxRulesConfig = {
  ruleVersion: TAX_RULE_VERSION,
  platformFeeBps: 200,
  platformGstRateBps: 1800,
  defaultContractGstRateBps: 1800,
  logisticsGstRateBps: 500,
  tdsSingleContractThresholdPaise: 3_000_000,
  tds194CIndividualBps: 100,
  tds194CCompanyBps: 200,
  tds194JTechBps: 200,
  tds194JProfBps: 1000,
  tds206AANoPanBps: 2000,
};

export function rupeesToPaise(amountInr: number): number {
  if (!Number.isFinite(amountInr) || amountInr <= 0) return 0;
  return Math.round(amountInr * 100);
}

export function paiseToRupees(paise: number): number {
  return Math.trunc(paise) / 100;
}

export function applyBasisPointsPaise(amountPaise: number, basisPoints: number): number {
  const safePaise = Math.max(0, Math.trunc(amountPaise));
  const safeBps = Math.max(0, Math.trunc(basisPoints));
  if (safePaise === 0 || safeBps === 0) return 0;
  const rounded = (BigInt(safePaise) * BigInt(safeBps) + 5000n) / 10000n;
  return Number(rounded);
}

export function normalizeGstStateCode(code: string | undefined | null, fallback = "29"): string {
  const clean = (code || "").trim();
  if (clean === "25") return "26"; // Legacy Daman & Diu merged into 26
  if (clean === "28") return "37"; // Legacy Andhra Pradesh -> 37
  return GSTIN_STATE_CODES[clean] ? clean : fallback;
}

export type GstSupplyType = "intra_state" | "intra_ut" | "inter_state";
export type GstTaxType = "CGST_SGST" | "CGST_UTGST" | "IGST";

export interface UnifiedGstSplit {
  supplyType: GstSupplyType;
  taxType: GstTaxType;
  isInterState: boolean;
  isUtgst: boolean;
  rateBps: number;
  cgstPaise: number;
  sgstPaise: number;
  utgstPaise: number;
  igstPaise: number;
  totalGstPaise: number;
}

/**
 * Computes exact integer-paise GST split preserving:
 * cgstPaise + sgstPaise + utgstPaise + igstPaise === totalGstPaise
 */
export function calculateGstSplitPaise(params: {
  baseAmountPaise: number;
  supplierStateCode?: string | null;
  recipientStateCode?: string | null;
  forceInterState?: boolean;
  rateBps?: number;
}): UnifiedGstSplit {
  const rateBps = Math.max(0, Math.trunc(params.rateBps ?? DEFAULT_TAX_RULES_CONFIG.defaultContractGstRateBps));
  const supplierCode = normalizeGstStateCode(params.supplierStateCode, "29");
  const recipientCode = normalizeGstStateCode(params.recipientStateCode, supplierCode);
  const isInterState =
    typeof params.forceInterState === "boolean"
      ? params.forceInterState
      : supplierCode !== recipientCode;

  const totalGstPaise = applyBasisPointsPaise(params.baseAmountPaise, rateBps);

  if (isInterState) {
    return {
      supplyType: "inter_state",
      taxType: "IGST",
      isInterState: true,
      isUtgst: false,
      rateBps,
      cgstPaise: 0,
      sgstPaise: 0,
      utgstPaise: 0,
      igstPaise: totalGstPaise,
      totalGstPaise,
    };
  }

  const cgstPaise = Math.floor(totalGstPaise / 2);
  const remainderHalfPaise = totalGstPaise - cgstPaise;
  const isUtgst = UT_WITHOUT_LEGISLATURE_CODES.has(supplierCode);

  return {
    supplyType: isUtgst ? "intra_ut" : "intra_state",
    taxType: isUtgst ? "CGST_UTGST" : "CGST_SGST",
    isInterState: false,
    isUtgst,
    rateBps,
    cgstPaise,
    sgstPaise: isUtgst ? 0 : remainderHalfPaise,
    utgstPaise: isUtgst ? remainderHalfPaise : 0,
    igstPaise: 0,
    totalGstPaise,
  };
}

/**
 * Computes the 15th checksum character using standard GSTN Mod-36 algorithm.
 * Multipliers alternate: 1, 2, 1, 2... from left to right across first 14 characters.
 */
export function calculateGstinChecksum(first14Chars: string): string {
  if (!first14Chars || first14Chars.length !== 14) {
    throw new Error("First 14 characters required for GSTIN checksum calculation");
  }

  const clean = first14Chars.toUpperCase();
  let sum = 0;

  for (let i = 0; i < 14; i++) {
    const codePoint = GSTIN_CHARS.indexOf(clean[i]);
    if (codePoint === -1) {
      throw new Error(`Invalid character '${clean[i]}' in GSTIN at index ${i}`);
    }
    const factor = i % 2 === 0 ? 1 : 2;
    const product = codePoint * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }

  const remainder = sum % 36;
  const checkCodePoint = (36 - remainder) % 36;
  return GSTIN_CHARS[checkCodePoint];
}

export function calculateGstinChecksumAlt(first14Chars: string): string {
  const clean = first14Chars.toUpperCase();
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const codePoint = GSTIN_CHARS.indexOf(clean[i]);
    if (codePoint === -1) return "";
    const factor = (14 - i) % 2 === 0 ? 2 : 1;
    const product = codePoint * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const remainder = sum % 36;
  const checkCodePoint = (36 - remainder) % 36;
  return GSTIN_CHARS[checkCodePoint];
}

export interface GstinValidationResult {
  isValid: boolean;
  gstin?: string;
  stateCode?: string;
  stateName?: string;
  pan?: string;
  entityType?: string;
  entityCategory?: "individual" | "company" | "other";
  tdsRate: number; // 0.01 (1%) or 0.02 (2%) under Section 194C
  error?: string;
}

export function validateGSTIN(rawGstin: string): GstinValidationResult {
  if (!rawGstin || typeof rawGstin !== "string") {
    return { isValid: false, tdsRate: 0.02, error: "GSTIN is required" };
  }

  const gstin = rawGstin.trim().toUpperCase();

  if (gstin.length !== 15) {
    return {
      isValid: false,
      tdsRate: 0.02,
      error: `GSTIN must be exactly 15 characters (got ${gstin.length})`,
    };
  }

  const gstinRegex = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
  if (!gstinRegex.test(gstin)) {
    return {
      isValid: false,
      tdsRate: 0.02,
      error:
        "GSTIN format is invalid (expected 2-digit state code, 10-char PAN, 1-char entity, 'Z', 1-char checksum)",
    };
  }

  const stateCode = gstin.substring(0, 2);
  const stateName = GSTIN_STATE_CODES[stateCode];
  if (!stateName) {
    return {
      isValid: false,
      tdsRate: 0.02,
      error: `Invalid state code '${stateCode}' in GSTIN`,
    };
  }

  const pan = gstin.substring(2, 12);
  const fourthChar = pan.charAt(3);
  const entityType = PAN_ENTITY_TYPES[fourthChar] || "Other Legal Entity";
  const isIndividual = fourthChar === "P" || fourthChar === "H";
  const entityCategory: "individual" | "company" | "other" = isIndividual
    ? "individual"
    : fourthChar === "C" || fourthChar === "F"
      ? "company"
      : "other";

  const tdsRate = isIndividual ? 0.01 : 0.02;

  const expectedCheck1 = calculateGstinChecksum(gstin.substring(0, 14));
  const expectedCheck2 = calculateGstinChecksumAlt(gstin.substring(0, 14));
  const actualCheck = gstin.charAt(14);

  if (actualCheck !== expectedCheck1 && actualCheck !== expectedCheck2) {
    return {
      isValid: false,
      gstin,
      stateCode,
      stateName,
      pan,
      entityType,
      entityCategory,
      tdsRate,
      error: `Checksum digit mismatch: expected '${expectedCheck1}', found '${actualCheck}'`,
    };
  }

  return {
    isValid: true,
    gstin,
    stateCode,
    stateName,
    pan,
    entityType,
    entityCategory,
    tdsRate,
  };
}

export function validatePAN(rawPan: string): {
  isValid: boolean;
  pan?: string;
  fourthChar?: string;
  entityType?: string;
  entityCategory?: "individual" | "company" | "other";
  tdsRate: number;
  error?: string;
} {
  if (!rawPan || typeof rawPan !== "string") {
    return { isValid: false, tdsRate: 0.02, error: "PAN is required" };
  }

  const pan = rawPan.trim().toUpperCase();
  const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
  if (!panRegex.test(pan)) {
    return { isValid: false, tdsRate: 0.02, error: "Invalid PAN format (expected 5 letters, 4 digits, 1 letter)" };
  }

  const fourthChar = pan.charAt(3);
  const entityType = PAN_ENTITY_TYPES[fourthChar] || "Other Entity";
  const isIndividual = fourthChar === "P" || fourthChar === "H";
  const entityCategory: "individual" | "company" | "other" = isIndividual
    ? "individual"
    : fourthChar === "C" || fourthChar === "F"
      ? "company"
      : "other";
  const tdsRate = isIndividual ? 0.01 : 0.02;

  return {
    isValid: true,
    pan,
    fourthChar,
    entityType,
    entityCategory,
    tdsRate,
  };
}

export interface UnifiedTdsInput {
  bidAmountInr: number;
  sector?: string | null;
  vendorEntityType?: string | null;
  gstinOrPan?: string | null;
  hasValidPan?: boolean; // explicit Sec 206AA signal if caller explicitly knows PAN is missing/inoperative
  exceedsAnnualAggregateThreshold?: boolean;
  taxRules?: Partial<TaxRulesConfig>;
}

export interface UnifiedTdsResult {
  section: "194C" | "194J";
  tdsRateBps: number;
  tdsRate: number;
  tdsPaise: number;
  tdsAmountInr: number;
  exemptByThreshold: boolean;
  applied206AA: boolean;
  entityCategory: "individual" | "company" | "other";
  rationale: string;
}

/**
 * Single authoritative TDS calculation in integer paise.
 */
export function calculateUnifiedTds(input: UnifiedTdsInput): UnifiedTdsResult {
  const cfg: TaxRulesConfig = { ...DEFAULT_TAX_RULES_CONFIG, ...(input.taxRules || {}) };
  const bidPaise = rupeesToPaise(input.bidAmountInr);
  const normalizedSector = (input.sector || "Construction").toLowerCase();

  let entityCategory: "individual" | "company" | "other" =
    input.vendorEntityType === "individual" || input.vendorEntityType === "huf"
      ? "individual"
      : input.vendorEntityType === "company" || input.vendorEntityType === "llp"
        ? "company"
        : "company";

  let panDetected = false;
  if (input.gstinOrPan && typeof input.gstinOrPan === "string") {
    const clean = input.gstinOrPan.trim().toUpperCase();
    if (clean.length === 15) {
      const g = validateGSTIN(clean);
      if (g.entityCategory) entityCategory = g.entityCategory;
      if (g.isValid && g.pan) panDetected = true;
    } else if (clean.length === 10) {
      const p = validatePAN(clean);
      if (p.entityCategory) entityCategory = p.entityCategory;
      if (p.isValid) panDetected = true;
    }
  }

  const isConstruction =
    normalizedSector.includes("construct") ||
    normalizedSector.includes("civil") ||
    normalizedSector.includes("infra") ||
    normalizedSector.includes("logistics") ||
    normalizedSector.includes("transport");
  const isLegalOrProf = normalizedSector.includes("legal") || normalizedSector.includes("audit") || normalizedSector.includes("consult");
  const section: "194C" | "194J" = isConstruction ? "194C" : "194J";

  const belowThreshold =
    bidPaise <= cfg.tdsSingleContractThresholdPaise && !input.exceedsAnnualAggregateThreshold;
  if (belowThreshold) {
    return {
      section,
      tdsRateBps: 0,
      tdsRate: 0,
      tdsPaise: 0,
      tdsAmountInr: 0,
      exemptByThreshold: true,
      applied206AA: false,
      entityCategory,
      rationale: "Single contract ≤ ₹30,000 and FY aggregate not exceeded: 0% TDS.",
    };
  }

  // Only enforce 20% Sec 206AA when caller explicitly passes hasValidPan === false
  if (input.hasValidPan === false && !panDetected) {
    const tdsPaise = applyBasisPointsPaise(bidPaise, cfg.tds206AANoPanBps);
    return {
      section,
      tdsRateBps: cfg.tds206AANoPanBps,
      tdsRate: cfg.tds206AANoPanBps / 10000,
      tdsPaise,
      tdsAmountInr: tdsPaise / 100,
      exemptByThreshold: false,
      applied206AA: true,
      entityCategory,
      rationale: "PAN missing or invalid: 20% higher TDS applied under Section 206AA (NEEDS PROFESSIONAL REVIEW).",
    };
  }

  let rateBps: number;
  let rationale: string;
  if (section === "194C") {
    rateBps = entityCategory === "individual" ? cfg.tds194CIndividualBps : cfg.tds194CCompanyBps;
    rationale =
      entityCategory === "individual"
        ? "1% TDS under Section 194C for Individual/HUF contractor."
        : "2% TDS under Section 194C for Company/LLP/Other entity.";
  } else if (isLegalOrProf) {
    rateBps = cfg.tds194JProfBps;
    rationale = "10% TDS under Section 194J(b) for legal/professional consultancy.";
  } else {
    rateBps = cfg.tds194JTechBps;
    rationale = "2% TDS under Section 194J(a) for technical/IT services.";
  }

  const tdsPaise = applyBasisPointsPaise(bidPaise, rateBps);
  return {
    section,
    tdsRateBps: rateBps,
    tdsRate: rateBps / 10000,
    tdsPaise,
    tdsAmountInr: tdsPaise / 100,
    exemptByThreshold: false,
    applied206AA: false,
    entityCategory,
    rationale,
  };
}

export interface UnifiedEscrowCalculationInput {
  bidAmountInr: number;
  sector?: string | null;
  vendorEntityType?: string | null;
  providerGstinOrPan?: string | null;
  buyerStateCode?: string | null;
  providerStateCode?: string | null;
  platformStateCode?: string | null;
  hasValidPan?: boolean;
  exceedsAnnualAggregateThreshold?: boolean;
  includePlatformGstInBuyerPayable?: boolean;
  taxRules?: Partial<TaxRulesConfig>;
}

export interface UnifiedEscrowCalculationResult {
  taxRuleVersion: string;
  bidPaise: number;
  platformFeeBps: number;
  platformFeePaise: number;
  platformFeeGst: UnifiedGstSplit;
  worksContractGstEstimate: UnifiedGstSplit;
  tds: UnifiedTdsResult;
  buyerEscrowTotalPaise: number;
  buyerOrderAmountWithoutFeeGstPaise: number;
  netProviderPayoutPaise: number;
  isEstimate: boolean;
  taxDisclaimer: string;
}

/**
 * Computes complete unified integer-paise escrow, GST, and TDS breakdown across the platform.
 */
export function calculateUnifiedTaxAndEscrow(
  input: UnifiedEscrowCalculationInput
): UnifiedEscrowCalculationResult {
  const cfg: TaxRulesConfig = { ...DEFAULT_TAX_RULES_CONFIG, ...(input.taxRules || {}) };
  const bidPaise = rupeesToPaise(input.bidAmountInr);

  // Extract state code from GSTIN if caller supplied one and omitted providerStateCode
  let resolvedProviderState = input.providerStateCode || undefined;
  if (!resolvedProviderState && input.providerGstinOrPan && input.providerGstinOrPan.trim().length === 15) {
    const parsed = validateGSTIN(input.providerGstinOrPan);
    if (parsed.stateCode) resolvedProviderState = parsed.stateCode;
  }

  const platformStateCode = normalizeGstStateCode(input.platformStateCode, "36"); // Default platform jurisdiction Telangana (36)
  const buyerStateCode = normalizeGstStateCode(input.buyerStateCode, "36");
  const providerStateCode = normalizeGstStateCode(resolvedProviderState, buyerStateCode);

  const platformFeePaise = applyBasisPointsPaise(bidPaise, cfg.platformFeeBps);
  const platformFeeGst = calculateGstSplitPaise({
    baseAmountPaise: platformFeePaise,
    supplierStateCode: platformStateCode,
    recipientStateCode: buyerStateCode,
    rateBps: cfg.platformGstRateBps,
  });

  const normalizedSector = (input.sector || "Construction").toLowerCase();
  const contractGstBps = normalizedSector.includes("logistics")
    ? cfg.logisticsGstRateBps
    : cfg.defaultContractGstRateBps;

  const worksContractGstEstimate = calculateGstSplitPaise({
    baseAmountPaise: bidPaise,
    supplierStateCode: providerStateCode,
    recipientStateCode: buyerStateCode,
    rateBps: contractGstBps,
  });

  const tds = calculateUnifiedTds({
    bidAmountInr: bidPaise / 100,
    sector: input.sector,
    vendorEntityType: input.vendorEntityType,
    gstinOrPan: input.providerGstinOrPan,
    hasValidPan: input.hasValidPan,
    exceedsAnnualAggregateThreshold: input.exceedsAnnualAggregateThreshold,
    taxRules: cfg,
  });

  const buyerOrderAmountWithoutFeeGstPaise = bidPaise + platformFeePaise;
  const buyerEscrowTotalPaise =
    input.includePlatformGstInBuyerPayable === false
      ? buyerOrderAmountWithoutFeeGstPaise
      : bidPaise + platformFeePaise + platformFeeGst.totalGstPaise;

  const netProviderPayoutPaise = Math.max(0, bidPaise - tds.tdsPaise);

  return {
    taxRuleVersion: cfg.ruleVersion,
    bidPaise,
    platformFeeBps: cfg.platformFeeBps,
    platformFeePaise,
    platformFeeGst,
    worksContractGstEstimate,
    tds,
    buyerEscrowTotalPaise,
    buyerOrderAmountWithoutFeeGstPaise,
    netProviderPayoutPaise,
    isEstimate: true,
    taxDisclaimer: TAX_PROFESSIONAL_REVIEW_DISCLAIMER,
  };
}

export interface EscrowBreakdownParams {
  grossAmountInr: number;
  gstinOrPan?: string | null;
  sector?: string | null;
  hasValidPan?: boolean;
}

export interface EscrowBreakdownResult {
  validGstin: boolean;
  stateName: string;
  pan: string;
  entityType: string;
  tdsRate: number;
  platformFeeRate: number;
  grossAmountInr: number;
  platformFeeInr: number;
  tdsInr: number;
  netSettlementInr: number;
}

/**
 * Legacy-compatible provider net settlement preview backed strictly by integer-paise math.
 * Preserves contract: Net Settlement = Gross - Platform Fee - TDS.
 */
export function calculateEscrowBreakdown(params: EscrowBreakdownParams): EscrowBreakdownResult {
  const { grossAmountInr, gstinOrPan, sector = "Construction", hasValidPan } = params;
  const grossPaise = rupeesToPaise(grossAmountInr);

  let validGstin = false;
  let stateName = "Pan-India";
  let pan = "";
  let entityType = "Registered Contractor / Company";
  let entityCategory: "individual" | "company" | "other" = "company";

  if (gstinOrPan && typeof gstinOrPan === "string") {
    const cleanInput = gstinOrPan.trim().toUpperCase();

    if (cleanInput.length === 15) {
      const gstinResult = validateGSTIN(cleanInput);
      validGstin = gstinResult.isValid;
      if (gstinResult.stateName) stateName = gstinResult.stateName;
      if (gstinResult.pan) pan = gstinResult.pan;
      if (gstinResult.entityType) entityType = gstinResult.entityType;
      if (gstinResult.entityCategory) entityCategory = gstinResult.entityCategory;
    } else if (cleanInput.length === 10) {
      const panResult = validatePAN(cleanInput);
      if (panResult.isValid) {
        pan = panResult.pan!;
        if (panResult.entityType) entityType = panResult.entityType;
        if (panResult.entityCategory) entityCategory = panResult.entityCategory;
      }
    }
  }

  const tdsRes = calculateUnifiedTds({
    bidAmountInr: grossPaise / 100,
    sector,
    vendorEntityType: entityCategory === "individual" ? "individual" : "company",
    gstinOrPan,
    hasValidPan,
  });

  const platformFeeRate = DEFAULT_TAX_RULES_CONFIG.platformFeeBps / 10000;
  const platformFeePaise = applyBasisPointsPaise(grossPaise, DEFAULT_TAX_RULES_CONFIG.platformFeeBps);
  const netSettlementPaise = Math.max(0, grossPaise - platformFeePaise - tdsRes.tdsPaise);

  return {
    validGstin,
    stateName,
    pan,
    entityType,
    tdsRate: tdsRes.tdsRate,
    platformFeeRate,
    grossAmountInr: grossPaise / 100,
    platformFeeInr: platformFeePaise / 100,
    tdsInr: tdsRes.tdsAmountInr,
    netSettlementInr: netSettlementPaise / 100,
  };
}
