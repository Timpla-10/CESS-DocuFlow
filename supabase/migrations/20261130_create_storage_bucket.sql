-- ============================================================================
-- Migration: 20261130_create_storage_bucket.sql
-- Purpose:   Ensure private Supabase Storage bucket `docuflow-documents`
--            exists for real document attachments, folder templates,
--            e-signatures, and notice/announcement file attachments (max 20 MB).
-- Security:  Private bucket (`public = false`). Backend accesses objects via
--            service_role and enforces RBAC on every download/preview request.
-- Note:      Idempotent migration safe to re-run in Supabase SQL Editor.
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'docuflow-documents',
    'docuflow-documents',
    FALSE,
    20971520,
    ARRAY[
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'image/jpeg',
        'image/png',
        'image/webp'
    ]
)
ON CONFLICT (id) DO UPDATE SET
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;
