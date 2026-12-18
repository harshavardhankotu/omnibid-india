import { Router, type IRouter } from "express";
import { EscrowService } from "../services/escrow.service.js";
import { InvoiceService } from "../services/invoice.service.js";
import { db } from "../db/connection.js";
import { escrow_payments, requirements, bids, users } from "../db/schema.js";
import { eq } from "drizzle-orm";
import { requireAuth } from "../middlewares/auth";
import { isAdminIdentity } from "../lib/security.js";

const router: IRouter = Router();

// POST /api/escrow/order
router.post("/escrow/order", requireAuth, async (req, res) => {
  try {
    const { requirementId, bidId } = req.body;
    if (!requirementId || !bidId) {
      return res.status(400).json({ error: "requirementId and bidId are required" });
    }

    const [reqRecord] = await db.select().from(requirements).where(eq(requirements.id, requirementId)).limit(1);
    if (!reqRecord) {
      return res.status(404).json({ error: "Requirement not found" });
    }
    if (reqRecord.buyerId !== req.user!.userId && !isAdminIdentity(req.user)) {
      return res.status(403).json({ error: "Only the requirement buyer can create a payment order" });
    }

    const orderData = await EscrowService.createEscrowOrder(requirementId, bidId);
    return res.status(200).json(orderData);
  } catch (error: any) {
    return res.status(error?.statusCode || 500).json({ error: error?.message || "Failed to create payment order" });
  }
});

// POST /api/escrow/verify
router.post("/escrow/verify", requireAuth, async (req, res) => {
  try {
    const { requirementId, bidId, razorpayOrderId, razorpayPaymentId, signature } = req.body;
    if (!requirementId || !bidId || !razorpayOrderId || !razorpayPaymentId || !signature) {
      return res.status(400).json({ error: "Missing required payment verification fields" });
    }

    const [reqRecord] = await db.select().from(requirements).where(eq(requirements.id, requirementId)).limit(1);
    if (!reqRecord) {
      return res.status(404).json({ error: "Requirement not found" });
    }
    if (reqRecord.buyerId !== req.user!.userId && !isAdminIdentity(req.user)) {
      return res.status(403).json({ error: "Only the requirement buyer can verify this payment" });
    }

    await EscrowService.verifyAndHoldEscrow({
      requirementId,
      bidId,
      razorpayOrderId,
      razorpayPaymentId,
      signature,
    });

    return res.status(200).json({ status: "success", message: "Payment signature verified and recorded" });
  } catch (error: any) {
    return res.status(error?.statusCode || 400).json({ error: error?.message || "Payment signature verification failed" });
  }
});

// POST /api/escrow/:escrowId/release
router.post("/escrow/:escrowId/release", requireAuth, async (req, res) => {
  try {
    const escrowId = Array.isArray(req.params.escrowId) ? req.params.escrowId[0] : req.params.escrowId;
    const rawMilestone = req.body?.milestoneIndex ?? 1;
    const milestoneIndex = Number(rawMilestone);
    if (!Number.isInteger(milestoneIndex) || milestoneIndex < 1) {
      return res.status(400).json({ error: "milestoneIndex must be a positive integer starting at 1" });
    }

    const [escrow] = await db.select().from(escrow_payments).where(eq(escrow_payments.id, escrowId)).limit(1);
    if (!escrow) {
      return res.status(404).json({ error: "Payment record not found" });
    }
    const [reqRecord] = await db.select().from(requirements).where(eq(requirements.id, escrow.requirement_id)).limit(1);
    if (!reqRecord || (reqRecord.buyerId !== req.user!.userId && !isAdminIdentity(req.user))) {
      return res.status(403).json({ error: "Only the requirement buyer or admin can authorize milestone release" });
    }

    const result = await EscrowService.releaseMilestoneDisbursement(escrowId, milestoneIndex);
    return res.status(200).json(result);
  } catch (error: any) {
    if (error.statusCode === 409) {
      return res.status(409).json({ error: error.message });
    }
    return res.status(error?.statusCode || 500).json({ error: error?.message || "Disbursement failed" });
  }
});

// GET /api/escrow/:escrowId/invoice
router.get("/escrow/:escrowId/invoice", requireAuth, async (req, res) => {
  try {
    const escrowId = Array.isArray(req.params.escrowId) ? req.params.escrowId[0] : req.params.escrowId;
    const [escrow] = await db.select().from(escrow_payments).where(eq(escrow_payments.id, escrowId)).limit(1);
    if (!escrow) {
      return res.status(404).json({ error: "Payment record not found" });
    }

    const [reqRecord] = await db.select().from(requirements).where(eq(requirements.id, escrow.requirement_id)).limit(1);
    const [bidRecord] = await db.select().from(bids).where(eq(bids.id, escrow.bid_id)).limit(1);
    if (!reqRecord || !bidRecord) {
      return res.status(404).json({ error: "Associated requirement or bid not found" });
    }

    const callerId = req.user!.userId;
    const isParticipant =
      callerId === reqRecord.buyerId ||
      callerId === bidRecord.providerId ||
      isAdminIdentity(req.user);

    if (!isParticipant) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const [buyer] = await db.select().from(users).where(eq(users.id, reqRecord.buyerId)).limit(1);
    const [provider] = await db.select().from(users).where(eq(users.id, bidRecord.providerId)).limit(1);

    const buyerState = buyer?.stateCode || (buyer?.gstin || buyer?.gstNumber || "").slice(0, 2);
    const providerState = provider?.stateCode || (provider?.gstin || provider?.gstNumber || "").slice(0, 2);
    const isInterState =
      buyerState && providerState
        ? buyerState !== providerState
        : Boolean(buyer?.state && provider?.state && buyer.state !== provider.state);

    InvoiceService.generateGSTInvoice(
      {
        invoiceNumber: `OMNI-INV-${escrow.id.slice(0, 8).toUpperCase()}`,
        invoiceDate: new Date(escrow.created_at).toISOString().split("T")[0],
        sacCode: reqRecord.sector === "IT" ? "9983" : "9954",
        isInterState,
        buyer: {
          name: buyer?.name || "Buyer",
          city: buyer?.city || "Not specified",
          state: buyer?.state || "Not specified",
          stateCode: buyerState || undefined,
          pan: buyer?.panNumber || "Not provided",
          gstin: buyer?.gstin || buyer?.gstNumber || "Not provided",
        },
        provider: {
          name: provider?.name || "Provider",
          city: provider?.city || "Not specified",
          state: provider?.state || "Not specified",
          stateCode: providerState || undefined,
          pan: provider?.panNumber || "Not provided",
          gstin: provider?.gstin || provider?.gstNumber || "Not provided",
        },
        requirementTitle: reqRecord.title,
        baseAmount: parseFloat(bidRecord.bidAmount),
        tdsDeducted: parseFloat(escrow.tds_amount),
      },
      res
    );
  } catch {
    return res.status(500).json({ error: "Failed to generate GST invoice" });
  }
});

export default router;
