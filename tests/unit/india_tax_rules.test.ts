import { describe, it, expect } from "vitest";
import {
  INDIA_JURISDICTIONS,
  applyBasisPointsPaise,
  calculateIndiaTaxComplianceReport,
  computeGstSplitPaise,
  formatPaiseInr,
  formatTaxReportAsText,
  normalizeStateCode,
  rupeesToPaise,
  type TaxRuleSelectionInput,
} from "../../client/src/lib/india-tax-rules";

const baseInput: TaxRuleSelectionInput = {
  contractValueInr: 100_000,
  buyerStateCode: "29", // Karnataka
  providerStateCode: "29", // Karnataka
  platformStateCode: "29", // Karnataka
  sectorPreset: "civil_works_9954",
  gstRatePercent: 18,
  supplierGstStatus: "regular",
  reverseChargeMechanism: false,
  vendorEntityType: "company_llp_firm",
  hasValidPan: true,
  tdsRegime: "auto",
  exceedsAnnualAggregateThreshold: false,
  platformFeePercent: 2,
  enableEco194OTds: false,
  enableEcoSec52Tcs: false,
  enableBocwCess: false,
};

describe("India State-Wise & Central Tax Rules Engine (Integer Paise)", () => {
  it("covers all 36 Indian States & UTs plus Other Territory and normalizes legacy codes", () => {
    expect(INDIA_JURISDICTIONS.length).toBe(37); // 28 states + 8 UTs + 97 Other Territory
    expect(normalizeStateCode("25")).toBe("26"); // Legacy Daman & Diu -> merged UT
    expect(normalizeStateCode("28")).toBe("37"); // Legacy AP -> new AP
  });

  it("performs exact integer-paise half-up rounding without floating-point drift", () => {
    const basePaise = rupeesToPaise(33_333.33); // 3,333,333 paise
    expect(basePaise).toBe(3_333_333);
    // 18% of 3,333,333 paise = 599,999.94 -> rounds half-up to 600,000 paise (₹6,000.00)
    const gstPaise = applyBasisPointsPaise(basePaise, 1800);
    expect(gstPaise).toBe(600_000);
    expect(Number.isInteger(gstPaise)).toBe(true);

    // Odd 1-paisa split preserves exact sum: cgst + sgst === total
    const split = computeGstSplitPaise(101, "29", "29", 1800); // 101 * 18% = 18.18 -> 18 paise -> 9 + 9
    expect(split.cgstPaise + split.sgstPaise + split.utgstPaise + split.igstPaise).toBe(split.totalGstPaise);

    const oddSplit = computeGstSplitPaise(105, "29", "29", 1800); // 105 * 18% = 18.9 -> 19 paise -> 9 + 10
    expect(oddSplit.totalGstPaise).toBe(19);
    expect(oddSplit.cgstPaise + oddSplit.sgstPaise).toBe(19);
  });

  it("splits Intra-State as CGST + SGST, Intra-UT (no legislature) as CGST + UTGST, and Inter-State as IGST", () => {
    const intraState = calculateIndiaTaxComplianceReport({
      ...baseInput,
      buyerStateCode: "27", // Maharashtra
      providerStateCode: "27",
    });
    expect(intraState.contractGst.supplyType).toBe("intra_state");
    expect(intraState.contractGst.cgstPaise).toBe(900_000); // ₹9,000
    expect(intraState.contractGst.sgstPaise).toBe(900_000); // ₹9,000
    expect(intraState.contractGst.utgstPaise).toBe(0);
    expect(intraState.contractGst.igstPaise).toBe(0);

    const intraUtNoLeg = calculateIndiaTaxComplianceReport({
      ...baseInput,
      buyerStateCode: "04", // Chandigarh (UT without legislature)
      providerStateCode: "04",
    });
    expect(intraUtNoLeg.contractGst.supplyType).toBe("intra_ut");
    expect(intraUtNoLeg.contractGst.cgstPaise).toBe(900_000);
    expect(intraUtNoLeg.contractGst.utgstPaise).toBe(900_000);
    expect(intraUtNoLeg.contractGst.sgstPaise).toBe(0);

    const intraUtWithLeg = calculateIndiaTaxComplianceReport({
      ...baseInput,
      buyerStateCode: "07", // Delhi (UT with legislature -> SGST)
      providerStateCode: "07",
    });
    expect(intraUtWithLeg.contractGst.supplyType).toBe("intra_state");
    expect(intraUtWithLeg.contractGst.sgstPaise).toBe(900_000);
    expect(intraUtWithLeg.contractGst.utgstPaise).toBe(0);

    const interState = calculateIndiaTaxComplianceReport({
      ...baseInput,
      buyerStateCode: "27", // Maharashtra
      providerStateCode: "29", // Karnataka
    });
    expect(interState.contractGst.supplyType).toBe("inter_state");
    expect(interState.contractGst.igstPaise).toBe(1_800_000); // ₹18,000
    expect(interState.contractGst.cgstPaise).toBe(0);
    expect(interState.contractGst.sgstPaise).toBe(0);
  });

  it("handles Section 194C (1% Individual vs 2% Company, ₹30k exemption & ₹1L aggregate) and Section 194J (2% Tech vs 10% Prof)", () => {
    const exemptSmall = calculateIndiaTaxComplianceReport({
      ...baseInput,
      contractValueInr: 25_000,
      exceedsAnnualAggregateThreshold: false,
    });
    expect(exemptSmall.tds.amountPaise).toBe(0);

    const aggregateTriggered = calculateIndiaTaxComplianceReport({
      ...baseInput,
      contractValueInr: 25_000,
      vendorEntityType: "individual_huf",
      exceedsAnnualAggregateThreshold: true,
    });
    expect(aggregateTriggered.tds.rateBps).toBe(100);
    expect(aggregateTriggered.tds.amountPaise).toBe(25_000); // ₹250

    const tech194J = calculateIndiaTaxComplianceReport({
      ...baseInput,
      sectorPreset: "it_technical_9983",
      tdsRegime: "auto",
    });
    expect(tech194J.tds.rateBps).toBe(200);
    expect(tech194J.tds.amountPaise).toBe(200_000); // ₹2,000

    const prof194J = calculateIndiaTaxComplianceReport({
      ...baseInput,
      sectorPreset: "professional_legal_9982",
      tdsRegime: "auto",
    });
    expect(prof194J.tds.rateBps).toBe(1000);
    expect(prof194J.tds.amountPaise).toBe(1_000_000); // ₹10,000
  });

  it("enforces Section 206AA 20% TDS when PAN is missing", () => {
    const noPan = calculateIndiaTaxComplianceReport({
      ...baseInput,
      hasValidPan: false,
    });
    expect(noPan.tds.rateBps).toBe(2000);
    expect(noPan.tds.amountPaise).toBe(2_000_000); // ₹20,000
  });

  it("handles Reverse Charge Mechanism (RCM) and Unregistered Supplier correctly", () => {
    const rcmReport = calculateIndiaTaxComplianceReport({
      ...baseInput,
      sectorPreset: "logistics_gta_9965",
      gstRatePercent: 5,
      reverseChargeMechanism: true,
    });
    expect(rcmReport.contractGst.gstPayableBy).toBe("buyer_rcm");
    expect(rcmReport.grossInvoicePaise).toBe(10_000_000); // Base ₹1,00,000 (no forward GST)
    // Buyer deposits TDS (₹2,000) + RCM GST (₹5,000) directly to Govt = ₹7,000
    expect(rcmReport.totals.buyerDirectGovtDepositPaise).toBe(700_000);

    const unregisteredReport = calculateIndiaTaxComplianceReport({
      ...baseInput,
      supplierGstStatus: "unregistered",
    });
    expect(unregisteredReport.contractGst.totalGstPaise).toBe(0);
    expect(unregisteredReport.grossInvoicePaise).toBe(10_000_000);
  });

  it("models optional ECO Sec 194O, CGST Sec 52 TCS, and BOCW 1% Cess only when explicitly opted in", () => {
    const withOptionalLevies = calculateIndiaTaxComplianceReport({
      ...baseInput,
      buyerStateCode: "27",
      providerStateCode: "29",
      enableEco194OTds: true,
      eco194OBasisPoints: 10, // 0.1%
      enableEcoSec52Tcs: true,
      ecoSec52BasisPoints: 50, // 0.5% IGST
      enableBocwCess: true, // 1%
    });
    expect(withOptionalLevies.eco194O.amountPaise).toBe(10_000); // ₹100
    expect(withOptionalLevies.ecoSec52Tcs.split.igstPaise).toBe(50_000); // ₹500
    expect(withOptionalLevies.bocwCess.amountPaise).toBe(100_000); // ₹1,000
    expect(withOptionalLevies.reviewFlags.every((f) => f.includes("NEEDS PROFESSIONAL REVIEW"))).toBe(true);

    const textReport = formatTaxReportAsText(withOptionalLevies);
    expect(textReport).toContain("NEEDS PROFESSIONAL REVIEW");
    expect(formatPaiseInr(withOptionalLevies.totals.providerEstimatedNetPaise, true)).toContain("₹");
  });
});
