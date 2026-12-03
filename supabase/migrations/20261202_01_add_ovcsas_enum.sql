-- ============================================================================
-- Migration: 20261202_01_add_ovcsas_enum.sql (Transaction 1 of 2)
-- Purpose:   Add 'OVCSAS' to public.user_role_name enum in its own committed
--            transaction before any INSERT references the new enum value.
-- IMPORTANT: Execute and COMMIT this file FIRST before running
--            20261202_02_seed_ovcsas_role_office.sql. PostgreSQL forbids
--            using a newly added enum literal in the same transaction
--            (SQLSTATE 55P04).
-- Note:      Purely additive & idempotent migration.
-- ============================================================================

ALTER TYPE public.user_role_name ADD VALUE IF NOT EXISTS 'OVCSAS';
