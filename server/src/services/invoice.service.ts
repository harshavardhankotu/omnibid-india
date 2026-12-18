import PDFDocument from "pdfkit";
import { Response } from "express";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/connection.js";
import { invoice_sequences } from "../db/schema.js";
import {
  calculateGstSplitPaise,
  rupeesToPaise,
  TAX_PROFESSIONAL_REVIEW_DISCLAIMER,
} from "../lib/gstin-tds.js";

export interface InvoiceData {
  invoiceNumber: string;
  invoiceDate: string;
  sacCode: "9954" | "9983";
  isInterState: boolean;
  posStateCode?: string;
  buyer: {
    name: string;
    city: string;
    state: string;
    stateCode?: string;
    pan: string;
    gstin?: string;
  };
  provider: {
    name: string;
    city: string;
    state: string;
    stateCode?: string;
    pan: string;
    gstin?: string;
  };
  requirementTitle: string;
  baseAmount: number;
  tdsDeducted: number;
  tdsSection?: "194C" | "194J";
}

/**
 * Returns Indian Financial Year string (e.g. '2026-27') based on April 1 - March 31 cycle.
 */
export function getCurrentFinancialYear(date: Date = new Date()): string {
  const month = date.getMonth(); // 0-11 (April is 3)
  const fullYear = date.getFullYear();
  if (month >= 3) {
    const nextYearShort = String(fullYear + 1).slice(-2);
    return `${fullYear}-${nextYearShort}`;
  } else {
    const currentYearShort = String(fullYear).slice(-2);
    return `${fullYear - 1}-${currentYearShort}`;
  }
}

/**
 * Resolves Place of Supply (POS) and Tax Treatment using canonical GST rules (IGST vs CGST+SGST vs CGST+UTGST).
 */
export function resolvePlaceOfSupply(providerStateCode: string, buyerStateCode: string) {
  const split = calculateGstSplitPaise({
    baseAmountPaise: 10000, // 100.00 unit base to derive exact component rates
    supplierStateCode: providerStateCode,
    recipientStateCode: buyerStateCode,
    rateBps: 1800,
  });
  return {
    isInterState: split.isInterState,
    isUtgst: split.isUtgst,
    taxType: split.taxType,
    cgstRate: split.isInterState ? 0 : 0.09,
    sgstRate: split.isInterState || split.isUtgst ? 0 : 0.09,
    utgstRate: !split.isInterState && split.isUtgst ? 0.09 : 0,
    igstRate: split.isInterState ? 0.18 : 0,
    totalGstRate: 0.18,
  };
}

/**
 * Resolves SAC Code based on requirement sector
 * SAC 9954: Construction / Civil Works
 * SAC 9983: IT, Consultancy, Legal, Logistics & Professional Services
 */
export function resolveSACCode(sector: string): "9954" | "9983" {
  const normalized = sector.toLowerCase();
  if (normalized.includes("construct") || normalized.includes("civil") || normalized.includes("infra")) {
    return "9954";
  }
  return "9983";
}

export class InvoiceService {
  /**
   * Generates sequential alphanumeric invoice serial number adhering to GST Rule 46 (e.g., OB/2026-27/0001).
   * Implements row-level atomic locking (`FOR UPDATE`) on invoice_sequences to prevent sequence gaps during concurrent checkouts.
   */
  static async getNextSequentialInvoiceNumber(financialYear?: string): Promise<string> {
    const fy = financialYear || getCurrentFinancialYear();

    return await db.transaction(async (tx) => {
      await tx
        .insert(invoice_sequences)
        .values({
          financial_year: fy,
          last_sequence: 0,
        })
        .onConflictDoNothing();

      const rowsResult = await tx.execute(
        sql`SELECT last_sequence FROM invoice_sequences WHERE financial_year = ${fy} FOR UPDATE`
      );

      const currentSeq = Number(rowsResult.rows[0]?.last_sequence ?? 0);
      const nextSeq = currentSeq + 1;

      await tx
        .update(invoice_sequences)
        .set({
          last_sequence: nextSeq,
          updated_at: new Date(),
        })
        .where(eq(invoice_sequences.financial_year, fy));

      const paddedSeq = String(nextSeq).padStart(4, "0");
      return `OB/${fy}/${paddedSeq}`;
    });
  }

  /**
   * Generates and streams an Indian Works Contract GST Tax Invoice directly into Express Response.
   */
  static generateGSTInvoice(data: InvoiceData, res: Response): void {
    const doc = new PDFDocument({ margin: 40, size: "A4" });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="Invoice_${data.invoiceNumber.replace(/\//g, "_")}.pdf"`);

    doc.pipe(res);

    const basePaise = rupeesToPaise(data.baseAmount);
    const tdsPaise = rupeesToPaise(data.tdsDeducted);
    const gstSplit = calculateGstSplitPaise({
      baseAmountPaise: basePaise,
      supplierStateCode: data.provider.stateCode || "29",
      recipientStateCode: data.buyer.stateCode || data.posStateCode || "29",
      forceInterState: data.isInterState,
      rateBps: 1800,
    });

    const base = basePaise / 100;
    const cgst = gstSplit.cgstPaise / 100;
    const sgst = gstSplit.sgstPaise / 100;
    const utgst = gstSplit.utgstPaise / 100;
    const igst = gstSplit.igstPaise / 100;
    const totalTax = gstSplit.totalGstPaise / 100;
    const grossTotal = (basePaise + gstSplit.totalGstPaise) / 100;
    const netPayable = Math.max(0, basePaise + gstSplit.totalGstPaise - tdsPaise) / 100;

    // Header & Branding
    doc.fillColor("#1E293B").fontSize(20).text("OMNIBID INDIA ESCROW PLATFORM", { align: "left" });
    doc.fontSize(10).fillColor("#64748B").text("Unified B2B Escrow Works Contract Tax Invoice (GST Rule 46 Compliant)", { align: "left" });
    doc.moveDown(1.5);

    // Invoice Meta Grid
    doc.rect(40, doc.y, 515, 55).fillAndStroke("#F8FAFC", "#E2E8F0");
    const metaY = doc.y + 10;
    doc.fillColor("#0F172A").fontSize(9);
    doc.text(`Invoice No: ${data.invoiceNumber}`, 50, metaY);
    doc.text(`Invoice Date: ${data.invoiceDate}`, 50, metaY + 16);
    doc.text(`SAC Code: ${data.sacCode} (${data.sacCode === "9954" ? "Civil Works Contract" : "IT / Professional Consultancy"})`, 260, metaY);
    doc.text(`Place of Supply: ${data.posStateCode || (data.buyer.stateCode || "29")}`, 260, metaY + 16);
    const supplyLabel = gstSplit.isInterState
      ? "Inter-State (IGST 18%)"
      : gstSplit.isUtgst
        ? "Intra-UT (CGST 9% + UTGST 9%)"
        : "Intra-State (CGST 9% + SGST 9%)";
    doc.text(`Supply Type: ${supplyLabel}`, 50, metaY + 32);
    doc.moveDown(4.5);

    // Buyer & Provider Details
    const partiesY = doc.y;
    doc.fontSize(11).fillColor("#0F172A").text("BILL FROM (Contractor / Provider):", 40, partiesY);
    doc.fontSize(9).fillColor("#334155");
    doc.text(data.provider.name, 40, partiesY + 16);
    doc.text(`City / State: ${data.provider.city}, ${data.provider.state} [Code: ${data.provider.stateCode || "29"}]`, 40, partiesY + 30);
    doc.text(`PAN: ${data.provider.pan}`, 40, partiesY + 44);
    doc.text(`GSTIN: ${data.provider.gstin || "URP (Unregistered Person)"}`, 40, partiesY + 58);

    doc.fontSize(11).fillColor("#0F172A").text("BILL TO (Client / Buyer):", 300, partiesY);
    doc.fontSize(9).fillColor("#334155");
    doc.text(data.buyer.name, 300, partiesY + 16);
    doc.text(`City / State: ${data.buyer.city}, ${data.buyer.state} [Code: ${data.buyer.stateCode || "29"}]`, 300, partiesY + 30);
    doc.text(`PAN: ${data.buyer.pan}`, 300, partiesY + 44);
    doc.text(`GSTIN: ${data.buyer.gstin || "URP (Unregistered Person)"}`, 300, partiesY + 58);

    doc.moveDown(5);

    // Line Items Table
    const tableTop = doc.y + 10;
    doc.rect(40, tableTop, 515, 20).fill("#E2E8F0");
    doc.fillColor("#0F172A").fontSize(9);
    doc.text("Description of Works / Contract", 45, tableTop + 5);
    doc.text("SAC", 320, tableTop + 5);
    doc.text("Rate", 380, tableTop + 5);
    doc.text("Amount (INR)", 450, tableTop + 5);

    doc.rect(40, tableTop + 20, 515, 30).stroke("#CBD5E1");
    doc.text(data.requirementTitle, 45, tableTop + 28, { width: 260 });
    doc.text(data.sacCode, 320, tableTop + 28);
    doc.text("18%", 380, tableTop + 28);
    doc.text(`Rs. ${base.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`, 450, tableTop + 28);

    // Summary Section
    let currY = tableTop + 65;
    const drawSummaryRow = (label: string, value: string, isBold = false) => {
      if (isBold) doc.font("Helvetica-Bold");
      else doc.font("Helvetica");
      doc.text(label, 300, currY);
      doc.text(value, 450, currY, { align: "left" });
      currY += 16;
    };

    drawSummaryRow("Taxable Base Value:", `Rs. ${base.toFixed(2)}`);
    if (gstSplit.isInterState) {
      drawSummaryRow("Integrated GST (IGST 18%):", `Rs. ${igst.toFixed(2)}`);
    } else if (gstSplit.isUtgst) {
      drawSummaryRow("Central GST (CGST 9%):", `Rs. ${cgst.toFixed(2)}`);
      drawSummaryRow("Union Territory GST (UTGST 9%):", `Rs. ${utgst.toFixed(2)}`);
    } else {
      drawSummaryRow("Central GST (CGST 9%):", `Rs. ${cgst.toFixed(2)}`);
      drawSummaryRow("State GST (SGST 9%):", `Rs. ${sgst.toFixed(2)}`);
    }
    drawSummaryRow("Total GST Tax:", `Rs. ${totalTax.toFixed(2)}`);
    drawSummaryRow("Gross Total (with GST):", `Rs. ${grossTotal.toFixed(2)}`, true);
    drawSummaryRow(`Less TDS (${data.tdsSection || "Sec 194C/J"}):`, `- Rs. ${data.tdsDeducted.toFixed(2)}`);
    drawSummaryRow("Net Remitted to Escrow:", `Rs. ${netPayable.toFixed(2)}`, true);

    // Footer
    doc.moveDown(4);
    doc.fontSize(8).fillColor("#94A3B8");
    doc.text(
      `GST Rule 46 Invoice Preview — ${TAX_PROFESSIONAL_REVIEW_DISCLAIMER}`,
      40,
      doc.page.height - 55,
      { align: "center", width: 515 }
    );

    doc.end();
  }
}
