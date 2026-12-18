-- ============================================================================
-- Migration: 20261130_extend_announcement_notices.sql
-- Purpose:   1. Extend `announcement` table for full Notices & Announcements
--               delivery (draft/published lifecycle, audience targeting,
--               attachments, publish/expiry dates, and per-user read tracking).
--            2. Extend `document_type` with `template_name` and
--               `template_mime_type` for Secretary folder template uploads.
--            3. Extend `document_attachment` with `storage_path` for real
--               Supabase Storage binary upload, download, and inline preview.
-- Note:      Purely additive & idempotent migration. Does not alter or drop
--            any existing columns or data.
-- ============================================================================

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS kind VARCHAR(30) DEFAULT 'notice';

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS summary TEXT DEFAULT NULL;

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'published';

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS posted_by_name VARCHAR(150) DEFAULT 'College Secretary';

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS posted_by_office VARCHAR(150) DEFAULT 'College Secretary';

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS file_name VARCHAR(255) DEFAULT NULL;

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS file_url VARCHAR(500) DEFAULT NULL;

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS storage_path VARCHAR(500) DEFAULT NULL;

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS file_mime_type VARCHAR(100) DEFAULT NULL;

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS publish_date TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS expiry_date TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS read_by JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE document_type
    ADD COLUMN IF NOT EXISTS template_name VARCHAR(255) DEFAULT NULL;

ALTER TABLE document_type
    ADD COLUMN IF NOT EXISTS template_mime_type VARCHAR(100) DEFAULT NULL;

ALTER TABLE document_type
    ADD COLUMN IF NOT EXISTS template_storage_path VARCHAR(500) DEFAULT NULL;

ALTER TABLE document_attachment
    ADD COLUMN IF NOT EXISTS storage_path VARCHAR(500) DEFAULT NULL;
