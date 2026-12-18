-- 0002_payouts_ledger_security.sql
-- Adds durable idempotent milestone_payouts and balanced double-entry ledger_entries tables,
-- plus GST/order binding columns on payments and escrow_payments.

CREATE TABLE IF NOT EXISTS escrow_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requirement_id uuid NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  bid_id uuid NOT NULL REFERENCES bids(id) ON DELETE CASCADE,
  razorpay_order_id text NOT NULL UNIQUE,
  razorpay_payment_id text,
  total_amount numeric(12, 2) NOT NULL,
  platform_fee numeric(12, 2) NOT NULL,
  gst_on_fee numeric(12, 2) NOT NULL DEFAULT 0.00,
  tds_amount numeric(12, 2) NOT NULL DEFAULT 0.00,
  net_provider_payout numeric(12, 2) NOT NULL,
  status escrow_status NOT NULL DEFAULT 'pending',
  released_milestones jsonb DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE IF EXISTS escrow_payments
  ADD COLUMN IF NOT EXISTS gst_on_fee numeric(12, 2) NOT NULL DEFAULT 0.00;

ALTER TABLE IF EXISTS payments
  ADD COLUMN IF NOT EXISTS gst_on_fee_amount numeric(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS razorpay_order_id text,
  ADD COLUMN IF NOT EXISTS razorpay_payment_id text;

CREATE INDEX IF NOT EXISTS idx_escrow_payments_status ON escrow_payments(status);
CREATE INDEX IF NOT EXISTS idx_escrow_payments_requirement_id ON escrow_payments(requirement_id);

CREATE TABLE IF NOT EXISTS milestone_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  escrow_id uuid REFERENCES escrow_payments(id) ON DELETE CASCADE,
  payment_id uuid REFERENCES payments(id) ON DELETE CASCADE,
  requirement_id uuid NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  bid_id uuid REFERENCES bids(id) ON DELETE SET NULL,
  milestone_number integer NOT NULL CHECK (milestone_number >= 1),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  currency varchar(10) NOT NULL DEFAULT 'INR',
  idempotency_key text NOT NULL UNIQUE,
  status varchar(32) NOT NULL DEFAULT 'pending',
  razorpay_payment_id text,
  razorpay_transfer_id text,
  linked_account_id text,
  attempt_count integer NOT NULL DEFAULT 1,
  last_error text,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  succeeded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_milestone_payouts_escrow_milestone
  ON milestone_payouts(escrow_id, milestone_number);
CREATE UNIQUE INDEX IF NOT EXISTS uq_milestone_payouts_payment_milestone
  ON milestone_payouts(payment_id, milestone_number);
CREATE INDEX IF NOT EXISTS idx_milestone_payouts_requirement_status
  ON milestone_payouts(requirement_id, status);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_id text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  entry_type varchar(40) NOT NULL,
  account_code varchar(64) NOT NULL,
  account_name text NOT NULL,
  direction varchar(10) NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  amount_paise bigint NOT NULL CHECK (amount_paise >= 0),
  currency varchar(10) NOT NULL DEFAULT 'INR',
  requirement_id uuid REFERENCES requirements(id) ON DELETE SET NULL,
  escrow_id uuid REFERENCES escrow_payments(id) ON DELETE SET NULL,
  payment_id uuid REFERENCES payments(id) ON DELETE SET NULL,
  milestone_number integer,
  tax_rule_version text NOT NULL DEFAULT 'IN-FY2026-27-v1',
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_journal_id ON ledger_entries(journal_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_requirement_id ON ledger_entries(requirement_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_escrow_id ON ledger_entries(escrow_id);
