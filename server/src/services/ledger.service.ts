/**
 * Double-Entry Escrow Reconciliation Ledger
 * Guarantees exact integer-paise accounting balance across Buyer Escrow Inflow,
 * Contractor Net Payout, Platform Facilitation Fee, GST on Platform Fee (CGST/SGST/UTGST/IGST),
 * TDS Withholding (Sec 194C/194J/206AA), Refunds, and Dispute Reversals.
 *
 * NOTE: Tax figures are operational estimates (NEEDS PROFESSIONAL REVIEW) and must
 * be reconciled with a qualified Indian Chartered Accountant prior to statutory filing.
 */

import { db as defaultDb } from "../db/connection.js";
import { ledger_entries, type LedgerEntryType } from "../db/schema.js";
import {
  applyBasisPointsPaise,
  calculateGstSplitPaise,
  rupeesToPaise,
  TAX_PROFESSIONAL_REVIEW_DISCLAIMER,
  TAX_RULE_VERSION,
} from "../lib/gstin-tds.js";

export interface EscrowFinancialEntry {
  transactionId: string;
  requirementId: string;
  bidAmount: number;
  platformFeePercent: number; // e.g. 2%
  gstPercent: number; // e.g. 18% GST on platform facilitation fee (SAC 998599)
  isInterState: boolean;
  supplierStateCode?: string;
  recipientStateCode?: string;
  tdsRate: number; // e.g. 0.01 or 0.02 (194C) or 0.10 (194J) or 0.20 (206AA)
}

export interface DoubleEntryLedger {
  transactionId: string;
  debits: {
    buyerEscrowInflowPaise: number; // Bid + Platform Fee + GST on Platform Fee
  };
  credits: {
    contractorNetPayablePaise: number; // Bid minus statutory TDS withholding
    platformRevenuePaise: number; // Marketplace facilitation fee (ex-GST)
    gstLiabilityPaise: {
      cgstPaise: number;
      sgstPaise: number;
      utgstPaise: number;
      igstPaise: number;
      totalGstPaise: number;
    };
    tdsWithheldPaise: number; // Remitted to IT Dept quarterly under Sec 194C/J
  };
  worksContractGstEstimatePaise: number; // Informational contractor-invoice GST estimate
  isBalanced: boolean;
  discrepancyPaise: number;
  isEstimate: boolean;
  taxRuleVersion: string;
  taxDisclaimer: string;
}

export interface BalancedJournalLineInput {
  idempotencyKey: string;
  entryType: LedgerEntryType;
  accountCode: string;
  accountName: string;
  direction: "DEBIT" | "CREDIT";
  amountPaise: number;
  requirementId?: string | null;
  escrowId?: string | null;
  paymentId?: string | null;
  milestoneNumber?: number | null;
  taxRuleVersion?: string;
  metadata?: Record<string, any>;
}

export class LedgerService {
  /**
   * Generates and verifies a strictly balanced double-entry ledger in integer paise.
   * Accounting invariant:
   *   buyerEscrowInflowPaise === contractorNetPayablePaise + platformRevenuePaise + totalGstPaise + tdsWithheldPaise
   */
  static generateDoubleEntryLedger(entry: EscrowFinancialEntry): DoubleEntryLedger {
    const bidPaise = rupeesToPaise(entry.bidAmount);
    const feeBps = Math.max(0, Math.round((Number(entry.platformFeePercent) || 0) * 100));
    const gstBps = Math.max(0, Math.round((Number(entry.gstPercent) || 0) * 100));
    const tdsBps = Math.max(0, Math.round((Number(entry.tdsRate) || 0) * 10000));

    const platformRevenuePaise = applyBasisPointsPaise(bidPaise, feeBps);

    // GST liability on marketplace facilitation fee using canonical place-of-supply split
    const gstSplit = calculateGstSplitPaise({
      baseAmountPaise: platformRevenuePaise,
      supplierStateCode: entry.supplierStateCode || "36",
      recipientStateCode: entry.recipientStateCode || (entry.isInterState ? "27" : "36"),
      forceInterState: entry.isInterState,
      rateBps: gstBps,
    });

    const worksContractGstEstimatePaise = applyBasisPointsPaise(bidPaise, gstBps);
    const tdsWithheldPaise = applyBasisPointsPaise(bidPaise, tdsBps);
    const contractorNetPayablePaise = Math.max(0, bidPaise - tdsWithheldPaise);

    // Total buyer inflow includes contract bid + platform fee + GST on platform fee
    const buyerEscrowInflowPaise = bidPaise + platformRevenuePaise + gstSplit.totalGstPaise;

    // Strict double-entry invariant check: SUM(Debits) === SUM(Credits)
    const totalCreditsPaise =
      contractorNetPayablePaise +
      platformRevenuePaise +
      gstSplit.totalGstPaise +
      tdsWithheldPaise;
    const discrepancyPaise = Math.abs(buyerEscrowInflowPaise - totalCreditsPaise);
    const isBalanced = discrepancyPaise === 0;

    return {
      transactionId: entry.transactionId,
      debits: {
        buyerEscrowInflowPaise,
      },
      credits: {
        contractorNetPayablePaise,
        platformRevenuePaise,
        gstLiabilityPaise: {
          cgstPaise: gstSplit.cgstPaise,
          sgstPaise: gstSplit.sgstPaise,
          utgstPaise: gstSplit.utgstPaise,
          igstPaise: gstSplit.igstPaise,
          totalGstPaise: gstSplit.totalGstPaise,
        },
        tdsWithheldPaise,
      },
      worksContractGstEstimatePaise,
      isBalanced,
      discrepancyPaise,
      isEstimate: true,
      taxRuleVersion: TAX_RULE_VERSION,
      taxDisclaimer: TAX_PROFESSIONAL_REVIEW_DISCLAIMER,
    };
  }

  /**
   * Asserts integer-paise debit === credit equilibrium and durably persists lines to ledger_entries.
   * Zero-amount lines are skipped; any imbalance throws before insert.
   */
  static async postBalancedJournalLines(
    journalId: string,
    lines: BalancedJournalLineInput[],
    txOrDb: any = defaultDb
  ): Promise<{ journalId: string; debitPaise: number; creditPaise: number; lineCount: number }> {
    const activeLines = lines.filter((l) => Math.trunc(l.amountPaise) > 0);
    if (activeLines.length === 0) {
      return { journalId, debitPaise: 0, creditPaise: 0, lineCount: 0 };
    }

    let debitPaise = 0;
    let creditPaise = 0;
    for (const l of activeLines) {
      const amt = Math.trunc(l.amountPaise);
      if (!Number.isSafeInteger(amt) || amt <= 0) {
        throw new Error(`Invalid ledger line amount for ${l.accountCode}: ${l.amountPaise}`);
      }
      if (l.direction === "DEBIT") debitPaise += amt;
      else creditPaise += amt;
    }

    if (debitPaise !== creditPaise) {
      throw new Error(
        `Unbalanced double-entry journal '${journalId}': debits=${debitPaise}p != credits=${creditPaise}p`
      );
    }

    for (const l of activeLines) {
      await txOrDb
        .insert(ledger_entries)
        .values({
          journal_id: journalId,
          idempotency_key: l.idempotencyKey,
          entry_type: l.entryType,
          account_code: l.accountCode,
          account_name: l.accountName,
          direction: l.direction,
          amount_paise: Math.trunc(l.amountPaise),
          currency: "INR",
          requirement_id: l.requirementId ?? null,
          escrow_id: l.escrowId ?? null,
          payment_id: l.paymentId ?? null,
          milestone_number: l.milestoneNumber ?? null,
          tax_rule_version: l.taxRuleVersion || TAX_RULE_VERSION,
          metadata: l.metadata ?? {},
        })
        .onConflictDoNothing();
    }

    return { journalId, debitPaise, creditPaise, lineCount: activeLines.length };
  }

  /**
   * Durably posts balanced hold-escrow journal lines (Escrow Asset Debit vs Liability/Revenue Credits).
   */
  static async recordEscrowHoldJournal(
    params: {
      journalId: string;
      requirementId: string;
      escrowId?: string | null;
      paymentId?: string | null;
      bidAmountPaise: number;
      platformFeePaise: number;
      cgstPaise?: number;
      sgstPaise?: number;
      utgstPaise?: number;
      igstPaise?: number;
      tdsWithheldPaise: number;
      taxRuleVersion?: string;
      metadata?: Record<string, any>;
    },
    txOrDb: any = defaultDb
  ) {
    const cgst = Math.trunc(params.cgstPaise || 0);
    const sgst = Math.trunc(params.sgstPaise || 0);
    const utgst = Math.trunc(params.utgstPaise || 0);
    const igst = Math.trunc(params.igstPaise || 0);
    const gstTotal = cgst + sgst + utgst + igst;
    const tds = Math.trunc(params.tdsWithheldPaise || 0);
    const fee = Math.trunc(params.platformFeePaise || 0);
    const bid = Math.trunc(params.bidAmountPaise);
    const netPayable = Math.max(0, bid - tds);
    const buyerInflow = bid + fee + gstTotal;

    const baseMeta = {
      ...(params.metadata || {}),
      taxRuleVersion: params.taxRuleVersion || TAX_RULE_VERSION,
    };

    const lines: BalancedJournalLineInput[] = [
      {
        idempotencyKey: `${params.journalId}:debit:escrow_inflow`,
        entryType: "escrow_hold",
        accountCode: "1010_ESCROW_CASH",
        accountName: "Escrow Nodal Bank Pool (Buyer Funds Held)",
        direction: "DEBIT",
        amountPaise: buyerInflow,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        taxRuleVersion: params.taxRuleVersion,
        metadata: baseMeta,
      },
      {
        idempotencyKey: `${params.journalId}:credit:contractor_payable`,
        entryType: "escrow_hold",
        accountCode: "2010_CONTRACTOR_PAYABLE",
        accountName: "Contractor Milestone Payable (Net of TDS)",
        direction: "CREDIT",
        amountPaise: netPayable,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        taxRuleVersion: params.taxRuleVersion,
        metadata: baseMeta,
      },
      {
        idempotencyKey: `${params.journalId}:credit:platform_fee`,
        entryType: "platform_fee",
        accountCode: "4010_PLATFORM_FEE_REVENUE",
        accountName: "OmniBid Facilitation Fee Revenue",
        direction: "CREDIT",
        amountPaise: fee,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        taxRuleVersion: params.taxRuleVersion,
        metadata: baseMeta,
      },
      {
        idempotencyKey: `${params.journalId}:credit:gst_cgst`,
        entryType: "gst_liability",
        accountCode: "2020_GST_CGST_PAYABLE",
        accountName: "Output CGST Liability on Platform Fee",
        direction: "CREDIT",
        amountPaise: cgst,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        taxRuleVersion: params.taxRuleVersion,
        metadata: baseMeta,
      },
      {
        idempotencyKey: `${params.journalId}:credit:gst_sgst`,
        entryType: "gst_liability",
        accountCode: "2021_GST_SGST_PAYABLE",
        accountName: "Output SGST Liability on Platform Fee",
        direction: "CREDIT",
        amountPaise: sgst,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        taxRuleVersion: params.taxRuleVersion,
        metadata: baseMeta,
      },
      {
        idempotencyKey: `${params.journalId}:credit:gst_utgst`,
        entryType: "gst_liability",
        accountCode: "2022_GST_UTGST_PAYABLE",
        accountName: "Output UTGST Liability on Platform Fee",
        direction: "CREDIT",
        amountPaise: utgst,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        taxRuleVersion: params.taxRuleVersion,
        metadata: baseMeta,
      },
      {
        idempotencyKey: `${params.journalId}:credit:gst_igst`,
        entryType: "gst_liability",
        accountCode: "2023_GST_IGST_PAYABLE",
        accountName: "Output IGST Liability on Platform Fee",
        direction: "CREDIT",
        amountPaise: igst,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        taxRuleVersion: params.taxRuleVersion,
        metadata: baseMeta,
      },
      {
        idempotencyKey: `${params.journalId}:credit:tds_payable`,
        entryType: "tds_payable",
        accountCode: "2030_TDS_PAYABLE",
        accountName: "Income Tax TDS Withheld Payable (Challan 281)",
        direction: "CREDIT",
        amountPaise: tds,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        taxRuleVersion: params.taxRuleVersion,
        metadata: baseMeta,
      },
    ];

    return LedgerService.postBalancedJournalLines(params.journalId, lines, txOrDb);
  }

  /**
   * Durably records balanced milestone payout release lines.
   */
  static async recordMilestonePayoutJournal(
    params: {
      journalId: string;
      requirementId: string;
      escrowId?: string | null;
      paymentId?: string | null;
      milestoneNumber: number;
      amountPaise: number;
      transferId: string;
    },
    txOrDb: any = defaultDb
  ) {
    const amt = Math.trunc(params.amountPaise);
    const meta = { transferId: params.transferId, milestoneNumber: params.milestoneNumber };
    return LedgerService.postBalancedJournalLines(
      params.journalId,
      [
        {
          idempotencyKey: `${params.journalId}:debit:contractor_payable`,
          entryType: "milestone_payout",
          accountCode: "2010_CONTRACTOR_PAYABLE",
          accountName: "Contractor Milestone Payable Disbursed",
          direction: "DEBIT",
          amountPaise: amt,
          requirementId: params.requirementId,
          escrowId: params.escrowId,
          paymentId: params.paymentId,
          milestoneNumber: params.milestoneNumber,
          metadata: meta,
        },
        {
          idempotencyKey: `${params.journalId}:credit:escrow_cash`,
          entryType: "milestone_payout",
          accountCode: "1010_ESCROW_CASH",
          accountName: "Escrow Nodal Bank Pool (Payout Transfer)",
          direction: "CREDIT",
          amountPaise: amt,
          requirementId: params.requirementId,
          escrowId: params.escrowId,
          paymentId: params.paymentId,
          milestoneNumber: params.milestoneNumber,
          metadata: meta,
        },
      ],
      txOrDb
    );
  }

  /**
   * Durably records balanced refund / dispute reversal ledger entries against remaining held funds.
   */
  static async recordRefundOrDisputeReversalJournal(
    params: {
      journalId: string;
      entryType: "refund" | "dispute_reversal";
      requirementId: string;
      escrowId?: string | null;
      paymentId?: string | null;
      remainingContractorPayablePaise: number;
      tdsReversalPaise?: number;
      platformFeeReversalPaise?: number;
      gstReversalPaise?: number;
      reason: string;
    },
    txOrDb: any = defaultDb
  ) {
    const contractorRev = Math.max(0, Math.trunc(params.remainingContractorPayablePaise));
    const tdsRev = Math.max(0, Math.trunc(params.tdsReversalPaise || 0));
    const feeRev = Math.max(0, Math.trunc(params.platformFeeReversalPaise || 0));
    const gstRev = Math.max(0, Math.trunc(params.gstReversalPaise || 0));
    const totalRefund = contractorRev + tdsRev + feeRev + gstRev;
    if (totalRefund <= 0) {
      return { journalId: params.journalId, debitPaise: 0, creditPaise: 0, lineCount: 0 };
    }

    const meta = { reason: params.reason };
    const lines: BalancedJournalLineInput[] = [
      {
        idempotencyKey: `${params.journalId}:debit:contractor_payable_rev`,
        entryType: params.entryType,
        accountCode: "2010_CONTRACTOR_PAYABLE",
        accountName: "Reversal of Contractor Escrow Payable",
        direction: "DEBIT",
        amountPaise: contractorRev,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        metadata: meta,
      },
      {
        idempotencyKey: `${params.journalId}:debit:tds_rev`,
        entryType: params.entryType,
        accountCode: "2030_TDS_PAYABLE",
        accountName: "Reversal of Unremitted TDS Liability",
        direction: "DEBIT",
        amountPaise: tdsRev,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        metadata: meta,
      },
      {
        idempotencyKey: `${params.journalId}:debit:fee_rev`,
        entryType: params.entryType,
        accountCode: "4010_PLATFORM_FEE_REVENUE",
        accountName: "Reversal of Platform Fee Revenue",
        direction: "DEBIT",
        amountPaise: feeRev,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        metadata: meta,
      },
      {
        idempotencyKey: `${params.journalId}:debit:gst_rev`,
        entryType: params.entryType,
        accountCode: "2020_GST_LIABILITY_REVERSAL",
        accountName: "Credit Note GST Liability Adjustment",
        direction: "DEBIT",
        amountPaise: gstRev,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        metadata: meta,
      },
      {
        idempotencyKey: `${params.journalId}:credit:buyer_refund_outflow`,
        entryType: params.entryType,
        accountCode: "1010_ESCROW_CASH",
        accountName: "Escrow Nodal Bank Pool (Buyer Refund Outflow)",
        direction: "CREDIT",
        amountPaise: totalRefund,
        requirementId: params.requirementId,
        escrowId: params.escrowId,
        paymentId: params.paymentId,
        metadata: meta,
      },
    ];

    return LedgerService.postBalancedJournalLines(params.journalId, lines, txOrDb);
  }
}
