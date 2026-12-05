const supabase = require('../config/database');
const { fromDbRoleName } = require('../utils/roles');

/**
 * In-memory fallback store for user ID numbers when "User".id_number
 * has not yet been migrated in Supabase.
 */
const USER_ID_NUMBERS = new Map();

function extractAuthMetadataIdNumber(authUser) {
  if (!authUser || !authUser.user_metadata) return '';
  const raw = authUser.user_metadata.idNumber ?? authUser.user_metadata.id_number ?? '';
  return String(raw || '').trim().slice(0, 50);
}

async function hydrateSingleUserIdNumberFromAuth(user) {
  if (!user || user.idNumber) return user;
  if (typeof supabase.auth?.admin?.getUserById !== 'function') return user;

  try {
    const { data, error } = await supabase.auth.admin.getUserById(user.id);
    if (error || !data?.user) return user;
    const metaId = extractAuthMetadataIdNumber(data.user);
    if (metaId) {
      USER_ID_NUMBERS.set(user.id, metaId);
      user.idNumber = metaId;
      user.id_number = metaId;
    }
  } catch {
    // Best-effort fallback when "User".id_number is not yet migrated or populated
  }

  return user;
}

async function hydrateUsersIdNumbersFromAuth(users) {
  if (!Array.isArray(users) || users.length === 0) return users;
  const missing = users.filter((u) => u && !u.idNumber);
  if (missing.length === 0) return users;
  if (typeof supabase.auth?.admin?.listUsers !== 'function') return users;

  try {
    const missingById = new Map(missing.map((u) => [u.id, u]));
    const perPage = 200;
    const maxPages = 50;
    for (let page = 1; page <= maxPages && missingById.size > 0; page += 1) {
      const { data: usersList, error } = await supabase.auth.admin.listUsers({
        page,
        perPage,
      });
      if (error) break;
      const batch = usersList?.users || [];
      for (const authUser of batch) {
        const target = missingById.get(authUser.id);
        if (!target) continue;
        const metaId = extractAuthMetadataIdNumber(authUser);
        if (metaId) {
          USER_ID_NUMBERS.set(target.id, metaId);
          target.idNumber = metaId;
          target.id_number = metaId;
        }
        missingById.delete(authUser.id);
      }
      if (batch.length < perPage || usersList?.nextPage === null) break;
    }
  } catch {
    // Best-effort fallback; never fail directory queries if Auth metadata lookup is unavailable
  }

  return users;
}

/**
 * Formats a raw `"User"` row + `user_role` + `user_office` into the unified profile object
 */
function normalizeUserRow(row) {
  if (!row) return null;

  const userRoles = Array.isArray(row.user_role) ? row.user_role : [];
  const primaryDbRole = userRoles[0]?.role?.role_name || 'Student';
  const { role, origin, roleLabel } = fromDbRoleName(primaryDbRole);

  const userOffices = Array.isArray(row.user_office) ? row.user_office : [];
  const officeIds = userOffices.map((uo) => uo.office_id).filter(Boolean);
  const officeNames = userOffices.map((uo) => uo.office?.office_name).filter(Boolean);

  const fullName = `${row.first_name || ''} ${row.last_name || ''}`.trim();
  const resolvedIdNumber = String(
    row.id_number ?? row.idNumber ?? USER_ID_NUMBERS.get(row.user_id) ?? ''
  ).trim();

  return {
    id: row.user_id,
    user_id: row.user_id,
    idNumber: resolvedIdNumber,
    id_number: resolvedIdNumber,
    name: fullName || row.university_email,
    first_name: row.first_name,
    last_name: row.last_name,
    email: row.university_email,
    role,
    dbRoleName: primaryDbRole,
    origin,
    roleLabel,
    department: row.department_or_office || 'CESS',
    position: roleLabel,
    account_status: row.account_status,
    is_whitelisted: row.is_whitelisted,
    active: row.account_status === 'Active' && row.is_whitelisted === true,
    officeIds,
    officeNames,
    avatarUrl: row.avatar_url || null,
    avatar_url: row.avatar_url || null,
    signatureUrl: row.signature_url || null,
    signature_url: row.signature_url || null,
    created_at: row.created_at,
  };
}

const USER_SELECT = `
  *,
  user_role (
    role_id,
    role (
      role_id,
      role_name
    )
  ),
  user_office (
    office_id,
    office (
      office_id,
      office_name,
      office_type
    )
  )
`;

const UserModel = {
  setCachedIdNumber(userId, idNumber) {
    if (!userId) return;
    const clean = String(idNumber || '').trim().slice(0, 50);
    if (clean) {
      USER_ID_NUMBERS.set(userId, clean);
    } else {
      USER_ID_NUMBERS.delete(userId);
    }
  },

  _resetIdNumberCache() {
    USER_ID_NUMBERS.clear();
  },

  async findById(id) {
    const { data, error } = await supabase
      .from('User')
      .select(USER_SELECT)
      .eq('user_id', id)
      .maybeSingle();
    if (error) throw error;
    return hydrateSingleUserIdNumberFromAuth(normalizeUserRow(data));
  },

  async findByEmail(email) {
    const cleanEmail = email.trim().toLowerCase();
    const escapedEmail = cleanEmail.replace(/[\\%_]/g, '\\$&');
    const { data, error } = await supabase
      .from('User')
      .select(USER_SELECT)
      .ilike('university_email', escapedEmail)
      .maybeSingle();
    if (error) throw error;
    return hydrateSingleUserIdNumberFromAuth(normalizeUserRow(data));
  },

  /**
   * Case-insensitive institutional ID number lookup (supports DevOps's unique
   * `uq_user_id_number_lower` constraint + pre-migration in-memory cache fallback).
   */
  async findByIdNumber(idNumber) {
    const clean = String(idNumber || '').trim();
    if (!clean) return null;

    const escaped = clean.replace(/[\\%_]/g, '\\$&');
    try {
      const { data, error } = await supabase
        .from('User')
        .select(USER_SELECT)
        .ilike('id_number', escaped)
        .maybeSingle();

      if (!error && data) {
        return hydrateSingleUserIdNumberFromAuth(normalizeUserRow(data));
      }
      if (error) {
        const code = String(error.code || '').toUpperCase();
        const msg = String(error.message || '');
        const isMissingCol =
          code === '42703' ||
          code === 'PGRST204' ||
          /column .* does not exist/i.test(msg) ||
          /could not find the .* column/i.test(msg);
        if (!isMissingCol) {
          throw error;
        }
      }
    } catch (err) {
      const code = String(err?.code || '').toUpperCase();
      const msg = String(err?.message || '');
      const isMissingCol =
        code === '42703' ||
        code === 'PGRST204' ||
        /column .* does not exist/i.test(msg) ||
        /could not find the .* column/i.test(msg);
      if (!isMissingCol) throw err;
    }

    // Fallback check against in-memory ID cache when pre-migration or stubbed
    const needle = clean.toLowerCase();
    for (const [cachedUserId, cachedId] of USER_ID_NUMBERS.entries()) {
      if (String(cachedId || '').trim().toLowerCase() === needle) {
        try {
          const found = await this.findById(cachedUserId);
          if (found) return found;
        } catch {
          // Ignore stale cached ID
        }
      }
    }

    return null;
  },

  async findAll() {
    const { data, error } = await supabase
      .from('User')
      .select(USER_SELECT)
      .order('created_at', { ascending: true });
    if (error) throw error;
    const normalized = (data || []).map(normalizeUserRow);
    return hydrateUsersIdNumbersFromAuth(normalized);
  },

  async getRoleIdByName(dbRoleName) {
    const { data, error } = await supabase
      .from('role')
      .select('role_id')
      .eq('role_name', dbRoleName)
      .maybeSingle();
    if (error) throw error;
    return data?.role_id || null;
  },

  async getOfficeIdByName(officeName) {
    if (!officeName) return null;
    const { data, error } = await supabase
      .from('office')
      .select('office_id')
      .eq('office_name', officeName)
      .maybeSingle();
    if (error) throw error;
    return data?.office_id || null;
  },

  // --- Whitelist Queries (Backed by "User" table with is_whitelisted = true) ---
  async getAllWhitelist() {
    const all = await this.findAll();
    return all.filter((u) => u.is_whitelisted);
  },

  async findWhitelistByEmail(email) {
    const user = await this.findByEmail(email);
    if (user && user.is_whitelisted) return user;
    return null;
  },

  // --- Pending Registrations Queries (Backed by "User" with account_status = 'Pending_Verification') ---
  async getAllPendingRegistrations() {
    const all = await this.findAll();
    return all.filter((u) => u.account_status === 'Pending_Verification');
  },

  async findPendingByEmail(email) {
    const user = await this.findByEmail(email);
    if (user && user.account_status === 'Pending_Verification') return user;
    return null;
  },

  async findPendingById(id) {
    const user = await this.findById(id);
    if (user) return user;
    return null;
  },

  async revokeUserOffices(userId) {
    const { error } = await supabase.from('user_office').delete().eq('user_id', userId);
    if (error) throw error;
    return true;
  },

  async deleteWhitelistById(id) {
    const existing = await this.findById(id);
    if (!existing) {
      const err = new Error('Whitelist user record not found.');
      err.status = 404;
      throw err;
    }

    const { error } = await supabase
      .from('User')
      .update({
        is_whitelisted: false,
        account_status: 'Inactive',
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', id);
    if (error) throw error;

    await this.revokeUserOffices(id);
    return this.findById(id);
  },
};

module.exports = UserModel;
