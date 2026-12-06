-- ============================================================================
-- Migration: 20261206_create_consultation_and_service_feedback.sql
-- Purpose:   1. Create public.consultation for persistent student-to-staff
--               consultations, replies, and status tracking.
--            2. Create public.service_feedback for requester service
--               evaluations, including mandatory `other_service_specification`
--               when `service = 'Other college services'`.
--            3. Clean up any legacy browser-only `docuflow-file:` IndexedDB
--               URLs previously saved into public.document_type.template_url
--               or public.required_form.template_url.
-- Security:  Row Level Security (RLS) enabled with NO anon/authenticated
--            policies; backend accesses strictly via service_role.
-- Note:      Purely additive & idempotent migration. Safe to re-run.
-- ============================================================================

-- 1. Student Consultations table
CREATE TABLE IF NOT EXISTS public.consultation (
    consultation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    student_id      UUID NOT NULL REFERENCES public."User"(user_id) ON DELETE CASCADE,
    assignee_id     UUID NOT NULL REFERENCES public."User"(user_id) ON DELETE CASCADE,
    purpose         TEXT NOT NULL
        CONSTRAINT chk_consultation_purpose_len
        CHECK (CHAR_LENGTH(BTRIM(purpose)) BETWEEN 1 AND 1500),
    status          VARCHAR(20) NOT NULL DEFAULT 'pending'
        CONSTRAINT chk_consultation_status
        CHECK (status IN ('pending', 'responded', 'completed')),
    updates         JSONB NOT NULL DEFAULT '[]'::jsonb
        CONSTRAINT chk_consultation_updates_array
        CHECK (jsonb_typeof(updates) = 'array'),
    submitted_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_consultation_student
    ON public.consultation (student_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_consultation_assignee
    ON public.consultation (assignee_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_consultation_status
    ON public.consultation (status, updated_at DESC);

CREATE OR REPLACE FUNCTION public.set_consultation_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at := CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_consultation_updated_at ON public.consultation;
CREATE TRIGGER trg_consultation_updated_at
BEFORE UPDATE ON public.consultation
FOR EACH ROW EXECUTE FUNCTION public.set_consultation_updated_at();

ALTER TABLE public.consultation ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.consultation FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.consultation TO service_role;

-- 2. Service Feedback & Evaluation table
CREATE TABLE IF NOT EXISTS public.service_feedback (
    feedback_id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    requester_id                UUID NOT NULL REFERENCES public."User"(user_id) ON DELETE CASCADE,
    document_id                 UUID REFERENCES public.document_request(document_id) ON DELETE SET NULL,
    origin                      public.document_origin NOT NULL DEFAULT 'CESS',
    service                     VARCHAR(60) NOT NULL
        CONSTRAINT chk_service_feedback_service
        CHECK (service IN ('Document requests', 'Student consultations', 'Other college services')),
    other_service_specification VARCHAR(150) DEFAULT NULL,
    rating                      SMALLINT NOT NULL
        CONSTRAINT chk_service_feedback_rating
        CHECK (rating BETWEEN 1 AND 5),
    comments                    TEXT NOT NULL DEFAULT ''
        CONSTRAINT chk_service_feedback_comments_len
        CHECK (CHAR_LENGTH(comments) <= 1500),
    submitted_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_service_feedback_other_spec
        CHECK (
            service <> 'Other college services'
            OR (
                other_service_specification IS NOT NULL
                AND CHAR_LENGTH(BTRIM(other_service_specification)) BETWEEN 1 AND 150
            )
        )
);

CREATE INDEX IF NOT EXISTS idx_service_feedback_origin_submitted
    ON public.service_feedback (origin, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_service_feedback_requester
    ON public.service_feedback (requester_id, submitted_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_service_feedback_requester_document
    ON public.service_feedback (requester_id, document_id)
    WHERE document_id IS NOT NULL;

ALTER TABLE public.service_feedback ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.service_feedback FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, DELETE ON TABLE public.service_feedback TO service_role;

-- 3. Clean up any legacy browser-only `docuflow-file:` IndexedDB URLs on templates
DO $$ BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'document_type' AND column_name = 'template_url'
    ) THEN
        UPDATE public.document_type
        SET template_url = NULL
        WHERE template_url ILIKE 'docuflow-file:%';
    END IF;
END $$;

DO $$ BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'required_form' AND column_name = 'template_url'
    ) THEN
        UPDATE public.required_form
        SET template_url = NULL
        WHERE template_url ILIKE 'docuflow-file:%';
    END IF;
END $$;
