-- ============================================================================
-- Seed Document_Folder from existing Document_Type rows + standard folders
-- Run this in Supabase Dashboard -> SQL Editor after 20261201_add_folders_and_archiving.sql
-- ============================================================================

-- 1. Transfer existing Document_Type category folders into Document_Folder
INSERT INTO Document_Folder (
    name,
    description,
    category,
    purpose,
    origin,
    is_system,
    is_archived,
    academic_year,
    archived_at
)
SELECT
    dt.type_name,
    'System category folder for ' || dt.type_name || ' (' || dt.origin::text || ')',
    CASE
        WHEN LOWER(dt.type_name) ~ '(syllabus|tos|thesis|inc|loa|academic|curriculum|teaching|faculty)' THEN 'academic'
        WHEN LOWER(dt.type_name) ~ '(accreditation|aaccup|iso|qa)' THEN 'accreditation'
        WHEN LOWER(dt.type_name) ~ '(budget|financial|voucher|grant|reimbursement)' THEN 'financial'
        ELSE 'administrative'
    END,
    'Official ' || dt.origin::text || ' repository folder for ' || dt.type_name,
    dt.origin,
    TRUE,
    COALESCE(dt.is_archived, FALSE),
    dt.archived_academic_year,
    dt.archived_at
FROM Document_Type dt
WHERE dt.is_active = TRUE
  AND NOT EXISTS (
      SELECT 1
      FROM Document_Folder df
      WHERE LOWER(df.name) = LOWER(dt.type_name)
        AND df.origin = dt.origin
  );

-- 2. Link existing Document_Request rows to their matching Document_Folder (if folder_id is null)
UPDATE Document_Request dr
SET folder_id = df.folder_id
FROM Document_Type dt
JOIN Document_Folder df
  ON LOWER(df.name) = LOWER(dt.type_name)
 AND df.origin = dt.origin
WHERE dr.doc_type_id = dt.doc_type_id
  AND dr.folder_id IS NULL;

-- 3. Backfill is_archived, archived_at, and academic_year on already-archived Document_Request rows
UPDATE Document_Request
SET
    is_archived = TRUE,
    archived_at = COALESCE(archived_at, last_updated_at),
    academic_year = COALESCE(
        academic_year,
        CASE
            WHEN EXTRACT(MONTH FROM submitted_at) >= 8
                THEN EXTRACT(YEAR FROM submitted_at)::int::text || '-' || (EXTRACT(YEAR FROM submitted_at)::int + 1)::text
            ELSE
                (EXTRACT(YEAR FROM submitted_at)::int - 1)::text || '-' || EXTRACT(YEAR FROM submitted_at)::int::text
        END
    )
WHERE (current_status = 'Archived' OR is_deleted = TRUE)
  AND (is_archived = FALSE OR academic_year IS NULL);
