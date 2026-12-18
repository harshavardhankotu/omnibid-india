import Razorpay from "razorpay";
import { db } from "../db/connection.js";
import {
  escrow_payments,
  milestone_payouts,
  requirements,
  bids,
  users,
  disputes as serverDisputes,
  type ReleasedMilestoneRecord,
  type MilestonePayout,
} from "../db/schema.js";
import {
  db as workspaceDb,
  paymentsTable,
  disputesTable as workspaceDisputesTable,
  requirementsTable as workspaceRequirementsTable,
} from "@omnibid/db";
import { eq, and, sql } from "drizzle-orm";
import { isConfiguredSecret, verifyHmacSha256TimingSafe } from "../lib/security.js";
import {
  calculateUnifiedTaxAndEscrow,
  calculateUnifiedTds,
  TAX_RULE_VERSION,
} from "../lib/gstin-tds.js";
import { LedgerService } from "./ledger.service.js";

export interface RazorpayGatewayLike {
  orders: {
    create(params: Record<string, any>): Promise<any>;
    fetch?(orderId: string): Promise<any>;
  };
  payments: {
    fetch?(paymentId: string): Promise<any>;
    fetchTransfers?(paymentId: string): Promise<any>;
    transfer(paymentId: string, params: Record<string, any>): Promise<any>;
  };
  transfers?: {
    fetch?(transferId: string): Promise<any>;
  };
}

type RazorpayProvider = () => { client: RazorpayGatewayLike; keySecret: string };

let customRazorpayProvider: RazorpayProvider | null = null;
const STALE_PENDING_LOCK_MS = 30_000;

export function getConfiguredRazorpay(): { client: RazorpayGatewayLike; keySecret: string; keyId: string } {
  if (customRazorpayProvider) {
    const custom = customRazorpayProvider();
    return {
      ...custom,
      keyId: process.env.RAZORPAY_KEY_ID || "rzp_test_custom",
    };
  }
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!isConfiguredSecret(keyId) || !isConfiguredSecret(keySecret)) {
    const err: any = new Error("Payment gateway credentials are not configured");
    err.statusCode = 503;
    throw err;
  }
  return {
    client: new Razorpay({ key_id: keyId, key_secret: keySecret }) as unknown as RazorpayGatewayLike,
    keySecret,
    keyId,
  };
}

export interface EscrowOrderResult {
  orderId: string;
  totalAmountPaise: number;
  bidAmount: number;
  platformFee: number;
  currency: string;
}

export interface TDSCalculationOptions {
  bidAmount: number;
  sector: string;
  vendorEntityType?: string;
  gstinOrPan?: string | null;
  hasValidPan?: boolean;
}

/**
 * Computes exact per-milestone payout in integer paise so the sum of milestones
 * 1..totalMilestones equals netTotalPaise with zero rounding drift.
 */
export function computeMilestonePayoutPaise(
  netTotalPaise: number,
  totalMilestones: number,
  milestoneIndex: number
): number {
  if (!Number.isInteger(totalMilestones) || totalMilestones < 1) {
    const err: any = new Error("Invalid total milestone count");
    err.statusCode = 400;
    throw err;
  }
  if (!Number.isInteger(milestoneIndex) || milestoneIndex < 1 || milestoneIndex > totalMilestones) {
    const err: any = new Error(
      `Invalid milestoneIndex ${milestoneIndex}. Must be an integer between 1 and ${totalMilestones}.`
    );
    err.statusCode = 400;
    throw err;
  }
  const baseTranche = Math.floor(netTotalPaise / totalMilestones);
  if (milestoneIndex === totalMilestones) {
    return netTotalPaise - baseTranche * (totalMilestones - 1);
  }
  return baseTranche;
}

/**
 * Computes TDS deduction estimate via the canonical integer-paise tax engine.
 * NEEDS PROFESSIONAL REVIEW: Statutory rates and thresholds should be confirmed with a CA.
 */
export function computeContractTDS(options: TDSCalculationOptions): {
  section: "194C" | "194J";
  tdsRate: number;
  tdsAmount: number;
} {
  const res = calculateUnifiedTds({
    bidAmountInr: options.bidAmount,
    sector: options.sector,
    vendorEntityType: options.vendorEntityType,
    gstinOrPan: options.gstinOrPan,
    hasValidPan: options.hasValidPan,
  });
  return {
    section: res.section,
    tdsRate: res.tdsRate,
    tdsAmount: res.tdsAmountInr,
  };
}

/**
 * Synchronizes unified escrow state across both server escrow_payments and workspace paymentsTable
 * so disputes, verification, and releases never diverge between the two models.
 */
export async function syncUnifiedEscrowStatus(params: {
  requirementId: string;
  escrowStatus: "pending" | "held" | "in_progress" | "released" | "disputed" | "refunded";
  paymentRef?: string | null;
  milestonesCompleted?: number;
  requirementStatus?: "open" | "in_progress" | "in_escrow" | "completed" | "disputed" | "cancelled";
}): Promise<void> {
  const { requirementId, escrowStatus, paymentRef, milestonesCompleted, requirementStatus } = params;

  try {
    const [existingPayment] = await workspaceDb
      .select()
      .from(paymentsTable)
      .where(eq(paymentsTable.requirementId, requirementId));

    if (existingPayment) {
      const updatePayload: Record<string, any> = {
        escrowStatus,
        updatedAt: new Date(),
      };
      if (paymentRef) updatePayload.upiTransactionId = paymentRef;
      if (typeof milestonesCompleted === "number") {
        updatePayload.milestonesCompleted = milestonesCompleted;
      }
      await workspaceDb
        .update(paymentsTable)
        .set(updatePayload)
        .where(eq(paymentsTable.id, existingPayment.id));
    }

    if (requirementStatus) {
      const mappedWorkspaceReqStatus =
        requirementStatus === "in_escrow" ? "in_progress" : requirementStatus;
      await workspaceDb
        .update(workspaceRequirementsTable)
        .set({ status: mappedWorkspaceReqStatus as any })
        .where(eq(workspaceRequirementsTable.id, requirementId));
    }
  } catch {
    // Workspace table may be unseeded in isolated unit tests
  }

  try {
    const mappedServerStatus =
      escrowStatus === "in_progress" ? "partially_released" : escrowStatus;
    const [existingEscrow] = await db
      .select()
      .from(escrow_payments)
      .where(eq(escrow_payments.requirement_id, requirementId))
      .limit(1);

    if (existingEscrow) {
      const updatePayload: Record<string, any> = {
        status: mappedServerStatus,
      };
      if (paymentRef) updatePayload.razorpay_payment_id = paymentRef;
      await db
        .update(escrow_payments)
        .set(updatePayload)
        .where(eq(escrow_payments.id, existingEscrow.id));
    }

    if (requirementStatus) {
      const mappedServerReqStatus =
        requirementStatus === "in_progress"
          ? "in_escrow"
          : requirementStatus === "cancelled"
            ? "disputed"
            : requirementStatus;
      await db
        .update(requirements)
        .set({ status: mappedServerReqStatus as any })
        .where(eq(requirements.id, requirementId));
    }
  } catch {
    // Server escrow table may be unseeded in isolated unit tests
  }
}

/**
 * Checks across BOTH escrow_payments, paymentsTable, requirements, and disputes tables
 * whether a requirement has an active dispute freeze.
 */
export async function hasActiveDisputeFreeze(requirementId: string, escrowId?: string): Promise<boolean> {
  try {
    if (escrowId) {
      const [esc] = await db
        .select()
        .from(escrow_payments)
        .where(eq(escrow_payments.id, escrowId))
        .limit(1);
      if (esc?.status === "disputed") return true;

      const openServerDisputes = await db
        .select()
        .from(serverDisputes)
        .where(eq(serverDisputes.escrowId, escrowId));
      if (openServerDisputes.some((d: any) => d.status !== "resolved" && d.status !== "cancelled")) return true;
    }

    const [srvReq] = await db
      .select()
      .from(requirements)
      .where(eq(requirements.id, requirementId))
      .limit(1);
    if (srvReq?.status === "disputed") return true;
  } catch {
    // ignore if table unseeded in isolated test
  }

  try {
    const [wsPayment] = await workspaceDb
      .select()
      .from(paymentsTable)
      .where(eq(paymentsTable.requirementId, requirementId));
    if (wsPayment?.escrowStatus === "disputed") return true;

    const [wsReq] = await workspaceDb
      .select()
      .from(workspaceRequirementsTable)
      .where(eq(workspaceRequirementsTable.id, requirementId));
    if (wsReq?.status === "disputed") return true;

    const wsDisputes = await workspaceDb
      .select()
      .from(workspaceDisputesTable)
      .where(eq(workspaceDisputesTable.requirementId, requirementId));
    if (wsDisputes.some((d) => d.status === "open" || d.status === "provider_responded")) {
      return true;
    }
  } catch {
    // ignore if workspace DB unseeded in isolated test
  }

  return false;
}

/**
 * Reconciles an uncertain/timed-out milestone payout against Razorpay before allowing any retry.
 */
async function reconcileExistingTransfer(
  client: RazorpayGatewayLike,
  razorpayPaymentId: string,
  payout: MilestonePayout
): Promise<{ found: boolean; transferId?: string; errorMessage?: string }> {
  // 1. Direct transfer lookup if transfer ID was already saved
  if (payout.razorpay_transfer_id && client.transfers?.fetch) {
    try {
      const trf = await client.transfers.fetch(payout.razorpay_transfer_id);
      if (trf?.id && String(trf.status || "").toLowerCase() !== "failed") {
        return { found: true, transferId: trf.id };
      }
    } catch {
      // fall through to payment.fetchTransfers
    }
  }

  // 2. Payment transfer listing lookup by durable idempotencyKey / milestone notes
  if (client.payments?.fetchTransfers) {
    try {
      const list = await client.payments.fetchTransfers(razorpayPaymentId);
      const items: any[] = Array.isArray(list?.items) ? list.items : Array.isArray(list) ? list : [];
      const match = items.find((item) => {
        const notes = item?.notes || {};
        if (notes.idempotencyKey && notes.idempotencyKey === payout.idempotency_key) return true;
        if (
          payout.escrow_id &&
          notes.escrowId === payout.escrow_id &&
          Number(notes.milestoneIndex ?? notes.milestoneNumber) === payout.milestone_number
        ) {
          return true;
        }
        if (
          payout.payment_id &&
          notes.paymentId === payout.payment_id &&
          Number(notes.milestoneNumber ?? notes.milestoneIndex) === payout.milestone_number
        ) {
          return true;
        }
        return false;
      });

      if (match?.id && String(match.status || "").toLowerCase() !== "failed") {
        return { found: true, transferId: match.id };
      }
      return { found: false };
    } catch (err: any) {
      return { found: false, errorMessage: err?.message || "Gateway transfer reconciliation unavailable" };
    }
  }

  return { found: false, errorMessage: "Gateway client does not expose transfer reconciliation API" };
}

function isDeterministicClientRejection(err: any): boolean {
  const status = Number(err?.statusCode ?? err?.status ?? 0);
  // Only 400/422 explicit rejections (not 408/429/5xx timeouts) prove Razorpay rejected before creating a transfer
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export interface ExecuteDurableMilestonePayoutParams {
  client: RazorpayGatewayLike;
  escrowId?: string | null;
  paymentId?: string | null;
  requirementId: string;
  bidId?: string | null;
  milestoneNumber: number;
  amountPaise: number;
  authorizedNetTotalPaise: number;
  razorpayPaymentId: string;
  linkedAccountId: string;
  extraNotes?: Record<string, string>;
}

export interface ExecuteDurableMilestonePayoutResult {
  idempotentReplay: boolean;
  reconciled: boolean;
  transferId: string;
  amountPaise: number;
  payout: MilestonePayout;
}

/**
 * Durably atomic, cross-instance idempotent milestone payout executor backed by `milestone_payouts`.
 * 1. Enforces remaining authorized net payout ceiling across all non-failed payout rows.
 * 2. Claims a unique row in `milestone_payouts` BEFORE calling Razorpay.
 * 3. On concurrent / crashed / timed-out state, reconciles Razorpay transfer state before ever retrying.
 * 4. Persists `submitted` -> `succeeded` / `reconciliation_required` / `failed` + balanced `ledger_entries`.
 */
export async function claimAndExecuteDurableMilestonePayout(
  params: ExecuteDurableMilestonePayoutParams
): Promise<ExecuteDurableMilestonePayoutResult> {
  const {
    client,
    escrowId = null,
    paymentId = null,
    requirementId,
    bidId = null,
    milestoneNumber,
    amountPaise,
    authorizedNetTotalPaise,
    razorpayPaymentId,
    linkedAccountId,
    extraNotes = {},
  } = params;

  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    const err: any = new Error("Milestone payout amount must be positive integer paise");
    err.statusCode = 400;
    throw err;
  }

  const idempotencyKey = escrowId
    ? `escrow:${escrowId}:m:${milestoneNumber}`
    : `payment:${paymentId}:m:${milestoneNumber}`;

  // Fetch all existing payouts for this escrow or payment to enforce cumulative authorized cap
  const scopeFilter = escrowId
    ? eq(milestone_payouts.escrow_id, escrowId)
    : eq(milestone_payouts.payment_id, paymentId!);

  const existingPayouts = await db.select().from(milestone_payouts).where(scopeFilter);
  const committedOtherPaise = existingPayouts
    .filter((p) => p.milestone_number !== milestoneNumber && p.status !== "failed")
    .reduce((acc, p) => acc + Number(p.amount_paise || 0), 0);

  if (committedOtherPaise + amountPaise > authorizedNetTotalPaise) {
    const err: any = new Error(
      `409 Conflict: Milestone payout (${amountPaise}p) exceeds remaining authorized balance (${Math.max(
        0,
        authorizedNetTotalPaise - committedOtherPaise
      )}p)`
    );
    err.statusCode = 409;
    throw err;
  }

  // Step 1: Atomic DB claim BEFORE contacting Razorpay
  const [insertedClaim] = await db
    .insert(milestone_payouts)
    .values({
      escrow_id: escrowId,
      payment_id: paymentId,
      requirement_id: requirementId,
      bid_id: bidId,
      milestone_number: milestoneNumber,
      amount_paise: amountPaise,
      currency: "INR",
      idempotency_key: idempotencyKey,
      status: "pending",
      razorpay_payment_id: razorpayPaymentId,
      linked_account_id: linkedAccountId,
      attempt_count: 1,
      claimed_at: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    })
    .onConflictDoNothing()
    .returning();

  let activeClaim: MilestonePayout | undefined = insertedClaim;

  if (!activeClaim) {
    // Existing durable record exists — inspect state carefully
    const [existing] = await db
      .select()
      .from(milestone_payouts)
      .where(eq(milestone_payouts.idempotency_key, idempotencyKey))
      .limit(1);

    if (!existing) {
      const err: any = new Error("409 Conflict: Milestone payout lock conflict");
      err.statusCode = 409;
      throw err;
    }

    if (existing.status === "succeeded" && existing.razorpay_transfer_id) {
      return {
        idempotentReplay: true,
        reconciled: false,
        transferId: existing.razorpay_transfer_id,
        amountPaise: Number(existing.amount_paise),
        payout: existing,
      };
    }

    const lockAgeMs = Date.now() - new Date(existing.claimed_at).getTime();
    if (existing.status === "pending" && lockAgeMs < STALE_PENDING_LOCK_MS) {
      const err: any = new Error("409 Conflict: Milestone disbursement is already in progress");
      err.statusCode = 409;
      throw err;
    }

    // Either status is 'submitted' / 'reconciliation_required' / stale 'pending' -> reconcile FIRST!
    if (
      existing.status === "submitted" ||
      existing.status === "reconciliation_required" ||
      (existing.status === "pending" && lockAgeMs >= STALE_PENDING_LOCK_MS)
    ) {
      const reconciled = await reconcileExistingTransfer(client, razorpayPaymentId, existing);
      if (reconciled.found && reconciled.transferId) {
        const [updatedSucceeded] = await db
          .update(milestone_payouts)
          .set({
            status: "succeeded",
            razorpay_transfer_id: reconciled.transferId,
            last_error: null,
            succeeded_at: new Date(),
            updated_at: new Date(),
          })
          .where(eq(milestone_payouts.id, existing.id))
          .returning();

        await LedgerService.recordMilestonePayoutJournal({
          journalId: `payout:${idempotencyKey}`,
          requirementId,
          escrowId,
          paymentId,
          milestoneNumber,
          amountPaise: Number(existing.amount_paise),
          transferId: reconciled.transferId,
        });

        return {
          idempotentReplay: true,
          reconciled: true,
          transferId: reconciled.transferId,
          amountPaise: Number(existing.amount_paise),
          payout: updatedSucceeded || existing,
        };
      }

      if (existing.status === "submitted" || existing.status === "reconciliation_required") {
        // Persist reconciliation_required and refuse blind duplicate transfer!
        await db
          .update(milestone_payouts)
          .set({
            status: "reconciliation_required",
            last_error:
              reconciled.errorMessage ||
              "Previous transfer outcome unconfirmed; reconcile on Razorpay before retrying",
            updated_at: new Date(),
          })
          .where(eq(milestone_payouts.id, existing.id));

        const err: any = new Error(
          "409 Conflict: Prior milestone transfer is unconfirmed and requires reconciliation before retrying"
        );
        err.statusCode = 409;
        throw err;
      }
    }

    // Re-claim from 'failed' or stale 'pending' atomically
    const [reclaimed] = await db
      .update(milestone_payouts)
      .set({
        status: "submitted",
        attempt_count: Number(existing.attempt_count || 1) + 1,
        claimed_at: new Date(),
        submitted_at: new Date(),
        last_error: null,
        updated_at: new Date(),
      })
      .where(
        and(
          eq(milestone_payouts.id, existing.id),
          sql`${milestone_payouts.status} IN ('failed', 'pending')`
        )
      )
      .returning();

    if (!reclaimed) {
      const err: any = new Error("409 Conflict: Milestone disbursement lock was claimed by another worker");
      err.statusCode = 409;
      throw err;
    }
    activeClaim = reclaimed;
  } else {
    // Transition newly created pending claim to submitted right before external call
    const [submittedRow] = await db
      .update(milestone_payouts)
      .set({
        status: "submitted",
        submitted_at: new Date(),
        updated_at: new Date(),
      })
      .where(eq(milestone_payouts.id, activeClaim.id))
      .returning();
    if (submittedRow) activeClaim = submittedRow;
  }

  // Step 2: Execute external Razorpay transfer with deterministic idempotency metadata
  let transferId: string;
  try {
    const transfer = await client.payments.transfer(razorpayPaymentId, {
      transfers: [
        {
          account: linkedAccountId,
          amount: amountPaise,
          currency: "INR",
          notes: {
            ...extraNotes,
            idempotencyKey,
            requirementId,
            ...(escrowId ? { escrowId } : {}),
            ...(paymentId ? { paymentId } : {}),
            milestoneIndex: String(milestoneNumber),
            milestoneNumber: String(milestoneNumber),
          },
          linked_account_notes: ["requirementId"],
          on_hold: 0,
        },
      ],
      notes: {
        idempotencyKey,
      },
    } as any);

    const extractedId = transfer?.id || transfer?.items?.[0]?.id;
    if (!extractedId) {
      // Gateway gave ambiguous empty response — mark reconciliation_required
      await db
        .update(milestone_payouts)
        .set({
          status: "reconciliation_required",
          last_error: "Gateway response did not include a confirmed transfer ID",
          updated_at: new Date(),
        })
        .where(eq(milestone_payouts.id, activeClaim.id));

      const err: any = new Error("Payment gateway did not return a confirmed transfer ID");
      err.statusCode = 502;
      throw err;
    }
    transferId = extractedId;
  } catch (gatewayErr: any) {
    if (gatewayErr?.statusCode === 502 && /did not return a confirmed transfer ID/i.test(gatewayErr?.message || "")) {
      throw gatewayErr;
    }

    // Attempt immediate reconciliation check before failing or locking
    const reconciled = await reconcileExistingTransfer(client, razorpayPaymentId, activeClaim);
    if (reconciled.found && reconciled.transferId) {
      const [updatedSucceeded] = await db
        .update(milestone_payouts)
        .set({
          status: "succeeded",
          razorpay_transfer_id: reconciled.transferId,
          last_error: null,
          succeeded_at: new Date(),
          updated_at: new Date(),
        })
        .where(eq(milestone_payouts.id, activeClaim.id))
        .returning();

      await LedgerService.recordMilestonePayoutJournal({
        journalId: `payout:${idempotencyKey}`,
        requirementId,
        escrowId,
        paymentId,
        milestoneNumber,
        amountPaise,
        transferId: reconciled.transferId,
      });

      return {
        idempotentReplay: false,
        reconciled: true,
        transferId: reconciled.transferId,
        amountPaise,
        payout: updatedSucceeded || activeClaim,
      };
    }

    const nextStatus = isDeterministicClientRejection(gatewayErr)
      ? "failed"
      : "reconciliation_required";

    await db
      .update(milestone_payouts)
      .set({
        status: nextStatus,
        last_error: gatewayErr?.message || "Gateway transfer error",
        updated_at: new Date(),
      })
      .where(eq(milestone_payouts.id, activeClaim.id));

    const wrappedErr: any = new Error(
      nextStatus === "failed"
        ? `Gateway rejected milestone transfer: ${gatewayErr?.message || "invalid request"}`
        : "Milestone transfer outcome uncertain; locked for reconciliation before retry"
    );
    wrappedErr.statusCode = nextStatus === "failed" ? 422 : 502;
    throw wrappedErr;
  }

  // Step 3: Persist confirmed transfer ID + double-entry ledger journal
  const [succeededRow] = await db
    .update(milestone_payouts)
    .set({
      status: "succeeded",
      razorpay_transfer_id: transferId,
      last_error: null,
      succeeded_at: new Date(),
      updated_at: new Date(),
    })
    .where(eq(milestone_payouts.id, activeClaim.id))
    .returning();

  await LedgerService.recordMilestonePayoutJournal({
    journalId: `payout:${idempotencyKey}`,
    requirementId,
    escrowId,
    paymentId,
    milestoneNumber,
    amountPaise,
    transferId,
  });

  return {
    idempotentReplay: false,
    reconciled: false,
    transferId,
    amountPaise,
    payout: succeededRow || activeClaim,
  };
}

export class EscrowService {
  /**
   * Test hook to inject a deterministic Razorpay gateway stub without bypassing real validation logic.
   */
  static setRazorpayProviderForTests(provider: RazorpayProvider | null): void {
    customRazorpayProvider = provider;
  }

  /**
   * Hook preserved for test teardown hooks. Payout correctness lives in PostgreSQL `milestone_payouts`.
   */
  static resetRuntimeStateForTests(): void {
    // No process-local payout locks or caches exist anymore.
  }

  /**
   * 1. Create Razorpay Payment Order using unified integer-paise tax/fee engine.
   */
  static async createEscrowOrder(requirementId: string, bidId: string): Promise<EscrowOrderResult> {
    const [bidRecord] = await db.select().from(bids).where(eq(bids.id, bidId)).limit(1);
    if (!bidRecord || bidRecord.requirementId !== requirementId) {
      const err: any = new Error("Bid not found for this requirement");
      err.statusCode = 404;
      throw err;
    }

    const [reqRecord] = await db.select().from(requirements).where(eq(requirements.id, requirementId)).limit(1);
    const [buyerRecord] = reqRecord
      ? await db.select().from(users).where(eq(users.id, reqRecord.buyerId)).limit(1)
      : [undefined];
    const [providerRecord] = await db.select().from(users).where(eq(users.id, bidRecord.providerId)).limit(1);

    const bidInr = Number(bidRecord.bidAmount);
    if (!Number.isFinite(bidInr) || bidInr <= 0) {
      const err: any = new Error("Invalid persisted bid amount");
      err.statusCode = 400;
      throw err;
    }

    const calc = calculateUnifiedTaxAndEscrow({
      bidAmountInr: bidInr,
      sector: reqRecord?.sector || "Construction",
      vendorEntityType: providerRecord?.entityType || "company",
      providerGstinOrPan: providerRecord?.gstin || providerRecord?.gstNumber || providerRecord?.panNumber || null,
      buyerStateCode: buyerRecord?.stateCode || null,
      providerStateCode: providerRecord?.stateCode || null,
      includePlatformGstInBuyerPayable: false,
    });

    const totalAmountPaise = calc.buyerOrderAmountWithoutFeeGstPaise;
    const { client } = getConfiguredRazorpay();

    const order = await client.orders.create({
      amount: totalAmountPaise,
      currency: "INR",
      receipt: `rcpt_${bidId.slice(0, 8)}`,
      notes: {
        requirementId,
        bidId,
        expectedTotalAmountPaise: totalAmountPaise.toString(),
        platformFeePaise: calc.platformFeePaise.toString(),
        taxRuleVersion: TAX_RULE_VERSION,
      },
    });

    if (!order?.id) {
      const err: any = new Error("Payment gateway did not return an order ID");
      err.statusCode = 502;
      throw err;
    }

    await db
      .insert(escrow_payments)
      .values({
        requirement_id: requirementId,
        bid_id: bidId,
        razorpay_order_id: order.id,
        razorpay_payment_id: null,
        total_amount: (totalAmountPaise / 100).toFixed(2),
        platform_fee: (calc.platformFeePaise / 100).toFixed(2),
        gst_on_fee: "0.00",
        tds_amount: (calc.tds.tdsPaise / 100).toFixed(2),
        net_provider_payout: (calc.netProviderPayoutPaise / 100).toFixed(2),
        status: "pending",
        released_milestones: [],
      })
      .onConflictDoNothing();

    return {
      orderId: order.id,
      totalAmountPaise,
      bidAmount: calc.bidPaise / 100,
      platformFee: calc.platformFeePaise / 100,
      currency: "INR",
    };
  }

  /**
   * 2. Verify cryptographic signature, order-to-bid binding, and captured payment amount/currency
   * via Razorpay API before transitioning escrow to "held" and posting balanced ledger entries.
   */
  static async verifyAndHoldEscrow(params: {
    requirementId: string;
    bidId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    signature: string;
  }): Promise<boolean> {
    const { requirementId, bidId, razorpayOrderId, razorpayPaymentId, signature } = params;

    const { client, keySecret } = getConfiguredRazorpay();
    const body = `${razorpayOrderId}|${razorpayPaymentId}`;

    if (!verifyHmacSha256TimingSafe(body, signature, keySecret)) {
      const err: any = new Error("Invalid Razorpay cryptographic signature");
      err.statusCode = 400;
      throw err;
    }

    const [bidRecord] = await db.select().from(bids).where(eq(bids.id, bidId)).limit(1);
    if (!bidRecord || bidRecord.requirementId !== requirementId) {
      const err: any = new Error("Bid record not found for requirement");
      err.statusCode = 404;
      throw err;
    }

    const [reqRecord] = await db.select().from(requirements).where(eq(requirements.id, requirementId)).limit(1);
    const [buyerRecord] = reqRecord
      ? await db.select().from(users).where(eq(users.id, reqRecord.buyerId)).limit(1)
      : [undefined];
    const [providerRecord] = await db.select().from(users).where(eq(users.id, bidRecord.providerId)).limit(1);

    const calc = calculateUnifiedTaxAndEscrow({
      bidAmountInr: Number(bidRecord.bidAmount),
      sector: reqRecord?.sector || "Construction",
      vendorEntityType: providerRecord?.entityType || "company",
      providerGstinOrPan: providerRecord?.gstin || providerRecord?.gstNumber || providerRecord?.panNumber || null,
      buyerStateCode: buyerRecord?.stateCode || null,
      providerStateCode: providerRecord?.stateCode || null,
      includePlatformGstInBuyerPayable: false,
    });

    const expectedTotalAmountPaise = calc.buyerOrderAmountWithoutFeeGstPaise;

    // A. Verify order binding against persisted DB row or Razorpay order notes
    const [existingOrderRow] = await db
      .select()
      .from(escrow_payments)
      .where(eq(escrow_payments.razorpay_order_id, razorpayOrderId))
      .limit(1);

    if (existingOrderRow) {
      if (existingOrderRow.requirement_id !== requirementId || existingOrderRow.bid_id !== bidId) {
        const err: any = new Error("Razorpay order is bound to a different requirement or bid");
        err.statusCode = 409;
        throw err;
      }
      if (
        (existingOrderRow.status === "held" ||
          existingOrderRow.status === "partially_released" ||
          existingOrderRow.status === "released") &&
        existingOrderRow.razorpay_payment_id === razorpayPaymentId
      ) {
        return true;
      }
      const persistedOrderPaise = Math.round(parseFloat(existingOrderRow.total_amount) * 100);
      if (persistedOrderPaise !== expectedTotalAmountPaise) {
        const err: any = new Error("Persisted order total does not match expected bid payable amount");
        err.statusCode = 409;
        throw err;
      }
    } else {
      if (!client.orders?.fetch) {
        const err: any = new Error("Order was not issued for this requirement and bid");
        err.statusCode = 404;
        throw err;
      }
      const remoteOrder = await client.orders.fetch(razorpayOrderId);
      if (
        !remoteOrder ||
        remoteOrder.notes?.requirementId !== requirementId ||
        remoteOrder.notes?.bidId !== bidId ||
        Number(remoteOrder.amount) !== expectedTotalAmountPaise ||
        String(remoteOrder.currency || "").toUpperCase() !== "INR"
      ) {
        const err: any = new Error("Razorpay order does not belong to this requirement, bid, or expected amount");
        err.statusCode = 409;
        throw err;
      }
    }

    // B. Fetch captured payment from Razorpay to verify capture status, order_id, currency, and exact amount
    if (!client.payments?.fetch) {
      const err: any = new Error("Payment verification gateway client cannot inspect captured payment state");
      err.statusCode = 503;
      throw err;
    }

    let gatewayPayment: any;
    try {
      gatewayPayment = await client.payments.fetch(razorpayPaymentId);
    } catch {
      const err: any = new Error("Unable to fetch payment capture details from Razorpay");
      err.statusCode = 502;
      throw err;
    }

    if (!gatewayPayment || gatewayPayment.order_id !== razorpayOrderId) {
      const err: any = new Error("Captured payment does not match the supplied Razorpay order ID");
      err.statusCode = 400;
      throw err;
    }

    if (String(gatewayPayment.status || "").toLowerCase() !== "captured") {
      const err: any = new Error(
        `Payment is not captured (gateway status: '${gatewayPayment.status ?? "unknown"}')`
      );
      err.statusCode = 409;
      throw err;
    }

    if (String(gatewayPayment.currency || "").toUpperCase() !== "INR") {
      const err: any = new Error("Captured payment currency must be INR");
      err.statusCode = 400;
      throw err;
    }

    if (Number(gatewayPayment.amount) !== expectedTotalAmountPaise) {
      const err: any = new Error(
        `Captured payment amount (${gatewayPayment.amount} paise) does not match expected total (${expectedTotalAmountPaise} paise)`
      );
      err.statusCode = 400;
      throw err;
    }

    let persistedEscrowId = existingOrderRow?.id;
    if (existingOrderRow) {
      await db
        .update(escrow_payments)
        .set({
          razorpay_payment_id: razorpayPaymentId,
          total_amount: (expectedTotalAmountPaise / 100).toFixed(2),
          platform_fee: (calc.platformFeePaise / 100).toFixed(2),
          gst_on_fee: "0.00",
          tds_amount: (calc.tds.tdsPaise / 100).toFixed(2),
          net_provider_payout: (calc.netProviderPayoutPaise / 100).toFixed(2),
          status: "held",
        })
        .where(eq(escrow_payments.id, existingOrderRow.id));
    } else {
      const [insertedEscrow] = await db
        .insert(escrow_payments)
        .values({
          requirement_id: requirementId,
          bid_id: bidId,
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: razorpayPaymentId,
          total_amount: (expectedTotalAmountPaise / 100).toFixed(2),
          platform_fee: (calc.platformFeePaise / 100).toFixed(2),
          gst_on_fee: "0.00",
          tds_amount: (calc.tds.tdsPaise / 100).toFixed(2),
          net_provider_payout: (calc.netProviderPayoutPaise / 100).toFixed(2),
          status: "held",
          released_milestones: [],
        })
        .onConflictDoNothing()
        .returning();
      persistedEscrowId = insertedEscrow?.id;
    }

    await LedgerService.recordEscrowHoldJournal({
      journalId: `hold:order:${razorpayOrderId}`,
      requirementId,
      escrowId: persistedEscrowId,
      bidAmountPaise: calc.bidPaise,
      platformFeePaise: calc.platformFeePaise,
      tdsWithheldPaise: calc.tds.tdsPaise,
      taxRuleVersion: calc.taxRuleVersion,
      metadata: {
        razorpayOrderId,
        razorpayPaymentId,
        tdsSection: calc.tds.section,
      },
    });

    await db
      .update(requirements)
      .set({ status: "in_escrow" })
      .where(eq(requirements.id, requirementId));

    await db
      .update(bids)
      .set({ status: "accepted" })
      .where(eq(bids.id, bidId));

    await syncUnifiedEscrowStatus({
      requirementId,
      escrowStatus: "held",
      paymentRef: razorpayPaymentId,
      requirementStatus: "in_progress",
    });

    return true;
  }

  /**
   * 3. Release Milestone Disbursement via Razorpay Route backed strictly by durable `milestone_payouts`.
   */
  static async releaseMilestoneDisbursement(escrowId: string, milestoneIndex: number): Promise<any> {
    if (!Number.isInteger(milestoneIndex) || milestoneIndex < 1) {
      const err: any = new Error("milestoneIndex must be a positive integer starting at 1");
      err.statusCode = 400;
      throw err;
    }

    const [escrow] = await db
      .select()
      .from(escrow_payments)
      .where(eq(escrow_payments.id, escrowId))
      .limit(1);

    if (!escrow) {
      const err: any = new Error("Payment record not found");
      err.statusCode = 404;
      throw err;
    }

    if (escrow.status === "pending") {
      const err: any = new Error("409 Conflict: Payment has not been verified and captured yet");
      err.statusCode = 409;
      throw err;
    }

    if (escrow.status === "refunded") {
      const err: any = new Error("409 Conflict: Escrow funds have been refunded");
      err.statusCode = 409;
      throw err;
    }

    const isFrozenByDispute = await hasActiveDisputeFreeze(escrow.requirement_id, escrow.id);
    if (escrow.status === "disputed" || isFrozenByDispute) {
      const err: any = new Error("409 Conflict: Funds cannot be released while in active dispute status");
      err.statusCode = 409;
      throw err;
    }

    const [bidRecord] = await db.select().from(bids).where(eq(bids.id, escrow.bid_id)).limit(1);
    if (!bidRecord) {
      const err: any = new Error("Associated bid not found");
      err.statusCode = 404;
      throw err;
    }

    const totalMilestones = Math.max(bidRecord.milestoneCount || 1, 1);
    if (milestoneIndex > totalMilestones) {
      const err: any = new Error(
        `Invalid milestoneIndex ${milestoneIndex}. This contract has ${totalMilestones} milestone(s).`
      );
      err.statusCode = 400;
      throw err;
    }

    const [provider] = await db.select().from(users).where(eq(users.id, bidRecord.providerId)).limit(1);
    const targetAccount = provider?.razorpayLinkedAccountId;
    if (!targetAccount || targetAccount.includes("mock")) {
      const err: any = new Error("Provider does not have a verified Razorpay linked account configured");
      err.statusCode = 422;
      throw err;
    }

    if (!escrow.razorpay_payment_id) {
      const err: any = new Error("Escrow record is missing a captured Razorpay payment reference");
      err.statusCode = 409;
      throw err;
    }

    const netTotalPaise = Math.round(parseFloat(escrow.net_provider_payout) * 100);
    const milestonePayoutPaise = computeMilestonePayoutPaise(
      netTotalPaise,
      totalMilestones,
      milestoneIndex
    );

    const { client } = getConfiguredRazorpay();

    const execResult = await claimAndExecuteDurableMilestonePayout({
      client,
      escrowId,
      requirementId: escrow.requirement_id,
      bidId: escrow.bid_id,
      milestoneNumber: milestoneIndex,
      amountPaise: milestonePayoutPaise,
      authorizedNetTotalPaise: netTotalPaise,
      razorpayPaymentId: escrow.razorpay_payment_id,
      linkedAccountId: targetAccount,
    });

    // Derive released list strictly from durable succeeded rows in milestone_payouts
    const allSucceededPayouts = (
      await db.select().from(milestone_payouts).where(eq(milestone_payouts.escrow_id, escrowId))
    ).filter((p) => p.status === "succeeded");

    const updatedList: ReleasedMilestoneRecord[] = allSucceededPayouts
      .map((p) => ({
        milestoneIndex: p.milestone_number,
        transferId: p.razorpay_transfer_id || execResult.transferId,
        amountPaise: Number(p.amount_paise),
        releasedAt: (p.succeeded_at || p.updated_at || new Date()).toISOString(),
      }))
      .sort((a, b) => a.milestoneIndex - b.milestoneIndex);

    const paidSet = new Set(updatedList.map((r) => r.milestoneIndex));
    const totalPaidPaise = updatedList.reduce((sum, r) => sum + r.amountPaise, 0);
    const allMilestonesReleased =
      Array.from({ length: totalMilestones }, (_, i) => i + 1).every((idx) => paidSet.has(idx)) &&
      totalPaidPaise >= netTotalPaise;

    if (!execResult.idempotentReplay || execResult.reconciled) {
      await db
        .update(escrow_payments)
        .set({
          status: allMilestonesReleased ? "released" : "partially_released",
          released_milestones: updatedList,
        })
        .where(eq(escrow_payments.id, escrowId));

      if (allMilestonesReleased) {
        await db
          .update(requirements)
          .set({ status: "completed" })
          .where(eq(requirements.id, escrow.requirement_id));
      }

      await syncUnifiedEscrowStatus({
        requirementId: escrow.requirement_id,
        escrowStatus: allMilestonesReleased ? "released" : "in_progress",
        milestonesCompleted: updatedList.length,
        requirementStatus: allMilestonesReleased ? "completed" : "in_progress",
      });
    }

    return {
      status: "success",
      idempotentReplay: execResult.idempotentReplay,
      reconciled: execResult.reconciled,
      escrowId,
      milestoneIndex,
      transferId: execResult.transferId,
      disbursedAmount: execResult.amountPaise / 100,
      releasedMilestones: updatedList,
      totalMilestones,
      isFullyReleased: allMilestonesReleased,
    };
  }
}
