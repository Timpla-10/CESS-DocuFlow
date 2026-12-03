-- ============================================================================
-- Migration: 20261129_add_document_type_folder_metadata.sql
-- Purpose:   Persist Secretary-created folder / document type metadata
--            (audience, description, category, purpose, template_url,
--            updated_at) directly on public.document_type so newly created
--            folders survive Vercel Serverless cold starts and immediately
--            appear in requester Document Type choices (PB WANMILYON / PB-44).
-- Note:      Purely additive & idempotent migration. Preserves all existing
--            columns, constraints, and records.
-- ============================================================================

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS audience VARCHAR(20) DEFAULT NULL;

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS description TEXT DEFAULT NULL;

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS category VARCHAR(50) DEFAULT 'general';

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS purpose TEXT DEFAULT NULL;

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS template_url VARCHAR(500) DEFAULT NULL;

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Normalize any pre-existing audience values before enforcing the CHECK constraint
UPDATE public.document_type
SET audience = NULLIF(LOWER(BTRIM(audience)), '')
WHERE audience IS NOT NULL
  AND audience IS DISTINCT FROM NULLIF(LOWER(BTRIM(audience)), '');

DO $$ BEGIN
    ALTER TABLE public.document_type
        ADD CONSTRAINT chk_document_type_audience
        CHECK (audience IS NULL OR audience IN ('student', 'faculty', 'all'));
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- Keep updated_at current on every UPDATE (self-contained, fixed search_path)
CREATE OR REPLACE FUNCTION public.set_document_type_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at := CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_document_type_updated_at ON public.document_type;
CREATE TRIGGER trg_document_type_updated_at
BEFORE UPDATE ON public.document_type
FOR EACH ROW EXECUTE FUNCTION public.set_document_type_updated_at();
