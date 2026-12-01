-- ============================================================================
-- Migration: Add Document_Folder table & Fiscal Year Archiving support
-- Target: CESS-DocuFlow Supabase PostgreSQL
-- ============================================================================

-- 1. Create Document_Folder table for custom repository folders
CREATE TABLE IF NOT EXISTS Document_Folder (
    folder_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(200) NOT NULL,
    description TEXT,
    category VARCHAR(50) NOT NULL DEFAULT 'general'
        CHECK (category IN ('academic', 'administrative', 'accreditation', 'financial', 'general')),
    purpose TEXT,
    origin document_origin NOT NULL DEFAULT 'CESS',
    is_system BOOLEAN NOT NULL DEFAULT FALSE,
    is_archived BOOLEAN NOT NULL DEFAULT FALSE,
    academic_year VARCHAR(20),
    archived_at TIMESTAMPTZ,
    archived_by UUID REFERENCES "User"(user_id) ON DELETE SET NULL,
    allowed_roles TEXT[],
    created_by UUID REFERENCES "User"(user_id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_folder_origin_archived
    ON Document_Folder(origin, is_archived);
CREATE INDEX IF NOT EXISTS idx_document_folder_created_by
    ON Document_Folder(created_by);

-- 2. Add folder assignment & fiscal-year archiving columns to Document_Request
ALTER TABLE Document_Request
    ADD COLUMN IF NOT EXISTS folder_id UUID REFERENCES Document_Folder(folder_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS academic_year VARCHAR(20),
    ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_doc_folder_id
    ON Document_Request(folder_id);
CREATE INDEX IF NOT EXISTS idx_doc_archived_academic_year
    ON Document_Request(is_archived, academic_year);

-- 3. Add optional archive metadata to Document_Type (category folders)
ALTER TABLE Document_Type
    ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS archived_academic_year VARCHAR(20),
    ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

-- 4. Enable RLS & expose Document_Folder to authenticated users
ALTER TABLE Document_Folder ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON Document_Folder TO authenticated;

DROP POLICY IF EXISTS "Authenticated users can view folders" ON Document_Folder;
CREATE POLICY "Authenticated users can view folders"
    ON Document_Folder FOR SELECT
    TO authenticated
    USING (
        is_secretary_admin()
        OR created_by = (SELECT auth.uid())
        OR allowed_roles IS NULL
        OR EXISTS (
            SELECT 1
            FROM User_Role ur
            JOIN Role r ON r.role_id = ur.role_id
            WHERE ur.user_id = (SELECT auth.uid())
              AND LOWER(r.role_name::text) = ANY(allowed_roles)
        )
    );

DROP POLICY IF EXISTS "Staff and Secretary can create folders" ON Document_Folder;
CREATE POLICY "Staff and Secretary can create folders"
    ON Document_Folder FOR INSERT
    TO authenticated
    WITH CHECK (
        is_secretary_admin()
        OR created_by = (SELECT auth.uid())
    );

DROP POLICY IF EXISTS "Owner or Secretary can update folders" ON Document_Folder;
CREATE POLICY "Owner or Secretary can update folders"
    ON Document_Folder FOR UPDATE
    TO authenticated
    USING (
        is_secretary_admin()
        OR (NOT is_system AND created_by = (SELECT auth.uid()))
    )
    WITH CHECK (
        is_secretary_admin()
        OR (NOT is_system AND created_by = (SELECT auth.uid()))
    );

DROP POLICY IF EXISTS "Owner or Secretary can delete non-system folders" ON Document_Folder;
CREATE POLICY "Owner or Secretary can delete non-system folders"
    ON Document_Folder FOR DELETE
    TO authenticated
    USING (
        NOT is_system
        AND (is_secretary_admin() OR created_by = (SELECT auth.uid()))
    );
