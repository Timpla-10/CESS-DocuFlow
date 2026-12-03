-- ============================================================================
-- Migration: 20261202_02_seed_ovcsas_role_office.sql (Transaction 2 of 2)
-- Purpose:   Seed 'OVCSAS' into public.role and public.office lookup tables.
-- Dependency: Requires 20261202_01_add_ovcsas_enum.sql to be committed in a
--             prior transaction, and 'Internal_Review' in public.office_type.
-- Note:      Purely additive & idempotent via ON CONFLICT DO NOTHING using
--            existing UNIQUE constraints on public.role(role_name) and
--            public.office(office_name).
-- ============================================================================

INSERT INTO public.role (role_name)
VALUES ('OVCSAS')
ON CONFLICT (role_name) DO NOTHING;

INSERT INTO public.office (office_name, office_type)
VALUES ('OVCSAS', 'Internal_Review')
ON CONFLICT (office_name) DO NOTHING;
