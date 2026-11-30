-- ============================================================================
-- Migration: 20261130_create_document_signature.sql
-- Purpose:   Persist official e-signatures applied during Secretary checks,
--            office endorsements, Dean/Chancellor approvals, and document
--            releases with SHA-256 tamper-integrity hashes.
-- Security:  Row Level Security (RLS) enabled with NO anon/authenticated
--            policies; backend accesses strictly via service_role.
-- Note:      Purely additive & idempotent migration.
-- ============================================================================

CREATE TABLE IF NOT EXISTS document_signature (
    signature_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id    UUID NOT NULL REFERENCES Document_Request(document_id) ON DELETE CASCADE,
    signer_id      UUID REFERENCES "User"(user_id) ON DELETE SET NULL,
    signer_name    VARCHAR(200) NOT NULL,
    signer_role    VARCHAR(50) NOT NULL,
    office_name    VARCHAR(150) NOT NULL,
    action_type    VARCHAR(50) NOT NULL DEFAULT 'Signed',
    revision_no    INT NOT NULL DEFAULT 1 CHECK (revision_no >= 1),
    signature_url  TEXT DEFAULT NULL,
    storage_path   VARCHAR(500) DEFAULT NULL,
    signature_data TEXT DEFAULT NULL,
    mime_type      VARCHAR(50) NOT NULL DEFAULT 'image/png',
    signature_hash VARCHAR(64) NOT NULL,
    signed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_signature_doc
    ON document_signature (document_id, revision_no, signed_at ASC);

CREATE INDEX IF NOT EXISTS idx_document_signature_signer
    ON document_signature (signer_id);

ALTER TABLE document_signature ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.document_signature TO service_role;
