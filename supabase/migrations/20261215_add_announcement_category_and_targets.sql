-- ============================================================================
-- Migration: 20261215_add_announcement_category_and_targets.sql
-- Purpose:   Support custom typable announcement categories (`category`) and
--            explicit registered faculty recipient targeting (`target_user_ids`
--            and `target_user_names`) when `target_audience = 'selected_faculty'`.
-- Note:      Purely additive & idempotent migration. Does not alter or drop
--            any existing columns or data.
-- ============================================================================

ALTER TABLE announcement
    ADD COLUMN IF NOT EXISTS category VARCHAR(100),
    ADD COLUMN IF NOT EXISTS target_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS target_user_names JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Backfill `category` on existing announcement rows from `kind`
UPDATE announcement
SET category = CASE
    WHEN LOWER(COALESCE(kind, 'notice')) = 'minutes' THEN 'Approved Minutes of Meeting'
    ELSE 'Official College Notice'
END
WHERE category IS NULL OR BTRIM(category) = '';
