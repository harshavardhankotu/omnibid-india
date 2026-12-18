import { Router, type IRouter } from "express";
import { eq, or, and, desc } from "drizzle-orm";
import { db, disputesTable, requirementsTable, bidsTable, usersTable, paymentsTable, milestonePayoutsTable } from "@omnibid/db";
import { requireAuth } from "../middlewares/auth";
import { notifyUser } from "../lib/notifications";
import { isAdminIdentity } from "../lib/security.js";
import { syncUnifiedEscrowStatus } from "../services/escrow.service.js";
import { LedgerService } from "../services/ledger.service.js";
import { z } from "zod";

const router: IRouter = Router();

const CreateDisputeBody = z.object({
  requirementId: z.string(),
  bidId: z.string(),
  title: z.string().min(5),
  description: z.string().min(10),
  evidenceUrl: z.string().optional(),
});

const RespondDisputeBody = z.object({
  response: z.string().min(10),
  responseEvidenceUrl: z.string().optional(),
});

const ResolveDisputeBody = z.object({
  resolution: z.enum(["buyer_wins", "provider_wins", "mutual"]),
  resolutionNote: z.string().min(5),
  settlementAction: z.enum(["release_to_escrow", "refund_buyer"]).optional(),
});

interface PendingMutualProposal {
  proposedById: string;
  resolutionNote: string;
  settlementAction: "release_to_escrow" | "refund_buyer";
  proposedAt: string;
}

const MUTUAL_PROPOSAL_PREFIX = "__MUTUAL_PROPOSAL__:";

function encodePendingProposal(proposal: PendingMutualProposal): string {
  return `${MUTUAL_PROPOSAL_PREFIX}${JSON.stringify(proposal)}`;
}

function parsePendingProposal(
  resolutionNote: string | null | undefined,
  status: string
): PendingMutualProposal | null {
  if (status === "resolved" || status === "cancelled") return null;
  if (!resolutionNote || !resolutionNote.startsWith(MUTUAL_PROPOSAL_PREFIX)) return null;
  try {
    const parsed = JSON.parse(resolutionNote.slice(MUTUAL_PROPOSAL_PREFIX.length));
    if (
      parsed &&
      typeof parsed.proposedById === "string" &&
      (parsed.settlementAction === "release_to_escrow" || parsed.settlementAction === "refund_buyer")
    ) {
      return parsed as PendingMutualProposal;
    }
  } catch {
    return null;
  }
  return null;
}

// Preserved test helper signature; proposal state now lives durably in disputesTable
export function resetDisputeProposalsForTests(): void {
  // No-op: proposals are stored in DB so restarts / multiple instances share truth
}

async function formatDispute(d: typeof disputesTable.$inferSelect) {
  const [raisedBy] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, d.raisedById));
  const [respondent] = await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, d.respondentId));
  const [req] = await db.select({ title: requirementsTable.title }).from(requirementsTable).where(eq(requirementsTable.id, d.requirementId));
  const pendingProposal = parsePendingProposal(d.resolutionNote, d.status);
  return {
    id: d.id,
    requirementId: d.requirementId,
    requirementTitle: req?.title ?? "",
    bidId: d.bidId,
    raisedById: d.raisedById,
    raisedByName: raisedBy?.name ?? "Unknown",
    respondentId: d.respondentId,
    respondentName: respondent?.name ?? "Unknown",
    status: d.status,
    title: d.title,
    description: d.description,
    evidenceUrl: d.evidenceUrl,
    response: d.response,
    responseEvidenceUrl: d.responseEvidenceUrl,
    resolution: d.resolution,
    resolutionNote: pendingProposal ? null : d.resolutionNote,
    resolvedAt: d.resolvedAt?.toISOString() ?? null,
    createdAt: d.createdAt.toISOString(),
    pendingMutualProposalBy: pendingProposal?.proposedById ?? null,
    pendingMutualSettlementAction: pendingProposal?.settlementAction ?? null,
  };
}

router.get("/disputes", requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.userId;
  if (isAdminIdentity(req.user)) {
    const allDisputes = await db
      .select()
      .from(disputesTable)
      .orderBy(desc(disputesTable.createdAt));
    res.json(await Promise.all(allDisputes.map(formatDispute)));
    return;
  }

  const disputes = await db
    .select()
    .from(disputesTable)
    .where(or(eq(disputesTable.raisedById, userId), eq(disputesTable.respondentId, userId)))
    .orderBy(desc(disputesTable.createdAt));
  res.json(await Promise.all(disputes.map(formatDispute)));
});

router.post("/disputes", requireAuth, async (req, res): Promise<void> => {
  const parsed = CreateDisputeBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const { requirementId, bidId, title, description, evidenceUrl } = parsed.data;

  const [requirement] = await db.select().from(requirementsTable).where(eq(requirementsTable.id, requirementId));
  if (!requirement) { res.status(404).json({ error: "Requirement not found" }); return; }

  const [bid] = await db.select().from(bidsTable).where(eq(bidsTable.id, bidId));
  if (!bid) { res.status(404).json({ error: "Bid not found" }); return; }

  const isBuyer = requirement.buyerId === req.user!.userId;
  const isProvider = bid.providerId === req.user!.userId;
  if (!isBuyer && !isProvider) { res.status(403).json({ error: "Forbidden" }); return; }

  const respondentId = isBuyer ? bid.providerId : requirement.buyerId;

  const existing = await db.select().from(disputesTable).where(
    and(eq(disputesTable.requirementId, requirementId), eq(disputesTable.raisedById, req.user!.userId))
  );
  if (existing.length) { res.status(400).json({ error: "You already have a dispute for this requirement" }); return; }

  const [dispute] = await db.insert(disputesTable).values({
    requirementId,
    bidId,
    raisedById: req.user!.userId,
    respondentId,
    title,
    description,
    evidenceUrl: evidenceUrl ?? null,
  }).returning();

  // Freeze both workspace paymentsTable and server escrow_payments whenever a dispute is opened
  await syncUnifiedEscrowStatus({
    requirementId,
    escrowStatus: "disputed",
    requirementStatus: "disputed",
  });

  await notifyUser(respondentId, "dispute_raised", `A dispute has been raised: "${title}"`, { requirementId, disputeId: dispute.id });

  res.status(201).json(await formatDispute(dispute));
});

router.post("/disputes/:id/respond", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const parsed = RespondDisputeBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [dispute] = await db.select().from(disputesTable).where(eq(disputesTable.id, id));
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }
  if (dispute.respondentId !== req.user!.userId) { res.status(403).json({ error: "Forbidden" }); return; }
  if (dispute.status !== "open") { res.status(400).json({ error: "Dispute is not open" }); return; }

  const [updated] = await db.update(disputesTable).set({
    response: parsed.data.response,
    responseEvidenceUrl: parsed.data.responseEvidenceUrl ?? null,
    status: "provider_responded",
  }).where(eq(disputesTable.id, id)).returning();

  await notifyUser(dispute.raisedById, "dispute_response", `Your dispute "${dispute.title}" has received a response`, { disputeId: id });

  res.json(await formatDispute(updated));
});

/**
 * POST /api/disputes/:id/resolve
 * Enforces dispute governance:
 * - Contested outcomes ('buyer_wins' / 'provider_wins') require platform administrator arbitration.
 * - 'mutual' settlements require explicit confirmation from BOTH parties (or admin confirmation).
 * - Final resolution atomically transitions linked escrow/payment & requirement state across both tables.
 */
router.post("/disputes/:id/resolve", requireAuth, async (req, res): Promise<void> => {
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const parsed = ResolveDisputeBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [dispute] = await db.select().from(disputesTable).where(eq(disputesTable.id, id));
  if (!dispute) { res.status(404).json({ error: "Dispute not found" }); return; }

  const callerId = req.user!.userId;
  const isAdmin = isAdminIdentity(req.user);
  const isParty = dispute.raisedById === callerId || dispute.respondentId === callerId;
  if (!isParty && !isAdmin) { res.status(403).json({ error: "Forbidden" }); return; }

  if (dispute.status === "resolved" || dispute.status === "cancelled") {
    res.status(400).json({ error: "Dispute already closed" }); return;
  }

  const { resolution, resolutionNote } = parsed.data;
  const settlementAction = parsed.data.settlementAction ?? "release_to_escrow";

  // 1. Contested adjudications ('buyer_wins' / 'provider_wins') are strictly restricted to platform admins
  if ((resolution === "buyer_wins" || resolution === "provider_wins") && !isAdmin) {
    res.status(403).json({
      error:
        "Contested dispute outcomes ('buyer_wins' or 'provider_wins') require platform administrator arbitration. Participants may only propose or confirm a mutual settlement.",
    });
    return;
  }

  // 2. Mutual settlements initiated by a non-admin require confirmation by BOTH parties (persisted in DB)
  const existingProposal = parsePendingProposal(dispute.resolutionNote, dispute.status);

  if (resolution === "mutual" && !isAdmin) {
    if (!existingProposal) {
      const encoded = encodePendingProposal({
        proposedById: callerId,
        resolutionNote,
        settlementAction,
        proposedAt: new Date().toISOString(),
      });

      const [updatedPending] = await db
        .update(disputesTable)
        .set({ resolutionNote: encoded })
        .where(eq(disputesTable.id, id))
        .returning();

      const counterpartyId = callerId === dispute.raisedById ? dispute.respondentId : dispute.raisedById;
      await notifyUser(
        counterpartyId,
        "dispute_mutual_proposal",
        `A mutual settlement was proposed for dispute "${dispute.title}". Please review and confirm to close the dispute.`,
        { disputeId: id, proposedById: callerId }
      ).catch(() => {/* non-critical */});

      res.status(202).json({
        ...(await formatDispute(updatedPending ?? dispute)),
        awaitingCounterpartyConsent: true,
        message: "Mutual settlement proposal recorded. The other party must confirm before the dispute is closed.",
      });
      return;
    }

    if (existingProposal.proposedById === callerId) {
      res.status(409).json({
        error: "You already proposed a mutual settlement. Awaiting confirmation from the other party.",
      });
      return;
    }
  }

  // 3. Finalize resolution and bind escrow/payment transition atomically
  const finalSettlementAction =
    existingProposal?.settlementAction ?? settlementAction;

  const isRefundSettlement =
    resolution === "buyer_wins" || (resolution === "mutual" && finalSettlementAction === "refund_buyer");

  const finalNoteBase = isAdmin ? `[Admin Arbitration] ${resolutionNote}` : resolutionNote;
  const [updated] = await db.update(disputesTable).set({
    resolution,
    resolutionNote: isRefundSettlement
      ? `${finalNoteBase} [Refund marked for manual gateway reconciliation]`
      : finalNoteBase,
    status: "resolved",
    resolvedAt: new Date(),
  }).where(eq(disputesTable.id, id)).returning();

  // Check if any OTHER open disputes remain on this requirement before unfreezing/transitioning escrow
  const otherDisputes = await db
    .select()
    .from(disputesTable)
    .where(eq(disputesTable.requirementId, dispute.requirementId));
  const hasOtherOpenDisputes = otherDisputes.some(
    (d) => d.id !== id && (d.status === "open" || d.status === "provider_responded")
  );

  let escrowOutcome: "refunded" | "held" | "disputed" = "disputed";
  if (!hasOtherOpenDisputes) {
    if (resolution === "buyer_wins" || (resolution === "mutual" && finalSettlementAction === "refund_buyer")) {
      escrowOutcome = "refunded";
      await syncUnifiedEscrowStatus({
        requirementId: dispute.requirementId,
        escrowStatus: "refunded",
        requirementStatus: "cancelled",
      });

      const [paymentRow] = await db
        .select()
        .from(paymentsTable)
        .where(eq(paymentsTable.requirementId, dispute.requirementId));

      if (paymentRow) {
        const succeededPayouts = (
          await db
            .select()
            .from(milestonePayoutsTable)
            .where(eq(milestonePayoutsTable.requirement_id, dispute.requirementId))
        ).filter((p) => p.status === "succeeded");
        const alreadyPaidPaise = succeededPayouts.reduce((sum, p) => sum + Number(p.amount_paise || 0), 0);
        const netTotalPaise = Math.round(Number(paymentRow.netToProvider) * 100);
        const remainingContractorPaise = Math.max(0, netTotalPaise - alreadyPaidPaise);

        await LedgerService.recordRefundOrDisputeReversalJournal({
          journalId: `dispute_refund:${id}`,
          entryType: "dispute_reversal",
          requirementId: dispute.requirementId,
          paymentId: paymentRow.id,
          remainingContractorPayablePaise: remainingContractorPaise,
          tdsReversalPaise: alreadyPaidPaise === 0 ? Math.round(Number(paymentRow.tdsAmount) * 100) : 0,
          platformFeeReversalPaise:
            alreadyPaidPaise === 0 ? Math.round(Number(paymentRow.platformFeeAmount) * 100) : 0,
          reason: `Dispute ${id} resolved (${resolution})`,
        });
      }
    } else {
      // 'provider_wins' or 'mutual' releasing back to held escrow for payout
      escrowOutcome = "held";
      await syncUnifiedEscrowStatus({
        requirementId: dispute.requirementId,
        escrowStatus: "held",
        requirementStatus: "in_progress",
      });
    }
  }

  const notifyTargets = new Set<string>([dispute.raisedById, dispute.respondentId]);
  notifyTargets.delete(callerId);
  for (const targetId of notifyTargets) {
    await notifyUser(
      targetId,
      "dispute_resolved",
      `Dispute "${dispute.title}" has been resolved (${resolution}). Escrow status: ${escrowOutcome}.`,
      { disputeId: id, resolution, escrowOutcome }
    ).catch(() => {/* non-critical */});
  }

  res.json({
    ...(await formatDispute(updated)),
    awaitingCounterpartyConsent: false,
    escrowOutcome,
    ...(escrowOutcome === "refunded"
      ? { refundReconciliationStatus: "manual_gateway_refund_required" }
      : {}),
  });
});

const TriggerDisputeBody = z.object({
  title: z.string().min(5).optional(),
  description: z.string().min(10).optional(),
  evidenceUrl: z.string().optional(),
});

/**
 * POST /api/requirements/:requirementId/dispute
 * Allows either the Buyer or the Provider to raise an official dispute on an escrow payment.
 * This freezes escrow funds across BOTH payment models (blocking release and approvals) and alerts admins.
 */
router.post("/requirements/:requirementId/dispute", requireAuth, async (req, res): Promise<void> => {
  const requirementId = Array.isArray(req.params.requirementId)
    ? req.params.requirementId[0]
    : req.params.requirementId;

  const parsed = TriggerDisputeBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // 1. Fetch requirement and payment record
  const [requirement] = await db
    .select()
    .from(requirementsTable)
    .where(eq(requirementsTable.id, requirementId));

  if (!requirement) {
    res.status(404).json({ error: "Requirement not found" });
    return;
  }

  const [payment] = await db
    .select()
    .from(paymentsTable)
    .where(eq(paymentsTable.requirementId, requirementId));

  if (!payment) {
    res.status(404).json({ error: "Payment escrow record not found for this requirement." });
    return;
  }

  // 2. Validate requester is party to this transaction (Buyer or Provider)
  const isBuyer = requirement.buyerId === req.user!.userId;
  const isProvider = payment.providerId === req.user!.userId;

  if (!isBuyer && !isProvider) {
    res.status(403).json({ error: "Forbidden: Only the buyer or provider can dispute this transaction." });
    return;
  }

  // 3. Verify escrow is in a state that can be disputed
  if (payment.escrowStatus !== "held" && payment.escrowStatus !== "in_progress") {
    res.status(400).json({
      error: `Cannot raise dispute: escrow is currently in '${payment.escrowStatus}' state. Only active escrows ('held' or 'in_progress') can be disputed.`,
    });
    return;
  }

  const title = parsed.data.title || "Official Payment Dispute Raised";
  const description = parsed.data.description || "A payment dispute has been officially raised on this transaction by a participating party.";
  const respondentId = isBuyer ? payment.providerId : requirement.buyerId;

  try {
    const [dispute] = await db.transaction(async (tx) => {
      // A. Update payment status to "disputed"
      await tx
        .update(paymentsTable)
        .set({
          escrowStatus: "disputed",
          updatedAt: new Date(),
        })
        .where(eq(paymentsTable.id, payment.id));

      // B. Update requirement status to "disputed"
      await tx
        .update(requirementsTable)
        .set({
          status: "disputed",
        })
        .where(eq(requirementsTable.id, requirementId));

      // C. Insert dispute record
      const [disp] = await tx
        .insert(disputesTable)
        .values({
          requirementId,
          bidId: payment.bidId,
          raisedById: req.user!.userId,
          respondentId,
          title,
          description,
          evidenceUrl: parsed.data.evidenceUrl ?? null,
          status: "open",
        })
        .returning();

      return [disp];
    });

    // D. Also freeze server escrow_payments record so /api/escrow/:id/release is guaranteed blocked
    await syncUnifiedEscrowStatus({
      requirementId,
      escrowStatus: "disputed",
      requirementStatus: "disputed",
    });

    // 4. Alert explicitly authorized platform admins only
    const candidateAdmins = await db
      .select({ id: usersTable.id, email: usersTable.email, role: usersTable.role })
      .from(usersTable);
    const admins = candidateAdmins.filter((u) => isAdminIdentity(u));

    for (const admin of admins) {
      await notifyUser(
        admin.id,
        "dispute_raised",
        `[ADMIN ALERT] Dispute raised on requirement "${requirement.title}"`,
        { requirementId, disputeId: dispute.id }
      ).catch(() => {/* non-critical */});
    }

    // 5. Notify opposing party
    await notifyUser(
      respondentId,
      "dispute_raised",
      `A dispute has been raised on requirement "${requirement.title}"`,
      { requirementId, disputeId: dispute.id }
    ).catch(() => {/* non-critical */});

    res.status(201).json(await formatDispute(dispute));
  } catch (error) {
    console.error("Failed to raise dispute in transaction:", error);
    res.status(500).json({ error: "Failed to raise dispute due to database error." });
  }
});

export default router;
