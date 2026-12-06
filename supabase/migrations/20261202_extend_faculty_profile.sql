-- ============================================================================
-- Migration: Extend Faculty_Profile with full profile, subjects & RLS
-- Target: CESS-DocuFlow Supabase PostgreSQL
-- ============================================================================

ALTER TABLE Faculty_Profile
    ADD COLUMN IF NOT EXISTS title VARCHAR(120),
    ADD COLUMN IF NOT EXISTS email VARCHAR(160),
    ADD COLUMN IF NOT EXISTS specialties VARCHAR(240),
    ADD COLUMN IF NOT EXISTS education JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS accomplishments JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS subjects JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS credentials JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;

ALTER TABLE Faculty_Profile ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON Faculty_Profile TO authenticated;

DROP POLICY IF EXISTS "Authenticated users can view faculty profiles" ON Faculty_Profile;
CREATE POLICY "Authenticated users can view faculty profiles"
    ON Faculty_Profile FOR SELECT
    TO authenticated
    USING (TRUE);

DROP POLICY IF EXISTS "Faculty can insert own profile" ON Faculty_Profile;
CREATE POLICY "Faculty can insert own profile"
    ON Faculty_Profile FOR INSERT
    TO authenticated
    WITH CHECK (user_id = (SELECT auth.uid()) OR is_secretary_admin());

DROP POLICY IF EXISTS "Faculty can update own profile" ON Faculty_Profile;
CREATE POLICY "Faculty can update own profile"
    ON Faculty_Profile FOR UPDATE
    TO authenticated
    USING (user_id = (SELECT auth.uid()) OR is_secretary_admin())
    WITH CHECK (user_id = (SELECT auth.uid()) OR is_secretary_admin());
