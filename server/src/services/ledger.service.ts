/**
 * Double-Entry Escrow Reconciliation Ledger
 * Guarantees exact integer-paise accounting balance across Buyer Escrow Inflow,
 * Contractor Net Payout, Platform Facilitation Fee, GST on Platform Fee, and TDS Withholding.
 *
 * NOTE: Tax figures are operational estimates and must be reconciled with a qualified
 * Indian Chartered Accountant prior to live statutory GST/TDS filings.
 */

export interface EscrowFinancialEntry {
  transactionId: string;
  requirementId: string;
  bidAmount: number;
  platformFeePercent: number; // e.g. 2%
  gstPercent: number; // e.g. 18% GST on platform facilitation fee (SAC 998599)
  isInterState: boolean;
  tdsRate: number; // e.g. 0.01 or 0.02 (194C) or 0.10 (194J)
}

export interface DoubleEntryLedger {
  transactionId: string;
  debits: {
    buyerEscrowInflowPaise: number; // Bid + Platform Fee + GST on Platform Fee
  };
  credits: {
    contractorNetPayablePaise: number; // Bid minus statutory TDS withholding
    platformRevenuePaise: number; // 2% marketplace facilitation fee (ex-GST)
    gstLiabilityPaise: {
      cgstPaise: number; // Half of GST (intra-state) on platform fee
      sgstPaise: number; // Half of GST (intra-state) on platform fee
      igstPaise: number; // Full GST (inter-state) on platform fee
      totalGstPaise: number;
    };
    tdsWithheldPaise: number; // Remitted to IT Dept quarterly under Sec 194C/J
  };
  worksContractGstEstimatePaise: number; // Informational contractor-invoice GST estimate (not collected in platform fee)
  isBalanced: boolean;
  discrepancyPaise: number;
  isEstimate: boolean;
  taxDisclaimer: string;
}

export class LedgerService {
  /**
   * Generates and verifies a strictly balanced double-entry ledger in integer paise.
   * Accounting invariant:
   *   buyerEscrowInflowPaise === contractorNetPayablePaise + platformRevenuePaise + totalGstPaise + tdsWithheldPaise
   */
  static generateDoubleEntryLedger(entry: EscrowFinancialEntry): DoubleEntryLedger {
    const bidPaise = Math.round(entry.bidAmount * 100);
    const platformRevenuePaise = Math.round((bidPaise * entry.platformFeePercent) / 100);

    // GST liability on marketplace facilitation fee (e.g. 18% on the 2% platform fee)
    const totalGstPaise = Math.round((platformRevenuePaise * entry.gstPercent) / 100);
    let cgstPaise = 0;
    let sgstPaise = 0;
    let igstPaise = 0;

    if (entry.isInterState) {
      igstPaise = totalGstPaise;
    } else {
      cgstPaise = Math.floor(totalGstPaise / 2);
      sgstPaise = totalGstPaise - cgstPaise; // absorbs odd-paise remainder cleanly
    }

    // Separate informational works-contract GST estimate for contractor's own tax invoice
    const worksContractGstEstimatePaise = Math.round((bidPaise * entry.gstPercent) / 100);

    // TDS withheld from contractor payout
    const tdsWithheldPaise = Math.round(bidPaise * entry.tdsRate);
    const contractorNetPayablePaise = Math.max(0, bidPaise - tdsWithheldPaise);

    // Total buyer inflow includes contract bid + platform fee + GST on platform fee
    const buyerEscrowInflowPaise = bidPaise + platformRevenuePaise + totalGstPaise;

    // Strict double-entry check: Debits == Credits (including GST liability)
    const totalCreditsPaise =
      contractorNetPayablePaise + platformRevenuePaise + totalGstPaise + tdsWithheldPaise;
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
          cgstPaise,
          sgstPaise,
          igstPaise,
          totalGstPaise,
        },
        tdsWithheldPaise,
      },
      worksContractGstEstimatePaise,
      isBalanced,
      discrepancyPaise,
      isEstimate: true,
      taxDisclaimer:
        "Estimated platform facilitation GST and Sec 194C/194J TDS figures for reconciliation preview only. Confirm final tax treatment with a qualified Chartered Accountant prior to statutory filing.",
    };
  }
}
