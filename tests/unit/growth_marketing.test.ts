import { describe, it, expect } from "vitest";
import {
  buildRfqInviteMessage,
  buildUtmUrl,
  calculateIllustrativeBoqSpread,
  OUTREACH_SCRIPTS,
  PLAYBOOK_TASKS,
} from "../../client/src/lib/growth-marketing";
import {
  publicLeadInputSchema,
  sanitizeCsvCell,
  serializeLeadsToCsv,
  type GrowthLead,
} from "../../server/src/lib/growth-marketing";
import {
  buildZeroCashReferralLink,
  computePilotPerkTier,
} from "../../server/src/routes/referrals";

describe("Zero-Rupee Hyderabad Civil Works Marketing & Growth Engine", () => {
  describe("Illustrative Civil BOQ Comparison Estimator (Integer Rupees)", () => {
    it("calculates exact integer rupee ranges without floating-point drift", () => {
      const res = calculateIllustrativeBoqSpread("residential_rcc", 1_000_000);
      expect(Number.isInteger(res.referenceBudgetInr)).toBe(true);
      expect(Number.isInteger(res.typicalUnstructuredHighInr)).toBe(true);
      expect(Number.isInteger(res.illustrativeCompetitiveLowInr)).toBe(true);
      expect(Number.isInteger(res.illustrativeCompetitiveHighInr)).toBe(true);
      expect(res.typicalUnstructuredHighInr).toBe(1_060_000);
      expect(res.illustrativeCompetitiveLowInr).toBe(910_000);
      expect(res.illustrativeCompetitiveHighInr).toBe(970_000);
      expect(res.suggestedBidWindowHours).toBe(72);
    });

    it("clamps extreme input budgets safely", () => {
      const low = calculateIllustrativeBoqSpread("waterproofing_repair", 500);
      expect(low.referenceBudgetInr).toBe(50_000);
      const high = calculateIllustrativeBoqSpread("industrial_shed_civil", 999_999_999);
      expect(high.referenceBudgetInr).toBe(50_000_000);
    });
  });

  describe("UTM Builder & RFQ WhatsApp/LinkedIn Share Kit", () => {
    it("constructs clean UTM-tagged URLs without duplicate slashes", () => {
      const url = buildUtmUrl("https://omnibid.in/", "/hyderabad-civil-works", {
        utm_source: "whatsapp",
        utm_medium: "contractor_invite",
        utm_campaign: "hyd_civil_pilot",
        ref: "OB12345678",
      });
      expect(url).toBe(
        "https://omnibid.in/hyderabad-civil-works?ref=OB12345678&utm_source=whatsapp&utm_medium=contractor_invite&utm_campaign=hyd_civil_pilot"
      );
    });

    it("generates English and Telugu-English RFQ share links safely", () => {
      const enInvite = buildRfqInviteMessage({
        requirementId: "req_101",
        title: "G+2 RCC Structural Works in Miyapur",
        city: "Hyderabad",
        categoryName: "Civil Works",
        maxBudgetInr: 1850000,
        origin: "https://omnibid.in",
        audience: "contractors",
        language: "en",
        refCode: "OBABCDEF12",
      });
      expect(enInvite.message).toContain("G+2 RCC Structural Works in Miyapur");
      expect(enInvite.message).toContain("18,50,000");
      expect(enInvite.whatsappHref.startsWith("https://wa.me/?text=")).toBe(true);
      expect(enInvite.linkedinHref).toContain("linkedin.com/sharing/share-offsite");

      const teInvite = buildRfqInviteMessage({
        requirementId: "req_101",
        title: "G+2 RCC Structural Works in Miyapur",
        city: "Hyderabad",
        origin: "https://omnibid.in",
        audience: "contractors",
        language: "te_en",
      });
      expect(teInvite.message).toContain("Pilot lo bidding 100% free");
    });

    it("ships complete 3-phase ₹0 playbook and copy-ready outreach scripts", () => {
      expect(PLAYBOOK_TASKS.length).toBeGreaterThanOrEqual(12);
      expect(PLAYBOOK_TASKS.every((t) => t.costInr === 0)).toBe(true);
      expect(OUTREACH_SCRIPTS.length).toBeGreaterThanOrEqual(8);
    });
  });

  describe("Lead Intake Validation & CSV Formula Sanitization", () => {
    it("validates Indian mobile numbers and Hyderabad pilot lead fields", () => {
      const valid = publicLeadInputSchema.safeParse({
        name: "Srinivas Rao",
        organization: "Deccan Infra",
        role: "contractor",
        zone: "Miyapur, Bachupally & Nizampet",
        phone: "+91 9848012345",
        email: "srinivas@deccaninfra.in",
        projectScope: "GST registered RCC and waterproofing civil contractor",
      });
      expect(valid.success).toBe(true);

      const invalidPhone = publicLeadInputSchema.safeParse({
        name: "Test User",
        role: "buyer",
        zone: "Gachibowli & Financial District",
        phone: "12345",
        projectScope: "G+2 construction",
      });
      expect(invalidPhone.success).toBe(false);
    });

    it("neutralizes spreadsheet formula injection in exported CRM CSV cells", () => {
      expect(sanitizeCsvCell("=CMD|' /C calc'!A0")).toBe(`"'=CMD|' /C calc'!A0"`);
      expect(sanitizeCsvCell("+1+2")).toBe(`"'+1+2"`);
      expect(sanitizeCsvCell("@SUM(A1:A5)")).toBe(`"'@SUM(A1:A5)"`);
      expect(sanitizeCsvCell('Normal "quoted" text')).toBe(`"Normal ""quoted"" text"`);

      const sampleLead: GrowthLead = {
        id: "lead_1",
        name: "=HYPERLINK(\"http://evil.com\")",
        organization: "Sri Balaji Civil",
        role: "contractor",
        zone: "Kukatpally & Balanagar",
        phone: "9848011122",
        email: "",
        channel: "walkin_dealer",
        stage: "prospect",
        projectScope: "RCC & Masonry",
        estimatedValueInr: 1200000,
        notes: "",
        nextFollowUpDate: null,
        utmSource: "whatsapp",
        utmMedium: "dealer",
        utmCampaign: "hyd_civil_pilot",
        createdAt: "2026-11-26T10:00:00.000Z",
        updatedAt: "2026-11-26T10:00:00.000Z",
      };

      const csv = serializeLeadsToCsv([sampleLead]);
      expect(csv).toContain(`"'=HYPERLINK(""http://evil.com"")"`);
    });
  });

  describe("Zero-Cash Referral Link & Pilot Perk Tiers", () => {
    it("points referral links to /register with UTM attribution instead of /join", () => {
      const link = buildZeroCashReferralLink("https://omnibid.in", "OB12345678");
      expect(link).toContain("/register?");
      expect(link).toContain("ref=OB12345678");
      expect(link).toContain("utm_campaign=hyd_civil_pilot");
      expect(link).not.toContain("/join");
    });

    it("unlocks operational pilot perks at 1, 2, and 5 verified signups with ₹0 cash burn", () => {
      expect(computePilotPerkTier(0).perksUnlocked).toHaveLength(0);
      expect(computePilotPerkTier(1).tierName).toBe("Active Pilot Referrer");
      expect(computePilotPerkTier(2).tierName).toBe("Verified Pilot Connector");
      expect(computePilotPerkTier(5).tierName).toBe("Founding Hyderabad Champion");
      expect(computePilotPerkTier(5).conversionsNeededForNext).toBe(0);
    });
  });
});
