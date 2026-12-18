import fs from "node:fs";
import path from "node:path";
import { getTableColumns, getTableName } from "drizzle-orm";
import * as canonicalSchema from "../drizzle/src/schema/index.js";

function fail(message: string): never {
  console.error(`❌ Schema sync check failed: ${message}`);
  process.exit(1);
}

const repoRoot = process.cwd();

// 1. Ensure server/src/db/schema.ts contains ZERO pgTable or pgEnum definitions
const serverSchemaPath = path.resolve(repoRoot, "server/src/db/schema.ts");
const serverSchemaSource = fs.readFileSync(serverSchemaPath, "utf-8");
if (/\bpgTable\s*\(|\bpgEnum\s*\(|\bpgView\s*\(/.test(serverSchemaSource)) {
  fail("server/src/db/schema.ts must not define pgTable/pgEnum/pgView; it must strictly re-export @omnibid/db/schema.");
}
if (!serverSchemaSource.includes("@omnibid/db/schema")) {
  fail("server/src/db/schema.ts does not import/re-export @omnibid/db/schema.");
}

// 2. Verify canonical Drizzle tables & required columns exist
const requiredTables: Record<string, { table: any; columns: string[] }> = {
  users: {
    table: canonicalSchema.usersTable,
    columns: ["id", "email", "password_hash", "role", "state_code", "entity_type", "gstin", "razorpay_linked_account_id"],
  },
  requirements: {
    table: canonicalSchema.requirementsTable,
    columns: ["id", "buyer_id", "title", "status", "bid_type", "auction_type", "sealed_revealed", "sector"],
  },
  bids: {
    table: canonicalSchema.bidsTable,
    columns: ["id", "requirement_id", "provider_id", "bid_amount", "status", "milestone_count"],
  },
  payments: {
    table: canonicalSchema.paymentsTable,
    columns: ["id", "requirement_id", "bid_id", "escrow_status", "platform_fee_amount", "gst_on_fee_amount", "tds_amount", "net_to_provider", "razorpay_order_id"],
  },
  escrow_payments: {
    table: canonicalSchema.escrow_payments,
    columns: ["id", "requirement_id", "bid_id", "razorpay_order_id", "total_amount", "platform_fee", "gst_on_fee", "tds_amount", "net_provider_payout", "status"],
  },
  milestone_payouts: {
    table: canonicalSchema.milestone_payouts,
    columns: ["id", "escrow_id", "payment_id", "requirement_id", "milestone_number", "amount_paise", "idempotency_key", "status", "razorpay_transfer_id"],
  },
  ledger_entries: {
    table: canonicalSchema.ledger_entries,
    columns: ["id", "journal_id", "idempotency_key", "entry_type", "account_code", "direction", "amount_paise", "tax_rule_version"],
  },
  disputes: {
    table: canonicalSchema.disputesTable,
    columns: ["id", "requirement_id", "escrow_id", "status", "resolution"],
  },
  webhook_events: {
    table: canonicalSchema.webhook_events,
    columns: ["id", "event_type", "processed_at"],
  },
  invoice_sequences: {
    table: canonicalSchema.invoice_sequences,
    columns: ["id", "financial_year", "last_sequence"],
  },
  revenue_transactions: {
    table: canonicalSchema.revenue_transactions,
    columns: ["id", "user_id", "type", "gross_amount_paise", "status"],
  },
  affiliate_offers: {
    table: canonicalSchema.affiliate_offers,
    columns: ["id", "partner_name", "target_url", "active"],
  },
  affiliate_clicks: {
    table: canonicalSchema.affiliate_clicks,
    columns: ["id", "offer_id", "source_channel", "visitor_ip_hash"],
  },
};

for (const [expectedName, spec] of Object.entries(requiredTables)) {
  if (!spec.table) fail(`Missing canonical Drizzle table export for "${expectedName}"`);
  const actualName = getTableName(spec.table);
  if (actualName !== expectedName) {
    fail(`Table name mismatch: expected "${expectedName}", got "${actualName}"`);
  }
  const cols = getTableColumns(spec.table);
  const sqlColNames = new Set(Object.values(cols).map((c: any) => c.name));
  for (const requiredCol of spec.columns) {
    if (!sqlColNames.has(requiredCol)) {
      fail(`Canonical table "${expectedName}" is missing column "${requiredCol}"`);
    }
  }
}

// 3. Verify versioned SQL migrations & RLS policies cover critical tables and constraints
const migrationsDir = path.resolve(repoRoot, "drizzle/migrations");
const sqlFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
if (!sqlFiles.includes("0001_canonical_schema.sql") || !sqlFiles.includes("0002_payouts_ledger_security.sql")) {
  fail("Missing versioned SQL migrations 0001_canonical_schema.sql or 0002_payouts_ledger_security.sql");
}

const combinedMigrations = sqlFiles.map((f) => fs.readFileSync(path.join(migrationsDir, f), "utf-8")).join("\n");
for (const pattern of [
  /CREATE TABLE IF NOT EXISTS milestone_payouts/i,
  /uq_milestone_payouts_escrow_milestone/i,
  /uq_milestone_payouts_payment_milestone/i,
  /CREATE TABLE IF NOT EXISTS ledger_entries/i,
  /sealed_revealed/i,
  /gst_on_fee/i,
]) {
  if (!pattern.test(combinedMigrations)) {
    fail(`Versioned SQL migrations missing required DDL matching ${pattern}`);
  }
}

const rlsSql = fs.readFileSync(path.join(migrationsDir, "rls_policies.sql"), "utf-8");
for (const pattern of [
  /CREATE POLICY select_users ON users[\s\S]*?USING\s*\(\s*id\s*=\s*auth\.uid\(\)\s*\)/i,
  /REVOKE SELECT \(password_hash\) ON TABLE users/i,
  /ALTER TABLE milestone_payouts ENABLE ROW LEVEL SECURITY/i,
  /ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY/i,
  /r\.auction_type <> 'sealed' OR r\.sealed_revealed = true/i,
]) {
  if (!pattern.test(rlsSql)) {
    fail(`rls_policies.sql missing required security rule matching ${pattern}`);
  }
}

console.log("✅ Schema, SQL migrations, and RLS policies verified in sync across @omnibid/db and server.");
