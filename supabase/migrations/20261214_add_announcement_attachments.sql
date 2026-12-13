-- ============================================================================
-- Migration: 20261214_add_announcement_attachments.sql
-- Purpose:   Support multiple supporting file attachments per notice /
--            announcement via JSONB `attachments` array while preserving
--            legacy scalar columns (`file_name`, `file_url`, `storage_path`,
--            `file_mime_type`) for full backward compatibility.
-- Note:      Purely additive & idempotent migration. Does not alter or drop
--            any existing columns or data.
-- ============================================================================

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Safely backfill existing single-attachment rows into `attachments` array
UPDATE announcement
SET attachments = jsonb_build_array(
    jsonb_strip_nulls(
        jsonb_build_object(
            'id', 'primary',
            'fileName', file_name,
            'fileUrl', file_url,
            'storagePath', storage_path,
            'mimeType', file_mime_type,
            'uploadedAt', created_at
        )
    )
)
WHERE (attachments IS NULL OR attachments = '[]'::jsonb)
  AND (storage_path IS NOT NULL OR file_url IS NOT NULL OR file_name IS NOT NULL);
