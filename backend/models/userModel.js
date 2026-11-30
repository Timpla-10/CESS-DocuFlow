const supabase = require('../config/database');
const { fromDbRoleName } = require('../utils/roles');

/**
 * In-memory fallback store for user ID numbers when "User".id_number
 * has not yet been migrated in Supabase.
 */
const USER_ID_NUMBERS = new Map();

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
    return normalizeUserRow(data);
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
    return normalizeUserRow(data);
  },

  async findAll() {
    const { data, error } = await supabase
      .from('User')
      .select(USER_SELECT)
      .order('created_at', { ascending: true });
    if (error) throw error;
    return (data || []).map(normalizeUserRow);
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
