const crypto = require('crypto');
const supabase = require('../config/database');
const { getRoleLabel, normalizeRoleAlias, resolveOriginForRole } = require('../utils/roles');

const TABLE = 'masterlist_entry';

/**
 * Runtime fallback store used automatically when `masterlist_entry` has not yet
 * been migrated in Supabase (PostgreSQL 42P01 / PostgREST PGRST205).
 */
const fallbackByEmail = new Map(); // lowercase email -> raw row

function isMissingTableError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    /relation .* does not exist/i.test(msg) ||
    /could not find the table/i.test(msg)
  );
}

function escapeIlikePattern(value) {
  return String(value || '').replace(/[\\%_]/g, '\\$&');
}

function normalizeEntry(row) {
  if (!row) return null;
  const email = String(row.university_email || row.email || '').trim().toLowerCase();
  const role = normalizeRoleAlias(row.role) || 'student';
  const origin = resolveOriginForRole(role, row.origin, { strict: false });
  const idNumber = String(row.id_number ?? row.idNumber ?? '').trim();
  const isActive = row.is_active !== false;
  const claimedUserId = row.claimed_user_id || null;
  const claimedAt = row.claimed_at || null;
  const isClaimed = Boolean(claimedUserId || claimedAt);

  return {
    id: row.entry_id || row.id,
    entry_id: row.entry_id || row.id,
    idNumber,
    id_number: idNumber,
    name: row.full_name || row.name || email,
    full_name: row.full_name || row.name || email,
    email,
    university_email: email,
    role,
    origin,
    roleLabel: getRoleLabel(role, origin),
    department: row.department || 'CESS',
    position: getRoleLabel(role, origin),
    academicTerm: row.academic_term || null,
    academic_term: row.academic_term || null,
    term: row.academic_term || null,
    is_active: isActive,
    is_whitelisted: isActive,
    active: isActive,
    claimedUserId,
    claimed_user_id: claimedUserId,
    claimedAt,
    claimed_at: claimedAt,
    isClaimed,
    registrationStatus: isClaimed ? 'Registered' : 'Unclaimed',
    created_at: row.created_at || null,
    updated_at: row.updated_at || row.created_at || null,
  };
}

const MasterlistModel = {
  TABLE,
  isMissingTableError,

  _resetFallbackStore() {
    fallbackByEmail.clear();
  },

  async findAll({ includeInactive = false } = {}) {
    let query = supabase
      .from(TABLE)
      .select('*')
      .order('created_at', { ascending: true });

    if (!includeInactive) {
      query = query.eq('is_active', true);
    }

    const { data, error } = await query;
    if (error) {
      if (isMissingTableError(error)) {
        const rows = Array.from(fallbackByEmail.values());
        return rows
          .filter((r) => includeInactive || r.is_active !== false)
          .map(normalizeEntry);
      }
      throw error;
    }

    return (data || []).map(normalizeEntry);
  },

  async findById(entryId) {
    if (!entryId) return null;
    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .eq('entry_id', entryId)
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        const found = Array.from(fallbackByEmail.values()).find((r) => r.entry_id === entryId);
        return normalizeEntry(found || null);
      }
      throw error;
    }

    const row = Array.isArray(data) ? data[0] || null : data;
    return normalizeEntry(row);
  },

  async findByEmail(email, { includeInactive = false } = {}) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail) return null;

    let query = supabase
      .from(TABLE)
      .select('*')
      .ilike('university_email', escapeIlikePattern(cleanEmail));

    if (!includeInactive) {
      query = query.eq('is_active', true);
    }

    const { data, error } = await query.maybeSingle();
    if (error) {
      if (isMissingTableError(error)) {
        const found = fallbackByEmail.get(cleanEmail) || null;
        if (!found) return null;
        if (!includeInactive && found.is_active === false) return null;
        return normalizeEntry(found);
      }
      throw error;
    }

    const row = Array.isArray(data) ? data[0] || null : data;
    if (!row && fallbackByEmail.has(cleanEmail)) {
      const fb = fallbackByEmail.get(cleanEmail);
      if (fb && (includeInactive || fb.is_active !== false)) return normalizeEntry(fb);
    }
    return normalizeEntry(row);
  },

  async findByIdNumber(idNumber, { includeInactive = false } = {}) {
    const cleanId = String(idNumber || '').trim();
    if (!cleanId) return null;

    let query = supabase
      .from(TABLE)
      .select('*')
      .ilike('id_number', escapeIlikePattern(cleanId));

    if (!includeInactive) {
      query = query.eq('is_active', true);
    }

    const { data, error } = await query.maybeSingle();
    if (error) {
      if (isMissingTableError(error)) {
        const needle = cleanId.toLowerCase();
        const found = Array.from(fallbackByEmail.values()).find(
          (r) =>
            (includeInactive || r.is_active !== false) &&
            String(r.id_number || '').trim().toLowerCase() === needle
        );
        return normalizeEntry(found || null);
      }
      throw error;
    }

    const row = Array.isArray(data) ? data[0] || null : data;
    if (!row) {
      const needle = cleanId.toLowerCase();
      const fb = Array.from(fallbackByEmail.values()).find(
        (r) =>
          (includeInactive || r.is_active !== false) &&
          String(r.id_number || '').trim().toLowerCase() === needle
      );
      if (fb) return normalizeEntry(fb);
    }
    return normalizeEntry(row);
  },

  async upsertEntry({
    email,
    name,
    idNumber = null,
    role = 'student',
    origin = 'CESS',
    department = 'CESS',
    academicTerm = null,
    claimedUserId = undefined,
    claimedAt = undefined,
    isActive = true,
  }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanName = String(name || cleanEmail).trim().slice(0, 200);
    const cleanIdNumber = idNumber !== undefined && idNumber !== null && String(idNumber).trim()
      ? String(idNumber).trim().slice(0, 50)
      : null;
    const cleanRole = normalizeRoleAlias(role) || 'student';
    const hasExplicitOrigin = origin !== undefined && origin !== null && String(origin).trim() !== '';
    const cleanOrigin = resolveOriginForRole(cleanRole, origin, { strict: hasExplicitOrigin });
    const cleanDept = String(department || 'CESS').trim().slice(0, 150);
    const cleanTerm = academicTerm ? String(academicTerm).trim().slice(0, 80) : null;
    const nowIso = new Date().toISOString();

    const existing = await this.findByEmail(cleanEmail, { includeInactive: true });

    const record = {
      entry_id: existing?.entry_id || crypto.randomUUID(),
      university_email: cleanEmail,
      full_name: cleanName,
      id_number: cleanIdNumber ?? existing?.idNumber ?? null,
      role: cleanRole,
      origin: cleanOrigin,
      department: cleanDept,
      academic_term: cleanTerm ?? existing?.academicTerm ?? null,
      is_active: Boolean(isActive),
      claimed_user_id: claimedUserId !== undefined ? claimedUserId : (existing?.claimedUserId || null),
      claimed_at: claimedAt !== undefined ? claimedAt : (existing?.claimedAt || null),
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    const { data, error } = await supabase
      .from(TABLE)
      .upsert(record, { onConflict: 'university_email' })
      .select('*')
      .single();

    if (error) {
      if (isMissingTableError(error)) {
        fallbackByEmail.set(cleanEmail, { ...record });
        return normalizeEntry(record);
      }
      throw error;
    }

    const savedRow =
      data && !Array.isArray(data) && (data.entry_id || data.university_email) ? data : record;
    fallbackByEmail.set(cleanEmail, { ...savedRow });
    return normalizeEntry(savedRow);
  },

  async markClaimed(entryId, userId) {
    if (!entryId || !userId) return null;
    const nowIso = new Date().toISOString();

    const { data, error } = await supabase
      .from(TABLE)
      .update({
        claimed_user_id: userId,
        claimed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('entry_id', entryId)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        for (const [emailKey, row] of fallbackByEmail.entries()) {
          if (row.entry_id === entryId) {
            const updated = {
              ...row,
              claimed_user_id: userId,
              claimed_at: nowIso,
              updated_at: nowIso,
            };
            fallbackByEmail.set(emailKey, updated);
            return normalizeEntry(updated);
          }
        }
        return null;
      }
      throw error;
    }

    if (data?.university_email) {
      fallbackByEmail.set(String(data.university_email).toLowerCase(), { ...data });
    }
    return normalizeEntry(data);
  },

  async clearClaimedByUserId(userId) {
    if (!userId) return 0;
    const nowIso = new Date().toISOString();

    const { data, error } = await supabase
      .from(TABLE)
      .update({
        claimed_user_id: null,
        claimed_at: null,
        updated_at: nowIso,
      })
      .eq('claimed_user_id', userId)
      .select('*');

    if (error) {
      if (isMissingTableError(error)) {
        let cleared = 0;
        for (const [emailKey, row] of fallbackByEmail.entries()) {
          if (row.claimed_user_id === userId) {
            fallbackByEmail.set(emailKey, {
              ...row,
              claimed_user_id: null,
              claimed_at: null,
              updated_at: nowIso,
            });
            cleared += 1;
          }
        }
        return cleared;
      }
      throw error;
    }

    const rows = Array.isArray(data) ? data : data ? [data] : [];
    for (const row of rows) {
      if (row?.university_email) {
        fallbackByEmail.set(String(row.university_email).toLowerCase(), { ...row });
      }
    }
    return rows.length;
  },

  async deactivateByIdOrEmail(idOrEmail) {
    if (!idOrEmail) return null;
    const target = String(idOrEmail).trim();
    const isEmail = target.includes('@');
    const existing = isEmail
      ? await this.findByEmail(target, { includeInactive: true })
      : (await this.findById(target)) || (await this.findByClaimedUserId(target));

    if (!existing) return null;
    const nowIso = new Date().toISOString();

    const { data, error } = await supabase
      .from(TABLE)
      .update({ is_active: false, updated_at: nowIso })
      .eq('entry_id', existing.entry_id)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        const key = existing.email.toLowerCase();
        const row = fallbackByEmail.get(key);
        if (row) {
          const updated = { ...row, is_active: false, updated_at: nowIso };
          fallbackByEmail.set(key, updated);
          return normalizeEntry(updated);
        }
        return null;
      }
      throw error;
    }

    if (data?.university_email) {
      fallbackByEmail.set(String(data.university_email).toLowerCase(), { ...data });
    }
    return normalizeEntry(data || { ...existing, is_active: false, updated_at: nowIso });
  },

  async findByClaimedUserId(userId) {
    if (!userId) return null;
    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .eq('claimed_user_id', userId)
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        const found = Array.from(fallbackByEmail.values()).find((r) => r.claimed_user_id === userId);
        return normalizeEntry(found || null);
      }
      throw error;
    }
    return normalizeEntry(data);
  },

  /**
   * Scans the official institutional masterlist to verify a registering applicant.
   * Matches strictly by institutional email and cross-checks ID number when provided.
   */
  async scanApplicant({ email, idNumber = '' } = {}) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanIdNumber = String(idNumber || '').trim();

    const byEmail = cleanEmail ? await this.findByEmail(cleanEmail, { includeInactive: false }) : null;
    const byId = cleanIdNumber ? await this.findByIdNumber(cleanIdNumber, { includeInactive: false }) : null;

    if (byEmail) {
      if (
        cleanIdNumber &&
        byEmail.idNumber &&
        cleanIdNumber.toLowerCase() !== byEmail.idNumber.toLowerCase()
      ) {
        return {
          matched: false,
          reason: 'id_mismatch',
          source: 'masterlist',
          entry: byEmail,
        };
      }
      if (byId && byId.email.toLowerCase() !== cleanEmail) {
        return {
          matched: false,
          reason: 'email_id_conflict',
          source: 'masterlist',
          entry: byId,
        };
      }
      return {
        matched: true,
        reason: 'verified',
        source: 'masterlist',
        entry: byEmail,
      };
    }

    if (byId) {
      return {
        matched: false,
        reason: 'email_id_conflict',
        source: 'masterlist',
        entry: byId,
      };
    }

    return {
      matched: false,
      reason: 'not_found',
      source: 'masterlist',
      entry: null,
    };
  },
};

module.exports = MasterlistModel;
