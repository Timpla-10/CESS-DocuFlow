-- ============================================================================
-- Migration: Add OVCSAS role and office to Supabase enum & lookup tables
-- Target: CESS-DocuFlow Supabase PostgreSQL
-- Note: Purely additive & idempotent migration.
-- ============================================================================

ALTER TYPE user_role_name ADD VALUE IF NOT EXISTS 'OVCSAS';

INSERT INTO Role (role_name)
SELECT 'OVCSAS'
WHERE NOT EXISTS (SELECT 1 FROM Role WHERE role_name = 'OVCSAS');

INSERT INTO Office (office_name, office_type)
SELECT 'OVCSAS', 'Internal_Review'
WHERE NOT EXISTS (SELECT 1 FROM Office WHERE office_name = 'OVCSAS');
