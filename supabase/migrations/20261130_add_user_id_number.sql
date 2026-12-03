-- ============================================================================
-- Migration: 20261130_add_user_id_number.sql
-- Purpose:   Persist institutional student/faculty/staff ID numbers on
--            public."User" from registration, whitelist import, and Secretary
--            account edits so User Management and Directory endpoints return
--            idNumber durably across Vercel Serverless cold starts.
-- Security:  Enforces non-empty values and case-insensitive INTRA-TABLE
--            uniqueness across all non-null ID numbers on public."User".
-- Scope:     A claimed person legitimately shares the same id_number across
--            public."User" and public.masterlist_entry, so global disjoint
--            uniqueness across both tables is NOT assumed here. Preventing two
--            different people from holding the same id_number across both
--            tables requires coordinated Backend cross-table ownership checks
--            (or a future shared institutional_id_registry ownership table).
-- Note:      Purely additive & idempotent migration. Does not alter or drop
--            any existing columns or user records.
-- ============================================================================

ALTER TABLE public."User"
    ADD COLUMN IF NOT EXISTS id_number VARCHAR(50) DEFAULT NULL;

-- Normalize blank strings to NULL before adding non-empty & uniqueness constraints
UPDATE public."User"
SET id_number = NULL
WHERE id_number IS NOT NULL
  AND BTRIM(id_number) = '';

DO $$ BEGIN
    ALTER TABLE public."User"
        ADD CONSTRAINT chk_user_id_number_nonempty
        CHECK (id_number IS NULL OR BTRIM(id_number) <> '');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- Replace non-unique case-sensitive index with case-insensitive partial unique index (intra-table)
DROP INDEX IF EXISTS public.idx_user_id_number;

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_id_number_lower
    ON public."User" (LOWER(BTRIM(id_number)))
    WHERE id_number IS NOT NULL AND BTRIM(id_number) <> '';
