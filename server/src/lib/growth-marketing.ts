import { z } from "zod";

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

export const LEAD_ROLES = [
  "buyer",
  "contractor",
  "architect_pmc",
  "material_dealer",
] as const;

export const LEAD_STAGES = [
  "prospect",
  "contacted",
  "replied",
  "onboarded",
  "first_activity",
] as const;

export const LEAD_CHANNELS = [
  "whatsapp_group",
  "walkin_dealer",
  "linkedin_dm",
  "google_business_profile",
  "contractor_referral",
  "ts_rera_directory",
  "hyderabad_landing_form",
  "direct_call",
] as const;

export type LeadRole = (typeof LEAD_ROLES)[number];
export type LeadStage = (typeof LEAD_STAGES)[number];
export type LeadChannel = (typeof LEAD_CHANNELS)[number];

export interface GrowthLead {
  id: string;
  name: string;
  organization: string;
  role: LeadRole;
  zone: string;
  phone: string;
  email: string;
  channel: LeadChannel;
  stage: LeadStage;
  projectScope: string;
  estimatedValueInr: number | null;
  notes: string;
  nextFollowUpDate: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlaybookTaskState {
  taskId: string;
  completed: boolean;
  notes: string;
  updatedAt: string;
}

export interface AttributionRecord {
  id: string;
  userId: string;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  refCode: string | null;
  landingPath: string | null;
  createdAt: string;
}

export const indianPhoneRegex = /^(\+91[\s-]?)?[6-9]\d{9}$/;

export const publicLeadInputSchema = z.object({
  name: z.string().trim().min(2, "Please enter your full name").max(120),
  organization: z.string().trim().max(140).optional().default(""),
  role: z.enum(LEAD_ROLES),
  zone: z.string().trim().min(2, "Select your Hyderabad / Telangana area").max(120),
  phone: z
    .string()
    .trim()
    .refine(
      (val) => indianPhoneRegex.test(val.replace(/[\s-]/g, "")),
      "Enter a valid 10-digit Indian mobile number"
    ),
  email: z
    .string()
    .trim()
    .email("Enter a valid email address")
    .optional()
    .or(z.literal("")),
  projectScope: z.string().trim().min(5, "Briefly describe your civil works need or trade").max(600),
  estimatedValueInr: z.number().int().min(0).max(500_000_000).nullable().optional(),
  utmSource: z.string().trim().max(80).nullable().optional(),
  utmMedium: z.string().trim().max(80).nullable().optional(),
  utmCampaign: z.string().trim().max(120).nullable().optional(),
});

export const adminLeadInputSchema = z.object({
  name: z.string().trim().min(2).max(120),
  organization: z.string().trim().max(140).optional().default(""),
  role: z.enum(LEAD_ROLES),
  zone: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(7).max(24),
  email: z.string().trim().email().optional().or(z.literal("")),
  channel: z.enum(LEAD_CHANNELS).default("whatsapp_group"),
  stage: z.enum(LEAD_STAGES).default("prospect"),
  projectScope: z.string().trim().max(600).optional().default(""),
  estimatedValueInr: z.number().int().min(0).max(500_000_000).nullable().optional(),
  notes: z.string().trim().max(1000).optional().default(""),
  nextFollowUpDate: z.string().trim().max(32).nullable().optional(),
  utmSource: z.string().trim().max(80).nullable().optional(),
  utmMedium: z.string().trim().max(80).nullable().optional(),
  utmCampaign: z.string().trim().max(120).nullable().optional(),
});

export const adminLeadPatchSchema = z.object({
  stage: z.enum(LEAD_STAGES).optional(),
  notes: z.string().trim().max(1000).optional(),
  nextFollowUpDate: z.string().trim().max(32).nullable().optional(),
  channel: z.enum(LEAD_CHANNELS).optional(),
  zone: z.string().trim().min(2).max(120).optional(),
  estimatedValueInr: z.number().int().min(0).max(500_000_000).nullable().optional(),
});

export const attributionInputSchema = z.object({
  utmSource: z.string().trim().max(80).nullable().optional(),
  utmMedium: z.string().trim().max(80).nullable().optional(),
  utmCampaign: z.string().trim().max(120).nullable().optional(),
  refCode: z.string().trim().max(40).nullable().optional(),
  landingPath: z.string().trim().max(240).nullable().optional(),
});

/**
 * Neutralizes spreadsheet formula injection (CSV injection) and quotes per RFC 4180.
 */
export function sanitizeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '""';
  let str = String(value).replace(/\r\n/g, " ").replace(/[\r\n]/g, " ");
  if (/^[=+\-@\t]/.test(str)) {
    str = `'${str}`;
  }
  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function serializeLeadsToCsv(leads: GrowthLead[]): string {
  const headers = [
    "ID",
    "Name",
    "Organization",
    "Role",
    "Hyderabad Zone",
    "Phone",
    "Email",
    "Channel",
    "Stage",
    "Project Scope",
    "Est Value (INR)",
    "Next Follow-up",
    "UTM Source",
    "UTM Campaign",
    "Notes",
    "Created At",
  ];

  const rows = leads.map((lead) =>
    [
      lead.id,
      lead.name,
      lead.organization,
      lead.role,
      lead.zone,
      lead.phone,
      lead.email,
      lead.channel,
      lead.stage,
      lead.projectScope,
      lead.estimatedValueInr ?? "",
      lead.nextFollowUpDate ?? "",
      lead.utmSource ?? "",
      lead.utmCampaign ?? "",
      lead.notes,
      lead.createdAt,
    ]
      .map(sanitizeCsvCell)
      .join(",")
  );

  return [headers.map(sanitizeCsvCell).join(","), ...rows].join("\n");
}
