-- ============================================================================
-- Migration: 20261201_add_user_avatar.sql
-- Purpose:   Add avatar_url column to public."User" for profile pictures.
-- Security:  Frontend communicates exclusively through the Express Backend API
--            (service_role); authenticated clients do NOT write directly to
--            public."User". Drops the legacy table-wide "Users can update own
--            profile" RLS policy and keeps anon/authenticated without UPDATE
--            privileges on public."User" to prevent privilege escalation on
--            account_status, is_whitelisted, university_email, or id_number.
-- Note:      Purely additive column change & idempotent security cleanup.
-- ============================================================================

ALTER TABLE public."User"
    ADD COLUMN IF NOT EXISTS avatar_url TEXT DEFAULT NULL;

UPDATE public."User"
SET avatar_url = NULL
WHERE avatar_url IS NOT NULL
  AND BTRIM(avatar_url) = '';

DO $$ BEGIN
    ALTER TABLE public."User"
        ADD CONSTRAINT chk_user_avatar_url
        CHECK (
            avatar_url IS NULL
            OR (BTRIM(avatar_url) <> '' AND char_length(avatar_url) <= 200000)
        );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- Remove unused table-wide authenticated UPDATE policy; enforce backend service_role writes only
DROP POLICY IF EXISTS "Users can update own profile" ON public."User";
REVOKE UPDATE ON TABLE public."User" FROM anon, authenticated;
