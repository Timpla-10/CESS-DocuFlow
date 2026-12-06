-- ============================================================================
-- Migration: 20261130_create_masterlist_entry.sql
-- Purpose:   Dedicated institutional masterlist storage for automatic account
--            verification during self-registration (PB-02 / PB-43).
--            Separates pre-loaded official roster entries (Unclaimed) from
--            registered user accounts in "User" (Claimed), preventing false
--            409 duplicate errors when whitelisted students/faculty register
--            and supporting automated email + ID number masterlist scanning.
-- Security:  Row Level Security (RLS) enabled with NO anon/authenticated
--            policies; backend accesses strictly via service_role.
-- Note:      Purely additive & idempotent migration. Does not alter or drop
--            any existing tables or rows.
-- ============================================================================

CREATE TABLE IF NOT EXISTS masterlist_entry (
    entry_id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    id_number        VARCHAR(50) DEFAULT NULL,
    university_email VARCHAR(255) UNIQUE NOT NULL,
    full_name        VARCHAR(200) NOT NULL,
    role             VARCHAR(50) NOT NULL DEFAULT 'student',
    origin           VARCHAR(10) NOT NULL DEFAULT 'CESS',
    department       VARCHAR(150) DEFAULT 'CESS',
    academic_term    VARCHAR(80) DEFAULT NULL,
    is_active        BOOLEAN NOT NULL DEFAULT TRUE,
    claimed_user_id  UUID REFERENCES "User"(user_id) ON DELETE SET NULL,
    claimed_at       TIMESTAMPTZ DEFAULT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_masterlist_email CHECK (university_email ~* '^[a-z0-9][a-z0-9._+-]*@msunaawan\.edu\.ph$')
);

CREATE INDEX IF NOT EXISTS idx_masterlist_email_active
    ON masterlist_entry (LOWER(university_email))
    WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_masterlist_id_number_active
    ON masterlist_entry (LOWER(id_number))
    WHERE id_number IS NOT NULL AND is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_masterlist_claimed
    ON masterlist_entry (claimed_user_id);

ALTER TABLE masterlist_entry ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.masterlist_entry TO service_role;
