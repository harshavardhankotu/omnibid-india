-- 0001_canonical_schema.sql
-- Reconciles canonical OmniBid India enums and unified columns across users, requirements,
-- bids, payments, escrow_payments, disputes, webhook_events, invoice_sequences,
-- revenue_transactions, affiliate_offers, and affiliate_clicks.
-- Safe to run idempotently on existing databases.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_role') THEN
    CREATE TYPE user_role AS ENUM (
      'buyer', 'provider', 'both', 'retail_buyer', 'enterprise_buyer',
      'solo_provider', 'agency_provider', 'admin'
    );
  ELSE
    ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'buyer';
    ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'provider';
    ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'both';
    ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'retail_buyer';
    ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'enterprise_buyer';
    ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'solo_provider';
    ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'agency_provider';
    ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'admin';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'kyc_status') THEN
    CREATE TYPE kyc_status AS ENUM ('pending', 'verified', 'rejected');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'sector') THEN
    CREATE TYPE sector AS ENUM ('IT', 'Construction', 'Logistics', 'Legal');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'requirement_status') THEN
    CREATE TYPE requirement_status AS ENUM (
      'open', 'accepted', 'in_escrow', 'in_progress', 'disputed', 'completed', 'expired', 'cancelled'
    );
  ELSE
    ALTER TYPE requirement_status ADD VALUE IF NOT EXISTS 'accepted';
    ALTER TYPE requirement_status ADD VALUE IF NOT EXISTS 'in_escrow';
    ALTER TYPE requirement_status ADD VALUE IF NOT EXISTS 'in_progress';
    ALTER TYPE requirement_status ADD VALUE IF NOT EXISTS 'expired';
    ALTER TYPE requirement_status ADD VALUE IF NOT EXISTS 'cancelled';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'bid_type') THEN
    CREATE TYPE bid_type AS ENUM ('standard', 'two_envelope');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'bid_status') THEN
    CREATE TYPE bid_status AS ENUM (
      'active', 'pending', 'envelope_a_pending', 'envelope_a_approved', 'accepted', 'rejected', 'withdrawn'
    );
  ELSE
    ALTER TYPE bid_status ADD VALUE IF NOT EXISTS 'active';
    ALTER TYPE bid_status ADD VALUE IF NOT EXISTS 'pending';
    ALTER TYPE bid_status ADD VALUE IF NOT EXISTS 'envelope_a_pending';
    ALTER TYPE bid_status ADD VALUE IF NOT EXISTS 'envelope_a_approved';
    ALTER TYPE bid_status ADD VALUE IF NOT EXISTS 'withdrawn';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'escrow_status') THEN
    CREATE TYPE escrow_status AS ENUM (
      'pending', 'held', 'in_progress', 'partially_released', 'released', 'disputed', 'refunded'
    );
  ELSE
    ALTER TYPE escrow_status ADD VALUE IF NOT EXISTS 'in_progress';
    ALTER TYPE escrow_status ADD VALUE IF NOT EXISTS 'partially_released';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'dispute_status') THEN
    CREATE TYPE dispute_status AS ENUM (
      'open', 'provider_responded', 'arbitration', 'resolved', 'cancelled'
    );
  ELSE
    ALTER TYPE dispute_status ADD VALUE IF NOT EXISTS 'provider_responded';
    ALTER TYPE dispute_status ADD VALUE IF NOT EXISTS 'arbitration';
    ALTER TYPE dispute_status ADD VALUE IF NOT EXISTS 'cancelled';
  END IF;
END $$;

-- Ensure unified columns exist on users
ALTER TABLE IF EXISTS users
  ADD COLUMN IF NOT EXISTS state_code text NOT NULL DEFAULT '29',
  ADD COLUMN IF NOT EXISTS entity_type text NOT NULL DEFAULT 'individual',
  ADD COLUMN IF NOT EXISTS gstin text,
  ADD COLUMN IF NOT EXISTS pan_number text,
  ADD COLUMN IF NOT EXISTS aadhaar_vault_ref text,
  ADD COLUMN IF NOT EXISTS digilocker_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS subscription_tier text NOT NULL DEFAULT 'free',
  ADD COLUMN IF NOT EXISTS pro_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS razorpay_linked_account_id text;

-- Ensure unified columns exist on requirements
ALTER TABLE IF EXISTS requirements
  ADD COLUMN IF NOT EXISTS sector sector NOT NULL DEFAULT 'Construction',
  ADD COLUMN IF NOT EXISTS budget numeric(12, 2),
  ADD COLUMN IF NOT EXISTS budget_inr numeric(14, 2),
  ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS timeline text NOT NULL DEFAULT '30 days',
  ADD COLUMN IF NOT EXISTS sealed_revealed boolean NOT NULL DEFAULT false;

-- Ensure unified columns exist on bids
ALTER TABLE IF EXISTS bids
  ADD COLUMN IF NOT EXISTS amount_inr numeric(14, 2),
  ADD COLUMN IF NOT EXISTS proposal_text text,
  ADD COLUMN IF NOT EXISTS milestone_count integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS rank_status text NOT NULL DEFAULT 'active';

-- Ensure unified columns exist on disputes
ALTER TABLE IF EXISTS disputes
  ADD COLUMN IF NOT EXISTS escrow_id uuid,
  ADD COLUMN IF NOT EXISTS opened_by uuid,
  ADD COLUMN IF NOT EXISTS reason text,
  ADD COLUMN IF NOT EXISTS evidence_urls text[] DEFAULT '{}';

-- Ensure webhook_events, invoice_sequences, revenue_transactions, affiliate tables exist
CREATE TABLE IF NOT EXISTS webhook_events (
  id text PRIMARY KEY,
  event_type text NOT NULL,
  resource_id text,
  payload jsonb,
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_event_type ON webhook_events(event_type);

CREATE TABLE IF NOT EXISTS invoice_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year text NOT NULL UNIQUE,
  last_sequence integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS revenue_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requirement_id uuid REFERENCES requirements(id) ON DELETE SET NULL,
  type varchar(30) NOT NULL,
  gross_amount_paise bigint NOT NULL,
  platform_fee_paise bigint NOT NULL DEFAULT 0,
  tds_194c_paise bigint NOT NULL DEFAULT 0,
  net_settlement_paise bigint NOT NULL DEFAULT 0,
  razorpay_order_id varchar(100),
  razorpay_payment_id varchar(100),
  status varchar(30) NOT NULL DEFAULT 'created',
  metadata jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rev_txn_status ON revenue_transactions(status);
CREATE INDEX IF NOT EXISTS idx_rev_txn_user_id ON revenue_transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_rev_txn_requirement_id ON revenue_transactions(requirement_id);
CREATE INDEX IF NOT EXISTS idx_rev_txn_created_at ON revenue_transactions(created_at);

CREATE TABLE IF NOT EXISTS affiliate_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title varchar(255) NOT NULL,
  category_keywords text[] NOT NULL,
  partner_name varchar(100) NOT NULL,
  target_url text NOT NULL,
  commission_type varchar(20) NOT NULL DEFAULT 'cpc',
  cpc_or_cpa_inr numeric(10, 2) NOT NULL DEFAULT 0.00,
  badge_text varchar(50) DEFAULT 'Sponsored Partner',
  cta_text varchar(100) DEFAULT 'Check Eligibility',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS affiliate_clicks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  offer_id uuid NOT NULL REFERENCES affiliate_offers(id) ON DELETE CASCADE,
  requirement_id uuid REFERENCES requirements(id) ON DELETE SET NULL,
  source_channel varchar(50) NOT NULL,
  visitor_ip_hash varchar(64) NOT NULL,
  utm_campaign varchar(100) DEFAULT 'omnibid_live',
  clicked_at timestamptz NOT NULL DEFAULT now()
);
