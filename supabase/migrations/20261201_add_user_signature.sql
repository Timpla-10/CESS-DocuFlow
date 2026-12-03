-- ============================================================================
-- Migration: 20261201_add_user_signature.sql
-- Purpose:   Add signature_url column to public."User" for approver & faculty
--            saved e-signatures.
-- Security:  Managed exclusively via Backend API (service_role). Length cap
--            (360,000 chars) accommodates inline base64 PNGs up to 256 KB
--            binary (or Storage paths/URLs) while preventing unbounded bloat.
-- Note:      Purely additive & idempotent migration.
-- ============================================================================

ALTER TABLE public."User"
    ADD COLUMN IF NOT EXISTS signature_url TEXT DEFAULT NULL;

UPDATE public."User"
SET signature_url = NULL
WHERE signature_url IS NOT NULL
  AND BTRIM(signature_url) = '';

DO $$ BEGIN
    ALTER TABLE public."User"
        ADD CONSTRAINT chk_user_signature_url
        CHECK (
            signature_url IS NULL
            OR (BTRIM(signature_url) <> '' AND char_length(signature_url) <= 360000)
        );
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
