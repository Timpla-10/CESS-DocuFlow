-- ============================================================================
-- Migration: Add signature_url to "User" for approver & faculty e-signatures
-- Target: CESS-DocuFlow Supabase PostgreSQL
-- Note: Purely additive & idempotent migration.
-- ============================================================================

ALTER TABLE "User"
    ADD COLUMN IF NOT EXISTS signature_url TEXT;
