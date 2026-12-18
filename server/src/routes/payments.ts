import { Router, type IRouter } from "express";
import { eq, and, or } from "drizzle-orm";
import { db, paymentsTable, workProofsTable, requirementsTable, bidsTable, usersTable } from "@omnibid/db";
import { requireAuth } from "../middlewares/auth";
import { z } from "zod";
import { recalculateOmniScore } from "../lib/credit";
import {
  isAdminIdentity,
  isSafeHttpUrl,
  verifyHmacSha256TimingSafe,
} from "../lib/security.js";
import {
  claimAndExecuteDurableMilestonePayout,
  computeMilestonePayoutPaise,
  getConfiguredRazorpay,
  hasActiveDisputeFreeze,
  syncUnifiedEscrowStatus,
} from "../services/escrow.service.js";
import { calculateUnifiedTaxAndEscrow } from "../lib/gstin-tds.js";
import { LedgerService } from "../services/ledger.service.js";

const router: IRouter = Router();

function getRazorpayClient() {
  try {
    return getConfiguredRazorpay();
  } catch {
    return null;
  }
}

const CreatePaymentBody = z.object({
  bidId: z.string().uuid(),
  mobilizationAdvancePct: z.number().int().min(0).max(50).optional(),
  upiId: z.string().optional(),
  totalMilestones: z.number().int().min(1).max(10).optional(),
});

const SubmitWorkProofBody = z.object({
  milestoneNumber: z.number().int().min(1),
  milestoneTitle: z.string().min(1).max(200),
  notes: z.string().min(1).max(4000),
  proofUrl: z.string().max(2048).optional(),
});

const ApproveMilestoneBody = z.object({
  workProofId: z.string().uuid(),
  approved: z.boolean(),
  buyerNote: z.string().max(2000).optional(),
});

function calcFees(params: {
  totalAmount: number;
  sector?: string | null;
  entityType?: string | null;
  providerGstinOrPan?: string | null;
  buyerStateCode?: string | null;
  providerStateCode?: string | null;
}) {
  const calc = calculateUnifiedTaxAndEscrow({
    bidAmountInr: params.totalAmount,
    sector: params.sector || "Construction",
    vendorEntityType: params.entityType || "company",
    providerGstinOrPan: params.providerGstinOrPan || null,
    buyerStateCode: params.buyerStateCode || null,
    providerStateCode: params.providerStateCode || null,
    includePlatformGstInBuyerPayable: false,
  });
  return {
    platformFeePercent: calc.platformFeeBps / 100,
    platformFeeAmount: calc.platformFeePaise / 100,
    tdsAmount: calc.tds.tdsPaise / 100,
    netToProvider: calc.netProviderPayoutPaise / 100,
    totalPayablePaise: calc.buyerOrderAmountWithoutFeeGstPaise,
    calc,
  };
}

function formatPayment(p: typeof paymentsTable.$inferSelect) {
  return {
    id: p.id,
    requirementId: p.requirementId,
    bidId: p.bidId,
    buyerId: p.buyerId,
    providerId: p.providerId,
    totalAmount: Number(p.totalAmount),
    platformFeePercent: Number(p.platformFeePercent),
    platformFeeAmount: Number(p.platformFeeAmount),
    tdsAmount: Number(p.tdsAmount),
    netToProvider: Number(p.netToProvider),
    mobilizationAdvancePct: p.mobilizationAdvancePct,
    advanceReleased: p.advanceReleased,
    escrowStatus: p.escrowStatus,
    upiTransactionId: p.upiTransactionId,
    milestonesCompleted: p.milestonesCompleted,
    totalMilestones: p.totalMilestones,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

router.get("/payments/verify-receipt", requireAuth, async (req, res): Promise<void> => {
  const rawRef = typeof req.query.ref === "string" ? req.query.ref.trim() : "";
  if (!rawRef || rawRef.length > 128) {
    res.status(400).json({ verified: false, error: "Receipt or transaction reference is required." });
    return;
  }

  const normalized = rawRef.replace(/^UTR_/, "");
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawRef);

  const conditions = [
    eq(paymentsTable.upiTransactionId, rawRef),
    eq(paymentsTable.upiTransactionId, normalized),
  ];
  if (isUuid) {
    conditions.push(eq(paymentsTable.id, rawRef));
    conditions.push(eq(paymentsTable.requirementId, rawRef));
  }

  const [match] = await db
    .select()
    .from(paymentsTable)
    .where(or(...conditions))
    .limit(1);

  if (!match) {
    res.status(404).json({ verified: false, error: "No matching payment receipt found for this reference." });
    return;
  }

  const callerId = req.user!.userId;
  const isParticipant =
    callerId === match.buyerId ||
    callerId === match.providerId ||
    isAdminIdentity(req.user);

  if (!isParticipant) {
    res.status(403).json({ verified: false, error: "Forbidden — you are not a party to this payment receipt." });
    return;
  }

  const [requirement] = await db
    .select()
    .from(requirementsTable)
    .where(eq(requirementsTable.id, match.requirementId));
  const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, match.buyerId));
  const [provider] = await db.select().from(usersTable).where(eq(usersTable.id, match.providerId));

  res.json({
    verified: true,
    receipt: {
      paymentId: match.id,
      requirementId: match.requirementId,
      requirementTitle: requirement?.title ?? "OmniBid Contract",
      city: requirement?.city ?? null,
      buyerName: buyer?.name ?? "Buyer",
      providerName: provider?.name ?? "Provider",
      totalAmount: Number(match.totalAmount),
      platformFeeAmount: Number(match.platformFeeAmount),
      tdsAmount: Number(match.tdsAmount),
      netToProvider: Number(match.netToProvider),
      escrowStatus: match.escrowStatus,
      upiTransactionId: match.upiTransactionId,
      milestonesCompleted: match.milestonesCompleted,
      totalMilestones: match.totalMilestones,
      createdAt: match.createdAt.toISOString(),
      updatedAt: match.updatedAt.toISOString(),
    },
  });
});

router.get("/requirements/:requirementId/payment", requireAuth, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId)
    ? req.params.requirementId[0]
    : req.params.requirementId;

  const [payment] = await db
    .select()
    .from(paymentsTable)
    .where(eq(paymentsTable.requirementId, requirementId));

  if (!payment) { res.status(404).json({ error: "Payment not found" }); return; }

  const callerId = req.user!.userId;
  if (callerId !== payment.buyerId && callerId !== payment.providerId && !isAdminIdentity(req.user)) {
    res.status(403).json({ error: "Forbidden — you are not a party to this payment." });
    return;
  }

  const workProofs = await db
    .select()
    .from(workProofsTable)
    .where(eq(workProofsTable.requirementId, requirementId));

  res.json({
    payment: formatPayment(payment),
    workProofs: workProofs.map((wp) => ({
      id: wp.id,
      requirementId: wp.requirementId,
      providerId: wp.providerId,
      milestoneNumber: wp.milestoneNumber,
      milestoneTitle: wp.milestoneTitle,
      notes: wp.notes,
      proofUrl: wp.proofUrl,
      buyerApproved: wp.buyerApproved,
      buyerNote: wp.buyerNote,
      submittedAt: wp.submittedAt.toISOString(),
      approvedAt: wp.approvedAt?.toISOString() ?? null,
    })),
  });
});

router.post("/requirements/:requirementId/payment", requireAuth, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId)
    ? req.params.requirementId[0]
    : req.params.requirementId;

  const parsed = CreatePaymentBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, requirementId));
  if (!requirement) { res.status(404).json({ error: "Requirement not found" }); return; }
  if (requirement.buyerId !== req.user!.userId) { res.status(403).json({ error: "Forbidden" }); return; }
  if (requirement.winningBidId !== parsed.data.bidId) {
    res.status(409).json({ error: "Payment can only be initialized for the awarded bid." });
    return;
  }

  const [bid] = await db
    .select()
    .from(bidsTable)
    .where(and(eq(bidsTable.id, parsed.data.bidId), eq(bidsTable.requirementId, requirementId)));
  if (!bid || bid.status !== "accepted") {
    res.status(409).json({ error: "The awarded bid is no longer available for payment." });
    return;
  }

  const rzp = getRazorpayClient();
  if (!rzp) {
    res.status(503).json({ error: "Payment gateway is not configured. Please set Razorpay API keys." });
    return;
  }

  const [existing] = await db.select().from(paymentsTable).where(eq(paymentsTable.requirementId, requirementId));
  if (existing) {
    if (existing.bidId !== parsed.data.bidId) {
      res.status(409).json({ error: "A payment already exists for a different bid." });
      return;
    }
    if (existing.escrowStatus !== "pending") {
      res.json({ payment: formatPayment(existing), workProofs: [] });
      return;
    }
    if (existing.upiTransactionId) {
      const amountInPaise = Math.round((Number(existing.totalAmount) + Number(existing.platformFeeAmount)) * 100);
      res.json({
        payment: formatPayment(existing),
        workProofs: [],
        razorpayOrderId: existing.upiTransactionId,
        amount: amountInPaise,
        currency: "INR",
        keyId: rzp.keyId,
      });
      return;
    }
    try {
      const amountInPaise = Math.round((Number(existing.totalAmount) + Number(existing.platformFeeAmount)) * 100);
      const order = await rzp.client.orders.create({
        amount: amountInPaise,
        currency: "INR",
        receipt: `receipt_${requirementId.substring(0, 10)}_${Date.now().toString(36)}`,
        notes: {
          requirementId,
          bidId: existing.bidId,
          buyerId: req.user!.userId,
        },
      });
      await db.update(paymentsTable)
        .set({ upiTransactionId: order.id })
        .where(eq(paymentsTable.id, existing.id));
      existing.upiTransactionId = order.id;

      res.json({
        payment: formatPayment(existing),
        workProofs: [],
        razorpayOrderId: order.id,
        amount: order.amount,
        currency: order.currency,
        keyId: rzp.keyId,
      });
    } catch {
      res.status(502).json({ error: "Failed to initialize Razorpay order. Please retry." });
    }
    return;
  }

  const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));
  const [provider] = await db.select().from(usersTable).where(eq(usersTable.id, bid.providerId));
  const totalAmount = Number(bid.bidAmount);
  const { platformFeePercent, platformFeeAmount, tdsAmount, netToProvider, totalPayablePaise } = calcFees({
    totalAmount,
    sector: requirement.sector,
    entityType: provider?.entityType,
    providerGstinOrPan: provider?.gstin || provider?.gstNumber || provider?.panNumber,
    buyerStateCode: buyer?.stateCode,
    providerStateCode: provider?.stateCode,
  });
  const mobPct = parsed.data.mobilizationAdvancePct ?? 0;
  const totalMilestones = parsed.data.totalMilestones ?? 1;

  let order;
  try {
    order = await rzp.client.orders.create({
      amount: totalPayablePaise,
      currency: "INR",
      receipt: `receipt_${requirementId.substring(0, 10)}_${Date.now().toString(36)}`,
      notes: {
        requirementId,
        bidId: parsed.data.bidId,
        buyerId: req.user!.userId,
      },
    });
  } catch {
    res.status(502).json({ error: "Failed to create Razorpay payment order." });
    return;
  }

  const [payment] = await db.insert(paymentsTable).values({
    requirementId,
    bidId: parsed.data.bidId,
    buyerId: req.user!.userId,
    providerId: bid.providerId,
    totalAmount: String(totalAmount),
    platformFeePercent: String(platformFeePercent),
    platformFeeAmount: String(platformFeeAmount),
    tdsAmount: String(tdsAmount),
    netToProvider: String(netToProvider),
    mobilizationAdvancePct: mobPct,
    advanceReleased: false,
    escrowStatus: "pending",
    upiTransactionId: order.id,
    totalMilestones,
  }).returning();

  res.status(201).json({
    payment: formatPayment(payment),
    workProofs: [],
    razorpayOrderId: order.id,
    amount: order.amount,
    currency: order.currency,
    keyId: rzp.keyId,
  });
});

const VerifySignatureBody = z.object({
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

router.post("/requirements/:requirementId/payment/verify-signature", requireAuth, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId)
    ? req.params.requirementId[0]
    : req.params.requirementId;

  const parsed = VerifySignatureBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const rzp = getRazorpayClient();
  if (!rzp) {
    res.status(503).json({ error: "Payment verification unavailable: gateway secret is not configured." });
    return;
  }

  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = parsed.data;

  // Constant-time cryptographic signature verification (fail-closed, zero mock bypass)
  const isSignatureValid = verifyHmacSha256TimingSafe(
    `${razorpay_order_id}|${razorpay_payment_id}`,
    razorpay_signature,
    rzp.keySecret
  );

  if (!isSignatureValid) {
    res.status(400).json({ error: "Invalid payment signature verification failed." });
    return;
  }

  // Find the pending payment record bound strictly to this requirement and buyer
  const [payment] = await db
    .select()
    .from(paymentsTable)
    .where(
      and(
        eq(paymentsTable.requirementId, requirementId),
        eq(paymentsTable.upiTransactionId, razorpay_order_id)
      )
    );

  if (!payment) {
    // Idempotency check: see if the transaction has already been processed for this requirement
    const [alreadyProcessed] = await db
      .select()
      .from(paymentsTable)
      .where(
        and(
          eq(paymentsTable.requirementId, requirementId),
          eq(paymentsTable.upiTransactionId, razorpay_payment_id)
        )
      );

    if (alreadyProcessed) {
      if (alreadyProcessed.buyerId !== req.user!.userId && !isAdminIdentity(req.user)) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }
      if (alreadyProcessed.escrowStatus === "held") {
        res.json({
          success: true,
          message: "Payment already processed successfully (idempotent response).",
          payment: formatPayment(alreadyProcessed),
        });
        return;
      }
    }

    res.status(404).json({ error: "Payment record for this order and requirement not found." });
    return;
  }

  if (payment.buyerId !== req.user!.userId && !isAdminIdentity(req.user)) {
    res.status(403).json({ error: "Only the requirement buyer can verify this payment." });
    return;
  }

  // Verify captured payment status, order_id, currency, and exact expected payable amount from Razorpay API
  const expectedPayablePaise = Math.round(
    (Number(payment.totalAmount) + Number(payment.platformFeeAmount)) * 100
  );
  let gatewayPayment: any;
  try {
    gatewayPayment = await rzp.client.payments.fetch?.(razorpay_payment_id);
  } catch {
    res.status(502).json({ error: "Unable to confirm payment capture status with Razorpay." });
    return;
  }

  if (
    !gatewayPayment ||
    gatewayPayment.order_id !== razorpay_order_id ||
    String(gatewayPayment.status || "").toLowerCase() !== "captured" ||
    String(gatewayPayment.currency || "").toUpperCase() !== "INR" ||
    Number(gatewayPayment.amount) !== expectedPayablePaise
  ) {
    res.status(400).json({
      error: "Captured payment verification failed: order, currency, capture status, or amount does not match.",
    });
    return;
  }

  const [updatedPayment] = await db
    .update(paymentsTable)
    .set({
      escrowStatus: "held",
      upiTransactionId: razorpay_payment_id,
      advanceReleased: false,
      updatedAt: new Date(),
    })
    .where(eq(paymentsTable.id, payment.id))
    .returning();

  await db
    .update(requirementsTable)
    .set({ status: "in_progress" })
    .where(eq(requirementsTable.id, payment.requirementId));

  await syncUnifiedEscrowStatus({
    requirementId: payment.requirementId,
    escrowStatus: "held",
    paymentRef: razorpay_payment_id,
    requirementStatus: "in_progress",
  });

  await LedgerService.recordEscrowHoldJournal({
    journalId: `hold:payment:${payment.id}`,
    requirementId: payment.requirementId,
    paymentId: payment.id,
    bidAmountPaise: Math.round(Number(payment.totalAmount) * 100),
    platformFeePaise: Math.round(Number(payment.platformFeeAmount) * 100),
    tdsWithheldPaise: Math.round(Number(payment.tdsAmount) * 100),
    metadata: { razorpayOrderId: razorpay_order_id, razorpayPaymentId: razorpay_payment_id },
  });

  res.json({
    success: true,
    payment: formatPayment(updatedPayment),
  });
});

router.post("/requirements/:requirementId/payment/release", requireAuth, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId)
    ? req.params.requirementId[0]
    : req.params.requirementId;

  const rzp = getRazorpayClient();
  if (!rzp) {
    res.status(503).json({ error: "Payment gateway is not configured for disbursements." });
    return;
  }

  // 1. Validate buyer ownership
  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, requirementId));
  if (!requirement) { res.status(404).json({ error: "Requirement not found" }); return; }
  if (requirement.buyerId !== req.user!.userId) {
    res.status(403).json({ error: "Only the buyer can authorize payout release" });
    return;
  }

  // 2. Fetch the payment record
  const [payment] = await db.select().from(paymentsTable).where(eq(paymentsTable.requirementId, requirementId));
  if (!payment) { res.status(404).json({ error: "Payment not found" }); return; }

  // 3. Guard against active dispute freezing across BOTH payment/escrow models
  if (payment.escrowStatus === "disputed" || (await hasActiveDisputeFreeze(requirementId))) {
    res.status(409).json({
      error: "Cannot release funds — payment workflow is currently frozen due to an active dispute.",
    });
    return;
  }

  // 4. Full release is only valid before any milestone has been paid.
  if (payment.escrowStatus !== "held" || payment.milestonesCompleted > 0) {
    res.status(409).json({
      error: "Cannot release the full balance after milestone disbursement has started.",
    });
    return;
  }

  // 5. Derive provider's verified linked account strictly from server DB (never trust client-supplied account ID)
  const [provider] = await db.select().from(usersTable).where(eq(usersTable.id, payment.providerId));
  const linkedAccountId = provider?.razorpayLinkedAccountId;
  if (!linkedAccountId || linkedAccountId.includes("mock")) {
    res.status(422).json({
      error: "Provider does not have a verified Razorpay linked account registered on the platform.",
    });
    return;
  }

  if (!payment.upiTransactionId) {
    res.status(409).json({ error: "Payment record is missing a captured Razorpay payment reference." });
    return;
  }

  // 6. Execute durably idempotent payout via milestone_payouts (milestoneNumber=0 for full single release)
  const amountInPaise = Math.round(Number(payment.netToProvider) * 100);
  let transferId: string;

  try {
    const payoutResult = await claimAndExecuteDurableMilestonePayout({
      client: rzp.client,
      paymentId: payment.id,
      requirementId,
      bidId: payment.bidId,
      milestoneNumber: 0,
      amountPaise: amountInPaise,
      authorizedNetTotalPaise: amountInPaise,
      razorpayPaymentId: payment.upiTransactionId,
      linkedAccountId,
      extraNotes: { releasedBy: req.user!.userId },
    });
    transferId = payoutResult.transferId;
  } catch (err: any) {
    const code = Number(err?.statusCode || 502);
    res.status(code).json({
      error:
        err?.message ||
        "Razorpay transfer could not be confirmed. Payout is locked for reconciliation before retry.",
    });
    return;
  }

  const [updatedPayment] = await db.transaction(async (tx) => {
    const [pmt] = await tx
      .update(paymentsTable)
      .set({
        escrowStatus: "released",
        milestonesCompleted: payment.totalMilestones,
        updatedAt: new Date(),
      })
      .where(eq(paymentsTable.id, payment.id))
      .returning();

    await tx
      .update(requirementsTable)
      .set({ status: "completed" })
      .where(eq(requirementsTable.id, requirementId));

    return [pmt];
  });

  await syncUnifiedEscrowStatus({
    requirementId,
    escrowStatus: "released",
    milestonesCompleted: payment.totalMilestones,
    requirementStatus: "completed",
  });

  recalculateOmniScore(payment.providerId).catch(() => {/* non-critical */});

  res.json({
    success: true,
    transferId,
    payment: formatPayment(updatedPayment),
  });
});

router.post("/requirements/:requirementId/payment/submit-proof", requireAuth, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId)
    ? req.params.requirementId[0]
    : req.params.requirementId;

  const parsed = SubmitWorkProofBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  if (parsed.data.proofUrl && !isSafeHttpUrl(parsed.data.proofUrl)) {
    res.status(400).json({ error: "Invalid proof URL. Must be a valid http or https URL." });
    return;
  }

  const [payment] = await db.select().from(paymentsTable).where(eq(paymentsTable.requirementId, requirementId));
  if (!payment) { res.status(404).json({ error: "Payment not found" }); return; }
  if (payment.providerId !== req.user!.userId) { res.status(403).json({ error: "Forbidden" }); return; }
  if (payment.escrowStatus !== "held" && payment.escrowStatus !== "in_progress") {
    res.status(409).json({ error: "Work proof can only be submitted after escrow funds are captured." });
    return;
  }
  if (parsed.data.milestoneNumber > payment.totalMilestones) {
    res.status(400).json({ error: "Milestone number exceeds the number of contracted milestones." });
    return;
  }

  const [proof] = await db.insert(workProofsTable).values({
    requirementId,
    paymentId: payment.id,
    providerId: req.user!.userId,
    milestoneNumber: parsed.data.milestoneNumber,
    milestoneTitle: parsed.data.milestoneTitle,
    notes: parsed.data.notes,
    proofUrl: parsed.data.proofUrl ?? null,
  }).returning();

  res.status(201).json({
    id: proof.id,
    requirementId: proof.requirementId,
    providerId: proof.providerId,
    milestoneNumber: proof.milestoneNumber,
    milestoneTitle: proof.milestoneTitle,
    notes: proof.notes,
    proofUrl: proof.proofUrl,
    buyerApproved: proof.buyerApproved,
    buyerNote: proof.buyerNote,
    submittedAt: proof.submittedAt.toISOString(),
    approvedAt: null,
  });
});

router.post("/requirements/:requirementId/payment/approve-milestone", requireAuth, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId)
    ? req.params.requirementId[0]
    : req.params.requirementId;

  const parsed = ApproveMilestoneBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [payment] = await db.select().from(paymentsTable).where(eq(paymentsTable.requirementId, requirementId));
  if (!payment) { res.status(404).json({ error: "Payment not found" }); return; }
  if (payment.buyerId !== req.user!.userId) { res.status(403).json({ error: "Forbidden" }); return; }

  if (payment.escrowStatus === "disputed" || (await hasActiveDisputeFreeze(requirementId))) {
    res.status(409).json({ error: "Milestone approval and release is frozen due to an active dispute." });
    return;
  }

  if (payment.escrowStatus !== "held" && payment.escrowStatus !== "in_progress") {
    res.status(409).json({ error: `Cannot approve milestone: payment status is currently '${payment.escrowStatus}'` });
    return;
  }
  if (payment.milestonesCompleted >= payment.totalMilestones) {
    res.status(409).json({ error: "All milestones on this escrow have already been completed." });
    return;
  }

  const [proof] = await db.select().from(workProofsTable).where(
    and(eq(workProofsTable.id, parsed.data.workProofId), eq(workProofsTable.requirementId, requirementId))
  );
  if (!proof) { res.status(404).json({ error: "Work proof not found" }); return; }
  if (proof.paymentId !== payment.id || proof.providerId !== payment.providerId) {
    res.status(409).json({ error: "Work proof is not associated with this payment and provider." });
    return;
  }
  if (proof.milestoneNumber > payment.totalMilestones) {
    res.status(400).json({ error: "Milestone number exceeds the number of contracted milestones." });
    return;
  }

  if (proof.buyerApproved) {
    res.status(400).json({ error: "This milestone proof has already been approved." });
    return;
  }
  if (parsed.data.approved) {
    const [approvedMilestone] = await db.select({ id: workProofsTable.id })
      .from(workProofsTable)
      .where(and(
        eq(workProofsTable.paymentId, payment.id),
        eq(workProofsTable.milestoneNumber, proof.milestoneNumber),
        eq(workProofsTable.buyerApproved, true)
      ));
    if (approvedMilestone) {
      res.status(409).json({ error: "This milestone has already been approved and paid." });
      return;
    }
  }

  let transferId: string | undefined;

  if (parsed.data.approved) {
    const rzp = getRazorpayClient();
    if (!rzp) {
      res.status(503).json({ error: "Payment gateway is not configured for milestone disbursements." });
      return;
    }

    const [provider] = await db.select().from(usersTable).where(eq(usersTable.id, payment.providerId));
    if (!provider || !provider.razorpayLinkedAccountId || provider.razorpayLinkedAccountId.includes("mock")) {
      res.status(422).json({ error: "Provider does not have a verified linked Razorpay account configured." });
      return;
    }

    if (!payment.upiTransactionId) {
      res.status(409).json({ error: "Payment record is missing a captured Razorpay payment reference." });
      return;
    }

    const netTotalPaise = Math.round(Number(payment.netToProvider) * 100);
    const amountInPaise = computeMilestonePayoutPaise(
      netTotalPaise,
      payment.totalMilestones,
      proof.milestoneNumber
    );

    try {
      const payoutResult = await claimAndExecuteDurableMilestonePayout({
        client: rzp.client,
        paymentId: payment.id,
        requirementId,
        bidId: payment.bidId,
        milestoneNumber: proof.milestoneNumber,
        amountPaise: amountInPaise,
        authorizedNetTotalPaise: netTotalPaise,
        razorpayPaymentId: payment.upiTransactionId,
        linkedAccountId: provider.razorpayLinkedAccountId,
        extraNotes: { approvedBy: req.user!.userId },
      });
      transferId = payoutResult.transferId;
    } catch (err: any) {
      const code = Number(err?.statusCode || 502);
      res.status(code).json({
        error:
          err?.message ||
          "Razorpay Route transfer failed or requires reconciliation. Milestone approval has not been committed.",
      });
      return;
    }
  }

  let txCompletedCount = payment.milestonesCompleted;
  const [updatedProof] = await db.transaction(async (tx) => {
    const [updatedWp] = await tx.update(workProofsTable)
      .set({
        buyerApproved: parsed.data.approved,
        buyerNote: parsed.data.buyerNote ?? null,
        approvedAt: parsed.data.approved ? new Date() : null,
      })
      .where(eq(workProofsTable.id, parsed.data.workProofId))
      .returning();

    if (parsed.data.approved) {
      const approvedProofs = await tx
        .select({ id: workProofsTable.id })
        .from(workProofsTable)
        .where(and(eq(workProofsTable.paymentId, payment.id), eq(workProofsTable.buyerApproved, true)));
      txCompletedCount = Math.min(payment.totalMilestones, approvedProofs.length);
      const allDone = txCompletedCount >= payment.totalMilestones;

      await tx.update(paymentsTable)
        .set({
          milestonesCompleted: txCompletedCount,
          escrowStatus: allDone ? "released" : "in_progress",
          updatedAt: new Date(),
        })
        .where(eq(paymentsTable.id, payment.id));

      if (allDone) {
        await tx.update(requirementsTable)
          .set({ status: "completed" })
          .where(eq(requirementsTable.id, requirementId));
      }
    }

    return [updatedWp];
  });

  if (parsed.data.approved) {
    const allDone = txCompletedCount >= payment.totalMilestones;
    await syncUnifiedEscrowStatus({
      requirementId,
      escrowStatus: allDone ? "released" : "in_progress",
      milestonesCompleted: txCompletedCount,
      requirementStatus: allDone ? "completed" : "in_progress",
    });
    if (allDone) {
      recalculateOmniScore(payment.providerId).catch(() => {/* non-critical */});
    }
  }

  res.json({
    id: updatedProof.id,
    requirementId: updatedProof.requirementId,
    providerId: updatedProof.providerId,
    milestoneNumber: updatedProof.milestoneNumber,
    milestoneTitle: updatedProof.milestoneTitle,
    notes: updatedProof.notes,
    proofUrl: updatedProof.proofUrl,
    buyerApproved: updatedProof.buyerApproved,
    buyerNote: updatedProof.buyerNote,
    submittedAt: updatedProof.submittedAt.toISOString(),
    approvedAt: updatedProof.approvedAt?.toISOString() ?? null,
    transferId,
  });
});

// ─── GET /requirements/:requirementId/payment/invoice ──────────────────────────
router.get("/requirements/:requirementId/payment/invoice", requireAuth, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId)
    ? req.params.requirementId[0]
    : req.params.requirementId;

  const [payment] = await db.select().from(paymentsTable).where(eq(paymentsTable.requirementId, requirementId));
  if (!payment) { res.status(404).json({ error: "Payment record not found" }); return; }

  if (payment.escrowStatus !== "released") {
    res.status(409).json({
      error: `Invoice is only available once payment release is completed. Current status: '${payment.escrowStatus}'.`,
    });
    return;
  }

  const requesterId = req.user!.userId;
  if (requesterId !== payment.buyerId && requesterId !== payment.providerId && !isAdminIdentity(req.user)) {
    res.status(403).json({ error: "Forbidden — you are not a party to this payment." });
    return;
  }

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, requirementId));
  if (!requirement) { res.status(404).json({ error: "Requirement not found" }); return; }

  const [buyer] = await db.select().from(usersTable).where(eq(usersTable.id, payment.buyerId));
  const [provider] = await db.select().from(usersTable).where(eq(usersTable.id, payment.providerId));

  if (!buyer || !provider) { res.status(404).json({ error: "User records not found" }); return; }

  const invoiceNumber = `OBI-${Date.now().toString(36).toUpperCase()}-${requirementId.substring(0, 6).toUpperCase()}`;
  const invoiceDate = new Date().toLocaleDateString("en-IN", {
    day: "2-digit", month: "long", year: "numeric",
  });

  const { streamGstInvoice } = await import("../lib/gst-invoice.js");
  streamGstInvoice(res, {
    invoiceNumber,
    invoiceDate,
    buyerName: buyer.name,
    buyerEmail: buyer.email,
    buyerGst: buyer.gstin || buyer.gstNumber,
    buyerStateCode: buyer.stateCode,
    contractorName: provider.name,
    contractorEmail: provider.email,
    contractorGst: provider.gstin || provider.gstNumber,
    contractorStateCode: provider.stateCode,
    sector: requirement.sector,
    razorpayLinkedAccountId: provider.razorpayLinkedAccountId,
    requirementTitle: requirement.title,
    requirementId,
    baseAmount: Number(payment.netToProvider),
    platformFee: Number(payment.platformFeeAmount),
    tdsAmount: Number(payment.tdsAmount),
  });
});

export default router;

