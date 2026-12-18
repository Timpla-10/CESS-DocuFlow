-- ============================================================================
-- Migration: 20261206_extend_faculty_profile_and_sync.sql
-- Purpose:   1. Extend public.faculty_profile with structured cross-device
--               profile fields (display_name, professional_title, contact_email,
--               specialties, education, accomplishments, profile_subjects,
--               credentials_meta, profile_version) for GET/PUT /api/faculty-profiles.
--            2. Ensure public."User" carries optional avatar_url and signature_url
--               columns for PATCH /api/auth/me/avatar & /api/auth/me/signature.
--            3. Relax public.service_feedback chk_service_feedback_other_spec
--               minimum length from 3 to 1 (matching frontend 1..150 validation).
-- Security:  Row Level Security (RLS) enabled on public.faculty_profile;
--            backend accesses via service_role.
-- Note:      Purely additive & idempotent migration. Safe to re-run.
-- ============================================================================

-- 1. Extend public.faculty_profile for structured cross-device faculty profiles
ALTER TABLE public.faculty_profile
    ADD COLUMN IF NOT EXISTS display_name        VARCHAR(120),
    ADD COLUMN IF NOT EXISTS professional_title  VARCHAR(150),
    ADD COLUMN IF NOT EXISTS contact_email       VARCHAR(160),
    ADD COLUMN IF NOT EXISTS specialties         VARCHAR(240),
    ADD COLUMN IF NOT EXISTS education           JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS accomplishments     JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS profile_subjects    JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS credentials_meta    JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS profile_version     INT NOT NULL DEFAULT 1;

ALTER TABLE public.faculty_profile ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.faculty_profile TO service_role;

-- 2. Ensure self-service profile media columns exist on public."User"
ALTER TABLE public."User"
    ADD COLUMN IF NOT EXISTS avatar_url    TEXT,
    ADD COLUMN IF NOT EXISTS signature_url TEXT;

-- 3. Align public.service_feedback "Other college services" specification min length (1..150)
DO $$ BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'service_feedback'
    ) THEN
        ALTER TABLE public.service_feedback
            DROP CONSTRAINT IF EXISTS chk_service_feedback_other_spec;

        ALTER TABLE public.service_feedback
            ADD CONSTRAINT chk_service_feedback_other_spec
            CHECK (
                service <> 'Other college services'
                OR (
                    other_service_specification IS NOT NULL
                    AND CHAR_LENGTH(BTRIM(other_service_specification)) BETWEEN 1 AND 150
                )
            );
    END IF;
END $$;
