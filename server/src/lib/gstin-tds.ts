/**
 * Re-export canonical GSTIN, Tax, Jurisdiction & Integer-Paise Calculation Engine
 * from shared/gstin-tds.ts to guarantee zero tax-rule divergence across server & client.
 */
export * from "../../../shared/gstin-tds.js";
