-- ============================================================================
-- Migration: 20261130_add_user_id_number.sql
-- Purpose:   Persist institutional student/faculty/staff ID numbers on "User"
--            from registration, whitelist import, and Secretary account edits
--            so User Management and Directory endpoints return idNumber
--            durably across Vercel Serverless cold starts.
-- Note:      Purely additive & idempotent migration. Does not alter or drop
--            any existing columns, constraints, or user records.
-- ============================================================================

ALTER TABLE "User"
    ADD COLUMN IF NOT EXISTS id_number VARCHAR(50) DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_user_id_number
    ON "User" (id_number)
    WHERE id_number IS NOT NULL;
