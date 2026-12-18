import crypto from "crypto";
import { db } from "../db/connection.js";
import {
  users,
  requirements,
  affiliate_offers,
} from "../db/schema.js";
import { SEEDED_AFFILIATE_OFFERS } from "../routes/affiliate.js";

// Regional Tender Data Interface
export interface RegionalTender {
  id: string;
  title: string;
  description: string;
  city: string;
  state: string;
  pincode: string;
  budget: number;
  category: string;
  sector: "IT" | "Construction" | "Logistics" | "Legal";
  deadlineHours: number;
  auctionEndsAt: string;
  status: "open";
  customData: Record<string, any>;
  createdAt: string;
}

// Canonical high-value regional tenders for OmniBid India
export const SEEDED_REGIONAL_TENDERS: RegionalTender[] = [
  {
    id: "a0000000-0000-0000-0000-000000000001",
    title: "Supply of 500 MT Fe 550D TMT Rebars for HITEC City Metro Rail Extension",
    description:
      "Supply of 500 MT Fe 550D primary steel TMT rebars for HITEC City Metro Rail Extension corridor construction conforming to IS 1786 with mill test certificates.",
    city: "Hyderabad",
    state: "Telangana",
    pincode: "500081",
    budget: 2400000,
    category: "construction",
    sector: "Construction",
    deadlineHours: 72,
    auctionEndsAt: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    status: "open",
    customData: {
      quantity: 500,
      unit: "MT",
      grade: "Fe 550D",
      spec: "IS 1786:2008",
      project: "HITEC City Metro Rail Extension",
    },
    createdAt: new Date().toISOString(),
  },
  {
    id: "a0000000-0000-0000-0000-000000000002",
    title: "Ready-Mix Concrete M40 Grade 1200 CuM for Bandra Commercial Tower",
    description:
      "Ready-Mix Concrete M40 Grade 1200 CuM for Bandra Commercial Tower foundation casting and shear walls with continuous batching and slump retention admixtures.",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400051",
    budget: 5400000,
    category: "construction",
    sector: "Construction",
    deadlineHours: 96,
    auctionEndsAt: new Date(Date.now() + 96 * 3600 * 1000).toISOString(),
    status: "open",
    customData: {
      quantity: 1200,
      unit: "CuM",
      grade: "M40 RMC",
      project: "Bandra Commercial Tower",
    },
    createdAt: new Date().toISOString(),
  },
  {
    id: "a0000000-0000-0000-0000-000000000003",
    title: "HVAC Ducting & High-Pressure Piping for Electronic City Data Center",
    description:
      "HVAC Ducting & High-Pressure Piping for Electronic City Data Center Tier-4 server halls with GI ducting, chilled water loops, and pressure testing.",
    city: "Bengaluru",
    state: "Karnataka",
    pincode: "560100",
    budget: 3800000,
    category: "commercial_plumbing",
    sector: "Construction",
    deadlineHours: 48,
    auctionEndsAt: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
    status: "open",
    customData: {
      scope: "Turnkey HVAC ducting and high-pressure chilled water piping",
      project: "Electronic City Data Center",
    },
    createdAt: new Date().toISOString(),
  },
  {
    id: "a0000000-0000-0000-0000-000000000004",
    title: "Marine Grade Structural Steel Fabrications for Vizag Port Terminal",
    description:
      "Marine Grade Structural Steel Fabrications for Vizag Port Terminal with heavy epoxy coating, anti-corrosive primer, and ultrasonic testing.",
    city: "Visakhapatnam",
    state: "Andhra Pradesh",
    pincode: "530035",
    budget: 4200000,
    category: "steel",
    sector: "Construction",
    deadlineHours: 120,
    auctionEndsAt: new Date(Date.now() + 120 * 3600 * 1000).toISOString(),
    status: "open",
    customData: {
      grade: "Marine Grade Structural Steel",
      project: "Vizag Port Deepwater Cargo Terminal",
    },
    createdAt: new Date().toISOString(),
  },
  {
    id: "a0000000-0000-0000-0000-000000000005",
    title: "Industrial Firefighting Piping & High-Capacity Hydrant Grid in Noida",
    description:
      "Industrial Firefighting Piping & High-Capacity Hydrant Grid in Noida Sector 62 industrial plant conforming to NBC and NFPA standards with jockey pumps.",
    city: "Noida",
    state: "Uttar Pradesh",
    pincode: "201301",
    budget: 1850000,
    category: "industrial_safety",
    sector: "Construction",
    deadlineHours: 60,
    auctionEndsAt: new Date(Date.now() + 60 * 3600 * 1000).toISOString(),
    status: "open",
    customData: {
      scope: "Industrial Firefighting Piping & High-Capacity Hydrant Grid",
      location: "Noida Sector 62 (Delhi NCR)",
      compliance: "NBC / NFPA",
    },
    createdAt: new Date().toISOString(),
  },
];

// In-memory tender repository
const memoryTendersMap = new Map<string, RegionalTender>();
for (const tender of SEEDED_REGIONAL_TENDERS) {
  memoryTendersMap.set(tender.id, tender);
}

export function getRegionalTenders(): RegionalTender[] {
  return Array.from(memoryTendersMap.values());
}

export function getRegionalTenderById(id: string): RegionalTender | undefined {
  return memoryTendersMap.get(id);
}

export function registerRegionalTender(tender: RegionalTender): void {
  if (!memoryTendersMap.has(tender.id)) {
    memoryTendersMap.set(tender.id, tender);
  }
}

// VAPID Key Manager
let cachedVapidPublicKey = process.env.VAPID_PUBLIC_KEY || "";
let cachedVapidPrivateKey = process.env.VAPID_PRIVATE_KEY || "";

const DISALLOWED_VAPID_MARKERS = [
  "omnibid-india-production-ephemeral-vapid-seed-v1",
  "changeme",
  "mock",
  "placeholder",
  "test-vapid",
];

/**
 * Validates that a VAPID public/private keypair is a genuine NIST P-256 (prime256v1) EC keypair
 * whose public point mathematically matches the 32-byte private scalar.
 */
export function validateVapidKeyPair(
  publicKey: string,
  privateKey: string
): { valid: boolean; reason?: string } {
  const pub = (publicKey || "").trim();
  const priv = (privateKey || "").trim();
  if (!pub || !priv) {
    return { valid: false, reason: "Missing VAPID_PUBLIC_KEY or VAPID_PRIVATE_KEY" };
  }

  const lower = `${pub} ${priv}`.toLowerCase();
  if (DISALLOWED_VAPID_MARKERS.some((marker) => lower.includes(marker))) {
    return { valid: false, reason: "Placeholder VAPID keys are forbidden" };
  }

  try {
    const privBuf = Buffer.from(priv, "base64url");
    const pubBuf = Buffer.from(pub, "base64url");
    if (privBuf.length !== 32 || pubBuf.length !== 65 || pubBuf[0] !== 0x04) {
      return { valid: false, reason: "Invalid EC P-256 VAPID key byte lengths" };
    }
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(privBuf);
    const derivedPub = ecdh.getPublicKey("base64url");
    if (derivedPub !== pub) {
      return { valid: false, reason: "VAPID public key does not match private key" };
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: "Malformed EC P-256 VAPID keypair" };
  }
}

export function resetVapidCacheForTests(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error("resetVapidCacheForTests is forbidden in production");
  }
  cachedVapidPublicKey = "";
  cachedVapidPrivateKey = "";
}

export function isVapidReady(): { ok: boolean; mode: "configured" | "ephemeral-dev" | "invalid"; reason?: string } {
  const envPub = (process.env.VAPID_PUBLIC_KEY || cachedVapidPublicKey || "").trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || cachedVapidPrivateKey || "").trim();
  if (!envPub || !envPriv) {
    return { ok: false, mode: "invalid", reason: "VAPID keys not initialized" };
  }
  const check = validateVapidKeyPair(envPub, envPriv);
  if (!check.valid) {
    return { ok: false, mode: "invalid", reason: check.reason };
  }
  return {
    ok: true,
    mode: process.env.NODE_ENV === "production" ? "configured" : "ephemeral-dev",
  };
}

/**
 * Ensures valid EC P-256 VAPID keys exist.
 * - Production: MUST be explicitly supplied via VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY and pass EC P-256 validation.
 *   Never falls back to deterministic or auto-generated keys in production.
 * - Non-production (dev/test): If missing, generates a fresh random ephemeral EC P-256 keypair once per process.
 */
export function initVapidKeys(): { publicKey: string; privateKey: string } {
  const envPub = (process.env.VAPID_PUBLIC_KEY || "").trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY || "").trim();

  if (envPub || envPriv) {
    const validation = validateVapidKeyPair(envPub, envPriv);
    if (!validation.valid) {
      throw new Error(`Invalid VAPID configuration: ${validation.reason}`);
    }
    cachedVapidPublicKey = envPub;
    cachedVapidPrivateKey = envPriv;
    return { publicKey: cachedVapidPublicKey, privateKey: cachedVapidPrivateKey };
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be configured with valid EC P-256 keys in production."
    );
  }

  if (cachedVapidPublicKey && cachedVapidPrivateKey) {
    const cachedCheck = validateVapidKeyPair(cachedVapidPublicKey, cachedVapidPrivateKey);
    if (cachedCheck.valid) {
      return { publicKey: cachedVapidPublicKey, privateKey: cachedVapidPrivateKey };
    }
  }

  // Non-production dev/test only: generate fresh cryptographically random ephemeral P-256 keys
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();

  cachedVapidPublicKey = ecdh.getPublicKey("base64url");
  cachedVapidPrivateKey = ecdh.getPrivateKey("base64url");

  process.env.VAPID_PUBLIC_KEY = cachedVapidPublicKey;
  process.env.VAPID_PRIVATE_KEY = cachedVapidPrivateKey;

  console.log("[AutoBootstrap] Generated fresh non-production ephemeral EC P-256 VAPID keypair.");

  return { publicKey: cachedVapidPublicKey, privateKey: cachedVapidPrivateKey };
}

/**
 * Returns active VAPID public key for Web Push notifications.
 */
export function getVapidPublicKey(): string {
  if (!cachedVapidPublicKey) {
    initVapidKeys();
  }
  return cachedVapidPublicKey;
}

/**
 * Returns active VAPID private key.
 */
export function getVapidPrivateKey(): string {
  if (!cachedVapidPrivateKey) {
    initVapidKeys();
  }
  return cachedVapidPrivateKey;
}

let bootstrapPromise: Promise<void> | null = null;

/**
 * Main Auto-Bootstrap Engine:
 * 1. Validates/initializes VAPID keys (strictly failing in production if missing/invalid).
 * 2. Ensures the 10 Indian B2B Affiliate Offers exist or fallbacks are ready.
 * 3. Ensures high-value regional tenders exist in the primary database.
 */
export async function autoBootstrap(): Promise<void> {
  if (bootstrapPromise) return bootstrapPromise;

  bootstrapPromise = (async () => {
    console.log("🚀 [AutoBootstrap] Initializing OmniBid bootstrap engine...");

    // 1. Validate & load VAPID keys (throws in production if missing or invalid)
    initVapidKeys();

    // 2. Ensure in-memory regional tender index is populated for non-DB discovery routes
    for (const tender of SEEDED_REGIONAL_TENDERS) {
      if (!memoryTendersMap.has(tender.id)) {
        memoryTendersMap.set(tender.id, tender);
      }
    }

    // 3. Database seeding
    const hasDbUrl = Boolean((process.env.DATABASE_URL || "").trim());
    if (process.env.NODE_ENV === "production" && !hasDbUrl) {
      throw new Error("DATABASE_URL is required in production.");
    }

    if (hasDbUrl || process.env.VITEST === "true" || process.env.ALLOW_MOCK_DB === "true") {
      try {
        await db
          .insert(affiliate_offers)
          .values(
            SEEDED_AFFILIATE_OFFERS.map((offer) => ({
              id: offer.id,
              title: offer.title,
              category_keywords: offer.category_keywords,
              partner_name: offer.partner_name,
              target_url: offer.target_url,
              commission_type: offer.commission_type,
              cpc_or_cpa_inr: offer.cpc_or_cpa_inr,
              badge_text: offer.badge_text,
              cta_text: offer.cta_text,
              active: offer.active,
            }))
          )
          .onConflictDoNothing();

        const buyerId = "00000000-0000-0000-0000-000000000099";
        await db
          .insert(users)
          .values([
            {
              id: buyerId,
              role: "buyer",
              name: "OmniBid Regional Infrastructure Procurement",
              email: "procurement@omnibid.in",
              phone: "+919876543299",
              city: "Hyderabad",
              state: "Telangana",
              stateCode: "36",
              entityType: "company",
              kycStatus: "verified",
              digilockerVerified: true,
              subscriptionTier: "pro",
            },
          ])
          .onConflictDoNothing();

        const dbTenders = SEEDED_REGIONAL_TENDERS.map((t) => ({
          id: t.id,
          buyerId,
          title: t.title,
          description: t.description,
          sector: t.sector,
          city: t.city,
          state: t.state,
          pincode: t.pincode,
          maxBudget: String(t.budget),
          budget: String(t.budget),
          budgetInr: String(t.budget),
          language: "en",
          timeline: `${t.deadlineHours} hours`,
          deadlineHours: t.deadlineHours,
          auctionEndsAt: new Date(t.auctionEndsAt),
          status: "open" as const,
          customData: {
            ...t.customData,
            city: t.city,
            state: t.state,
            pincode: t.pincode,
            category: t.category,
            description: t.description,
          },
        }));

        await db.insert(requirements).values(dbTenders).onConflictDoNothing();
      } catch (dbErr: any) {
        if (process.env.NODE_ENV === "production") {
          throw dbErr;
        }
        console.warn(`[AutoBootstrap] Database seed skipped outside production (${dbErr.message}).`);
      }
    }

    console.log("✅ [AutoBootstrap] OmniBid bootstrap completed successfully.");
  })().catch((err) => {
    bootstrapPromise = null;
    throw err;
  });

  return bootstrapPromise;
}
