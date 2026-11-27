import { Router, type IRouter } from "express";
import { and, desc, eq } from "drizzle-orm";
import { db, providerSubscriptionsTable } from "@omnibid/db";
import { UpgradeSubscriptionBody } from "@omnibid/api-zod";
import { requireAuth } from "../middlewares/auth";
import { db as revenueDb } from "../db/connection.js";
import { revenue_transactions } from "../db/schema.js";

const PLAN_BIDS: Record<string, number> = { free: 5, starter: 30, pro: 999 };
const PAID_PLAN_MINIMUM_PAISE: Record<string, number> = { starter: 49900, pro: 99900 };

const router: IRouter = Router();

router.get("/subscriptions/my", requireAuth, async (req, res): Promise<void> => {
  let [sub] = await db.select().from(providerSubscriptionsTable).where(eq(providerSubscriptionsTable.providerId, req.user!.userId));

  if (!sub) {
    [sub] = await db.insert(providerSubscriptionsTable).values({ providerId: req.user!.userId, plan: "free", bidsRemaining: 5 }).returning();
  }

  res.json({
    id: sub.id,
    providerId: sub.providerId,
    plan: sub.plan,
    planStartedAt: sub.planStartedAt?.toISOString() ?? null,
    planEndsAt: sub.planEndsAt?.toISOString() ?? null,
    bidsRemaining: sub.bidsRemaining,
  });
});

router.post("/subscriptions/upgrade", requireAuth, async (req, res): Promise<void> => {
  const parsed = UpgradeSubscriptionBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const plan = parsed.data.plan;
  const userId = req.user!.userId;

  // Paid tiers require an authoritative persisted paid transaction
  if (plan !== "free") {
    const minPaise = PAID_PLAN_MINIMUM_PAISE[plan] ?? 99900;
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    let hasVerifiedPayment = false;

    try {
      const paidTxns = await revenueDb
        .select()
        .from(revenue_transactions)
        .where(
          and(
            eq(revenue_transactions.user_id, userId),
            eq(revenue_transactions.type, "pro_subscription"),
            eq(revenue_transactions.status, "paid")
          )
        )
        .orderBy(desc(revenue_transactions.created_at))
        .limit(5);

      hasVerifiedPayment = paidTxns.some(
        (txn) =>
          Number(txn.gross_amount_paise) >= minPaise &&
          !!txn.razorpay_payment_id &&
          new Date(txn.created_at) >= thirtyDaysAgo
      );
    } catch {
      hasVerifiedPayment = false;
    }

    if (!hasVerifiedPayment) {
      res.status(402).json({
        error: "Paid subscription requires a verified payment before activation.",
      });
      return;
    }
  }

  const now = new Date();
  const endsAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  let [sub] = await db.select().from(providerSubscriptionsTable).where(eq(providerSubscriptionsTable.providerId, userId));

  if (sub) {
    [sub] = await db.update(providerSubscriptionsTable).set({ plan: plan as "free" | "starter" | "pro", planStartedAt: now, planEndsAt: endsAt, bidsRemaining: PLAN_BIDS[plan] ?? 5 }).where(eq(providerSubscriptionsTable.id, sub.id)).returning();
  } else {
    [sub] = await db.insert(providerSubscriptionsTable).values({ providerId: userId, plan: plan as "free" | "starter" | "pro", planStartedAt: now, planEndsAt: endsAt, bidsRemaining: PLAN_BIDS[plan] ?? 5 }).returning();
  }

  res.json({
    id: sub.id,
    providerId: sub.providerId,
    plan: sub.plan,
    planStartedAt: sub.planStartedAt?.toISOString() ?? null,
    planEndsAt: sub.planEndsAt?.toISOString() ?? null,
    bidsRemaining: sub.bidsRemaining,
  });
});

export default router;
