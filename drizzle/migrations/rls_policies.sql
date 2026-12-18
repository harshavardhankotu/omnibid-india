-- Migration script enforcing Row Level Security (RLS) policies for users, requirements, and bids.

-- 1. Enable Row Level Security (RLS) on core tables
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE requirements ENABLE ROW LEVEL SECURITY;
ALTER TABLE bids ENABLE ROW LEVEL SECURITY;

-- 2. Drop existing policies to prevent conflict during rerun/updates
DROP POLICY IF EXISTS select_users ON users;
DROP POLICY IF EXISTS mutate_users ON users;
DROP POLICY IF EXISTS select_requirements ON requirements;
DROP POLICY IF EXISTS mutate_requirements ON requirements;
DROP POLICY IF EXISTS select_bids ON bids;
DROP POLICY IF EXISTS mutate_bids ON bids;

-- =========================================================================
-- USERS TABLE POLICIES (CRITICAL SECURITY HARDENING)
-- =========================================================================
-- Never expose password_hash, phone, email, PAN, Aadhaar vault refs, or linked
-- payout account IDs via a broad SELECT USING (true) policy.

-- Restrict direct SELECT on the users table strictly to the authenticated owner.
CREATE POLICY select_users ON users
  FOR SELECT
  TO authenticated
  USING (id = auth.uid());

-- Explicitly revoke direct column-level SELECT on credentials & sensitive PII
-- from client-facing Supabase roles (defense in depth alongside RLS).
REVOKE ALL ON TABLE users FROM anon;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'password_hash'
  ) THEN
    REVOKE SELECT (password_hash) ON TABLE users FROM anon, authenticated;
  END IF;
END $$;

-- Public directory view exposing ONLY non-sensitive marketplace profile fields.
CREATE OR REPLACE VIEW public_user_profiles
WITH (security_barrier = true) AS
SELECT
  id,
  name,
  role,
  city,
  state,
  avatar_url,
  trust_score,
  omni_score,
  is_verified,
  kyc_status,
  created_at
FROM users;

GRANT SELECT ON public_user_profiles TO anon, authenticated;

-- INSERT/UPDATE/DELETE: Allow only the user whose id matches the authenticated session
CREATE POLICY mutate_users ON users
  FOR ALL
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

-- =========================================================================
-- REQUIREMENTS TABLE POLICIES
-- =========================================================================

-- SELECT: Anyone can view public requirements
CREATE POLICY select_requirements ON requirements
  FOR SELECT
  USING (true);

-- INSERT/UPDATE/DELETE: Allow mutation only if the buyer_id matches the authenticated session
CREATE POLICY mutate_requirements ON requirements
  FOR ALL
  TO authenticated
  USING (buyer_id = auth.uid())
  WITH CHECK (buyer_id = auth.uid());

-- =========================================================================
-- BIDS TABLE POLICIES (WITH SEALED & TWO-ENVELOPE PROTECTION)
-- =========================================================================

-- SELECT: Providers can always view their own bids.
-- Buyers can view bids on their requirements ONLY when not sealed-unrevealed
-- and (for two-envelope tenders) after Envelope A approval or award.
CREATE POLICY select_bids ON bids
  FOR SELECT
  TO authenticated
  USING (
    provider_id = auth.uid() OR
    EXISTS (
      SELECT 1 FROM requirements r
      WHERE r.id = bids.requirement_id
      AND r.buyer_id = auth.uid()
      AND (r.auction_type <> 'sealed' OR r.sealed_revealed = true OR r.status <> 'open')
      AND (r.bid_type <> 'two_envelope' OR bids.status IN ('envelope_a_approved', 'accepted'))
    )
  );

-- INSERT/UPDATE/DELETE: Allow mutation only if provider_id matches the authenticated session
CREATE POLICY mutate_bids ON bids
  FOR ALL
  TO authenticated
  USING (provider_id = auth.uid())
  WITH CHECK (provider_id = auth.uid());

-- =========================================================================
-- COMPLIANCE VAULT TABLE POLICIES
-- =========================================================================

-- Enable Row Level Security (RLS) on compliance_vault table
ALTER TABLE compliance_vault ENABLE ROW LEVEL SECURITY;

-- Drop existing policies to prevent conflicts
DROP POLICY IF EXISTS select_compliance_vault ON compliance_vault;
DROP POLICY IF EXISTS mutate_compliance_vault ON compliance_vault;

-- SELECT: Only the owner can select their vault record
CREATE POLICY select_compliance_vault ON compliance_vault
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

-- MUTATE: Only the owner can insert, update or delete their vault record
CREATE POLICY mutate_compliance_vault ON compliance_vault
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- =========================================================================
-- PAYMENTS, ESCROW, PAYOUTS, LEDGER, WORK PROOFS & DISPUTES POLICIES
-- =========================================================================

DO $$
BEGIN
  IF to_regclass('public.payments') IS NOT NULL THEN
    ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS select_payments ON payments;
    CREATE POLICY select_payments ON payments
      FOR SELECT
      TO authenticated
      USING (buyer_id = auth.uid() OR provider_id = auth.uid());
  END IF;

  IF to_regclass('public.escrow_payments') IS NOT NULL THEN
    ALTER TABLE escrow_payments ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS select_escrow_payments ON escrow_payments;
    CREATE POLICY select_escrow_payments ON escrow_payments
      FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM requirements r
          WHERE r.id = escrow_payments.requirement_id AND r.buyer_id = auth.uid()
        ) OR EXISTS (
          SELECT 1 FROM bids b
          WHERE b.id = escrow_payments.bid_id AND b.provider_id = auth.uid()
        )
      );
  END IF;

  IF to_regclass('public.milestone_payouts') IS NOT NULL THEN
    ALTER TABLE milestone_payouts ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE milestone_payouts FROM anon, authenticated;
  END IF;

  IF to_regclass('public.ledger_entries') IS NOT NULL THEN
    ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE ledger_entries FROM anon, authenticated;
  END IF;

  IF to_regclass('public.revenue_transactions') IS NOT NULL THEN
    ALTER TABLE revenue_transactions ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS select_revenue_transactions ON revenue_transactions;
    CREATE POLICY select_revenue_transactions ON revenue_transactions
      FOR SELECT
      TO authenticated
      USING (user_id = auth.uid());
  END IF;

  IF to_regclass('public.disputes') IS NOT NULL THEN
    ALTER TABLE disputes ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS select_disputes ON disputes;
    CREATE POLICY select_disputes ON disputes
      FOR SELECT
      TO authenticated
      USING (raised_by_id = auth.uid() OR respondent_id = auth.uid() OR opened_by = auth.uid());
  END IF;

  IF to_regclass('public.work_proofs') IS NOT NULL THEN
    ALTER TABLE work_proofs ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS select_work_proofs ON work_proofs;
    CREATE POLICY select_work_proofs ON work_proofs
      FOR SELECT
      TO authenticated
      USING (
        provider_id = auth.uid() OR EXISTS (
          SELECT 1 FROM requirements r
          WHERE r.id = work_proofs.requirement_id AND r.buyer_id = auth.uid()
        )
      );
  END IF;
END $$;

