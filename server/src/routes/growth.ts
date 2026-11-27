import crypto from "crypto";
import { Router, type IRouter, type Request, type Response } from "express";
import { db, usersTable, requirementsTable, bidsTable, referralsTable } from "@omnibid/db";
import { pool, isServerUsingMockDb } from "../db/connection.js";
import { requireAuth, requireAdmin } from "../middlewares/auth.js";
import { SlidingWindowRateLimiter } from "../lib/security.js";
import {
  adminLeadInputSchema,
  adminLeadPatchSchema,
  attributionInputSchema,
  publicLeadInputSchema,
  serializeLeadsToCsv,
  type AttributionRecord,
  type GrowthLead,
  type PlaybookTaskState,
} from "../lib/growth-marketing.js";

const router: IRouter = Router();

const publicLeadLimiter = new SlidingWindowRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 15,
  keyPrefix: "growth-public-lead",
});

// Fallback in-memory stores used ONLY when PostgreSQL is unreachable in local/offline dev
const memoryLeads = new Map<string, GrowthLead>();
const memoryPlaybook = new Map<string, PlaybookTaskState>();
const memoryAttributions = new Map<string, AttributionRecord>();

let tablesEnsured = false;

async function ensureGrowthTables(): Promise<boolean> {
  if (isServerUsingMockDb() || !pool) return false;
  if (tablesEnsured) return true;

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS growth_leads (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        organization TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL,
        zone TEXT NOT NULL,
        phone TEXT NOT NULL,
        email TEXT NOT NULL DEFAULT '',
        channel TEXT NOT NULL DEFAULT 'hyderabad_landing_form',
        stage TEXT NOT NULL DEFAULT 'prospect',
        project_scope TEXT NOT NULL DEFAULT '',
        estimated_value_inr INTEGER,
        notes TEXT NOT NULL DEFAULT '',
        next_follow_up_date TEXT,
        utm_source TEXT,
        utm_medium TEXT,
        utm_campaign TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS growth_playbook_tasks (
        task_id TEXT PRIMARY KEY,
        completed BOOLEAN NOT NULL DEFAULT FALSE,
        notes TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS growth_attributions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        utm_source TEXT,
        utm_medium TEXT,
        utm_campaign TEXT,
        ref_code TEXT,
        landing_path TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    tablesEnsured = true;
    return true;
  } catch (err) {
    console.warn("[Growth] Could not ensure PostgreSQL growth tables, falling back:", err);
    return false;
  }
}

function mapRowToLead(row: any): GrowthLead {
  return {
    id: String(row.id),
    name: String(row.name),
    organization: String(row.organization ?? ""),
    role: row.role,
    zone: String(row.zone),
    phone: String(row.phone),
    email: String(row.email ?? ""),
    channel: row.channel,
    stage: row.stage,
    projectScope: String(row.project_scope ?? ""),
    estimatedValueInr:
      row.estimated_value_inr !== null && row.estimated_value_inr !== undefined
        ? Number(row.estimated_value_inr)
        : null,
    notes: String(row.notes ?? ""),
    nextFollowUpDate: row.next_follow_up_date ?? null,
    utmSource: row.utm_source ?? null,
    utmMedium: row.utm_medium ?? null,
    utmCampaign: row.utm_campaign ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function isLikelyDemoRecord(email?: string | null, title?: string | null): boolean {
  const e = (email || "").toLowerCase();
  const t = (title || "").toLowerCase();
  if (
    e.includes("@demo.") ||
    e.includes("@example.") ||
    e.includes("seed") ||
    e.includes("mock") ||
    e.includes("demo@omnibid")
  ) {
    return true;
  }
  if (t.includes("[demo]") || t.includes("[sample]")) {
    return true;
  }
  return false;
}

/**
 * POST /api/growth/leads/public
 * Rate-limited public lead intake for the Hyderabad & Telangana Civil Works Pilot page.
 */
router.post(
  "/growth/leads/public",
  publicLeadLimiter.middleware(),
  async (req: Request, res: Response): Promise<void> => {
    const parsed = publicLeadInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Invalid lead submission",
      });
      return;
    }

    const now = new Date().toISOString();
    const lead: GrowthLead = {
      id: `lead_${crypto.randomUUID().slice(0, 12)}`,
      name: parsed.data.name,
      organization: parsed.data.organization || "",
      role: parsed.data.role,
      zone: parsed.data.zone,
      phone: parsed.data.phone.replace(/[\s-]/g, ""),
      email: parsed.data.email || "",
      channel: "hyderabad_landing_form",
      stage: "prospect",
      projectScope: parsed.data.projectScope,
      estimatedValueInr: parsed.data.estimatedValueInr ?? null,
      notes: "",
      nextFollowUpDate: null,
      utmSource: parsed.data.utmSource ?? "organic_direct",
      utmMedium: parsed.data.utmMedium ?? "landing_page",
      utmCampaign: parsed.data.utmCampaign ?? "hyderabad_civil_pilot",
      createdAt: now,
      updatedAt: now,
    };

    try {
      const hasPg = await ensureGrowthTables();
      if (hasPg && pool) {
        await pool.query(
          `INSERT INTO growth_leads
            (id, name, organization, role, zone, phone, email, channel, stage, project_scope, estimated_value_inr, notes, next_follow_up_date, utm_source, utm_medium, utm_campaign, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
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
            lead.estimatedValueInr,
            lead.notes,
            lead.nextFollowUpDate,
            lead.utmSource,
            lead.utmMedium,
            lead.utmCampaign,
            lead.createdAt,
            lead.updatedAt,
          ]
        );
      } else {
        memoryLeads.set(lead.id, lead);
      }

      res.status(201).json({
        ok: true,
        leadId: lead.id,
        message: "Your Hyderabad pilot inquiry has been recorded.",
      });
    } catch (err) {
      console.error("[Growth] Public lead intake error:", err);
      res.status(500).json({ error: "Could not save your inquiry right now. Please try again." });
    }
  }
);

/**
 * POST /api/growth/attribution
 * Captures UTM source / campaign / referral code for the authenticated user on signup.
 */
router.post(
  "/growth/attribution",
  requireAuth,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = attributionInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid attribution payload" });
      return;
    }

    const record: AttributionRecord = {
      id: `attr_${crypto.randomUUID().slice(0, 12)}`,
      userId: req.user!.userId,
      utmSource: parsed.data.utmSource ?? null,
      utmMedium: parsed.data.utmMedium ?? null,
      utmCampaign: parsed.data.utmCampaign ?? null,
      refCode: parsed.data.refCode ?? null,
      landingPath: parsed.data.landingPath ?? null,
      createdAt: new Date().toISOString(),
    };

    try {
      const hasPg = await ensureGrowthTables();
      if (hasPg && pool) {
        await pool.query(
          `INSERT INTO growth_attributions (id, user_id, utm_source, utm_medium, utm_campaign, ref_code, landing_path, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            record.id,
            record.userId,
            record.utmSource,
            record.utmMedium,
            record.utmCampaign,
            record.refCode,
            record.landingPath,
            record.createdAt,
          ]
        );
      } else {
        memoryAttributions.set(record.id, record);
      }

      res.status(201).json({ ok: true, id: record.id });
    } catch (err) {
      console.error("[Growth] Attribution save error:", err);
      res.status(500).json({ error: "Failed to record attribution" });
    }
  }
);

async function fetchAllLeads(): Promise<GrowthLead[]> {
  const hasPg = await ensureGrowthTables();
  if (hasPg && pool) {
    const result = await pool.query(`SELECT * FROM growth_leads ORDER BY created_at DESC LIMIT 500`);
    return result.rows.map(mapRowToLead);
  }
  return Array.from(memoryLeads.values()).sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
  );
}

/**
 * GET /api/growth/overview
 * Founder/Admin real-only pilot funnel metrics (separating real activity from demo/seeded data).
 */
router.get(
  "/growth/overview",
  requireAuth,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const leads = await fetchAllLeads();

      let attributions: AttributionRecord[] = [];
      const hasPg = await ensureGrowthTables();
      if (hasPg && pool) {
        const attrRes = await pool.query(
          `SELECT * FROM growth_attributions ORDER BY created_at DESC LIMIT 500`
        );
        attributions = attrRes.rows.map((r: any) => ({
          id: String(r.id),
          userId: String(r.user_id),
          utmSource: r.utm_source ?? null,
          utmMedium: r.utm_medium ?? null,
          utmCampaign: r.utm_campaign ?? null,
          refCode: r.ref_code ?? null,
          landingPath: r.landing_path ?? null,
          createdAt: new Date(r.created_at).toISOString(),
        }));
      } else {
        attributions = Array.from(memoryAttributions.values());
      }

      const [allUsers, allReqs, allBids, allReferrals] = await Promise.all([
        db.select().from(usersTable),
        db.select().from(requirementsTable),
        db.select().from(bidsTable),
        db.select().from(referralsTable),
      ]);

      const realUsers = allUsers.filter((u: any) => !isLikelyDemoRecord(u.email));
      const realHyderabadUsers = realUsers.filter((u: any) => {
        const loc = `${u.city || ""} ${u.state || ""}`.toLowerCase();
        return loc.includes("hyderabad") || loc.includes("telangana") || loc.includes("secunderabad");
      });

      const realReqs = allReqs.filter((r: any) => !isLikelyDemoRecord(null, r.title));
      const realHyderabadCivilReqs = realReqs.filter((r: any) => {
        const loc = `${r.city || ""} ${r.state || ""}`.toLowerCase();
        return loc.includes("hyderabad") || loc.includes("telangana") || loc.includes("secunderabad");
      });

      const realReqIds = new Set(realReqs.map((r: any) => r.id));
      const realBids = allBids.filter((b: any) => realReqIds.has(b.requirementId));

      const stageCounts: Record<string, number> = {
        prospect: 0,
        contacted: 0,
        replied: 0,
        onboarded: 0,
        first_activity: 0,
      };
      const channelCounts: Record<string, number> = {};
      const roleCounts: Record<string, number> = {
        buyer: 0,
        contractor: 0,
        architect_pmc: 0,
        material_dealer: 0,
      };

      for (const lead of leads) {
        stageCounts[lead.stage] = (stageCounts[lead.stage] || 0) + 1;
        channelCounts[lead.channel] = (channelCounts[lead.channel] || 0) + 1;
        roleCounts[lead.role] = (roleCounts[lead.role] || 0) + 1;
      }

      const utmSourceCounts: Record<string, number> = {};
      for (const a of attributions) {
        const src = a.utmSource || "direct";
        utmSourceCounts[src] = (utmSourceCounts[src] || 0) + 1;
      }

      res.json({
        storageMode: hasPg ? "postgresql" : "local_memory_fallback",
        pilotTargets: {
          hyderabadContractors: 20,
          realBuyerBoqs: 5,
          avgBidsPerBoq: 3,
          awardedContracts: 2,
        },
        funnel: {
          totalLeads: leads.length,
          leadsByStage: stageCounts,
          leadsByRole: roleCounts,
          leadsByChannel: channelCounts,
          realUsersCount: realUsers.length,
          demoUsersExcluded: allUsers.length - realUsers.length,
          realHyderabadUsersCount: realHyderabadUsers.length,
          realRequirementsCount: realReqs.length,
          realHyderabadRequirementsCount: realHyderabadCivilReqs.length,
          realBidsCount: realBids.length,
          totalReferralsCount: allReferrals.length,
          convertedReferralsCount: allReferrals.filter((r: any) =>
            ["signed_up", "converted", "rewarded"].includes(r.status)
          ).length,
          utmSignupsBySource: utmSourceCounts,
        },
      });
    } catch (err) {
      console.error("[Growth] Overview error:", err);
      res.status(500).json({ error: "Failed to load growth overview" });
    }
  }
);

/**
 * GET /api/growth/leads
 */
router.get(
  "/growth/leads",
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const leads = await fetchAllLeads();
      const stage = typeof req.query.stage === "string" ? req.query.stage : "";
      const role = typeof req.query.role === "string" ? req.query.role : "";
      const channel = typeof req.query.channel === "string" ? req.query.channel : "";
      const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";

      const filtered = leads.filter((lead) => {
        if (stage && stage !== "all" && lead.stage !== stage) return false;
        if (role && role !== "all" && lead.role !== role) return false;
        if (channel && channel !== "all" && lead.channel !== channel) return false;
        if (search) {
          const hay = `${lead.name} ${lead.organization} ${lead.zone} ${lead.phone} ${lead.projectScope} ${lead.notes}`.toLowerCase();
          if (!hay.includes(search)) return false;
        }
        return true;
      });

      res.json({ leads: filtered, total: filtered.length });
    } catch (err) {
      console.error("[Growth] Fetch leads error:", err);
      res.status(500).json({ error: "Failed to fetch outreach leads" });
    }
  }
);

/**
 * POST /api/growth/leads
 */
router.post(
  "/growth/leads",
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const parsed = adminLeadInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid lead data" });
      return;
    }

    const now = new Date().toISOString();
    const lead: GrowthLead = {
      id: `lead_${crypto.randomUUID().slice(0, 12)}`,
      name: parsed.data.name,
      organization: parsed.data.organization || "",
      role: parsed.data.role,
      zone: parsed.data.zone,
      phone: parsed.data.phone,
      email: parsed.data.email || "",
      channel: parsed.data.channel,
      stage: parsed.data.stage,
      projectScope: parsed.data.projectScope || "",
      estimatedValueInr: parsed.data.estimatedValueInr ?? null,
      notes: parsed.data.notes || "",
      nextFollowUpDate: parsed.data.nextFollowUpDate ?? null,
      utmSource: parsed.data.utmSource ?? null,
      utmMedium: parsed.data.utmMedium ?? null,
      utmCampaign: parsed.data.utmCampaign ?? null,
      createdAt: now,
      updatedAt: now,
    };

    try {
      const hasPg = await ensureGrowthTables();
      if (hasPg && pool) {
        await pool.query(
          `INSERT INTO growth_leads
            (id, name, organization, role, zone, phone, email, channel, stage, project_scope, estimated_value_inr, notes, next_follow_up_date, utm_source, utm_medium, utm_campaign, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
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
            lead.estimatedValueInr,
            lead.notes,
            lead.nextFollowUpDate,
            lead.utmSource,
            lead.utmMedium,
            lead.utmCampaign,
            lead.createdAt,
            lead.updatedAt,
          ]
        );
      } else {
        memoryLeads.set(lead.id, lead);
      }
      res.status(201).json(lead);
    } catch (err) {
      console.error("[Growth] Create lead error:", err);
      res.status(500).json({ error: "Failed to save lead" });
    }
  }
);

/**
 * PATCH /api/growth/leads/:id
 */
router.patch(
  "/growth/leads/:id",
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id);
    const parsed = adminLeadPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid update" });
      return;
    }

    const updatedAt = new Date().toISOString();
    try {
      const hasPg = await ensureGrowthTables();
      if (hasPg && pool) {
        const existingRes = await pool.query(`SELECT * FROM growth_leads WHERE id = $1`, [id]);
        if (existingRes.rows.length === 0) {
          res.status(404).json({ error: "Lead not found" });
          return;
        }
        const cur = mapRowToLead(existingRes.rows[0]);
        const next: GrowthLead = {
          ...cur,
          stage: parsed.data.stage ?? cur.stage,
          notes: parsed.data.notes ?? cur.notes,
          nextFollowUpDate:
            parsed.data.nextFollowUpDate !== undefined
              ? parsed.data.nextFollowUpDate
              : cur.nextFollowUpDate,
          channel: parsed.data.channel ?? cur.channel,
          zone: parsed.data.zone ?? cur.zone,
          estimatedValueInr:
            parsed.data.estimatedValueInr !== undefined
              ? parsed.data.estimatedValueInr
              : cur.estimatedValueInr,
          updatedAt,
        };
        await pool.query(
          `UPDATE growth_leads
           SET stage = $1, notes = $2, next_follow_up_date = $3, channel = $4, zone = $5, estimated_value_inr = $6, updated_at = $7
           WHERE id = $8`,
          [
            next.stage,
            next.notes,
            next.nextFollowUpDate,
            next.channel,
            next.zone,
            next.estimatedValueInr,
            next.updatedAt,
            id,
          ]
        );
        res.json(next);
        return;
      }

      const cur = memoryLeads.get(id);
      if (!cur) {
        res.status(404).json({ error: "Lead not found" });
        return;
      }
      const next: GrowthLead = {
        ...cur,
        stage: parsed.data.stage ?? cur.stage,
        notes: parsed.data.notes ?? cur.notes,
        nextFollowUpDate:
          parsed.data.nextFollowUpDate !== undefined
            ? parsed.data.nextFollowUpDate
            : cur.nextFollowUpDate,
        channel: parsed.data.channel ?? cur.channel,
        zone: parsed.data.zone ?? cur.zone,
        estimatedValueInr:
          parsed.data.estimatedValueInr !== undefined
            ? parsed.data.estimatedValueInr
            : cur.estimatedValueInr,
        updatedAt,
      };
      memoryLeads.set(id, next);
      res.json(next);
    } catch (err) {
      console.error("[Growth] Update lead error:", err);
      res.status(500).json({ error: "Failed to update lead" });
    }
  }
);

/**
 * DELETE /api/growth/leads/:id
 */
router.delete(
  "/growth/leads/:id",
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id);
    try {
      const hasPg = await ensureGrowthTables();
      if (hasPg && pool) {
        await pool.query(`DELETE FROM growth_leads WHERE id = $1`, [id]);
      } else {
        memoryLeads.delete(id);
      }
      res.json({ ok: true });
    } catch (err) {
      console.error("[Growth] Delete lead error:", err);
      res.status(500).json({ error: "Failed to delete lead" });
    }
  }
);

/**
 * GET /api/growth/leads/export.csv
 */
router.get(
  "/growth/leads/export.csv",
  requireAuth,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const leads = await fetchAllLeads();
      const csv = serializeLeadsToCsv(leads);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="omnibid-hyderabad-outreach-leads.csv"`
      );
      res.status(200).send(csv);
    } catch (err) {
      console.error("[Growth] CSV export error:", err);
      res.status(500).json({ error: "Failed to export CSV" });
    }
  }
);

/**
 * GET /api/growth/playbook
 */
router.get(
  "/growth/playbook",
  requireAuth,
  requireAdmin,
  async (_req: Request, res: Response): Promise<void> => {
    try {
      const hasPg = await ensureGrowthTables();
      if (hasPg && pool) {
        const result = await pool.query(`SELECT * FROM growth_playbook_tasks`);
        const tasks: Record<string, PlaybookTaskState> = {};
        for (const row of result.rows) {
          tasks[row.task_id] = {
            taskId: String(row.task_id),
            completed: Boolean(row.completed),
            notes: String(row.notes ?? ""),
            updatedAt: new Date(row.updated_at).toISOString(),
          };
        }
        res.json({ tasks });
        return;
      }

      const tasks: Record<string, PlaybookTaskState> = {};
      for (const [key, val] of memoryPlaybook.entries()) {
        tasks[key] = val;
      }
      res.json({ tasks });
    } catch (err) {
      console.error("[Growth] Playbook load error:", err);
      res.status(500).json({ error: "Failed to load playbook progress" });
    }
  }
);

/**
 * PATCH /api/growth/playbook/:taskId
 */
router.patch(
  "/growth/playbook/:taskId",
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const taskId = String(req.params.taskId).slice(0, 64);
    const completed = Boolean(req.body?.completed);
    const notes = typeof req.body?.notes === "string" ? req.body.notes.slice(0, 500) : "";
    const updatedAt = new Date().toISOString();

    const state: PlaybookTaskState = { taskId, completed, notes, updatedAt };

    try {
      const hasPg = await ensureGrowthTables();
      if (hasPg && pool) {
        await pool.query(
          `INSERT INTO growth_playbook_tasks (task_id, completed, notes, updated_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (task_id) DO UPDATE
           SET completed = EXCLUDED.completed, notes = EXCLUDED.notes, updated_at = EXCLUDED.updated_at`,
          [taskId, completed, notes, updatedAt]
        );
      } else {
        memoryPlaybook.set(taskId, state);
      }

      res.json(state);
    } catch (err) {
      console.error("[Growth] Playbook save error:", err);
      res.status(500).json({ error: "Failed to save playbook progress" });
    }
  }
);

export default router;
