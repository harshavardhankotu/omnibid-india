import { Router, type IRouter, type Request, type Response } from "express";
import Razorpay from "razorpay";
import crypto from "crypto";
import { z } from "zod";
import { eq, and } from "drizzle-orm";
import { db } from "../db/connection.js";
import { revenue_transactions, users, requirements, bids, webhook_events } from "../db/schema.js";
import { requireAuth, optionalAuth } from "../middlewares/auth.js";
import { liveAffiliateConfig } from "./affiliate.js";
import { selfDrivingTendersMap } from "../services/autonomous-engine.js";
import {
  isAdminIdentity,
  isConfiguredSecret,
  verifyHmacSha256TimingSafe,
} from "../lib/security.js";
import { calculateUnifiedTaxAndEscrow, calculateUnifiedTds } from "../lib/gstin-tds.js";
import { LedgerService } from "../services/ledger.service.js";

const router: IRouter = Router();

function getConfiguredRazorpay(): { client: Razorpay; keyId: string; keySecret: string } | null {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!isConfiguredSecret(keyId) || !isConfiguredSecret(keySecret)) {
    return null;
  }
  return {
    client: new Razorpay({ key_id: keyId, key_secret: keySecret }),
    keyId,
    keySecret,
  };
}

// Validation schema for /create-order (never accept client-supplied userId or bidAmount)
const CreateOrderSchema = z
  .object({
    type: z.enum(["lead_unlock", "pro_subscription", "escrow_deposit"]),
    requirementId: z.string().uuid().optional(),
    bidId: z.string().uuid().optional(),
    sellerGstinOrPan: z.string().max(20).optional(),
  })
  .refine(
    (data) => {
      if (data.type === "lead_unlock" && !data.requirementId) return false;
      if (data.type === "escrow_deposit" && (!data.requirementId || !data.bidId)) return false;
      return true;
    },
    {
      message: "requirementId is required for lead_unlock and escrow_deposit; bidId is required for escrow_deposit",
    }
  );

/**
 * Resolves TDS rate via the canonical integer-paise Section 194C/194J engine (NEEDS PROFESSIONAL REVIEW).
 */
export function calculate194CTdsRate(sellerGstinOrPan?: string): number {
  const res = calculateUnifiedTds({
    bidAmountInr: 100000, // above ₹30k threshold to inspect rate tier
    sector: "Construction",
    vendorEntityType: "individual",
    gstinOrPan: sellerGstinOrPan || null,
  });
  return res.tdsRate;
}

/**
 * POST /api/payments/create-order
 */
async function handleCreateOrder(req: Request, res: Response): Promise<void> {
  try {
    const parseResult = CreateOrderSchema.safeParse(req.body);
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.issues[0]?.message || "Invalid request payload" });
      return;
    }

    const rzp = getConfiguredRazorpay();
    if (!rzp) {
      res.status(503).json({ error: "Payment gateway is not configured." });
      return;
    }

    const { type, requirementId, bidId, sellerGstinOrPan } = parseResult.data;
    const userId = req.user!.userId;

    let grossAmountPaise = 0;
    let platformFeePaise = 0;
    let tdsPaise = 0;
    let netSettlementPaise = 0;

    if (type === "lead_unlock") {
      grossAmountPaise = 9900; // ₹99
      platformFeePaise = 9900;
      tdsPaise = 0;
      netSettlementPaise = 0;
    } else if (type === "pro_subscription") {
      grossAmountPaise = 99900; // ₹999
      platformFeePaise = 99900;
      tdsPaise = 0;
      netSettlementPaise = 0;
    } else if (type === "escrow_deposit") {
      if (!requirementId || !bidId) {
        res.status(400).json({ error: "requirementId and bidId are required" });
        return;
      }

      const [reqRecord] = await db.select().from(requirements).where(eq(requirements.id, requirementId));
      if (!reqRecord) {
        res.status(404).json({ error: "Requirement not found" });
        return;
      }
      if (reqRecord.buyerId !== userId && !isAdminIdentity(req.user)) {
        res.status(403).json({ error: "Only the requirement buyer can initiate a milestone payment order" });
        return;
      }

      const [bidRecord] = await db
        .select()
        .from(bids)
        .where(and(eq(bids.id, bidId), eq(bids.requirementId, requirementId)));
      if (!bidRecord) {
        res.status(404).json({ error: "Persisted bid record not found for this requirement" });
        return;
      }

      const persistedBidAmount = Number(bidRecord.bidAmount || bidRecord.amountInr || 0);
      if (!Number.isFinite(persistedBidAmount) || persistedBidAmount <= 0) {
        res.status(400).json({ error: "Invalid persisted bid amount" });
        return;
      }

      const [buyerRecord] = await db.select().from(users).where(eq(users.id, reqRecord.buyerId));
      const [providerRecord] = await db.select().from(users).where(eq(users.id, bidRecord.providerId));
      const taxCalc = calculateUnifiedTaxAndEscrow({
        bidAmountInr: persistedBidAmount,
        sector: reqRecord.sector || "Construction",
        vendorEntityType: providerRecord?.entityType || "individual",
        providerGstinOrPan: sellerGstinOrPan || providerRecord?.gstin || providerRecord?.panNumber || null,
        buyerStateCode: buyerRecord?.stateCode || null,
        providerStateCode: providerRecord?.stateCode || null,
        includePlatformGstInBuyerPayable: false,
      });

      grossAmountPaise = taxCalc.bidPaise;
      platformFeePaise = taxCalc.platformFeePaise;
      tdsPaise = taxCalc.tds.tdsPaise;
      netSettlementPaise = Math.max(0, grossAmountPaise - platformFeePaise - tdsPaise);
    }

    const order = await rzp.client.orders.create({
      amount: grossAmountPaise,
      currency: "INR",
      receipt: `rcpt_${Date.now().toString(36)}`,
      notes: {
        type,
        userId,
        requirementId: requirementId || "",
        bidId: bidId || "",
      },
    });

    if (!order?.id) {
      res.status(502).json({ error: "Payment gateway did not return a valid order ID." });
      return;
    }

    const transactionRecord = {
      id: crypto.randomUUID(),
      user_id: userId,
      requirement_id: requirementId || null,
      type,
      gross_amount_paise: grossAmountPaise,
      platform_fee_paise: platformFeePaise,
      tds_194c_paise: tdsPaise,
      net_settlement_paise: netSettlementPaise,
      razorpay_order_id: order.id,
      status: "created" as const,
      metadata: {
        bidId: bidId || null,
        sellerGstinOrPan: sellerGstinOrPan || null,
        currency: "INR",
      },
      created_at: new Date(),
      updated_at: new Date(),
    };

    // Fail closed if durable persistence fails
    await db.insert(revenue_transactions).values(transactionRecord);

    res.status(200).json({
      orderId: order.id,
      grossAmountPaise,
      platformFeePaise,
      tdsPaise,
      netSettlementPaise,
      keyId: rzp.keyId,
      currency: "INR",
      type,
    });
  } catch (error: any) {
    console.error("Error creating payment order:", error);
    res.status(500).json({ error: "Failed to create payment order" });
  }
}

/**
 * POST /api/payments/verify-checkout
 */
async function handleVerifyCheckout(req: Request, res: Response): Promise<void> {
  try {
    const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = req.body;

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      res.status(400).json({ error: "Missing razorpayOrderId, razorpayPaymentId, or razorpaySignature" });
      return;
    }

    const rzp = getConfiguredRazorpay();
    if (!rzp) {
      res.status(503).json({ error: "Payment verification unavailable: gateway secret is not configured." });
      return;
    }

    // Constant-time HMAC-SHA256 verification (fail-closed, zero mock/prefix bypass)
    const isMatch = verifyHmacSha256TimingSafe(
      `${razorpayOrderId}|${razorpayPaymentId}`,
      razorpaySignature,
      rzp.keySecret
    );

    if (!isMatch) {
      res.status(400).json({ error: "Invalid payment signature verification" });
      return;
    }

    const [existingTxn] = await db
      .select()
      .from(revenue_transactions)
      .where(eq(revenue_transactions.razorpay_order_id, razorpayOrderId));

    if (!existingTxn) {
      res.status(404).json({ error: "Transaction order not found" });
      return;
    }

    if (existingTxn.user_id !== req.user!.userId && !isAdminIdentity(req.user)) {
      res.status(403).json({ error: "Forbidden — transaction belongs to another account" });
      return;
    }

    if (existingTxn.status === "paid") {
      res.status(200).json({ success: true, message: "Payment already verified (idempotent)" });
      return;
    }

    const [txn] = await db
      .update(revenue_transactions)
      .set({
        status: "paid",
        razorpay_payment_id: razorpayPaymentId,
        updated_at: new Date(),
      })
      .where(eq(revenue_transactions.id, existingTxn.id))
      .returning();

    if (txn.type === "lead_unlock") {
      const updatedMeta = {
        ...((txn.metadata as Record<string, any>) || {}),
        unlocked: true,
        unlocked_at: new Date().toISOString(),
        unlocked_by: txn.user_id,
      };
      await db
        .update(revenue_transactions)
        .set({ metadata: updatedMeta, updated_at: new Date() })
        .where(eq(revenue_transactions.id, txn.id));
    } else if (txn.type === "pro_subscription") {
      // Subscription payment grants ONLY subscription tier — NEVER sets identity/KYC/DigiLocker fields
      const proExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      await db
        .update(users)
        .set({
          subscriptionTier: "pro",
          proExpiresAt,
        })
        .where(eq(users.id, txn.user_id));
    } else if (txn.type === "escrow_deposit" && txn.requirement_id) {
      await db
        .update(requirements)
        .set({ status: "in_escrow" })
        .where(eq(requirements.id, txn.requirement_id));

      await LedgerService.recordEscrowHoldJournal({
        journalId: `hold:revtxn:${txn.id}`,
        requirementId: txn.requirement_id,
        bidAmountPaise: Math.max(0, Number(txn.gross_amount_paise) - Number(txn.platform_fee_paise)),
        platformFeePaise: Number(txn.platform_fee_paise),
        tdsWithheldPaise: Number(txn.tds_194c_paise),
        metadata: { revenueTransactionId: txn.id, razorpayPaymentId },
      });
    }

    res.status(200).json({ success: true, message: "Payment verified successfully" });
  } catch (error: any) {
    console.error("Error verifying payment checkout:", error);
    res.status(500).json({ error: "Failed to verify checkout" });
  }
}

/**
 * POST /api/payments/verify-webhook
 */
async function handleVerifyWebhook(req: Request, res: Response): Promise<void> {
  try {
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

    const isValid = verifyHmacSha256TimingSafe(rawBody, signature, webhookSecret);
    if (!isValid) {
      res.status(400).json({ error: "Invalid Razorpay webhook signature" });
      return;
    }

    const { event, payload } = req.body || {};
    const eventId =
      (req.headers["x-razorpay-event-id"] as string) ||
      (req.body?.event_id as string) ||
      (req.body?.id as string);

    if (!eventId) {
      res.status(400).json({ error: "Missing webhook event identity" });
      return;
    }

    // Durable atomic idempotency check in PostgreSQL
    const [inserted] = await db
      .insert(webhook_events)
      .values({
        id: eventId,
        event_type: event || "unknown",
        resource_id: payload?.payment?.entity?.id || payload?.order?.entity?.id || null,
        payload: req.body,
        processed_at: new Date(),
      })
      .onConflictDoNothing()
      .returning();

    if (!inserted) {
      res.status(200).json({ success: true, message: "Webhook event already processed" });
      return;
    }

    if (event === "payment.captured" || event === "order.paid") {
      const paymentEntity = payload?.payment?.entity;
      const orderEntity = payload?.order?.entity;
      const orderId = paymentEntity?.order_id || orderEntity?.id;
      const paymentId = paymentEntity?.id;
      const reportedAmountPaise = Number(paymentEntity?.amount ?? orderEntity?.amount_paid ?? 0);
      const reportedCurrency = String(paymentEntity?.currency ?? orderEntity?.currency ?? "").toUpperCase();

      if (!orderId || !paymentId) {
        res.status(400).json({ error: "Missing order_id or payment_id in webhook payload" });
        return;
      }

      if (reportedCurrency !== "INR") {
        res.status(400).json({ error: "Unsupported payment currency" });
        return;
      }

      const [existingTxn] = await db
        .select()
        .from(revenue_transactions)
        .where(eq(revenue_transactions.razorpay_order_id, orderId));

      if (!existingTxn) {
        res.status(404).json({ error: "Matching order not found" });
        return;
      }

      if (reportedAmountPaise !== Number(existingTxn.gross_amount_paise)) {
        res.status(400).json({ error: "Webhook payment amount does not match persisted order total" });
        return;
      }

      const [txn] = await db
        .update(revenue_transactions)
        .set({
          status: "paid",
          razorpay_payment_id: paymentId,
          updated_at: new Date(),
        })
        .where(eq(revenue_transactions.id, existingTxn.id))
        .returning();

      if (txn) {
        if (txn.type === "lead_unlock") {
          const updatedMeta = {
            ...((txn.metadata as Record<string, any>) || {}),
            unlocked: true,
            unlocked_at: new Date().toISOString(),
            unlocked_by: txn.user_id,
          };
          await db
            .update(revenue_transactions)
            .set({ metadata: updatedMeta, updated_at: new Date() })
            .where(eq(revenue_transactions.id, txn.id));
        } else if (txn.type === "pro_subscription") {
          // Subscription payment grants ONLY subscription tier — NEVER sets KYC/DigiLocker fields
          const proExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
          await db
            .update(users)
            .set({
              subscriptionTier: "pro",
              proExpiresAt,
            })
            .where(eq(users.id, txn.user_id));
        } else if (txn.type === "escrow_deposit" && txn.requirement_id) {
          await db
            .update(requirements)
            .set({ status: "in_escrow" })
            .where(eq(requirements.id, txn.requirement_id));

          await LedgerService.recordEscrowHoldJournal({
            journalId: `hold:revtxn:${txn.id}`,
            requirementId: txn.requirement_id,
            bidAmountPaise: Math.max(0, Number(txn.gross_amount_paise) - Number(txn.platform_fee_paise)),
            platformFeePaise: Number(txn.platform_fee_paise),
            tdsWithheldPaise: Number(txn.tds_194c_paise),
            metadata: { revenueTransactionId: txn.id, razorpayPaymentId: paymentId },
          });
        }
      }
    }

    res.status(200).json({ success: true, message: "Webhook processed successfully" });
  } catch (error: any) {
    console.error("Error processing Razorpay webhook:", error);
    res.status(500).json({ error: "Failed to process webhook" });
  }
}

/**
 * GET /api/payments/upi-config
 * Returns active merchant UPI receiver ID and Razorpay operating mode (public key only, never secrets)
 */
async function handleGetUpiConfig(_req: Request, res: Response): Promise<void> {
  const merchantUpiId = liveAffiliateConfig.merchantUpiId || process.env.MERCHANT_UPI_ID || "";
  const publicKeyId = process.env.RAZORPAY_KEY_ID || "";
  const isLiveRazorpay = publicKeyId.startsWith("rzp_live_");

  res.status(200).json({
    success: true,
    merchantUpiId,
    razorpayKeyId: isConfiguredSecret(publicKeyId) ? publicKeyId : null,
    isLiveRazorpay,
    supportedUpiApps: ["Google Pay", "PhonePe", "Paytm", "BHIM", "CRED"],
  });
}

/**
 * POST /api/payments/generate-upi-qr
 * Generates a dynamic NPCI UPI Intent URI with server-derived pricing for manual reconciliation.
 */
async function handleGenerateUpiQr(req: Request, res: Response): Promise<void> {
  try {
    const parsed = z
      .object({
        type: z.enum(["lead_unlock", "pro_subscription", "escrow_deposit"]).default("lead_unlock"),
        requirementId: z.string().uuid().optional(),
        bidId: z.string().uuid().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid UPI QR request" });
      return;
    }

    const { type, requirementId, bidId } = parsed.data;
    const userId = req.user!.userId;

    let amountPaise = 9900; // ₹99 lead unlock
    if (type === "pro_subscription") {
      amountPaise = 99900; // ₹999 Pro monthly
    } else if (type === "escrow_deposit") {
      if (!requirementId || !bidId) {
        res.status(400).json({ error: "requirementId and bidId are required for milestone payment QR" });
        return;
      }
      const [bidRecord] = await db
        .select()
        .from(bids)
        .where(and(eq(bids.id, bidId), eq(bids.requirementId, requirementId)));
      if (!bidRecord) {
        res.status(404).json({ error: "Persisted bid record not found" });
        return;
      }
      amountPaise = Math.round(Number(bidRecord.bidAmount || bidRecord.amountInr || 0) * 100);
      if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
        res.status(400).json({ error: "Invalid persisted bid amount" });
        return;
      }
    }

    const merchantUpiId = liveAffiliateConfig.merchantUpiId || process.env.MERCHANT_UPI_ID || "";
    if (!merchantUpiId) {
      res.status(503).json({ error: "Merchant UPI ID is not configured." });
      return;
    }

    const amountInr = amountPaise / 100;
    const transactionId = crypto.randomUUID();
    const shortReqId = (requirementId || "lead").replace(/[^a-zA-Z0-9]/g, "").substring(0, 8);
    const note = `OmniBid_${type}_${shortReqId}`;

    const upiUri = `upi://pay?pa=${encodeURIComponent(merchantUpiId)}&pn=OmniBid%20India&am=${amountInr.toFixed(2)}&cu=INR&tn=${encodeURIComponent(note)}`;
    const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=260x260&margin=8&data=${encodeURIComponent(upiUri)}`;

    await db.insert(revenue_transactions).values({
      id: transactionId,
      user_id: userId,
      requirement_id: requirementId || null,
      type,
      gross_amount_paise: amountPaise,
      platform_fee_paise: type === "escrow_deposit" ? Math.round((amountPaise * 200) / 10000) : amountPaise,
      tds_194c_paise: 0,
      net_settlement_paise: 0,
      razorpay_order_id: `upi_${transactionId.slice(0, 16)}`,
      status: "pending_utr_verification",
      metadata: {
        method: "direct_upi_qr",
        merchantUpiId,
        note,
        amountPaise,
      },
      created_at: new Date(),
      updated_at: new Date(),
    });

    res.status(200).json({
      success: true,
      transactionId,
      upiUri,
      qrImageUrl,
      amountInr,
      merchantUpiId,
      type,
      note,
      instructions:
        "Scan with any UPI app. After paying, submit the 12-digit UTR to queue manual bank reconciliation. Access is granted only after verified payment confirmation.",
    });
  } catch (error: any) {
    console.error("Error generating UPI QR:", error);
    res.status(500).json({ error: "Failed to generate UPI QR" });
  }
}

/**
 * POST /api/payments/verify-utr
 * Records a user-submitted UTR strictly for manual bank reconciliation.
 * Never marks a transaction 'paid' or grants paid access from an unverified UTR submission.
 */
async function handleVerifyUtr(req: Request, res: Response): Promise<void> {
  try {
    const parsed = z
      .object({
        transactionId: z.string().uuid(),
        utrNumber: z.string().min(8).max(32),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({
        error: "Valid transactionId and UTR reference number (at least 8 alphanumeric characters) are required.",
      });
      return;
    }

    const cleanUtr = parsed.data.utrNumber.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (cleanUtr.length < 8) {
      res.status(400).json({
        error: "UTR / UPI reference number must be at least 8 alphanumeric characters (usually 12 digits).",
      });
      return;
    }

    const [txn] = await db
      .select()
      .from(revenue_transactions)
      .where(eq(revenue_transactions.id, parsed.data.transactionId));

    if (!txn) {
      res.status(404).json({ error: "Transaction record not found." });
      return;
    }

    if (txn.user_id !== req.user!.userId && !isAdminIdentity(req.user)) {
      res.status(403).json({ error: "Forbidden — transaction belongs to another user." });
      return;
    }

    if (txn.status === "paid") {
      res.status(200).json({
        success: true,
        transactionId: txn.id,
        status: "paid",
        message: "Transaction is already confirmed paid.",
      });
      return;
    }

    const updatedMeta = {
      ...((txn.metadata as Record<string, any>) || {}),
      submittedUtrNumber: cleanUtr,
      utrSubmittedAt: new Date().toISOString(),
      method: "direct_upi_qr",
      awaitingManualReconciliation: true,
    };

    await db
      .update(revenue_transactions)
      .set({
        status: "pending_manual_verification",
        metadata: updatedMeta,
        updated_at: new Date(),
      })
      .where(eq(revenue_transactions.id, txn.id));

    res.status(202).json({
      success: true,
      message:
        "UTR reference submitted and queued for manual bank reconciliation. Paid access will be activated only after bank statement verification.",
      transactionId: txn.id,
      utrNumber: cleanUtr,
      status: "pending_manual_verification",
    });
  } catch (error: any) {
    console.error("Error recording UTR submission:", error);
    res.status(500).json({ error: "Failed to record UTR submission" });
  }
}

/**
 * GET /api/payments/lead-unlocked/:requirementId
 */
async function handleGetLeadUnlocked(req: Request, res: Response): Promise<void> {
  try {
    const rawReqId = req.params.requirementId;
    const requirementId = Array.isArray(rawReqId) ? rawReqId[0] : rawReqId;

    if (!requirementId) {
      res.status(400).json({ error: "Missing requirementId" });
      return;
    }

    const userId = req.user?.userId;
    const activeTender = selfDrivingTendersMap.get(requirementId);

    let reqRecord: any = null;
    let buyer: any = null;

    try {
      const [r] = await db.select().from(requirements).where(eq(requirements.id, requirementId));
      reqRecord = r;
      if (reqRecord) {
        const [b] = await db.select().from(users).where(eq(users.id, reqRecord.buyerId));
        buyer = b;
      }
    } catch {}

    const isRealVerifiedTender = !!(
      activeTender?.isRealVerifiedTender ||
      reqRecord?.custom_data?.isRealVerifiedTender
    );
    const externalSourceUrl =
      activeTender?.externalSourceUrl ||
      reqRecord?.custom_data?.externalSourceUrl ||
      null;
    const issuingAuthority =
      activeTender?.issuingAuthority ||
      activeTender?.buyerName ||
      reqRecord?.custom_data?.issuingAuthority ||
      null;
    const emdAmountInr =
      activeTender?.emdAmountInr ||
      reqRecord?.custom_data?.emdAmountInr ||
      null;
    const boqSummary =
      activeTender?.boqSummary ||
      reqRecord?.custom_data?.boqSummary ||
      null;

    // Owner or Admin gets access to real persisted buyer contact
    if (userId && buyer && (buyer.id === userId || isAdminIdentity(req.user))) {
      res.status(200).json({
        unlocked: true,
        isRealVerifiedTender,
        externalSourceUrl,
        issuingAuthority,
        emdAmountInr,
        boqSummary,
        buyerContact: {
          phone: buyer.phone || null,
          email: buyer.email || null,
          name: buyer.name,
        },
      });
      return;
    }

    // Check strictly user-scoped persisted paid lead_unlock transaction in DB
    let isUnlocked = false;
    if (userId) {
      try {
        const [paidTxn] = await db
          .select()
          .from(revenue_transactions)
          .where(
            and(
              eq(revenue_transactions.requirement_id, requirementId),
              eq(revenue_transactions.user_id, userId),
              eq(revenue_transactions.type, "lead_unlock"),
              eq(revenue_transactions.status, "paid")
            )
          );

        if (paidTxn) {
          isUnlocked = true;
        }
      } catch {}
    }

    if (isUnlocked) {
      res.status(200).json({
        unlocked: true,
        isRealVerifiedTender,
        externalSourceUrl,
        issuingAuthority,
        emdAmountInr,
        boqSummary,
        buyerContact: buyer
          ? {
              phone: buyer.phone || null,
              email: buyer.email || null,
              name: buyer.name,
            }
          : null,
      });
      return;
    }

    res.status(200).json({
      unlocked: false,
      isRealVerifiedTender,
      issuingAuthority,
    });
  } catch (error: any) {
    console.error("Error checking lead unlock status:", error);
    res.status(500).json({ error: "Failed to check lead unlock status" });
  }
}

// Support routes mounted either under /payments or directly
router.get(["/upi-config", "/payments/upi-config"], handleGetUpiConfig);
router.post(["/generate-upi-qr", "/payments/generate-upi-qr"], requireAuth, handleGenerateUpiQr);
router.post(["/verify-utr", "/payments/verify-utr"], requireAuth, handleVerifyUtr);

router.post(["/create-order", "/payments/create-order"], requireAuth, handleCreateOrder);
router.post(["/verify-checkout", "/payments/verify-checkout"], requireAuth, handleVerifyCheckout);
router.post(["/verify-webhook", "/payments/verify-webhook"], handleVerifyWebhook);
router.get(["/lead-unlocked/:requirementId", "/payments/lead-unlocked/:requirementId"], optionalAuth, handleGetLeadUnlocked);

export default router;
