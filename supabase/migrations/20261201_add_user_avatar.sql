-- ============================================================================
-- Migration: Add avatar_url to "User" for profile pictures
-- Target: CESS-DocuFlow Supabase PostgreSQL
-- Note: Purely additive & idempotent migration.
-- ============================================================================

ALTER TABLE "User"
    ADD COLUMN IF NOT EXISTS avatar_url TEXT;

-- Ensure users can update their own avatar_url via RLS
DROP POLICY IF EXISTS "Users can update own profile" ON "User";
CREATE POLICY "Users can update own profile"
    ON "User" FOR UPDATE
    TO authenticated
    USING (user_id = (SELECT auth.uid()))
    WITH CHECK (user_id = (SELECT auth.uid()));
