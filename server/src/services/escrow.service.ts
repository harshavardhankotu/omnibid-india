import Razorpay from "razorpay";
import { db } from "../db/connection.js";
import { escrow_payments, requirements, bids, users } from "../db/schema.js";
import { eq } from "drizzle-orm";
import { isConfiguredSecret, verifyHmacSha256TimingSafe } from "../lib/security.js";

function getConfiguredRazorpay(): { client: Razorpay; keySecret: string } {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!isConfiguredSecret(keyId) || !isConfiguredSecret(keySecret)) {
    const err: any = new Error("Payment gateway credentials are not configured");
    err.statusCode = 503;
    throw err;
  }
  return {
    client: new Razorpay({ key_id: keyId, key_secret: keySecret }),
    keySecret,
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

export class EscrowService {
  /**
   * 1. Create Razorpay Payment Order with 2% platform fee (integer paise math, fail closed if gateway unconfigured)
   */
  static async createEscrowOrder(requirementId: string, bidId: string): Promise<EscrowOrderResult> {
    const [bidRecord] = await db.select().from(bids).where(eq(bids.id, bidId)).limit(1);
    if (!bidRecord || bidRecord.requirement_id !== requirementId) {
      const err: any = new Error("Bid not found for this requirement");
      err.statusCode = 404;
      throw err;
    }

    const bidPaise = Math.round(parseFloat(bidRecord.bid_amount) * 100);
    if (!Number.isFinite(bidPaise) || bidPaise <= 0) {
      const err: any = new Error("Invalid persisted bid amount");
      err.statusCode = 400;
      throw err;
    }

    const platformFeePaise = Math.round((bidPaise * 200) / 10000); // 2%
    const totalAmountPaise = bidPaise + platformFeePaise;
    const { client } = getConfiguredRazorpay();

    const order = await client.orders.create({
      amount: totalAmountPaise,
      currency: "INR",
      receipt: `rcpt_${bidId.slice(0, 8)}`,
      notes: {
        requirementId,
        bidId,
        platformFeePaise: platformFeePaise.toString(),
      },
    });

    return {
      orderId: order.id,
      totalAmountPaise,
      bidAmount: bidPaise / 100,
      platformFee: platformFeePaise / 100,
      currency: "INR",
    };
  }

  /**
   * 2. Verify cryptographic signature (constant-time, fail-closed) and record milestone payment state
   */
  static async verifyAndHoldEscrow(params: {
    requirementId: string;
    bidId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    signature: string;
  }): Promise<boolean> {
    const { requirementId, bidId, razorpayOrderId, razorpayPaymentId, signature } = params;

    const { keySecret } = getConfiguredRazorpay();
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
    const totalAmountPaise = bidPaise + platformFeePaise;

    const { tdsAmount } = computeContractTDS({
      bidAmount: bidPaise / 100,
      sector: reqRecord?.sector || "IT",
      vendorEntityType: providerRecord?.entity_type || "individual",
    });
    const tdsPaise = Math.round(tdsAmount * 100);
    const netPayoutPaise = Math.max(0, bidPaise - tdsPaise);

    await db.insert(escrow_payments).values({
      requirement_id: requirementId,
      bid_id: bidId,
      razorpay_order_id: razorpayOrderId,
      razorpay_payment_id: razorpayPaymentId,
      total_amount: (totalAmountPaise / 100).toFixed(2),
      platform_fee: (platformFeePaise / 100).toFixed(2),
      tds_amount: (tdsPaise / 100).toFixed(2),
      net_provider_payout: (netPayoutPaise / 100).toFixed(2),
      status: "held",
    }).onConflictDoNothing();

    await db
      .update(requirements)
      .set({ status: "in_escrow" })
      .where(eq(requirements.id, requirementId));

    await db
      .update(bids)
      .set({ status: "accepted" })
      .where(eq(bids.id, bidId));

    return true;
  }

  /**
   * 3. Release Milestone Disbursement via Razorpay Route (fail-closed if provider linked account or transfer fails)
   */
  static async releaseMilestoneDisbursement(escrowId: string, milestoneIndex: number): Promise<any> {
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

    if (escrow.status === "disputed") {
      const err: any = new Error("409 Conflict: Funds cannot be released while in active dispute status");
      err.statusCode = 409;
      throw err;
    }

    if (escrow.status === "released") {
      const err: any = new Error("Payment has already been released");
      err.statusCode = 409;
      throw err;
    }

    const [bidRecord] = await db.select().from(bids).where(eq(bids.id, escrow.bid_id)).limit(1);
    if (!bidRecord) {
      const err: any = new Error("Associated bid not found");
      err.statusCode = 404;
      throw err;
    }

    const [provider] = await db.select().from(users).where(eq(users.id, bidRecord.provider_id)).limit(1);
    const targetAccount = provider?.razorpay_account_id;
    if (!targetAccount || targetAccount.includes("mock")) {
      const err: any = new Error("Provider does not have a verified Razorpay linked account configured");
      err.statusCode = 422;
      throw err;
    }

    const totalMilestones = Math.max(bidRecord.milestone_count, 1);
    const netTotalPaise = Math.round(parseFloat(escrow.net_provider_payout) * 100);
    const milestonePayoutPaise = Math.round(netTotalPaise / totalMilestones);

    const { client } = getConfiguredRazorpay();
    const transfer = await (client.payments as any).transfer(escrow.razorpay_payment_id, {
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

    const isFinalMilestone = milestoneIndex >= totalMilestones;
    if (isFinalMilestone) {
      await db
        .update(escrow_payments)
        .set({ status: "released" })
        .where(eq(escrow_payments.id, escrowId));

      await db
        .update(requirements)
        .set({ status: "completed" })
        .where(eq(requirements.id, escrow.requirement_id));
    }

    return {
      status: "success",
      escrowId,
      milestoneIndex,
      transferId,
      disbursedAmount: milestonePayoutPaise / 100,
      isFullyReleased: isFinalMilestone,
    };
  }
}
