-- ============================================================================
-- Migration: 20261206_seed_official_document_types.sql
-- Purpose:   Idempotently seed the complete official MSU-Naawan CESS & IDS
--            document_type catalog and corresponding required_form checklists
--            so all standard student and faculty request folders appear in
--            All Documents and Submit Request catalogs.
-- Safety:    Purely additive & idempotent. Checks synonyms before inserting so
--            existing rows (e.g. "INC Form" or "Travel Order") are NEVER
--            duplicated or overwritten, and required_form entries are only
--            inserted when a document_type currently has zero checklists.
-- ============================================================================

ALTER TABLE public.document_type
    ADD COLUMN IF NOT EXISTS audience VARCHAR(20) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS description TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS category VARCHAR(50) DEFAULT 'general',
    ADD COLUMN IF NOT EXISTS purpose TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS template_url VARCHAR(500) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
    v_id INT;
BEGIN
    -- =========================================================================
    -- 1. CESS STUDENT DOCUMENT TYPES
    -- =========================================================================

    -- 1.1 Completion of Incomplete (INC) Grade (skip if "INC Form" / INC exists)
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Official INC Completion Form', TRUE, 'Registrar''s Office'),
            (v_id, 'Affidavit / Grade Slip Copy', TRUE, 'Registrar''s Office'),
            (v_id, 'Official Assessment Receipt', FALSE, 'Cashier / Accounting');
    END IF;

    -- 1.2 Adding/Dropping/Changing of Subjects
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Adding/Dropping/Changing Form', TRUE, 'Registrar''s Office'),
            (v_id, 'Instructor Endorsement Slip', TRUE, 'Department Chairperson');
    END IF;

    -- 1.3 Application for Graduation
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Application for Graduation Form', TRUE, 'College Secretary'),
            (v_id, 'Transcript of Records / Evaluation Copy', TRUE, 'Registrar''s Office'),
            (v_id, 'Birth Certificate (PSA copy)', TRUE, 'Philippine Statistics Authority');
    END IF;

    -- 1.4 Leave of Absence (LOA)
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Student Leave of Absence (LOA) Form', TRUE, 'Registrar''s Office'),
            (v_id, 'Parent / Guardian Consent Letter', TRUE, 'Requester'),
            (v_id, 'Medical Certificate or Supporting Justification', FALSE, 'University Clinic');
    END IF;

    -- 1.5 Thesis / Capstone Endorsement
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Thesis Defense Endorsement Form', TRUE, 'Department Chairperson'),
            (v_id, 'Adviser Approval Sheet', TRUE, 'Thesis Adviser'),
            (v_id, 'Manuscript / Proposal Draft (PDF)', TRUE, 'Requester');
    END IF;

    -- 1.6 Student Activity / Event Request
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Activity Proposal / Detailed Activity Design', TRUE, 'Student Organization / Adviser'),
            (v_id, 'Endorsement Letter from Organization Adviser', TRUE, 'Organization Adviser'),
            (v_id, 'Proposed Budget Breakdown (if applicable)', FALSE, 'Student Organization');
    END IF;

    -- =========================================================================
    -- 2. CESS FACULTY DOCUMENT TYPES
    -- =========================================================================

    -- 2.1 Faculty Leave Recommendation (CSC Form 6)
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Civil Service Form No. 6 (Application for Leave)', TRUE, 'HRMO'),
            (v_id, 'Medical Certificate / Clearance (if sick leave > 5 days)', FALSE, 'University Clinic');
    END IF;

    -- 2.2 Travel Order (skip if "Travel Order" already exists for CESS)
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Travel Order Request Form', TRUE, 'HRMO / College Secretary'),
            (v_id, 'Official Invitation Letter or Training Memo', TRUE, 'Organizing Agency / Host'),
            (v_id, 'Detailed Activity Design (DAD)', FALSE, 'College Secretary');
    END IF;

    -- 2.3 Faculty Teaching Load (FTL)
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Accomplished Faculty Teaching Load (FTL) Form', TRUE, 'Department Chairperson'),
            (v_id, 'Class Schedule / Teaching Assignment Sheet', TRUE, 'College Secretary');
    END IF;

    -- 2.4 Faculty Service Record (FSR)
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Accomplished Faculty Service Record (FSR) Form', TRUE, 'College Secretary'),
            (v_id, 'Supporting Designation / Research Orders (if applicable)', FALSE, 'Office of the Chancellor / Dean');
    END IF;

    -- 2.5 Individual Performance Commitment and Review (IPCR)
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Accomplished IPCR Form (SPMS)', TRUE, 'HRMO / College Secretary'),
            (v_id, 'Supporting Means of Verification (MOVs)', FALSE, 'Requester');
    END IF;

    -- 2.6 Official Endorsement Letter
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
    -- 3. IDS (INTEGRATED DEVELOPMENTAL SCHOOL) DOCUMENT TYPES
    -- =========================================================================

    -- 3.1 IDS Student Clearance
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'IDS Student Clearance Form', TRUE, 'IDS Principal Office'),
            (v_id, 'Library Clearance Slip', TRUE, 'Campus Library');
    END IF;

    -- 3.2 IDS Travel Order Request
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Travel Order Request Form', TRUE, 'HRMO / IDS Principal Office'),
            (v_id, 'Official Invitation Letter or DepEd / University Memo', TRUE, 'Organizing Agency');
    END IF;

    -- 3.3 IDS Faculty Leave Recommendation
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

        INSERT INTO public.required_form (doc_type_id, form_name, is_required, source_office) VALUES
            (v_id, 'Civil Service Form No. 6 (Application for Leave)', TRUE, 'HRMO'),
            (v_id, 'Medical Certificate / Clearance (if applicable)', FALSE, 'University Clinic');
    END IF;
END $$;
