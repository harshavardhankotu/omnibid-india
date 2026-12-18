import {
  pgTable,
  text,
  uuid,
  decimal,
  integer,
  boolean,
  timestamp,
  jsonb,
  pgEnum,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";
import { categoriesTable } from "./categories";

export const requirementStatusEnum = pgEnum("requirement_status", [
  "open",
  "accepted",
  "in_escrow",
  "in_progress",
  "disputed",
  "completed",
  "expired",
  "cancelled",
]);

export const bidTypeEnum = pgEnum("bid_type", [
  "standard",
  "two_envelope",
]);

export const sectorEnum = pgEnum("sector", [
  "IT",
  "Construction",
  "Logistics",
  "Legal",
]);

export const requirementsTable = pgTable("requirements", {
  id: uuid("id").primaryKey().defaultRandom(),
  buyerId: uuid("buyer_id")
    .notNull()
    .references(() => usersTable.id),
  categoryId: uuid("category_id")
    .references(() => categoriesTable.id),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  sector: sectorEnum("sector").notNull().default("Construction"),
  customData: jsonb("custom_data").$type<Record<string, any>>().default({}),
  city: text("city").notNull().default("Bengaluru"),
  state: text("state").notNull().default("Karnataka"),
  pincode: text("pincode"),
  maxBudget: decimal("max_budget", { precision: 12, scale: 2 }).notNull().default("0.00"),
  budget: decimal("budget", { precision: 12, scale: 2 }),
  budgetInr: decimal("budget_inr", { precision: 14, scale: 2 }),
  language: text("language").notNull().default("en"),
  timeline: text("timeline").notNull().default("30 days"),
  deadlineHours: integer("deadline_hours").notNull().default(72),
  auctionEndsAt: timestamp("auction_ends_at", { withTimezone: true }).notNull().defaultNow(),
  status: requirementStatusEnum("status").notNull().default("open"),
  bidType: bidTypeEnum("bid_type").notNull().default("standard"),
  sealedRevealed: boolean("sealed_revealed").notNull().default(false),
  isMegaProject: boolean("is_mega_project").notNull().default(false),
  isSyndicate: boolean("is_syndicate").notNull().default(false),
  jugaadMode: boolean("jugaad_mode").notNull().default(false),
  attachmentUrl: text("attachment_url"),
  winningBidId: uuid("winning_bid_id"),
  isHighTicket: boolean("is_high_ticket").notNull().default(false),
  isRecurring: boolean("is_recurring").notNull().default(false),
  recurringInterval: text("recurring_interval"),
  depositAmount: decimal("deposit_amount", { precision: 12, scale: 2 }),
  depositPaid: boolean("deposit_paid").notNull().default(false),
  auctionType: text("auction_type").notNull().default("standard"),
  vendorQualificationRequired: boolean("vendor_qualification_required").notNull().default(false),
  isMultiLot: boolean("is_multi_lot").notNull().default(false),
  lotCount: integer("lot_count").notNull().default(1),
  maxRounds: integer("max_rounds").notNull().default(1),
  currentRound: integer("current_round").notNull().default(1),
  rankingMode: text("ranking_mode").notNull().default("balanced"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertRequirementSchema = createInsertSchema(requirementsTable).omit({
  id: true,
  createdAt: true,
  status: true,
  winningBidId: true,
});
export type InsertRequirement = z.infer<typeof insertRequirementSchema>;
export type Requirement = typeof requirementsTable.$inferSelect;
export type NewRequirement = typeof requirementsTable.$inferInsert;
