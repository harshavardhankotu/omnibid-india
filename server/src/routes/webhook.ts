import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db/connection.js";
import { webhook_events, escrow_payments, requirements, disputes } from "../db/schema.js";
import { isConfiguredSecret, verifyHmacSha256TimingSafe } from "../lib/security.js";
import { syncUnifiedEscrowStatus } from "../services/escrow.service.js";

const router: IRouter = Router();

/**
 * Verifies Razorpay Webhook HMAC-SHA256 signature using exact rawBody (constant-time, fail-closed)
 */
export function verifyWebhookSignature(rawBody: string | Buffer, signature: string, secret: string): boolean {
  return verifyHmacSha256TimingSafe(rawBody, signature, secret);
}

/**
 * POST /api/webhook/razorpay
 * Hardened webhook receiver with fail-closed HMAC-SHA256 signature check, atomic idempotency replay protection,
 * amount/currency verification, and transactional state handling.
 */
router.post("/webhook/razorpay", async (req, res): Promise<void> => {
  const signature = req.headers["x-razorpay-signature"] as string | undefined;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  if (!isConfiguredSecret(webhookSecret)) {
    res.status(503).json({ error: "Razorpay webhook secret is not configured" });
    return;
  }

  const rawBody = (req as any).rawBody;
  if (!rawBody) {
    res.status(400).json({ error: "Raw request body unavailable for signature verification" });
    return;
  }

  const isValid = verifyWebhookSignature(rawBody, signature || "", webhookSecret);
  if (!isValid) {
    res.status(400).json({ error: "Invalid Razorpay webhook signature" });
    return;
  }

  const { event, payload } = req.body;
  const eventId = (req.headers["x-razorpay-event-id"] as string) || (req.body?.event_id as string) || (req.body?.id as string);

  if (!eventId) {
    res.status(400).json({ error: "Missing event_id in webhook payload" });
    return;
  }

  let resourceId: string | null = null;
  if (event === "payment.captured") {
    resourceId = payload?.payment?.entity?.id || null;
  } else if (event === "transfer.processed") {
    resourceId = payload?.transfer?.entity?.id || null;
  } else if (event === "dispute.created") {
    resourceId = payload?.dispute?.entity?.id || null;
  }

  // 2. Atomic Idempotency Check: ON CONFLICT (id) DO NOTHING
  try {
    const [inserted] = await db
      .insert(webhook_events)
      .values({
        id: eventId,
        event_type: event || "unknown",
        resource_id: resourceId,
        payload: req.body,
      })
      .onConflictDoNothing()
      .returning();

    if (!inserted) {
      res.status(200).json({
        status: "skipped",
        message: `Duplicate webhook event '${eventId}' ignored via idempotency guard`,
        eventId,
      });
      return;
    }
  } catch (error) {
    console.error("Idempotency insert check error:", error);
    res.status(500).json({ error: "Failed to verify webhook idempotency" });
    return;
  }

  // 3. Transactional Business Logic for Razorpay Event Types
  try {
    if (event === "payment.captured") {
      const paymentEntity = payload?.payment?.entity;
      const razorpayPaymentId = paymentEntity?.id;
      const razorpayOrderId = paymentEntity?.order_id;
      const reportedAmountPaise = Number(paymentEntity?.amount ?? 0);
      const reportedCurrency = String(paymentEntity?.currency ?? "").toUpperCase();

      if (!razorpayOrderId || !razorpayPaymentId || reportedCurrency !== "INR") {
        res.status(400).json({ error: "Invalid captured payment payload" });
        return;
      }

      let syncedRequirementId: string | null = null;
      await db.transaction(async (tx) => {
        const [escrow] = await tx
          .select()
          .from(escrow_payments)
          .where(eq(escrow_payments.razorpay_order_id, razorpayOrderId))
          .limit(1);

        if (escrow) {
          const expectedAmountPaise = Math.round(parseFloat(escrow.total_amount) * 100);
          if (reportedAmountPaise !== expectedAmountPaise) {
            throw new Error("AMOUNT_MISMATCH");
          }

          await tx
            .update(escrow_payments)
            .set({
              status: "held",
              razorpay_payment_id: razorpayPaymentId,
            })
            .where(eq(escrow_payments.id, escrow.id));

          await tx
            .update(requirements)
            .set({ status: "in_escrow" })
            .where(eq(requirements.id, escrow.requirement_id));

          syncedRequirementId = escrow.requirement_id;
        }
      });

      if (syncedRequirementId) {
        await syncUnifiedEscrowStatus({
          requirementId: syncedRequirementId,
          escrowStatus: "held",
          paymentRef: razorpayPaymentId,
          requirementStatus: "in_progress",
        });
      }
    } else if (event === "transfer.processed") {
      console.log(`[Webhook] Razorpay Route transfer confirmed for resource ${resourceId}`);
    } else if (event === "dispute.created") {
      const disputeEntity = payload?.dispute?.entity;
      const paymentId = disputeEntity?.payment_id;
      const reason = disputeEntity?.reason_code || "Dispute created via Razorpay";

      let disputedRequirementId: string | null = null;
      await db.transaction(async (tx) => {
        const [escrow] = await tx
          .select()
          .from(escrow_payments)
          .where(eq(escrow_payments.razorpay_payment_id, paymentId))
          .limit(1);

        if (escrow) {
          await tx
            .update(escrow_payments)
            .set({ status: "disputed" })
            .where(eq(escrow_payments.id, escrow.id));

          await tx
            .update(requirements)
            .set({ status: "disputed" })
            .where(eq(requirements.id, escrow.requirement_id));

          const [reqRecord] = await tx
            .select()
            .from(requirements)
            .where(eq(requirements.id, escrow.requirement_id))
            .limit(1);

          await tx.insert(disputes).values({
            requirementId: escrow.requirement_id,
            bidId: escrow.bid_id,
            escrowId: escrow.id,
            raisedById: reqRecord ? reqRecord.buyerId : null,
            openedBy: reqRecord ? reqRecord.buyerId : null,
            title: "Razorpay Dispute Created",
            description: `[Auto Razorpay Dispute] ${reason}`,
            reason: `[Auto Razorpay Dispute] ${reason}`,
            evidenceUrls: [],
            status: "open",
          });

          disputedRequirementId = escrow.requirement_id;
        }
      });

      if (disputedRequirementId) {
        await syncUnifiedEscrowStatus({
          requirementId: disputedRequirementId,
          escrowStatus: "disputed",
          requirementStatus: "disputed",
        });
      }
    }

    res.status(200).json({
      status: "success",
      message: `Webhook event '${event}' processed successfully`,
      eventId,
    });
  } catch (err: any) {
    if (err?.message === "AMOUNT_MISMATCH") {
      res.status(400).json({ error: "Captured payment amount does not match persisted order total" });
      return;
    }
    console.error(`Error processing webhook event ${event}:`, err);
    res.status(500).json({ error: "Failed to process webhook transaction" });
  }
});

export default router;
