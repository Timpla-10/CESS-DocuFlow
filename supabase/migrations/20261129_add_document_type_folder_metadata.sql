-- ============================================================================
-- Migration: 20261129_add_document_type_folder_metadata.sql
-- Purpose:   Persist Secretary-created folder / document type metadata
--            (audience, description, category, purpose, template_url,
--            updated_at) directly on document_type so newly created folders
--            survive Vercel Serverless cold starts and immediately appear in
--            requester Document Type choices (PB WANMILYON / PB-44).
-- Note:      Purely additive & idempotent migration. Does not alter or drop
--            any existing columns, constraints, or records.
-- ============================================================================

ALTER TABLE document_type
    ADD COLUMN IF NOT EXISTS audience VARCHAR(20) DEFAULT NULL;

ALTER TABLE document_type
    ADD COLUMN IF NOT EXISTS description TEXT DEFAULT NULL;

ALTER TABLE document_type
    ADD COLUMN IF NOT EXISTS category VARCHAR(50) DEFAULT 'general';

ALTER TABLE document_type
    ADD COLUMN IF NOT EXISTS purpose TEXT DEFAULT NULL;

ALTER TABLE document_type
    ADD COLUMN IF NOT EXISTS template_url VARCHAR(500) DEFAULT NULL;

ALTER TABLE document_type
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
