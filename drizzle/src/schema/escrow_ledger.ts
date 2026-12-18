import {
  pgTable,
  pgView,
  text,
  timestamp,
  uuid,
  numeric,
  integer,
  bigint,
  boolean,
  varchar,
  jsonb,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { usersTable } from "./users";
import { requirementsTable, sectorEnum } from "./requirements";
import { bidsTable } from "./bids";
import { paymentsTable, escrowStatusEnum } from "./payments";
import { disputesTable } from "./disputes";

export interface ReleasedMilestoneRecord {
  milestoneIndex: number;
  transferId: string;
  amountPaise: number;
  releasedAt: string;
}

// Escrow Payments Table (Razorpay Order + Held Funds State)
export const escrow_payments = pgTable(
  "escrow_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    requirement_id: uuid("requirement_id")
      .notNull()
      .references(() => requirementsTable.id, { onDelete: "cascade" }),
    bid_id: uuid("bid_id")
      .notNull()
      .references(() => bidsTable.id, { onDelete: "cascade" }),
    razorpay_order_id: text("razorpay_order_id").notNull().unique(),
    razorpay_payment_id: text("razorpay_payment_id"),
    total_amount: numeric("total_amount", { precision: 12, scale: 2 }).notNull(),
    platform_fee: numeric("platform_fee", { precision: 12, scale: 2 }).notNull(),
    gst_on_fee: numeric("gst_on_fee", { precision: 12, scale: 2 }).notNull().default("0.00"),
    tds_amount: numeric("tds_amount", { precision: 12, scale: 2 }).notNull().default("0.00"),
    net_provider_payout: numeric("net_provider_payout", { precision: 12, scale: 2 }).notNull(),
    status: escrowStatusEnum("status").notNull().default("pending"),
    released_milestones: jsonb("released_milestones").$type<ReleasedMilestoneRecord[]>().default([]),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_escrow_payments_status").on(table.status),
    index("idx_escrow_payments_requirement_id").on(table.requirement_id),
  ]
);

export type MilestonePayoutStatus =
  | "pending"
  | "submitted"
  | "succeeded"
  | "failed"
  | "reconciliation_required";

// Durable Idempotent Milestone Payouts Table
export const milestone_payouts = pgTable(
  "milestone_payouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    escrow_id: uuid("escrow_id").references(() => escrow_payments.id, { onDelete: "cascade" }),
    payment_id: uuid("payment_id").references(() => paymentsTable.id, { onDelete: "cascade" }),
    requirement_id: uuid("requirement_id")
      .notNull()
      .references(() => requirementsTable.id, { onDelete: "cascade" }),
    bid_id: uuid("bid_id").references(() => bidsTable.id, { onDelete: "set null" }),
    milestone_number: integer("milestone_number").notNull(),
    amount_paise: bigint("amount_paise", { mode: "number" }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull().default("INR"),
    idempotency_key: text("idempotency_key").notNull().unique(),
    status: varchar("status", { length: 32 }).notNull().default("pending").$type<MilestonePayoutStatus>(),
    razorpay_payment_id: text("razorpay_payment_id"),
    razorpay_transfer_id: text("razorpay_transfer_id"),
    linked_account_id: text("linked_account_id"),
    attempt_count: integer("attempt_count").notNull().default(1),
    last_error: text("last_error"),
    claimed_at: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
    submitted_at: timestamp("submitted_at", { withTimezone: true }),
    succeeded_at: timestamp("succeeded_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("uq_milestone_payouts_escrow_milestone").on(table.escrow_id, table.milestone_number),
    uniqueIndex("uq_milestone_payouts_payment_milestone").on(table.payment_id, table.milestone_number),
    index("idx_milestone_payouts_requirement_status").on(table.requirement_id, table.status),
  ]
);

export type LedgerEntryType =
  | "escrow_hold"
  | "milestone_payout"
  | "platform_fee"
  | "gst_liability"
  | "tds_payable"
  | "refund"
  | "dispute_reversal";

// Durable Balanced Double-Entry Financial Ledger Table
export const ledger_entries = pgTable(
  "ledger_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    journal_id: text("journal_id").notNull(),
    idempotency_key: text("idempotency_key").notNull().unique(),
    entry_type: varchar("entry_type", { length: 40 }).notNull().$type<LedgerEntryType>(),
    account_code: varchar("account_code", { length: 64 }).notNull(),
    account_name: text("account_name").notNull(),
    direction: varchar("direction", { length: 10 }).notNull().$type<"DEBIT" | "CREDIT">(),
    amount_paise: bigint("amount_paise", { mode: "number" }).notNull(),
    currency: varchar("currency", { length: 10 }).notNull().default("INR"),
    requirement_id: uuid("requirement_id").references(() => requirementsTable.id, { onDelete: "set null" }),
    escrow_id: uuid("escrow_id").references(() => escrow_payments.id, { onDelete: "set null" }),
    payment_id: uuid("payment_id").references(() => paymentsTable.id, { onDelete: "set null" }),
    milestone_number: integer("milestone_number"),
    tax_rule_version: text("tax_rule_version").notNull().default("IN-FY2026-27-v1"),
    metadata: jsonb("metadata").$type<Record<string, any>>().default({}),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_ledger_entries_journal_id").on(table.journal_id),
    index("idx_ledger_entries_requirement_id").on(table.requirement_id),
    index("idx_ledger_entries_escrow_id").on(table.escrow_id),
  ]
);

// Webhook Events Table (Idempotency & Replay Protection)
export const webhook_events = pgTable(
  "webhook_events",
  {
    id: text("id").primaryKey(),
    event_type: text("event_type").notNull(),
    resource_id: text("resource_id"),
    payload: jsonb("payload"),
    processed_at: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_webhook_events_event_type").on(table.event_type),
  ]
);

// Invoice Sequences Table (GST Rule 46 Concurrency & Serialization)
export const invoice_sequences = pgTable(
  "invoice_sequences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    financial_year: text("financial_year").notNull().unique(),
    last_sequence: integer("last_sequence").notNull().default(0),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  }
);

// Revenue Transactions Table
export const revenue_transactions = pgTable(
  "revenue_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    user_id: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    requirement_id: uuid("requirement_id").references(() => requirementsTable.id, { onDelete: "set null" }),
    type: varchar("type", { length: 30 }).notNull().$type<"escrow_deposit" | "lead_unlock" | "pro_subscription">(),
    gross_amount_paise: bigint("gross_amount_paise", { mode: "number" }).notNull(),
    platform_fee_paise: bigint("platform_fee_paise", { mode: "number" }).notNull().default(0),
    tds_194c_paise: bigint("tds_194c_paise", { mode: "number" }).notNull().default(0),
    net_settlement_paise: bigint("net_settlement_paise", { mode: "number" }).notNull().default(0),
    razorpay_order_id: varchar("razorpay_order_id", { length: 100 }),
    razorpay_payment_id: varchar("razorpay_payment_id", { length: 100 }),
    status: varchar("status", { length: 30 }).notNull().default("created").$type<"created" | "paid" | "settled" | "refunded">(),
    metadata: jsonb("metadata").$type<Record<string, any>>().default({}),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_rev_txn_status").on(table.status),
    index("idx_rev_txn_user_id").on(table.user_id),
    index("idx_rev_txn_requirement_id").on(table.requirement_id),
    index("idx_rev_txn_created_at").on(table.created_at),
  ]
);

// Affiliate Offers Table
export const affiliate_offers = pgTable(
  "affiliate_offers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: varchar("title", { length: 255 }).notNull(),
    category_keywords: text("category_keywords").array().notNull(),
    partner_name: varchar("partner_name", { length: 100 }).notNull(),
    target_url: text("target_url").notNull(),
    commission_type: varchar("commission_type", { length: 20 }).notNull().default("cpc").$type<"cpc" | "cpa" | "rev_share">(),
    cpc_or_cpa_inr: numeric("cpc_or_cpa_inr", { precision: 10, scale: 2 }).notNull().default("0.00"),
    badge_text: varchar("badge_text", { length: 50 }).default("Sponsored Partner"),
    cta_text: varchar("cta_text", { length: 100 }).default("Check Eligibility"),
    active: boolean("active").notNull().default(true),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_affiliate_offers_active").on(table.active),
    index("idx_affiliate_offers_created_at").on(table.created_at),
  ]
);

// Affiliate Clicks Table
export const affiliate_clicks = pgTable(
  "affiliate_clicks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    offer_id: uuid("offer_id")
      .notNull()
      .references(() => affiliate_offers.id, { onDelete: "cascade" }),
    requirement_id: uuid("requirement_id").references(() => requirementsTable.id, { onDelete: "set null" }),
    source_channel: varchar("source_channel", { length: 50 }).notNull().$type<"web_auction" | "whatsapp_broadcast" | "telegram_auto">(),
    visitor_ip_hash: varchar("visitor_ip_hash", { length: 64 }).notNull(),
    utm_campaign: varchar("utm_campaign", { length: 100 }).default("omnibid_live"),
    clicked_at: timestamp("clicked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_affiliate_clicks_offer_id").on(table.offer_id),
    index("idx_affiliate_clicks_requirement_id").on(table.requirement_id),
    index("idx_affiliate_clicks_clicked_at").on(table.clicked_at),
  ]
);

// Relations
export const escrowPaymentsRelations = relations(escrow_payments, ({ one, many }) => ({
  requirement: one(requirementsTable, { fields: [escrow_payments.requirement_id], references: [requirementsTable.id] }),
  bid: one(bidsTable, { fields: [escrow_payments.bid_id], references: [bidsTable.id] }),
  milestone_payouts: many(milestone_payouts),
}));

export const milestonePayoutsRelations = relations(milestone_payouts, ({ one }) => ({
  escrow_payment: one(escrow_payments, { fields: [milestone_payouts.escrow_id], references: [escrow_payments.id] }),
  payment: one(paymentsTable, { fields: [milestone_payouts.payment_id], references: [paymentsTable.id] }),
  requirement: one(requirementsTable, { fields: [milestone_payouts.requirement_id], references: [requirementsTable.id] }),
}));

export const revenueTransactionsRelations = relations(revenue_transactions, ({ one }) => ({
  user: one(usersTable, { fields: [revenue_transactions.user_id], references: [usersTable.id] }),
  requirement: one(requirementsTable, { fields: [revenue_transactions.requirement_id], references: [requirementsTable.id] }),
}));

export const affiliateOffersRelations = relations(affiliate_offers, ({ many }) => ({
  clicks: many(affiliate_clicks),
}));

export const affiliateClicksRelations = relations(affiliate_clicks, ({ one }) => ({
  offer: one(affiliate_offers, { fields: [affiliate_clicks.offer_id], references: [affiliate_offers.id] }),
  requirement: one(requirementsTable, { fields: [affiliate_clicks.requirement_id], references: [requirementsTable.id] }),
}));

// Pre-aggregated Analytical Views
export const vwPlatformFinancials = pgView("vw_platform_financials", {
  period: text("period"),
  total_gtv: numeric("total_gtv"),
  total_platform_fees: numeric("total_platform_fees"),
  total_tds_withheld: numeric("total_tds_withheld"),
  total_net_payouts: numeric("total_net_payouts"),
}).as(sql`
  SELECT 
    to_char(created_at, 'YYYY-MM') AS period,
    COALESCE(SUM(total_amount), 0) AS total_gtv,
    COALESCE(SUM(platform_fee), 0) AS total_platform_fees,
    COALESCE(SUM(tds_amount), 0) AS total_tds_withheld,
    COALESCE(SUM(net_provider_payout), 0) AS total_net_payouts
  FROM escrow_payments
  GROUP BY to_char(created_at, 'YYYY-MM')
  ORDER BY period DESC
`);

export const vwSectorAnalytics = pgView("vw_sector_analytics", {
  sector: sectorEnum("sector"),
  total_requirements: integer("total_requirements"),
  avg_budget: numeric("avg_budget"),
  total_bids: integer("total_bids"),
  bid_density: numeric("bid_density"),
}).as(sql`
  SELECT 
    r.sector,
    COUNT(DISTINCT r.id) AS total_requirements,
    ROUND(AVG(COALESCE(r.budget, r.max_budget)), 2) AS avg_budget,
    COUNT(b.id) AS total_bids,
    ROUND(COUNT(b.id)::numeric / GREATEST(COUNT(DISTINCT r.id), 1), 2) AS bid_density
  FROM requirements r
  LEFT JOIN bids b ON b.requirement_id = r.id
  GROUP BY r.sector
`);

export const vwTrustAndDisputes = pgView("vw_trust_and_disputes", {
  sector: sectorEnum("sector"),
  total_escrows: integer("total_escrows"),
  total_disputes: integer("total_disputes"),
  frozen_capital: numeric("frozen_capital"),
  dispute_rate_pct: numeric("dispute_rate_pct"),
}).as(sql`
  SELECT 
    r.sector,
    COUNT(DISTINCT ep.id) AS total_escrows,
    COUNT(DISTINCT d.id) AS total_disputes,
    COALESCE(SUM(CASE WHEN ep.status = 'disputed' THEN ep.total_amount ELSE 0 END), 0) AS frozen_capital,
    ROUND((COUNT(DISTINCT d.id)::numeric / GREATEST(COUNT(DISTINCT ep.id), 1)) * 100, 2) AS dispute_rate_pct
  FROM requirements r
  JOIN escrow_payments ep ON ep.requirement_id = r.id
  LEFT JOIN disputes d ON (d.escrow_id = ep.id OR d.requirement_id = r.id)
  GROUP BY r.sector
`);

export const escrowPaymentsTable = escrow_payments;
export const milestonePayoutsTable = milestone_payouts;
export const ledgerEntriesTable = ledger_entries;
export const webhookEventsTable = webhook_events;
export const invoiceSequencesTable = invoice_sequences;
export const revenueTransactionsTable = revenue_transactions;
export const affiliateOffersTable = affiliate_offers;
export const affiliateClicksTable = affiliate_clicks;

export type EscrowPayment = typeof escrow_payments.$inferSelect;
export type NewEscrowPayment = typeof escrow_payments.$inferInsert;
export type MilestonePayout = typeof milestone_payouts.$inferSelect;
export type NewMilestonePayout = typeof milestone_payouts.$inferInsert;
export type LedgerEntry = typeof ledger_entries.$inferSelect;
export type NewLedgerEntry = typeof ledger_entries.$inferInsert;
export type WebhookEvent = typeof webhook_events.$inferSelect;
export type NewWebhookEvent = typeof webhook_events.$inferInsert;
export type InvoiceSequence = typeof invoice_sequences.$inferSelect;
export type NewInvoiceSequence = typeof invoice_sequences.$inferInsert;
export type RevenueTransaction = typeof revenue_transactions.$inferSelect;
export type NewRevenueTransaction = typeof revenue_transactions.$inferInsert;
export type AffiliateOffer = typeof affiliate_offers.$inferSelect;
export type NewAffiliateOffer = typeof affiliate_offers.$inferInsert;
export type AffiliateClick = typeof affiliate_clicks.$inferSelect;
export type NewAffiliateClick = typeof affiliate_clicks.$inferInsert;
