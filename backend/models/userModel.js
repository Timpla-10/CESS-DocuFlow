const supabase = require('../config/database');
const { fromDbRoleName, normalizeOfficeNameAlias } = require('../utils/roles');

/**
 * In-memory fallback store for user ID numbers when "User".id_number
 * has not yet been migrated in Supabase.
 */
const USER_ID_NUMBERS = new Map();
/**
 * In-memory fallback store for profile media (`avatar_url` / `signature_url`)
 * when those optional columns have not yet been migrated on "User".
 */
const USER_MEDIA_FALLBACK = new Map();
/**
 * Bounded negative-lookup cache (`userId -> checkedAtMs`) so users whose
 * `id_number` is legitimately NULL do not trigger repeated Supabase Auth
 * Admin HTTP calls (`getUserById` / `listUsers`) on every request.
 */
const AUTH_ID_NEGATIVE_CACHE = new Map();
const AUTH_ID_NEGATIVE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const inflightSingleAuthLookups = new Map(); // userId -> Promise<string>
let inflightBulkAuthLookup = null;
let inflightFindAllFull = null;
let inflightFindAllLite = null;
let liteSelectMissingIdColumn = false;

function isNegativeAuthLookupFresh(userId, now = Date.now()) {
  const checkedAt = AUTH_ID_NEGATIVE_CACHE.get(userId);
  if (!checkedAt) return false;
  if (now - checkedAt < AUTH_ID_NEGATIVE_TTL_MS) return true;
  AUTH_ID_NEGATIVE_CACHE.delete(userId);
  return false;
}

function isMissingColumnError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    /column .* does not exist/i.test(msg) ||
    /could not find the .* column/i.test(msg)
  );
}

function extractAuthMetadataIdNumber(authUser) {
  if (!authUser || !authUser.user_metadata) return '';
  const raw = authUser.user_metadata.idNumber ?? authUser.user_metadata.id_number ?? '';
  return String(raw || '').trim().slice(0, 50);
}

async function hydrateSingleUserIdNumberFromAuth(user) {
  if (!user || user.idNumber) return user;
  if (isNegativeAuthLookupFresh(user.id)) return user;
  if (typeof supabase.auth?.admin?.getUserById !== 'function') return user;

  let lookupPromise = inflightSingleAuthLookups.get(user.id);
  if (!lookupPromise) {
    lookupPromise = (async () => {
      try {
        const { data, error } = await supabase.auth.admin.getUserById(user.id);
        if (error) return '';
        const metaId = data?.user ? extractAuthMetadataIdNumber(data.user) : '';
        if (metaId) {
          USER_ID_NUMBERS.set(user.id, metaId);
          AUTH_ID_NEGATIVE_CACHE.delete(user.id);
          return metaId;
        }
        // Cache negative result with TTL so subsequent requests skip Auth Admin RTT
        AUTH_ID_NEGATIVE_CACHE.set(user.id, Date.now());
        return '';
      } catch {
        // Best-effort fallback when "User".id_number is not yet migrated or populated
        return '';
      } finally {
        inflightSingleAuthLookups.delete(user.id);
      }
    })();
    inflightSingleAuthLookups.set(user.id, lookupPromise);
  }

  const metaId = await lookupPromise;
  if (metaId) {
    user.idNumber = metaId;
    user.id_number = metaId;
  }

  return user;
}

async function hydrateUsersIdNumbersFromAuth(users) {
  if (!Array.isArray(users) || users.length === 0) return users;
  const now = Date.now();
  const missing = users.filter((u) => u && !u.idNumber && !isNegativeAuthLookupFresh(u.id, now));
  if (missing.length === 0) return users;
  if (typeof supabase.auth?.admin?.listUsers !== 'function') return users;

  // Deduplicate concurrent listUsers() calls across parallel requests
  if (!inflightBulkAuthLookup) {
    inflightBulkAuthLookup = (async () => {
      const resolvedMap = new Map();
      const perPage = 200;
      const maxPages = 50;
      let completedAllPages = false;
      try {
        for (let page = 1; page <= maxPages; page += 1) {
          const { data: usersList, error } = await supabase.auth.admin.listUsers({
            page,
            perPage,
          });
          if (error) break;
          const batch = usersList?.users || [];
          for (const authUser of batch) {
            const metaId = extractAuthMetadataIdNumber(authUser);
            resolvedMap.set(authUser.id, metaId);
            if (metaId) {
              USER_ID_NUMBERS.set(authUser.id, metaId);
              AUTH_ID_NEGATIVE_CACHE.delete(authUser.id);
            } else {
              AUTH_ID_NEGATIVE_CACHE.set(authUser.id, Date.now());
            }
          }
          if (batch.length < perPage || usersList?.nextPage === null) {
            completedAllPages = true;
            break;
          }
        }
      } catch {
        // Best-effort fallback; never fail directory queries if Auth metadata lookup is unavailable
      } finally {
        inflightBulkAuthLookup = null;
      }
      return { resolvedMap, completedAllPages };
    })();
  }

  const { resolvedMap, completedAllPages } = await inflightBulkAuthLookup;
  const checkedAt = Date.now();
  for (const target of missing) {
    const metaId = resolvedMap.get(target.id) || USER_ID_NUMBERS.get(target.id) || '';
    if (metaId) {
      target.idNumber = metaId;
      target.id_number = metaId;
    } else if (completedAllPages) {
      AUTH_ID_NEGATIVE_CACHE.set(target.id, checkedAt);
    }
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

  const mediaFallback = USER_MEDIA_FALLBACK.get(row.user_id);
  const resolvedAvatarUrl =
    mediaFallback && Object.prototype.hasOwnProperty.call(mediaFallback, 'avatar_url')
      ? mediaFallback.avatar_url
      : row.avatar_url || null;
  const resolvedSignatureUrl =
    mediaFallback && Object.prototype.hasOwnProperty.call(mediaFallback, 'signature_url')
      ? mediaFallback.signature_url
      : row.signature_url || null;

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
    avatarUrl: resolvedAvatarUrl,
    avatar_url: resolvedAvatarUrl,
    signatureUrl: resolvedSignatureUrl,
    signature_url: resolvedSignatureUrl,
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

const USER_LITE_SELECT = `
  user_id,
  university_email,
  first_name,
  last_name,
  department_or_office,
  account_status,
  is_whitelisted,
  id_number,
  created_at,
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

function cloneUserRecord(u) {
  if (!u) return u;
  return {
    ...u,
    officeIds: Array.isArray(u.officeIds) ? [...u.officeIds] : [],
    officeNames: Array.isArray(u.officeNames) ? [...u.officeNames] : [],
  };
}

const UserModel = {
  _normalizeUserRow: normalizeUserRow,
  _hydrateSingleUserIdNumberFromAuth: hydrateSingleUserIdNumberFromAuth,

  invalidateCache(userId = null) {
    inflightFindAllFull = null;
    inflightFindAllLite = null;
    if (userId) {
      AUTH_ID_NEGATIVE_CACHE.delete(userId);
      inflightSingleAuthLookups.delete(userId);
    }
  },

  setCachedIdNumber(userId, idNumber) {
    if (!userId) return;
    const clean = String(idNumber || '').trim().slice(0, 50);
    AUTH_ID_NEGATIVE_CACHE.delete(userId);
    inflightFindAllFull = null;
    inflightFindAllLite = null;
    if (clean) {
      USER_ID_NUMBERS.set(userId, clean);
    } else {
      USER_ID_NUMBERS.delete(userId);
    }
  },

  _resetIdNumberCache() {
    USER_ID_NUMBERS.clear();
    USER_MEDIA_FALLBACK.clear();
    AUTH_ID_NEGATIVE_CACHE.clear();
    inflightSingleAuthLookups.clear();
    inflightBulkAuthLookup = null;
    inflightFindAllFull = null;
    inflightFindAllLite = null;
    liteSelectMissingIdColumn = false;
  },

  async updateProfileMedia(userId, media = {}) {
    if (!userId) {
      const err = new Error('userId is required.');
      err.status = 400;
      throw err;
    }

    const patch = { updated_at: new Date().toISOString() };
    const hasAvatar = Object.prototype.hasOwnProperty.call(media, 'avatar_url');
    const hasSignature = Object.prototype.hasOwnProperty.call(media, 'signature_url');
    if (hasAvatar) patch.avatar_url = media.avatar_url;
    if (hasSignature) patch.signature_url = media.signature_url;

    const { error } = await supabase
      .from('User')
      .update(patch)
      .eq('user_id', userId);

    if (error) {
      if (isMissingColumnError(error)) {
        const existingFallback = USER_MEDIA_FALLBACK.get(userId) || {};
        if (hasAvatar) existingFallback.avatar_url = media.avatar_url;
        if (hasSignature) existingFallback.signature_url = media.signature_url;
        USER_MEDIA_FALLBACK.set(userId, existingFallback);
      } else {
        throw error;
      }
    } else {
      const existingFallback = USER_MEDIA_FALLBACK.get(userId);
      if (existingFallback) {
        if (hasAvatar) delete existingFallback.avatar_url;
        if (hasSignature) delete existingFallback.signature_url;
        if (Object.keys(existingFallback).length === 0) {
          USER_MEDIA_FALLBACK.delete(userId);
        }
      }
    }

    inflightFindAllFull = null;
    inflightFindAllLite = null;
    return this.findById(userId);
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

  async findAll(options = {}) {
    const useLite = Boolean(options && options.lite && !liteSelectMissingIdColumn);

    // If a full findAll() is already in flight, both full and lite callers can safely share it.
    if (inflightFindAllFull) {
      const shared = await inflightFindAllFull;
      return shared.map(cloneUserRecord);
    }
    if (useLite && inflightFindAllLite) {
      const shared = await inflightFindAllLite;
      return shared.map(cloneUserRecord);
    }

    const runQuery = (async () => {
      try {
        let selectStr = useLite ? USER_LITE_SELECT : USER_SELECT;
        let { data, error } = await supabase
          .from('User')
          .select(selectStr)
          .order('created_at', { ascending: true });

        if (error && useLite && isMissingColumnError(error)) {
          liteSelectMissingIdColumn = true;
          ({ data, error } = await supabase
            .from('User')
            .select(USER_SELECT)
            .order('created_at', { ascending: true }));
        }
        if (error) throw error;
        const normalized = (data || []).map(normalizeUserRow);
        return await hydrateUsersIdNumbersFromAuth(normalized);
      } finally {
        if (useLite) {
          if (inflightFindAllLite === runQuery) inflightFindAllLite = null;
        } else {
          if (inflightFindAllFull === runQuery) inflightFindAllFull = null;
        }
      }
    })();

    if (useLite) {
      inflightFindAllLite = runQuery;
    } else {
      inflightFindAllFull = runQuery;
    }

    const result = await runQuery;
    return result.map(cloneUserRecord);
  },

  async getRoleIdByName(dbRoleName) {
    if (!dbRoleName) return null;
    const { data, error } = await supabase
      .from('role')
      .select('role_id')
      .eq('role_name', dbRoleName)
      .maybeSingle();
    if (error) throw error;
    if (data?.role_id) return data.role_id;

    // Case-insensitive fallback if role_name casing differs across environments
    const escaped = String(dbRoleName).trim().replace(/[\\%_]/g, '\\$&');
    const query = supabase.from('role').select('role_id');
    if (typeof query?.ilike === 'function') {
      const { data: ilikeData, error: ilikeErr } = await query
        .ilike('role_name', escaped)
        .maybeSingle();
      if (!ilikeErr && ilikeData?.role_id) return ilikeData.role_id;
    }
    return null;
  },

  async getOfficeIdByName(officeName) {
    if (!officeName) return null;
    const rawName = String(officeName).trim();
    const canonical = normalizeOfficeNameAlias(rawName);
    const aliasGroups = {
      'College Secretary': ['College Secretary', 'Office of the College Secretary', 'Secretary'],
      'Department Chairperson': ['Department Chairperson', 'Dept_Chairperson', 'Dept Chairperson', 'Chairperson'],
      'IDS Principal': ['IDS Principal', 'Principal'],
      'College Dean': ['College Dean', 'Office of the College Dean', 'Dean'],
      OVCAA: ['OVCAA', 'Office of the Vice Chancellor for Academic Affairs'],
      VCAF: ['VCAF', 'OVCAF', 'VCAF / Finance'],
      OVCSAS: ['OVCSAS'],
      'Office of the Chancellor': ['Office of the Chancellor', 'Chancellor'],
    };
    const candidates = Array.from(
      new Set([
        rawName,
        ...(canonical ? [canonical] : []),
        ...(canonical && aliasGroups[canonical] ? aliasGroups[canonical] : []),
      ])
    );

    for (const candidate of candidates) {
      const { data, error } = await supabase
        .from('office')
        .select('office_id')
        .eq('office_name', candidate)
        .maybeSingle();
      if (error) throw error;
      if (data?.office_id) return data.office_id;
    }

    // Fallback: case-insensitive / alias scan of the office lookup table
    if (canonical) {
      const { data: allOffices, error: listErr } = await supabase
        .from('office')
        .select('office_id, office_name');
      if (!listErr && Array.isArray(allOffices)) {
        const matched = allOffices.find(
          (row) => normalizeOfficeNameAlias(row?.office_name) === canonical
        );
        if (matched?.office_id) return matched.office_id;
      }
    }
    return null;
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
    inflightFindAllFull = null;
    inflightFindAllLite = null;
    return this.findById(id);
  },
};

module.exports = UserModel;
