-- ============================================================================
-- Migration: 20261206_fix_document_type_templates_and_catalog.sql
-- Purpose:   Consolidated idempotent migration to fix FACULTY_ISSUE_2 DB issues:
--              1. Ensure all `document_type` folder & template metadata columns
--                 exist (from 20261129_add_document_type_folder_metadata.sql &
--                 20261130_extend_announcement_notices.sql).
--              2. Ensure private `docuflow-documents` Supabase Storage bucket
--                 exists (from 20261130_create_storage_bucket.sql).
--              3. Clear dead `/templates/...` and `docuflow-file:...` placeholder
--                 URLs in `public.document_type` and `public.required_form` so
--                 blank form downloads resolve cleanly through backend endpoints
--                 instead of Vercel's SPA `index.html`.
--              4. Idempotently seed the official CESS & IDS document type catalog
--                 (including CESS `Travel Order`, `Faculty Leave Recommendation`,
--                 etc.) without duplicating or overwriting existing rows.
-- Safety:    100% additive & idempotent — safe to re-run in Supabase SQL Editor.
-- ============================================================================

-- 1. Ensure `document_type` extended folder & template metadata columns exist
ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS audience VARCHAR(20) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS description TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS category VARCHAR(50) DEFAULT 'general',
    ADD COLUMN IF NOT EXISTS purpose TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS template_url VARCHAR(500) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS template_name VARCHAR(255) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS template_mime_type VARCHAR(100) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS template_storage_path VARCHAR(500) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 2. Ensure private Supabase Storage bucket `docuflow-documents` exists (20 MB limit)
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

-- 3. Clean dead `/templates/...` and `docuflow-file:...` URLs in `document_type` & `required_form`
UPDATE public.document_type
SET
    template_url = NULL,
    template_name = CASE
        WHEN template_name ~* '^docuflow-file:' THEN NULL
        ELSE template_name
    END,
    updated_at = NOW()
WHERE template_url ~* '^(/templates/|docuflow-file:)';

UPDATE public.required_form
SET template_url = '/api/document-types/' || doc_type_id || '/requirements/' || form_id || '/download'
WHERE template_url ~* '^(/templates/|docuflow-file:)';

-- Backfill audience on initial baseline rows (1..6) if currently NULL
UPDATE public.document_type SET audience = 'student' WHERE doc_type_id IN (1, 2, 3, 6) AND audience IS NULL;
UPDATE public.document_type SET audience = 'faculty' WHERE doc_type_id IN (4, 5) AND audience IS NULL;

-- 4. Idempotently seed official CESS & IDS document types and checklists
DO $$
DECLARE
    v_id INT;
    v_form_id INT;
BEGIN
    -- =========================================================================
    -- 4.1 CESS STUDENT DOCUMENT TYPES
    -- =========================================================================

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN (
              'inc form',
              'completion of incomplete grade (inc)',
              'completion of incomplete (inc) grade',
              'completion of inc grade'
          )
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Completion of Incomplete (INC) Grade',
            'CESS',
            3,
            TRUE,
            'student',
            'Official completion form for removing an Incomplete (INC) academic grade within the prescribed 1-year residency.',
            'academic',
            'Remove an Incomplete (INC) mark on a student academic record.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Official INC Completion Form', TRUE, 'Registrar''s Office')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Affidavit / Grade Slip Copy', TRUE, 'Registrar''s Office'),
            (v_id, 'Official Assessment Receipt', FALSE, 'Cashier / Accounting');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN (
              'adding/dropping/changing of subject',
              'adding/dropping/changing of subjects',
              'adding/dropping of subjects',
              'add/drop form'
          )
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Adding/Dropping/Changing of Subjects',
            'CESS',
            3,
            TRUE,
            'student',
            'Petition for change of matriculation, dropping an enrolled class, or adding an authorized subject section.',
            'academic',
            'Authorize enrollment modifications during the official add/drop window.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Adding/Dropping/Changing Form', TRUE, 'Registrar''s Office')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Instructor Endorsement Slip', TRUE, 'Department Chairperson');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) = 'application for graduation'
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Application for Graduation',
            'CESS',
            5,
            TRUE,
            'student',
            'Official clearance and diploma application for graduating undergraduate students.',
            'academic',
            'Verify academic completion and clear graduating candidates.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Application for Graduation Form', TRUE, 'College Secretary')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Transcript of Records / Evaluation Copy', TRUE, 'Registrar''s Office'),
            (v_id, 'Birth Certificate (PSA copy)', TRUE, 'Philippine Statistics Authority');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN ('leave of absence (loa)', 'leave of absence', 'student leave of absence')
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Leave of Absence (LOA)',
            'CESS',
            3,
            TRUE,
            'student',
            'Official student petition for temporary leave of absence while preserving enrollment residency.',
            'academic',
            'Approve temporary student leave without forfeiting degree residency.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Student Leave of Absence (LOA) Form', TRUE, 'Registrar''s Office')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Parent / Guardian Consent Letter', TRUE, 'Requester'),
            (v_id, 'Medical Certificate or Supporting Justification', FALSE, 'University Clinic');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN ('thesis / capstone endorsement', 'thesis defense request', 'thesis endorsement')
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Thesis / Capstone Endorsement',
            'CESS',
            4,
            TRUE,
            'student',
            'Request for thesis proposal/final defense schedule endorsement and panel approval.',
            'academic',
            'Secure Chairperson and Dean endorsement for thesis defense and data gathering.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Thesis Defense Endorsement Form', TRUE, 'Department Chairperson')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Adviser Approval Sheet', TRUE, 'Thesis Adviser'),
            (v_id, 'Manuscript / Proposal Draft (PDF)', TRUE, 'Requester');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN ('student activity / event request', 'student activity request', 'activity request')
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Student Activity / Event Request',
            'CESS',
            4,
            TRUE,
            'student',
            'Official endorsement request for student organization events, seminars, and academic activities.',
            'administrative',
            'Approve college and university student organization activities.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Activity Proposal / Detailed Activity Design', TRUE, 'Student Organization / Adviser')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Endorsement Letter from Organization Adviser', TRUE, 'Organization Adviser'),
            (v_id, 'Proposed Budget Breakdown (if applicable)', FALSE, 'Student Organization');
    END IF;

    -- =========================================================================
    -- 4.2 CESS FACULTY DOCUMENT TYPES
    -- =========================================================================

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN (
              'faculty leave recommendation (csc form 6)',
              'faculty leave recommendation form',
              'faculty leave recommendation',
              'application for leave'
          )
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Faculty Leave Recommendation (CSC Form 6)',
            'CESS',
            4,
            TRUE,
            'faculty',
            'Official Civil Service Form No. 6 leave endorsement for college faculty members endorsed by Chairperson and Dean.',
            'administrative',
            'Process faculty vacation, sick, study, or special leave applications.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Civil Service Form No. 6 (Application for Leave)', TRUE, 'HRMO')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Medical Certificate / Clearance (if sick leave > 5 days)', FALSE, 'University Clinic');
    END IF;

    -- CESS Travel Order (note: row 5 is IDS Travel Order Request, so CESS Travel Order gets its own row)
    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN ('travel order', 'travel order request', 'faculty travel order')
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Travel Order',
            'CESS',
            3,
            TRUE,
            'faculty',
            'Official request for institutional travel, workshop attendance, or field visit endorsement for faculty personnel.',
            'administrative',
            'Authorize official university travel and seminar attendance.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Travel Order Form', TRUE, 'HR or Administrative Services Office')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Invitation/Program/Itinerary', TRUE, 'Issuing/Host Organization'),
            (v_id, 'Endorsement', TRUE, 'Immediate Supervisor/Dean/Head of Office');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN ('faculty teaching load (ftl)', 'faculty teaching load', 'ftl')
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Faculty Teaching Load (FTL)',
            'CESS',
            3,
            TRUE,
            'faculty',
            'Semestral teaching load assignment and schedule verification for CESS faculty members.',
            'academic',
            'Verify and endorse faculty semestral teaching assignments.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Accomplished Faculty Teaching Load (FTL) Form', TRUE, 'Department Chairperson')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Class Schedule / Teaching Assignment Sheet', TRUE, 'College Secretary');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN ('faculty service record (fsr)', 'faculty service record', 'fsr')
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Faculty Service Record (FSR)',
            'CESS',
            3,
            TRUE,
            'faculty',
            'Official semestral faculty service record documenting teaching, research, extension, and administrative load.',
            'administrative',
            'Document and endorse faculty service commitments per semester.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Accomplished Faculty Service Record (FSR) Form', TRUE, 'College Secretary')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Supporting Designation / Research Orders (if applicable)', FALSE, 'Office of the Chancellor / Dean');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN (
              'individual performance commitment and review (ipcr)',
              'individual performance commitment and review',
              'ipcr'
          )
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Individual Performance Commitment and Review (IPCR)',
            'CESS',
            5,
            TRUE,
            'faculty',
            'Semi-annual SPMS faculty performance targets and accomplishment evaluation for Dean and HRMO endorsement.',
            'administrative',
            'Submit and calibrate semi-annual faculty performance evaluations.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Accomplished IPCR Form (SPMS)', TRUE, 'HRMO / College Secretary')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Supporting Means of Verification (MOVs)', FALSE, 'Requester');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'CESS'
          AND LOWER(BTRIM(type_name)) IN ('official endorsement letter', 'endorsement letter', 'faculty endorsement letter')
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'Official Endorsement Letter',
            'CESS',
            3,
            TRUE,
            'faculty',
            'General college endorsement for faculty research grants, promotions, fellowships, and external partnerships.',
            'general',
            'Provide formal Chairperson and Dean endorsement for official faculty requests.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Request Letter Addressed to the College Dean', TRUE, 'Requester'),
            (v_id, 'Supporting Documentation / Memo', FALSE, 'Requester');
    END IF;

    -- =========================================================================
    -- 4.3 IDS DOCUMENT TYPES
    -- =========================================================================

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'IDS'
          AND LOWER(BTRIM(type_name)) = 'ids student clearance'
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'IDS Student Clearance',
            'IDS',
            3,
            TRUE,
            'student',
            'Comprehensive institutional clearance checklist for Integrated Developmental School students.',
            'academic',
            'Clear IDS learners for end-of-term credentials, transfer, or graduation.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'IDS Student Clearance Form', TRUE, 'IDS Principal Office')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Library Clearance Slip', TRUE, 'Campus Library');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'IDS'
          AND LOWER(BTRIM(type_name)) IN ('ids travel order request', 'ids travel order', 'travel order')
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'IDS Travel Order Request',
            'IDS',
            4,
            TRUE,
            'faculty',
            'Official travel endorsement for Integrated Developmental School faculty routed through IDS Principal and College Dean.',
            'administrative',
            'Authorize official IDS faculty travel, seminars, and academic competitions.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Travel Order Request Form', TRUE, 'HRMO / IDS Principal Office')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Official Invitation Letter or DepEd / University Memo', TRUE, 'Organizing Agency');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.document_type
        WHERE origin = 'IDS'
          AND LOWER(BTRIM(type_name)) IN ('ids faculty leave recommendation', 'ids leave recommendation')
    ) THEN
        INSERT INTO public.document_type (type_name, origin, standard_processing_days, is_active, audience, description, category, purpose)
        VALUES (
            'IDS Faculty Leave Recommendation',
            'IDS',
            4,
            TRUE,
            'faculty',
            'Official Civil Service Form No. 6 leave endorsement for IDS teachers routed through IDS Principal and College Dean.',
            'administrative',
            'Process IDS faculty leave applications.'
        )
        RETURNING doc_type_id INTO v_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office)
        VALUES (v_id, 'Civil Service Form No. 6 (Application for Leave)', TRUE, 'HRMO')
        RETURNING form_id INTO v_form_id;
        UPDATE public.required_form
        SET template_url = '/api/document-types/' || v_id || '/requirements/' || v_form_id || '/download'
        WHERE form_id = v_form_id;

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Medical Certificate / Clearance (if applicable)', FALSE, 'University Clinic');
    END IF;
END $$;
