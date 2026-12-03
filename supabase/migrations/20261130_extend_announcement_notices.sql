-- ============================================================================
-- Migration: 20261130_extend_announcement_notices.sql
-- Purpose:   1. Extend public.announcement for full Notices & Announcements
--               delivery (draft/published lifecycle, audience targeting,
--               attachments, publish/expiry dates, per-user read tracking,
--               rerun-safe initial status backfill, constraints, indexes, and
--               updated_at trigger).
--            2. Extend public.document_type with template_name,
--               template_mime_type, and template_storage_path for Secretary
--               folder template uploads.
--            3. Extend public.document_attachment with storage_path for real
--               Supabase Storage binary upload/download/preview, and widen
--               file_type from VARCHAR(50) to VARCHAR(100) so 71-character
--               DOCX MIME types are stored without truncation.
-- Note:      Purely additive & idempotent migration. Preserves all existing
--            columns and data; reruns never overwrite non-null status/kind.
-- ============================================================================

-- Add kind & status with NULL default first so only genuinely unbackfilled
-- rows receive initial values, and reruns never overwrite existing values.
ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS kind VARCHAR(30) DEFAULT NULL;

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS summary TEXT DEFAULT NULL;

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT NULL;

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS posted_by_name VARCHAR(150) DEFAULT 'College Secretary';

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS posted_by_office VARCHAR(150) DEFAULT 'College Secretary';

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS file_name VARCHAR(255) DEFAULT NULL;

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS file_url VARCHAR(500) DEFAULT NULL;

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS storage_path VARCHAR(500) DEFAULT NULL;

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS file_mime_type VARCHAR(100) DEFAULT NULL;

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS publish_date TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS expiry_date TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE public.announcement
    ADD COLUMN IF NOT EXISTS read_by JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Rerun-safe initial backfill: populate ONLY NULL rows so reruns never overwrite
-- existing status or kind values.
UPDATE public.announcement
SET status = CASE WHEN is_published THEN 'published' ELSE 'draft' END
WHERE status IS NULL;

UPDATE public.announcement
SET kind = 'notice'
WHERE kind IS NULL;

ALTER TABLE public.announcement
    ALTER COLUMN kind SET DEFAULT 'notice',
    ALTER COLUMN kind SET NOT NULL;

ALTER TABLE public.announcement
    ALTER COLUMN status SET DEFAULT 'published',
    ALTER COLUMN status SET NOT NULL;

DO $$ BEGIN
    ALTER TABLE public.announcement
        ADD CONSTRAINT chk_announcement_kind
        CHECK (kind IN ('notice', 'minutes'));
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE public.announcement
        ADD CONSTRAINT chk_announcement_status
        CHECK (status IN ('draft', 'published'));
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE public.announcement
        ADD CONSTRAINT chk_announcement_read_by_array
        CHECK (jsonb_typeof(read_by) = 'array');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE public.announcement
        ADD CONSTRAINT chk_announcement_dates
        CHECK (expiry_date IS NULL OR publish_date IS NULL OR expiry_date >= publish_date);
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_announcement_status_dates
    ON public.announcement (status, publish_date, expiry_date);

CREATE INDEX IF NOT EXISTS idx_announcement_storage_path
    ON public.announcement (storage_path)
    WHERE storage_path IS NOT NULL;

-- Keep announcement.updated_at current on every UPDATE (self-contained, fixed search_path)
CREATE OR REPLACE FUNCTION public.set_announcement_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at := CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_announcement_updated_at ON public.announcement;
CREATE TRIGGER trg_announcement_updated_at
BEFORE UPDATE ON public.announcement
FOR EACH ROW EXECUTE FUNCTION public.set_announcement_updated_at();

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS template_name VARCHAR(255) DEFAULT NULL;

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS template_mime_type VARCHAR(100) DEFAULT NULL;

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS template_storage_path VARCHAR(500) DEFAULT NULL;

ALTER TABLE public.document_attachment
    ADD COLUMN IF NOT EXISTS storage_path VARCHAR(500) DEFAULT NULL;

-- Widen file_type from VARCHAR(50) to VARCHAR(100) so 71-char DOCX MIME strings fit intact
ALTER TABLE public.document_attachment
    ALTER COLUMN file_type TYPE VARCHAR(100);

CREATE INDEX IF NOT EXISTS idx_document_attachment_storage_path
    ON public.document_attachment (storage_path)
    WHERE storage_path IS NOT NULL;
