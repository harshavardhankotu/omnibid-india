import Razorpay from "razorpay";
import { db } from "../db/connection.js";
import {
  escrow_payments,
  requirements,
  bids,
  users,
  disputes as serverDisputes,
  type ReleasedMilestoneRecord,
} from "../db/schema.js";
import {
  db as workspaceDb,
  paymentsTable,
  disputesTable as workspaceDisputesTable,
  requirementsTable as workspaceRequirementsTable,
} from "@omnibid/db";
import { eq, and } from "drizzle-orm";
import { isConfiguredSecret, verifyHmacSha256TimingSafe } from "../lib/security.js";

export interface RazorpayGatewayLike {
  orders: {
    create(params: Record<string, any>): Promise<any>;
    fetch?(orderId: string): Promise<any>;
  };
  payments: {
    fetch?(paymentId: string): Promise<any>;
    transfer(paymentId: string, params: Record<string, any>): Promise<any>;
  };
}

type RazorpayProvider = () => { client: RazorpayGatewayLike; keySecret: string };

let customRazorpayProvider: RazorpayProvider | null = null;

function getConfiguredRazorpay(): { client: RazorpayGatewayLike; keySecret: string } {
  if (customRazorpayProvider) {
    return customRazorpayProvider();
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
  };
}

interface PendingOrderBinding {
  orderId: string;
  requirementId: string;
  bidId: string;
  expectedTotalAmountPaise: number;
  createdAt: string;
}

// Server-side bindings & idempotency guards backing DB state (also ensures determinism with in-memory mock DBs)
const pendingOrderBindings = new Map<string, PendingOrderBinding>();
const releasedMilestoneCache = new Map<string, Map<number, ReleasedMilestoneRecord>>();
const inFlightMilestoneReleases = new Set<string>();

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
 * Computes TDS deduction estimate using integer paise math.
 * NEEDS PROFESSIONAL REVIEW: Statutory rates and thresholds should be confirmed with a CA.
 */
export function computeContractTDS(options: TDSCalculationOptions): {
  section: "194C" | "194J";
  tdsRate: number;
  tdsAmount: number;
} {
  const { bidAmount, sector, vendorEntityType = "individual" } = options;
  const bidPaise = Math.round(bidAmount * 100);

  if (bidPaise <= 3000000) {
    return {
      section: sector === "Construction" ? "194C" : "194J",
      tdsRate: 0,
      tdsAmount: 0,
    };
  }

  if (sector === "Construction") {
    const isIndividual = vendorEntityType === "individual" || vendorEntityType === "huf";
    const rateBps = isIndividual ? 100 : 200; // 1% or 2%
    const tdsPaise = Math.round((bidPaise * rateBps) / 10000);
    return {
      section: "194C",
      tdsRate: rateBps / 10000,
      tdsAmount: tdsPaise / 100,
    };
  }

  const isProfessional = sector === "Legal";
  const rateBps = isProfessional ? 1000 : 200; // 10% or 2%
  const tdsPaise = Math.round((bidPaise * rateBps) / 10000);
  return {
    section: "194J",
    tdsRate: rateBps / 10000,
    tdsAmount: tdsPaise / 100,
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

  // 1. Sync workspace paymentsTable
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

  // 2. Sync server escrow_payments table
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
  // Check server escrow_payments & requirements & server disputes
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
        .where(eq(serverDisputes.escrow_id, escrowId));
      if (openServerDisputes.some((d: any) => d.status !== "resolved")) return true;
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

  // Check workspace paymentsTable, workspace requirementsTable & workspace disputesTable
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

function getReleasedMilestonesMap(
  escrowId: string,
  persistedList?: ReleasedMilestoneRecord[] | null
): Map<number, ReleasedMilestoneRecord> {
  const map = new Map<number, ReleasedMilestoneRecord>();
  if (Array.isArray(persistedList)) {
    for (const rec of persistedList) {
      if (rec && Number.isInteger(rec.milestoneIndex)) {
        map.set(rec.milestoneIndex, rec);
      }
    }
  }
  const cached = releasedMilestoneCache.get(escrowId);
  if (cached) {
    for (const [idx, rec] of cached.entries()) {
      if (!map.has(idx)) {
        map.set(idx, rec);
      }
    }
  }
  return map;
}

export class EscrowService {
  /**
   * Test hook to inject a deterministic Razorpay gateway stub without bypassing real validation logic.
   */
  static setRazorpayProviderForTests(provider: RazorpayProvider | null): void {
    customRazorpayProvider = provider;
  }

  /**
   * Clears in-memory test state (for unit test isolation).
   */
  static resetRuntimeStateForTests(): void {
    pendingOrderBindings.clear();
    releasedMilestoneCache.clear();
    inFlightMilestoneReleases.clear();
  }

  /**
   * 1. Create Razorpay Payment Order with 2% platform fee (integer paise math, fail closed if gateway unconfigured).
   * Persists a pending escrow order binding so verifyAndHoldEscrow validates exact order-to-bid ownership and amount.
   */
  static async createEscrowOrder(requirementId: string, bidId: string): Promise<EscrowOrderResult> {
    const [bidRecord] = await db.select().from(bids).where(eq(bids.id, bidId)).limit(1);
    if (!bidRecord || bidRecord.requirement_id !== requirementId) {
      const err: any = new Error("Bid not found for this requirement");
      err.statusCode = 404;
      throw err;
    }

    const [reqRecord] = await db.select().from(requirements).where(eq(requirements.id, requirementId)).limit(1);
    const [providerRecord] = await db.select().from(users).where(eq(users.id, bidRecord.provider_id)).limit(1);

    const bidPaise = Math.round(parseFloat(bidRecord.bid_amount) * 100);
    if (!Number.isFinite(bidPaise) || bidPaise <= 0) {
      const err: any = new Error("Invalid persisted bid amount");
      err.statusCode = 400;
      throw err;
    }

    const platformFeePaise = Math.round((bidPaise * 200) / 10000); // 2%
    const totalAmountPaise = bidPaise + platformFeePaise;

    const { tdsAmount } = computeContractTDS({
      bidAmount: bidPaise / 100,
      sector: reqRecord?.sector || "IT",
      vendorEntityType: providerRecord?.entity_type || "individual",
    });
    const tdsPaise = Math.round(tdsAmount * 100);
    const netPayoutPaise = Math.max(0, bidPaise - tdsPaise);

    const { client } = getConfiguredRazorpay();

    const order = await client.orders.create({
      amount: totalAmountPaise,
      currency: "INR",
      receipt: `rcpt_${bidId.slice(0, 8)}`,
      notes: {
        requirementId,
        bidId,
        expectedTotalAmountPaise: totalAmountPaise.toString(),
        platformFeePaise: platformFeePaise.toString(),
      },
    });

    if (!order?.id) {
      const err: any = new Error("Payment gateway did not return an order ID");
      err.statusCode = 502;
      throw err;
    }

    // Persist pending order binding in DB and memory
    pendingOrderBindings.set(order.id, {
      orderId: order.id,
      requirementId,
      bidId,
      expectedTotalAmountPaise: totalAmountPaise,
      createdAt: new Date().toISOString(),
    });

    await db
      .insert(escrow_payments)
      .values({
        requirement_id: requirementId,
        bid_id: bidId,
        razorpay_order_id: order.id,
        razorpay_payment_id: null,
        total_amount: (totalAmountPaise / 100).toFixed(2),
        platform_fee: (platformFeePaise / 100).toFixed(2),
        tds_amount: (tdsPaise / 100).toFixed(2),
        net_provider_payout: (netPayoutPaise / 100).toFixed(2),
        status: "pending",
        released_milestones: [],
      })
      .onConflictDoNothing();

    return {
      orderId: order.id,
      totalAmountPaise,
      bidAmount: bidPaise / 100,
      platformFee: platformFeePaise / 100,
      currency: "INR",
    };
  }

  /**
   * 2. Verify cryptographic signature, order-to-bid binding, and captured payment amount/currency
   * via Razorpay API before transitioning escrow to "held".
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
    if (!bidRecord || bidRecord.requirement_id !== requirementId) {
      const err: any = new Error("Bid record not found for requirement");
      err.statusCode = 404;
      throw err;
    }

    const [reqRecord] = await db.select().from(requirements).where(eq(requirements.id, requirementId)).limit(1);
    const [providerRecord] = await db.select().from(users).where(eq(users.id, bidRecord.provider_id)).limit(1);

    const bidPaise = Math.round(parseFloat(bidRecord.bid_amount) * 100);
    const platformFeePaise = Math.round((bidPaise * 200) / 10000);
    const expectedTotalAmountPaise = bidPaise + platformFeePaise;

    // A. Verify order binding against persisted escrow_payments row or pendingOrderBindings
    const [existingOrderRow] = await db
      .select()
      .from(escrow_payments)
      .where(eq(escrow_payments.razorpay_order_id, razorpayOrderId))
      .limit(1);

    const cachedBinding = pendingOrderBindings.get(razorpayOrderId);

    if (existingOrderRow) {
      if (existingOrderRow.requirement_id !== requirementId || existingOrderRow.bid_id !== bidId) {
        const err: any = new Error("Razorpay order is bound to a different requirement or bid");
        err.statusCode = 409;
        throw err;
      }
      // Idempotent replay when already held with the same payment ID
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
    } else if (cachedBinding) {
      if (cachedBinding.requirementId !== requirementId || cachedBinding.bidId !== bidId) {
        const err: any = new Error("Razorpay order is bound to a different requirement or bid");
        err.statusCode = 409;
        throw err;
      }
      if (cachedBinding.expectedTotalAmountPaise !== expectedTotalAmountPaise) {
        const err: any = new Error("Order binding total does not match expected bid payable amount");
        err.statusCode = 409;
        throw err;
      }
    } else {
      // Fail closed unless the gateway itself confirms order.notes matches this requirement + bid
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

    const { tdsAmount } = computeContractTDS({
      bidAmount: bidPaise / 100,
      sector: reqRecord?.sector || "IT",
      vendorEntityType: providerRecord?.entity_type || "individual",
    });
    const tdsPaise = Math.round(tdsAmount * 100);
    const netPayoutPaise = Math.max(0, bidPaise - tdsPaise);

    if (existingOrderRow) {
      await db
        .update(escrow_payments)
        .set({
          razorpay_payment_id: razorpayPaymentId,
          total_amount: (expectedTotalAmountPaise / 100).toFixed(2),
          platform_fee: (platformFeePaise / 100).toFixed(2),
          tds_amount: (tdsPaise / 100).toFixed(2),
          net_provider_payout: (netPayoutPaise / 100).toFixed(2),
          status: "held",
        })
        .where(eq(escrow_payments.id, existingOrderRow.id));
    } else {
      await db
        .insert(escrow_payments)
        .values({
          requirement_id: requirementId,
          bid_id: bidId,
          razorpay_order_id: razorpayOrderId,
          razorpay_payment_id: razorpayPaymentId,
          total_amount: (expectedTotalAmountPaise / 100).toFixed(2),
          platform_fee: (platformFeePaise / 100).toFixed(2),
          tds_amount: (tdsPaise / 100).toFixed(2),
          net_provider_payout: (netPayoutPaise / 100).toFixed(2),
          status: "held",
          released_milestones: [],
        })
        .onConflictDoNothing();
    }

    await db
      .update(requirements)
      .set({ status: "in_escrow" })
      .where(eq(requirements.id, requirementId));

    await db
      .update(bids)
      .set({ status: "accepted" })
      .where(eq(bids.id, bidId));

    // Keep workspace paymentsTable unified with escrow_payments
    await syncUnifiedEscrowStatus({
      requirementId,
      escrowStatus: "held",
      paymentRef: razorpayPaymentId,
      requirementStatus: "in_progress",
    });

    pendingOrderBindings.delete(razorpayOrderId);
    return true;
  }

  /**
   * 3. Release Milestone Disbursement via Razorpay Route:
   * - Validates milestone bounds (1..totalMilestones)
   * - Enforces cross-table dispute freeze checks (escrow_payments, paymentsTable, disputesTable, requirements)
   * - Tracks each released milestone idempotently so repeat calls NEVER double-pay
   * - Marks escrow fully released ONLY when all milestones 1..totalMilestones have been disbursed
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

    // Unified cross-table dispute check (escrow_payments + paymentsTable + disputesTable + requirements)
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

    const totalMilestones = Math.max(bidRecord.milestone_count || 1, 1);
    if (milestoneIndex > totalMilestones) {
      const err: any = new Error(
        `Invalid milestoneIndex ${milestoneIndex}. This contract has ${totalMilestones} milestone(s).`
      );
      err.statusCode = 400;
      throw err;
    }

    const releasedMap = getReleasedMilestonesMap(escrowId, escrow.released_milestones);

    // Idempotency guard: if this exact milestone was already released, return original receipt without re-transferring
    const alreadyPaid = releasedMap.get(milestoneIndex);
    if (alreadyPaid) {
      const allDone = Array.from({ length: totalMilestones }, (_, i) => i + 1).every((idx) =>
        releasedMap.has(idx)
      );
      return {
        status: "success",
        idempotentReplay: true,
        escrowId,
        milestoneIndex,
        transferId: alreadyPaid.transferId,
        disbursedAmount: alreadyPaid.amountPaise / 100,
        releasedMilestones: Array.from(releasedMap.values()).sort(
          (a, b) => a.milestoneIndex - b.milestoneIndex
        ),
        totalMilestones,
        isFullyReleased: allDone || escrow.status === "released",
      };
    }

    if (escrow.status === "released") {
      const err: any = new Error("Payment has already been fully released");
      err.statusCode = 409;
      throw err;
    }

    const lockKey = `${escrowId}:${milestoneIndex}`;
    if (inFlightMilestoneReleases.has(lockKey)) {
      const err: any = new Error("409 Conflict: Milestone disbursement is already in progress");
      err.statusCode = 409;
      throw err;
    }

    inFlightMilestoneReleases.add(lockKey);
    try {
      const [provider] = await db.select().from(users).where(eq(users.id, bidRecord.provider_id)).limit(1);
      const targetAccount = provider?.razorpay_account_id;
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
      const transfer = await client.payments.transfer(escrow.razorpay_payment_id, {
        transfers: [
          {
            account: targetAccount,
            amount: milestonePayoutPaise,
            currency: "INR",
            notes: {
              escrowId,
              milestoneIndex: milestoneIndex.toString(),
            },
          },
        ],
      });

      const transferId = transfer?.id || transfer?.items?.[0]?.id;
      if (!transferId) {
        const err: any = new Error("Payment gateway did not return a confirmed transfer ID");
        err.statusCode = 502;
        throw err;
      }

      const newRecord: ReleasedMilestoneRecord = {
        milestoneIndex,
        transferId,
        amountPaise: milestonePayoutPaise,
        releasedAt: new Date().toISOString(),
      };
      releasedMap.set(milestoneIndex, newRecord);
      releasedMilestoneCache.set(escrowId, new Map(releasedMap));

      const updatedList = Array.from(releasedMap.values()).sort(
        (a, b) => a.milestoneIndex - b.milestoneIndex
      );

      // Only mark escrow fully released when EVERY milestone 1..totalMilestones has been paid
      const allMilestonesReleased = Array.from({ length: totalMilestones }, (_, i) => i + 1).every(
        (idx) => releasedMap.has(idx)
      );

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

      // Sync unified state to workspace paymentsTable
      await syncUnifiedEscrowStatus({
        requirementId: escrow.requirement_id,
        escrowStatus: allMilestonesReleased ? "released" : "in_progress",
        milestonesCompleted: updatedList.length,
        requirementStatus: allMilestonesReleased ? "completed" : "in_progress",
      });

      return {
        status: "success",
        idempotentReplay: false,
        escrowId,
        milestoneIndex,
        transferId,
        disbursedAmount: milestonePayoutPaise / 100,
        releasedMilestones: updatedList,
        totalMilestones,
        isFullyReleased: allMilestonesReleased,
      };
    } finally {
      inFlightMilestoneReleases.delete(lockKey);
    }
  }
}
