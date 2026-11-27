export const HYDERABAD_ZONES = [
  "Gachibowli & Financial District",
  "Madhapur, Kondapur & HITEC City",
  "Miyapur, Bachupally & Nizampet",
  "Kokapet, Narsingi & Tellapur",
  "Kukatpally & Balanagar",
  "Patancheru & Bollaram Industrial Belt",
  "Jeedimetla & Kompally",
  "Uppal, Nacharam & Pocharam",
  "Shamshabad & Adibatla Corridor",
  "Banjara Hills, Jubilee Hills & Begumpet",
  "LB Nagar, Vanasthalipuram & Hayathnagar",
  "Secunderabad & Alwal",
  "Other Telangana District",
] as const;

export type LeadRole = "buyer" | "contractor" | "architect_pmc" | "material_dealer";
export type LeadStage = "prospect" | "contacted" | "replied" | "onboarded" | "first_activity";
export type LeadChannel =
  | "whatsapp_group"
  | "walkin_dealer"
  | "linkedin_dm"
  | "google_business_profile"
  | "contractor_referral"
  | "ts_rera_directory"
  | "hyderabad_landing_form"
  | "direct_call";

export interface PlaybookTaskDefinition {
  id: string;
  phase: 1 | 2 | 3;
  phaseLabel: string;
  weeks: string;
  title: string;
  channel: string;
  costInr: 0;
  goalMetric: string;
  steps: string[];
}

export const PLAYBOOK_TASKS: PlaybookTaskDefinition[] = [
  // Phase 1: Weeks 1–2 Supply Seeding
  {
    id: "p1_gbp_setup",
    phase: 1,
    phaseLabel: "Phase 1: Supply Seeding & Credibility",
    weeks: "Weeks 1–2",
    title: "Publish Free Google Business Profile for Hyderabad Civil Procurement",
    channel: "Google Business Profile",
    costInr: 0,
    goalMetric: "Verified listing live for Hyderabad metro searches",
    steps: [
      "Create a free Google Business Profile under Construction / Procurement Service serving Hyderabad & Telangana.",
      "Add real service categories: Civil Works BOQ Bidding, RCC Contracting Quotes, Waterproofing & Repair Tenders.",
      "Link directly to /hyderabad-civil-works?utm_source=gbp&utm_medium=organic&utm_campaign=hyd_civil_pilot.",
      "Post 1 short civil rate benchmark update per week with real site photos (zero stock images).",
    ],
  },
  {
    id: "p1_dealer_walkins",
    phase: 1,
    phaseLabel: "Phase 1: Supply Seeding & Credibility",
    weeks: "Weeks 1–2",
    title: "Visit 15 Cement, TMT Steel & RMC Dealers in Kukatpally, Patancheru & Uppal",
    channel: "Walk-in / Material Dealers",
    costInr: 0,
    goalMetric: "10+ contractor phone contacts per cluster",
    steps: [
      "Pitch dealers on mutual incentive: contractors who win local BOQs buy more cement, sand, and TMT bars from them.",
      "Ask to share a WhatsApp QR message with 5 reliable GST-registered civil contractors who buy regularly.",
      "Log every contractor contact in the Outreach CRM with their exact Hyderabad micro-market and trade specialty.",
    ],
  },
  {
    id: "p1_contractor_seed",
    phase: 1,
    phaseLabel: "Phase 1: Supply Seeding & Credibility",
    weeks: "Weeks 1–2",
    title: "Onboard First 20 Verified Hyderabad Civil Contractors (Zero Fee Pilot)",
    channel: "WhatsApp + Direct Call",
    costInr: 0,
    goalMetric: "20 registered contractors with GSTIN/phone checked",
    steps: [
      "Send the Telugu-English Contractor Pitch on WhatsApp emphasizing ₹0 registration and ₹0 lead-unlock fees during pilot.",
      "Call each interested contractor for 3 minutes to verify past Hyderabad civil work, crew size, and preferred zones.",
      "Help them complete registration via your UTM link so they are ready before the first real buyer BOQ goes live.",
    ],
  },
  {
    id: "p1_whatsapp_groups",
    phase: 1,
    phaseLabel: "Phase 1: Supply Seeding & Credibility",
    weeks: "Weeks 1–2",
    title: "Join 10 Hyderabad Civil Engineering, Builder & Contractor WhatsApp Communities",
    channel: "WhatsApp Communities",
    costInr: 0,
    goalMetric: "Active presence in 10 relevant local groups",
    steps: [
      "Locate active Telangana civil engineer, site supervisor, and builder WhatsApp/Telegram groups via LinkedIn and dealer contacts.",
      "Observe for 3 days first; never spam generic ads—only post real structured BOQ opportunities or useful rate tables.",
    ],
  },
  {
    id: "p1_ts_rera_list",
    phase: 1,
    phaseLabel: "Phase 1: Supply Seeding & Credibility",
    weeks: "Weeks 1–2",
    title: "Compile 50 Active Small Developers & Architects from Public TS-RERA & LinkedIn",
    channel: "TS-RERA & LinkedIn",
    costInr: 0,
    goalMetric: "50 qualified Hyderabad demand prospects logged in CRM",
    steps: [
      "Filter public Telangana RERA project listings for boutique standalone apartments (G+3 to G+5) in Miyapur, Tellapur, Bachupally, and Kompally.",
      "Add 25 freelance Hyderabad residential architects and PMCs from LinkedIn into your Outreach CRM.",
    ],
  },

  // Phase 2: Weeks 3–6 Concierge Buyer Wedge
  {
    id: "p2_architect_trojan",
    phase: 2,
    phaseLabel: "Phase 2: Concierge Buyer Wedge",
    weeks: "Weeks 3–6",
    title: "Run the Architect & PMC BOQ Digitization Offer (30 Personal LinkedIn/WhatsApp DMs)",
    channel: "LinkedIn DM + WhatsApp",
    costInr: 0,
    goalMetric: "3 architects send real Excel/PDF BOQs for free digitization",
    steps: [
      "Offer to convert their existing client Excel/PDF civil BOQ into a structured 48-hour reverse auction manually for free.",
      "Show how side-by-side item rate comparison saves them 6+ hours of chasing contractor quotes on WhatsApp.",
      "Invite both their preferred contractors and OmniBid's seeded Hyderabad contractors to bid on the same BOQ.",
    ],
  },
  {
    id: "p2_rwa_outreach",
    phase: 2,
    phaseLabel: "Phase 2: Concierge Buyer Wedge",
    weeks: "Weeks 3–6",
    title: "Reach Out to 20 Hyderabad Apartment RWA Committees (Waterproofing & Civil Repairs)",
    channel: "WhatsApp + Local Intro",
    costInr: 0,
    goalMetric: "2 RWA repair/waterproofing tenders posted",
    steps: [
      "Target 50–200 flat gated communities in Kondapur, Miyapur, Madhapur, and LB Nagar where committee treasurers must justify 3 quotes transparently.",
      "Position OmniBid's audit trail and downloadable comparative bid sheet as a clean way to present 3+ competing quotes to residents.",
    ],
  },
  {
    id: "p2_industrial_belt",
    phase: 2,
    phaseLabel: "Phase 2: Concierge Buyer Wedge",
    weeks: "Weeks 3–6",
    title: "Direct Outreach to 15 Warehouse & Factory Owners in Patancheru & Jeedimetla",
    channel: "Direct Call + Walk-in",
    costInr: 0,
    goalMetric: "2 industrial civil/flooring/compound-wall RFQs",
    steps: [
      "Focus on concrete shed flooring, drainage trenches, loading bays, and boundary walls—high clarity, fast 3-day bidding cycles.",
      "Offer personal site-visit coordination to capture accurate scope before posting.",
    ],
  },
  {
    id: "p2_byoc_loop",
    phase: 2,
    phaseLabel: "Phase 2: Concierge Buyer Wedge",
    weeks: "Weeks 3–6",
    title: "Activate the BYOC ('Bring Your Own Contractor') WhatsApp Share Loop on Every RFQ",
    channel: "In-App Share Kit",
    costInr: 0,
    goalMetric: "Every real buyer invites 2+ existing contractors via Share Kit",
    steps: [
      "Right after a buyer posts a requirement, hand them the 1-tap WhatsApp RFQ Invite Card from the Requirement Detail page.",
      "Encourage them to forward it to the 2 local contractors they already trust so those vendors register and compete fairly.",
    ],
  },
  {
    id: "p2_first_five_boqs",
    phase: 2,
    phaseLabel: "Phase 2: Concierge Buyer Wedge",
    weeks: "Weeks 3–6",
    title: "Pilot Liquidity Gate: Deliver 5 Real Hyderabad BOQs with 3+ Competing Bids Each",
    channel: "Concierge Ops",
    costInr: 0,
    goalMetric: "5 real BOQs · 15+ real bids · 0 fake/simulated bids",
    steps: [
      "Follow up manually with matched contractors 12 hours and 3 hours before each auction closes.",
      "Review quote clarity with the buyer and document any friction points in the BOQ workflow before onboarding more buyers.",
    ],
  },

  // Phase 3: Weeks 7–12 Proof Loop & SEO Flywheel
  {
    id: "p3_case_studies",
    phase: 3,
    phaseLabel: "Phase 3: Proof Loop & Local SEO Flywheel",
    weeks: "Weeks 7–12",
    title: "Publish 2 Permissioned, Anonymised Hyderabad BOQ Breakdown Posts on LinkedIn",
    channel: "LinkedIn Organic",
    costInr: 0,
    goalMetric: "2 real posts with genuine rate-spread data & 0 invented numbers",
    steps: [
      "Get written approval from a pilot buyer to share an anonymised summary (e.g., 'G+2 RCC Civil Work in Miyapur: 4 GST Contractors Quoted in 48 Hours').",
      "Share real item-level observations (why rates differed on steel/shuttering) and link to /hyderabad-civil-works?utm_source=linkedin.",
    ],
  },
  {
    id: "p3_rate_guides",
    phase: 3,
    phaseLabel: "Phase 3: Proof Loop & Local SEO Flywheel",
    weeks: "Weeks 7–12",
    title: "Submit Sitemap to Google Search Console & Track Hyderabad Civil Search Terms",
    channel: "Organic SEO",
    costInr: 0,
    goalMetric: "Sitemap indexed; impressions growing for Hyderabad civil queries",
    steps: [
      "Verify your domain in free Google Search Console and submit /sitemap.xml.",
      "Track organic impressions for 'civil contractor quotes Hyderabad', 'BOQ reverse auction Telangana', and 'RCC construction rate Hyderabad'.",
    ],
  },
  {
    id: "p3_zero_cash_referrals",
    phase: 3,
    phaseLabel: "Phase 3: Proof Loop & Local SEO Flywheel",
    weeks: "Weeks 7–12",
    title: "Run Zero-Cash Contractor & Architect Referral Drive",
    channel: "In-App Referral Hub",
    costInr: 0,
    goalMetric: "5+ organic signups from /register?ref= links",
    steps: [
      "After a contractor submits a clean bid, send their personal zero-cash referral link from /referral.",
      "Offer founding directory priority placement and early WhatsApp tender alerts (₹0 cash burn) for referring fellow contractors or buyers.",
    ],
  },
  {
    id: "p3_pilot_review_gate",
    phase: 3,
    phaseLabel: "Phase 3: Proof Loop & Local SEO Flywheel",
    weeks: "Weeks 7–12",
    title: "Day-90 Honest Pilot Review: Validate Retention & Willingness to Pay",
    channel: "Founder Discovery",
    costInr: 0,
    goalMetric: "2+ completed contracts; clear willingness-to-pay interview notes",
    steps: [
      "Interview every real buyer and contractor who completed a pilot auction: ask what they would pay for next time (lead fee, SaaS, or success fee).",
      "Only consider monetization rollout after real repeat usage AND written Razorpay + tax/legal confirmation.",
    ],
  },
];

export interface OutreachScript {
  id: string;
  title: string;
  audience: "contractor" | "buyer" | "architect_pmc" | "material_dealer" | "public_post";
  channel: "WhatsApp" | "LinkedIn" | "Walk-in / Counter" | "Google Business Profile";
  language: "English" | "Telugu-English Mix";
  description: string;
  template: string;
}

export const OUTREACH_SCRIPTS: OutreachScript[] = [
  {
    id: "wa_contractor_te",
    title: "Cold WhatsApp to Hyderabad Civil Contractor (Telugu-English)",
    audience: "contractor",
    channel: "WhatsApp",
    language: "Telugu-English Mix",
    description: "Short, direct WhatsApp message for GST civil contractors found via hardware dealers or referrals.",
    template: `Namaste {{contactName}} garu,

Nenu {{founderName}}, OmniBid India founder (Hyderabad). {{zone}} lo local builders & plot owners nundi direct civil works BOQs (RCC, masonry, plastering, waterproofing, compound walls) collect chestunnamu.

Pilot lo contractors ki registration & bidding 100% FREE — zero lead-unlock fee, zero broker commission. Direct structured BOQ meeda me quote submit cheyyachu.

Meeru {{zone}} side civil contracts teesukunte, free ga join avvandi:
{{landingUrl}}

Call/reply if you want to see our next open Hyderabad BOQ this week.`,
  },
  {
    id: "wa_contractor_en",
    title: "Cold WhatsApp to Civil Contractor (English)",
    audience: "contractor",
    channel: "WhatsApp",
    language: "English",
    description: "Professional English outreach for commercial and industrial civil contractors.",
    template: `Hi {{contactName}}, I'm {{founderName}} building OmniBid India in Hyderabad.

We're running a manually supported civil works pilot across {{zone}} where plot owners, RWAs, and warehouse owners post structured BOQs and invite 3–5 local contractors to submit itemized bids.

During the pilot, contractor onboarding and bidding are completely free (no lead fees). If you handle RCC, masonry, waterproofing, or industrial civil works around Hyderabad, you can register here:
{{landingUrl}}

Happy to do a quick 3-minute call to match you with relevant BOQs.`,
  },
  {
    id: "wa_buyer_concierge",
    title: "Concierge Buyer / Plot Owner / RWA Pitch (WhatsApp)",
    audience: "buyer",
    channel: "WhatsApp",
    language: "English",
    description: "Offers free manual BOQ setup to get your first 5 real Hyderabad buyer tenders.",
    template: `Hi {{contactName}}, I noticed you're planning civil work around {{zone}}.

Chasing 3–4 civil contractors on WhatsApp with incompatible lump-sum quotes is exhausting. I'm running a focused Hyderabad pilot on OmniBid India where I personally help convert your scope or Excel BOQ into a clean 48-hour reverse auction—at zero cost during the pilot.

You can invite contractors you already know plus local Hyderabad contractors so every quote is compared line-by-line transparently.

Take a quick look or submit your scope here:
{{landingUrl}}`,
  },
  {
    id: "li_architect_pmc",
    title: "Architect & PMC BOQ Digitization DM (LinkedIn)",
    audience: "architect_pmc",
    channel: "LinkedIn",
    language: "English",
    description: "High-leverage B2B outreach to Hyderabad architects who run multiple residential/commercial projects.",
    template: `Hi {{contactName}}, love the residential/commercial projects you're handling around Hyderabad.

Quick question—when your clients ask for 3 competing civil contractor quotes on your BOQ, how many hours do you spend normalizing WhatsApp PDFs into Excel?

I'm running a free Hyderabad civil works pilot on OmniBid India. If you send an upcoming BOQ, I'll digitize it into a clean comparative bid sheet for your client (including your preferred contractors) so every item rate lands in one table in 48 hours. Zero fees during pilot.

Worth trying on one upcoming tender in {{zone}}? Here's the overview:
{{landingUrl}}`,
  },
  {
    id: "dealer_comarketing",
    title: "Cement / TMT Steel / RMC Dealer Co-Marketing Pitch",
    audience: "material_dealer",
    channel: "Walk-in / Counter",
    language: "Telugu-English Mix",
    description: "Zero-rupee counter partnership script for building material dealers in Kukatpally, Patancheru, and Uppal.",
    template: `Namaste {{contactName}} garu — nenu {{founderName}}, Hyderabad lo local civil works tenders kosam OmniBid India run chestunnamu.

Me regular civil contractor customers ki extra local jobs vachinappudu, mee daggare cement/steel/material order perugutundi. Memu pilot lo contractors ki free ga verified Hyderabad civil BOQs pampistunnamu.

Me WhatsApp broadcast lo leda shop counter lo ee free pilot link share cheyagalara? Zero cost, only genuine Hyderabad civil works:
{{landingUrl}}`,
  },
  {
    id: "li_founder_launch",
    title: "LinkedIn Founder Build-in-Public Launch Post",
    audience: "public_post",
    channel: "LinkedIn",
    language: "English",
    description: "Honest, zero-hype founder post attracting Hyderabad builders, architects, and contractors organically.",
    template: `Why do two civil contractors in Hyderabad quote ₹3.5L apart on the exact same G+2 structural scope?

Because quotes arrive as messy WhatsApp voice notes and unformatted lump-sum PDFs—making apples-to-apples comparison nearly impossible for plot owners, RWAs, and architects.

We're starting small and honest: a manually supported civil works procurement pilot in Hyderabad & Telangana (zero ads, zero fluff).

How it works:
1. Share your civil BOQ or scope (RCC, waterproofing, compound wall, industrial flooring).
2. Invite contractors you trust + local Hyderabad contractors.
3. Compare itemized bids cleanly in a structured reverse auction.

If you're a Hyderabad homeowner, RWA committee member, architect, or GST civil contractor, join the pilot free here:
{{landingUrl}}

#Hyderabad #Telangana #CivilEngineering #ConstructionIndia #Procurement`,
  },
  {
    id: "gbp_weekly_update",
    title: "Google Business Profile Weekly Local Post",
    audience: "public_post",
    channel: "Google Business Profile",
    language: "English",
    description: "Local SEO weekly update targeting Hyderabad civil works searchers.",
    template: `Planning civil construction, RCC structural work, terrace waterproofing, or commercial fit-out in {{zone}}, Hyderabad?

Compare structured, itemized quotes from local Hyderabad civil contractors in one transparent reverse-auction workflow on OmniBid India. Free pilot onboarding for buyers, RWAs, architects, and GST-registered civil contractors.

Start here: {{landingUrl}}`,
  },
  {
    id: "byoc_buyer_forward",
    title: "BYOC: Buyer Forwards Own Tender to Known Contractors (WhatsApp)",
    audience: "buyer",
    channel: "WhatsApp",
    language: "Telugu-English Mix",
    description: "Given to every pilot buyer so they invite their 2 existing trusted contractors onto OmniBid.",
    template: `Hi {{contactName}}, maa {{zone}} civil work kosam BOQ details OmniBid India lo upload chesamu so all quotes clear ga compare cheyyachu.

Please check the scope and submit your itemized rate before the deadline here (free registration):
{{landingUrl}}

Call me if you have any site doubts before quoting.`,
  },
];

export type CivilProjectType =
  | "residential_rcc"
  | "waterproofing_repair"
  | "industrial_shed_civil"
  | "compound_wall_earthwork";

export interface IllustrativeEstimateResult {
  projectLabel: string;
  referenceBudgetInr: number;
  typicalUnstructuredHighInr: number;
  illustrativeCompetitiveLowInr: number;
  illustrativeCompetitiveHighInr: number;
  illustrativeSpreadInr: number;
  suggestedBidWindowHours: number;
  recommendedBidderCount: number;
}

const PROJECT_PRESETS: Record<
  CivilProjectType,
  { label: string; lowFactorBps: number; highFactorBps: number; unstructuredPremiumBps: number; windowHours: number; bidders: number }
> = {
  residential_rcc: {
    label: "Residential G+2 / G+3 RCC & Masonry",
    lowFactorBps: 9100,
    highFactorBps: 9700,
    unstructuredPremiumBps: 10600,
    windowHours: 72,
    bidders: 5,
  },
  waterproofing_repair: {
    label: "Apartment RWA Waterproofing & Civil Repair",
    lowFactorBps: 8900,
    highFactorBps: 9600,
    unstructuredPremiumBps: 10800,
    windowHours: 48,
    bidders: 4,
  },
  industrial_shed_civil: {
    label: "Warehouse Flooring, Drainage & Industrial Civil",
    lowFactorBps: 9200,
    highFactorBps: 9750,
    unstructuredPremiumBps: 10500,
    windowHours: 72,
    bidders: 5,
  },
  compound_wall_earthwork: {
    label: "Compound Wall, Grading & Site Development",
    lowFactorBps: 9000,
    highFactorBps: 9650,
    unstructuredPremiumBps: 10700,
    windowHours: 48,
    bidders: 4,
  },
};

/**
 * Pure integer-rupee illustrative BOQ comparison estimator.
 * Uses basis points (10000 = 100%) to avoid floating-point drift.
 * Explicitly illustrative for scenario planning — never a guarantee of actual auction outcomes.
 */
export function calculateIllustrativeBoqSpread(
  projectType: CivilProjectType,
  budgetInr: number
): IllustrativeEstimateResult {
  const safeBudget = Math.max(50_000, Math.min(50_000_000, Math.round(budgetInr)));
  const preset = PROJECT_PRESETS[projectType] ?? PROJECT_PRESETS.residential_rcc;

  const typicalUnstructuredHighInr = Math.round((safeBudget * preset.unstructuredPremiumBps) / 10000);
  const illustrativeCompetitiveLowInr = Math.round((safeBudget * preset.lowFactorBps) / 10000);
  const illustrativeCompetitiveHighInr = Math.round((safeBudget * preset.highFactorBps) / 10000);
  const illustrativeSpreadInr = Math.max(0, typicalUnstructuredHighInr - illustrativeCompetitiveLowInr);

  return {
    projectLabel: preset.label,
    referenceBudgetInr: safeBudget,
    typicalUnstructuredHighInr,
    illustrativeCompetitiveLowInr,
    illustrativeCompetitiveHighInr,
    illustrativeSpreadInr,
    suggestedBidWindowHours: preset.windowHours,
    recommendedBidderCount: preset.bidders,
  };
}

export function buildUtmUrl(
  origin: string,
  path: string,
  params: {
    utm_source?: string;
    utm_medium?: string;
    utm_campaign?: string;
    ref?: string;
  }
): string {
  const cleanOrigin = origin.replace(/\/$/, "");
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const search = new URLSearchParams();
  if (params.ref) search.set("ref", params.ref);
  if (params.utm_source) search.set("utm_source", params.utm_source);
  if (params.utm_medium) search.set("utm_medium", params.utm_medium);
  if (params.utm_campaign) search.set("utm_campaign", params.utm_campaign);
  const qs = search.toString();
  return qs ? `${cleanOrigin}${cleanPath}?${qs}` : `${cleanOrigin}${cleanPath}`;
}

export interface RfqInviteInput {
  requirementId: string;
  title: string;
  city?: string | null;
  categoryName?: string | null;
  maxBudgetInr?: number | null;
  deadlineIso?: string | null;
  origin: string;
  audience: "contractors" | "buyers";
  language: "en" | "te_en";
  refCode?: string;
}

export function buildRfqInviteMessage(input: RfqInviteInput): {
  shareUrl: string;
  message: string;
  whatsappHref: string;
  linkedinHref: string;
} {
  const shareUrl = buildUtmUrl(input.origin, `/requirements/${input.requirementId}`, {
    ref: input.refCode,
    utm_source: "whatsapp",
    utm_medium: input.audience === "contractors" ? "contractor_invite" : "buyer_share",
    utm_campaign: "hyd_civil_pilot",
  });

  const budgetLine =
    typeof input.maxBudgetInr === "number" && input.maxBudgetInr > 0
      ? `Budget Ceiling: ₹${Math.round(input.maxBudgetInr).toLocaleString("en-IN")}`
      : "Budget: Open for itemized BOQ quotes";

  const cityLabel = input.city?.trim() || "Hyderabad, Telangana";
  const categoryLabel = input.categoryName?.trim() || "Civil Works & Construction";
  const deadlineLabel = input.deadlineIso
    ? new Date(input.deadlineIso).toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "Open now";

  let message: string;
  if (input.language === "te_en") {
    message =
      input.audience === "contractors"
        ? `Live Civil Works BOQ (${cityLabel})\n\nWork: ${input.title}\nCategory: ${categoryLabel}\n${budgetLine}\nBid Deadline: ${deadlineLabel}\n\nPilot lo bidding 100% free — structured BOQ chusi me itemized quote submit cheyyandi:\n${shareUrl}`
        : `Hyderabad Civil Works Reverse Auction\n\nWork: ${input.title}\nLocation: ${cityLabel}\n${budgetLine}\n\nEvaraina manchi civil contractor unte ee BOQ link forward cheyyandi:\n${shareUrl}`;
  } else {
    message =
      input.audience === "contractors"
        ? `Open Civil Works RFQ — ${cityLabel}\n\nScope: ${input.title}\nCategory: ${categoryLabel}\n${budgetLine}\nCloses: ${deadlineLabel}\n\nSubmit your itemized quote directly on OmniBid India (no bidding fee during pilot):\n${shareUrl}`
        : `Structured Civil Works Bidding — ${cityLabel}\n\nScope: ${input.title}\n${budgetLine}\n\nKnow a reliable local contractor? Forward this BOQ link so they can submit a competing quote:\n${shareUrl}`;
  }

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(message)}`;
  const linkedinHref = `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(shareUrl)}`;

  return { shareUrl, message, whatsappHref, linkedinHref };
}

const ATTRIBUTION_STORAGE_KEY = "omnibid_utm_attribution";

export interface StoredAttribution {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  refCode?: string;
  landingPath?: string;
}

export function captureUrlAttribution(): StoredAttribution | null {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const utmSource = params.get("utm_source")?.trim() || undefined;
    const utmMedium = params.get("utm_medium")?.trim() || undefined;
    const utmCampaign = params.get("utm_campaign")?.trim() || undefined;
    const refCode = params.get("ref")?.trim() || undefined;

    if (!utmSource && !utmMedium && !utmCampaign && !refCode) {
      return readStoredAttribution();
    }

    const existing = readStoredAttribution() || {};
    const merged: StoredAttribution = {
      utmSource: utmSource ?? existing.utmSource,
      utmMedium: utmMedium ?? existing.utmMedium,
      utmCampaign: utmCampaign ?? existing.utmCampaign,
      refCode: refCode ?? existing.refCode,
      landingPath: existing.landingPath || window.location.pathname,
    };
    sessionStorage.setItem(ATTRIBUTION_STORAGE_KEY, JSON.stringify(merged));
    return merged;
  } catch {
    return null;
  }
}

export function readStoredAttribution(): StoredAttribution | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(ATTRIBUTION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as StoredAttribution;
  } catch {
    return null;
  }
}

export function clearStoredAttribution(): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem(ATTRIBUTION_STORAGE_KEY);
  } catch {
    // ignore
  }
}
