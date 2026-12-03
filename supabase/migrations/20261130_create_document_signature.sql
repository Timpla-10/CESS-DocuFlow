-- ============================================================================
-- Migration: 20261130_create_document_signature.sql
-- Purpose:   Persist official e-signatures applied during Secretary checks,
--            office endorsements, Dean/Chancellor approvals, and document
--            releases with SHA-256 tamper-integrity hashes.
-- Security:  Row Level Security (RLS) enabled with NO anon/authenticated
--            policies; all privileges revoked from PUBLIC/anon/authenticated/
--            service_role before granting strictly append-only SELECT, INSERT
--            to service_role (zero UPDATE/DELETE/TRUNCATE privileges).
-- Audit:     ON DELETE RESTRICT on document_id preserves signature audit
--            records alongside PB-48 soft-delete/archive rules. Immutability
--            triggers block all DELETE, TRUNCATE, and direct UPDATE statements
--            (including direct SET signer_id = NULL); only PostgreSQL's own
--            FK ON DELETE SET NULL cascade (pg_trigger_depth() > 1 AND the
--            referenced public."User" row no longer exists, with all other
--            columns unchanged) is permitted so user deletion preserves the
--            snapshotted signer audit record.
-- Note:      Purely additive & idempotent migration.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.document_signature (
    signature_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id    UUID NOT NULL REFERENCES public.document_request(document_id) ON DELETE RESTRICT,
    signer_id      UUID REFERENCES public."User"(user_id) ON DELETE SET NULL,
    signer_name    VARCHAR(200) NOT NULL,
    signer_role    VARCHAR(50) NOT NULL,
    office_name    VARCHAR(150) NOT NULL,
    action_type    VARCHAR(50) NOT NULL DEFAULT 'Signed',
    revision_no    INT NOT NULL DEFAULT 1 CHECK (revision_no >= 1),
    signature_url  TEXT DEFAULT NULL,
    storage_path   VARCHAR(500) DEFAULT NULL,
    signature_data TEXT DEFAULT NULL,
    mime_type      VARCHAR(50) NOT NULL DEFAULT 'image/png'
        CONSTRAINT chk_document_signature_mime_type
        CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
    signature_hash VARCHAR(64) NOT NULL
        CONSTRAINT chk_document_signature_hash
        CHECK (signature_hash ~ '^[0-9a-f]{64}$'),
    signed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_document_signature_payload
        CHECK (storage_path IS NOT NULL OR signature_data IS NOT NULL OR signature_url IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_document_signature_doc
    ON public.document_signature (document_id, revision_no, signed_at ASC);

CREATE INDEX IF NOT EXISTS idx_document_signature_signer
    ON public.document_signature (signer_id);

-- Enforce strict append-only immutability: block DELETE, TRUNCATE, and all
-- direct UPDATE statements; allow ONLY PostgreSQL's FK ON DELETE SET NULL
-- cascade when the referenced public."User" row has actually been deleted.
CREATE OR REPLACE FUNCTION public.prevent_document_signature_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'E-signature audit records in document_signature are immutable and cannot be truncated.';
    END IF;

    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'E-signature audit records in document_signature are immutable and cannot be deleted.';
    END IF;

    IF TG_OP = 'UPDATE'
       AND pg_catalog.pg_trigger_depth() > 1
       AND OLD.signer_id IS NOT NULL
       AND NEW.signer_id IS NULL
       AND NOT EXISTS (
           SELECT 1 FROM public."User" u WHERE u.user_id = OLD.signer_id
       )
       AND NEW.signature_id = OLD.signature_id
       AND NEW.document_id = OLD.document_id
       AND NEW.signer_name = OLD.signer_name
       AND NEW.signer_role = OLD.signer_role
       AND NEW.office_name = OLD.office_name
       AND NEW.action_type = OLD.action_type
       AND NEW.revision_no = OLD.revision_no
       AND NEW.signature_url IS NOT DISTINCT FROM OLD.signature_url
       AND NEW.storage_path IS NOT DISTINCT FROM OLD.storage_path
       AND NEW.signature_data IS NOT DISTINCT FROM OLD.signature_data
       AND NEW.mime_type = OLD.mime_type
       AND NEW.signature_hash = OLD.signature_hash
       AND NEW.signed_at = OLD.signed_at THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'E-signature audit records in document_signature are immutable and cannot be modified.';
END;
$$;

DROP TRIGGER IF EXISTS trg_document_signature_immutable ON public.document_signature;
CREATE TRIGGER trg_document_signature_immutable
BEFORE UPDATE OR DELETE ON public.document_signature
FOR EACH ROW EXECUTE FUNCTION public.prevent_document_signature_tampering();

DROP TRIGGER IF EXISTS trg_document_signature_no_truncate ON public.document_signature;
CREATE TRIGGER trg_document_signature_no_truncate
BEFORE TRUNCATE ON public.document_signature
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_document_signature_tampering();

ALTER TABLE public.document_signature ENABLE ROW LEVEL SECURITY;

-- Strip default privileges (including UPDATE/DELETE/TRUNCATE) before granting append-only access
REVOKE ALL ON TABLE public.document_signature FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT ON TABLE public.document_signature TO service_role;
