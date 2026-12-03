-- ============================================================================
-- Migration: 20261130_create_masterlist_entry.sql
-- Purpose:   Dedicated institutional masterlist storage for automatic account
--            verification during self-registration (PB-02 / PB-43).
--            Separates pre-loaded official roster entries (Unclaimed) from
--            registered user accounts in public."User" (Claimed), preventing
--            false 409 duplicate errors when whitelisted students/faculty
--            register and supporting automated email + ID number scanning.
-- Security:  Row Level Security (RLS) enabled with NO anon/authenticated
--            policies; backend accesses strictly via service_role.
-- Integrity: Enforces lowercase @msunaawan.edu.ph emails, unique active
--            case-insensitive id_number (intra-table), unique claimed_user_id,
--            valid role/origin values, claim immutability against silent user
--            hijacking, inactive-claim blocking, and automatic claimed_at
--            synchronization when a User row is deleted (ON DELETE SET NULL).
-- Scope:     uq_masterlist_id_number_active enforces intra-table uniqueness
--            among active masterlist rows only; cross-table ID ownership
--            between public."User" and public.masterlist_entry must be
--            validated by Backend (and/or a future ownership registry table)
--            because a claimed user legitimately shares their id_number across
--            both tables.
-- Note:      Purely additive & idempotent migration. Does not alter or drop
--            any existing tables or rows.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.masterlist_entry (
    entry_id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    id_number        VARCHAR(50) DEFAULT NULL,
    university_email VARCHAR(255) UNIQUE NOT NULL,
    full_name        VARCHAR(200) NOT NULL,
    role             VARCHAR(50) NOT NULL DEFAULT 'student',
    origin           VARCHAR(10) NOT NULL DEFAULT 'CESS',
    department       VARCHAR(150) DEFAULT 'CESS',
    academic_term    VARCHAR(80) DEFAULT NULL,
    is_active        BOOLEAN NOT NULL DEFAULT TRUE,
    claimed_user_id  UUID REFERENCES public."User"(user_id) ON DELETE SET NULL,
    claimed_at       TIMESTAMPTZ DEFAULT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_masterlist_email
        CHECK (
            university_email ~ '^[a-z0-9][a-z0-9._+-]*@msunaawan\.edu\.ph$'
            AND university_email = LOWER(BTRIM(university_email))
        ),
    CONSTRAINT chk_masterlist_id_number_nonempty
        CHECK (id_number IS NULL OR BTRIM(id_number) <> ''),
    CONSTRAINT chk_masterlist_role
        CHECK (
            role IN (
                'student',
                'faculty',
                'secretary',
                'chairperson',
                'ids_principal',
                'dean',
                'ovcaa',
                'vcaf',
                'ovcsas',
                'chancellor'
            )
        ),
    CONSTRAINT chk_masterlist_origin
        CHECK (origin IN ('CESS', 'IDS')),
    CONSTRAINT chk_masterlist_department_nonempty
        CHECK (department IS NULL OR BTRIM(department) <> ''),
    CONSTRAINT chk_masterlist_claim_consistency
        CHECK ((claimed_user_id IS NULL) = (claimed_at IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_masterlist_email_active
    ON public.masterlist_entry (LOWER(university_email))
    WHERE is_active = TRUE;

-- Replace non-unique indexes with unique partial indexes preventing duplicate active IDs & double-claims
DROP INDEX IF EXISTS public.idx_masterlist_id_number_active;
CREATE UNIQUE INDEX IF NOT EXISTS uq_masterlist_id_number_active
    ON public.masterlist_entry (LOWER(BTRIM(id_number)))
    WHERE id_number IS NOT NULL AND BTRIM(id_number) <> '' AND is_active = TRUE;

DROP INDEX IF EXISTS public.idx_masterlist_claimed;
CREATE UNIQUE INDEX IF NOT EXISTS uq_masterlist_claimed_user
    ON public.masterlist_entry (claimed_user_id)
    WHERE claimed_user_id IS NOT NULL;

-- Normalize fields, enforce safe claim state transitions, and keep claimed_at
-- strictly synchronized with claimed_user_id (including ON DELETE SET NULL).
CREATE OR REPLACE FUNCTION public.sync_masterlist_entry_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.university_email := LOWER(BTRIM(NEW.university_email));

    IF NEW.id_number IS NOT NULL THEN
        NEW.id_number := NULLIF(BTRIM(NEW.id_number), '');
    END IF;

    IF NEW.role IS NOT NULL THEN
        NEW.role := LOWER(BTRIM(NEW.role));
    END IF;

    IF NEW.origin IS NOT NULL THEN
        NEW.origin := UPPER(BTRIM(NEW.origin));
    END IF;

    IF NEW.department IS NOT NULL THEN
        NEW.department := NULLIF(BTRIM(NEW.department), '');
    END IF;

    -- Prevent silent reassignment of an already-claimed entry to a different user
    IF TG_OP = 'UPDATE'
       AND OLD.claimed_user_id IS NOT NULL
       AND NEW.claimed_user_id IS NOT NULL
       AND NEW.claimed_user_id <> OLD.claimed_user_id THEN
        RAISE EXCEPTION 'Masterlist entry % is already claimed by another user and must be unclaimed before reassignment.', OLD.entry_id;
    END IF;

    -- Prevent claiming an inactive masterlist entry (while still allowing deactivation of already-claimed rows)
    IF NEW.is_active = FALSE
       AND NEW.claimed_user_id IS NOT NULL
       AND (TG_OP = 'INSERT' OR OLD.claimed_user_id IS NULL) THEN
        RAISE EXCEPTION 'Inactive masterlist entries cannot be claimed.';
    END IF;

    -- Synchronize claimed_at strictly with claimed_user_id transitions
    IF NEW.claimed_user_id IS NULL THEN
        NEW.claimed_at := NULL;
    ELSIF TG_OP = 'INSERT' OR OLD.claimed_user_id IS NULL THEN
        NEW.claimed_at := COALESCE(NEW.claimed_at, CURRENT_TIMESTAMP);
    ELSE
        -- Preserve original claim timestamp across unrelated metadata updates
        NEW.claimed_at := COALESCE(OLD.claimed_at, NEW.claimed_at, CURRENT_TIMESTAMP);
    END IF;

    IF TG_OP = 'UPDATE' THEN
        NEW.updated_at := CURRENT_TIMESTAMP;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_masterlist_entry_sync ON public.masterlist_entry;
CREATE TRIGGER trg_masterlist_entry_sync
BEFORE INSERT OR UPDATE ON public.masterlist_entry
FOR EACH ROW EXECUTE FUNCTION public.sync_masterlist_entry_fields();

ALTER TABLE public.masterlist_entry ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.masterlist_entry FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.masterlist_entry TO service_role;
