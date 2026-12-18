import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import {
  db, usersTable, requirementsTable, bidsTable,
  categoriesTable, complianceVaultTable, providerSubscriptionsTable,
  paymentsTable
} from "@omnibid/db";
import { z } from "zod";
import { notifyUser } from "../lib/notifications";
import { webhook_events } from "../db/schema.js";
import { syncUnifiedEscrowStatus } from "../services/escrow.service.js";
import { LedgerService } from "../services/ledger.service.js";
import { calculateGstSplitPaise, rupeesToPaise } from "../lib/gstin-tds.js";
import {
  isConfiguredSecret,
  verifyHmacSha256TimingSafe,
  verifySharedSecretTimingSafe,
} from "../lib/security.js";

const router: IRouter = Router();

const WhatsappWebhookBody = z.object({
  from: z.string().min(5).max(32),
  text: z.string().min(1).max(2000),
});

/**
 * POST /api/webhooks/whatsapp
 * Authenticates incoming WhatsApp webhook via HMAC-SHA256 (x-hub-signature-256) or shared secret
 * before recording a bid for a provider.
 */
router.post("/webhooks/whatsapp", async (req, res): Promise<void> => {
  const whatsappSecret = process.env.WHATSAPP_WEBHOOK_SECRET;
  if (!isConfiguredSecret(whatsappSecret)) {
    res.status(503).json({ error: "WhatsApp webhook authentication secret is not configured" });
    return;
  }

  const hubSignature = req.headers["x-hub-signature-256"] as string | undefined;
  const headerSecret = req.headers["x-webhook-secret"] as string | undefined;
  const rawBody = (req as any).rawBody;

  const isHmacValid = rawBody && hubSignature
    ? verifyHmacSha256TimingSafe(rawBody, hubSignature, whatsappSecret)
    : false;
  const isSharedSecretValid = headerSecret
    ? verifySharedSecretTimingSafe(headerSecret, whatsappSecret)
    : false;

  if (!isHmacValid && !isSharedSecretValid) {
    res.status(401).json({ error: "Invalid WhatsApp webhook signature" });
    return;
  }

  const parsed = WhatsappWebhookBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { from, text } = parsed.data;
  const normalizedPhone = from.replace(/^\+91/, "").replace(/\s+/g, "");

  const [provider] = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.phone, normalizedPhone));

  if (!provider) {
    res.status(404).json({
      success: false,
      reply: "We could not find an OmniBid account registered with this phone number. Please register first.",
    });
    return;
  }

  if (!["solo_provider", "agency_provider"].includes(provider.role)) {
    res.status(403).json({
      success: false,
      reply: "Only verified providers can bid via WhatsApp.",
    });
    return;
  }

  const match = text.match(/^BID\s+([a-f0-9\-]{36})\s+(\d+(?:\.\d+)?)\s+(.+)$/i);
  if (!match) {
    res.status(400).json({
      success: false,
      reply: "Invalid format. Please send: BID [Requirement_ID] [Amount] [Your Pitch Message]",
    });
    return;
  }

  const requirementId = match[1];
  const bidAmount = Number(match[2]);
  const message = match[3];

  const [requirement] = await db
    .select()
    .from(requirementsTable)
    .where(eq(requirementsTable.id, requirementId));

  if (!requirement || requirement.status !== "open") {
    res.status(400).json({
      success: false,
      reply: "This requirement is either not found or closed for bidding.",
    });
    return;
  }

  const [vault] = await db
    .select()
    .from(complianceVaultTable)
    .where(eq(complianceVaultTable.userId, provider.id));

  if (!vault || (vault.aadhaarStatus !== "verified" && !provider.aadhaarVerified)) {
    res.status(403).json({
      success: false,
      reply: "Bidding blocked. Please complete Aadhaar verification in the Compliance Vault first.",
    });
    return;
  }

  const [category] = await db
    .select()
    .from(categoriesTable)
    .where(eq(categoriesTable.id, requirement.categoryId));

  if (category?.minBidFloor && bidAmount < Number(category.minBidFloor)) {
    res.status(400).json({
      success: false,
      reply: `Bidding failed. Your bid is below the minimum floor of ₹${category.minBidFloor} for this category.`,
    });
    return;
  }

  const [sub] = await db
    .select()
    .from(providerSubscriptionsTable)
    .where(eq(providerSubscriptionsTable.providerId, provider.id));

  if (sub && sub.bidsRemaining <= 0 && sub.plan === "free") {
    res.status(403).json({
      success: false,
      reply: "You have 0 bids remaining on your free plan. Please upgrade to submit more bids.",
    });
    return;
  }

  const [bid] = await db.insert(bidsTable).values({
    requirementId,
    providerId: provider.id,
    bidAmount: String(bidAmount),
    message,
    status: "active",
    bidSource: "whatsapp",
    isHighlighted: false,
    estimatedCompletion: "3 days",
    executorType: "self",
  }).returning();

  if (sub && sub.plan === "free") {
    await db
      .update(providerSubscriptionsTable)
      .set({ bidsRemaining: sub.bidsRemaining - 1 })
      .where(eq(providerSubscriptionsTable.id, sub.id));
  }

  await notifyUser(
    requirement.buyerId,
    "new_bid",
    `New bid of ₹${bidAmount} received via WhatsApp for "${requirement.title}"`,
    { requirementId, bidId: bid.id }
  );

  res.json({
    success: true,
    reply: `Success! Your bid of ₹${bidAmount} for "${requirement.title}" has been successfully recorded.`,
  });
});

/**
 * POST /api/webhooks/razorpay
 * Verifies Razorpay signature (constant-time, fail-closed) and updates payment status to "held".
 */
router.post("/webhooks/razorpay", async (req, res): Promise<void> => {
  const signature = req.headers["x-razorpay-signature"] as string | undefined;
  if (!signature) {
    res.status(400).json({ error: "Missing x-razorpay-signature header" });
    return;
  }

  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!isConfiguredSecret(secret)) {
    res.status(503).json({ error: "Razorpay webhook secret is not configured" });
    return;
  }

  const rawBody = (req as any).rawBody;
  if (!rawBody) {
    res.status(400).json({ error: "Raw request body unavailable for signature verification" });
    return;
  }

  const isSignatureValid = verifyHmacSha256TimingSafe(rawBody, signature, secret);
  if (!isSignatureValid) {
    res.status(400).json({ error: "Invalid webhook signature" });
    return;
  }

  const { event, payload } = req.body;

  if (event !== "payment.captured" && event !== "order.paid") {
    res.json({ success: true, message: `Event '${event}' ignored.` });
    return;
  }

  let razorpayOrderId: string | undefined;
  let razorpayPaymentId: string | undefined;
  let reportedAmountPaise = 0;
  let reportedCurrency = "";

  if (event === "payment.captured") {
    const paymentEntity = payload?.payment?.entity;
    razorpayPaymentId = paymentEntity?.id;
    razorpayOrderId = paymentEntity?.order_id;
    reportedAmountPaise = Number(paymentEntity?.amount ?? 0);
    reportedCurrency = String(paymentEntity?.currency ?? "").toUpperCase();
  } else if (event === "order.paid") {
    const orderEntity = payload?.order?.entity;
    const paymentEntity = payload?.payment?.entity;
    razorpayOrderId = orderEntity?.id;
    razorpayPaymentId = paymentEntity?.id;
    reportedAmountPaise = Number(paymentEntity?.amount ?? orderEntity?.amount_paid ?? 0);
    reportedCurrency = String(paymentEntity?.currency ?? orderEntity?.currency ?? "").toUpperCase();
  }

  if (!razorpayOrderId || !razorpayPaymentId) {
    res.status(400).json({ error: "Missing authoritative order or payment ID in webhook payload" });
    return;
  }

  if (reportedCurrency !== "INR") {
    res.status(400).json({ error: "Unsupported payment currency" });
    return;
  }

  let [paymentRecord] = await db
    .select()
    .from(paymentsTable)
    .where(eq(paymentsTable.upiTransactionId, razorpayOrderId));

  if (!paymentRecord) {
    const [byPaymentId] = await db
      .select()
      .from(paymentsTable)
      .where(eq(paymentsTable.upiTransactionId, razorpayPaymentId));
    paymentRecord = byPaymentId;
  }

  if (!paymentRecord) {
    res.status(404).json({ error: "Associated payment record not found" });
    return;
  }

  if (paymentRecord.escrowStatus !== "pending") {
    res.json({
      success: true,
      message: `Payment already processed (current status: '${paymentRecord.escrowStatus}')`,
      paymentId: paymentRecord.id,
    });
    return;
  }

  const expectedPayablePaise = Math.round(
    (Number(paymentRecord.totalAmount) + Number(paymentRecord.platformFeeAmount)) * 100
  );
  if (reportedAmountPaise !== expectedPayablePaise) {
    res.status(400).json({ error: "Webhook payment amount does not match persisted order total" });
    return;
  }

  const eventId =
    (req.headers["x-razorpay-event-id"] as string | undefined)?.trim() ||
    (typeof req.body?.event_id === "string" && req.body.event_id.trim()) ||
    `${event}:${razorpayPaymentId}`;

  try {
    const [insertedEvent] = await db
      .insert(webhook_events)
      .values({
        id: eventId,
        event_type: event,
        resource_id: razorpayPaymentId,
        payload: req.body,
      })
      .onConflictDoNothing()
      .returning();

    if (!insertedEvent) {
      res.status(200).json({
        success: true,
        status: "skipped",
        message: `Duplicate webhook event '${eventId}' ignored via idempotency guard`,
        paymentId: paymentRecord.id,
      });
      return;
    }

    await db.transaction(async (tx) => {
      await tx
        .update(paymentsTable)
        .set({
          escrowStatus: "held",
          upiTransactionId: razorpayPaymentId,
          advanceReleased: paymentRecord.mobilizationAdvancePct > 0,
          updatedAt: new Date(),
        })
        .where(eq(paymentsTable.id, paymentRecord.id));

      await tx
        .update(requirementsTable)
        .set({ status: "in_progress" })
        .where(eq(requirementsTable.id, paymentRecord.requirementId));
    });

    await syncUnifiedEscrowStatus({
      requirementId: paymentRecord.requirementId,
      escrowStatus: "held",
      paymentRef: razorpayPaymentId,
      requirementStatus: "in_progress",
    });

    const bidPaise = rupeesToPaise(Number(paymentRecord.totalAmount));
    const feePaise = rupeesToPaise(Number(paymentRecord.platformFeeAmount));
    const tdsPaise = rupeesToPaise(Number(paymentRecord.tdsAmount));
    const feeGstSplit = calculateGstSplitPaise({
      baseAmountPaise: feePaise,
      supplierStateCode: "36",
      recipientStateCode: "36",
      rateBps: 0,
    });

    await LedgerService.recordEscrowHoldJournal({
      journalId: `escrow_hold:${paymentRecord.id}`,
      requirementId: paymentRecord.requirementId,
      paymentId: paymentRecord.id,
      bidAmountPaise: bidPaise,
      platformFeePaise: feePaise,
      cgstPaise: feeGstSplit.cgstPaise,
      sgstPaise: feeGstSplit.sgstPaise,
      utgstPaise: feeGstSplit.utgstPaise,
      igstPaise: feeGstSplit.igstPaise,
      tdsWithheldPaise: tdsPaise,
      metadata: {
        source: "webhooks_razorpay",
        razorpayPaymentId,
        razorpayOrderId,
      },
    });

    res.json({
      success: true,
      message: "Payment successfully updated to 'held' via Webhook.",
      paymentId: paymentRecord.id,
    });
  } catch (error) {
    console.error("Failed to update payment in webhook transaction:", error);
    res.status(500).json({ error: "Failed to process webhook transaction" });
  }
});

export default router;
