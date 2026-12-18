const crypto = require('crypto');
const supabase = require('../config/database');
const { isProductionRuntime } = require('../config/server');
const UserModel = require('../models/userModel');
const SessionModel = require('../models/sessionModel');
const MasterlistModel = require('../models/masterlistModel');
const EmailService = require('./emailService');
const {
  ROLES,
  ALL_ROLES,
  ROLE_TO_OFFICE_NAME,
  ORIGIN_LABELS,
  REGISTRATION_DEPARTMENT_OPTIONS,
  normalizeRoleAlias,
  normalizeOriginInput,
  resolveOriginForRole,
  resolveDepartmentForRole,
  getRegistrationRoleCatalog,
  toDbRoleName,
  getRoleLabel,
  isInstitutionalEmail,
  getDefaultRouteForRole,
  canPerformAction,
} = require('../utils/roles');

/**
 * PB-03: Account Security & Password Reset State
 * - Stores one-time password reset token hashes (never raw passwords)
 * - Tracks custom password hashes after password reset/change
 * - Maintains sanitized account security logs where passwords are NEVER exposed
 */
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const UNIFORM_REGISTRATION_PENDING_MESSAGE =
  'Your registration request has been received. If this institutional email is eligible for a new account, it will be verified and you will receive an update via email.';
const UNIFORM_PASSWORD_RESET_MESSAGE =
  'If an active institutional account exists for this email address, a 6-digit verification code has been sent.';
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 64;
const MAX_OTP_ATTEMPTS = 5;

const PASSWORD_POLICY = {
  minLength: MIN_PASSWORD_LENGTH,
  maxLength: MAX_PASSWORD_LENGTH,
  requireUppercase: true,
  requireLowercase: true,
  requireNumber: true,
  requireSpecial: false,
  disallowEmailMatch: true,
  disallowCommonPasswords: true,
  summary:
    '8 to 64 characters with at least 1 uppercase letter, 1 lowercase letter, and 1 number (special characters are optional).',
  requirements: [
    `Must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters long.`,
    'Must include at least 1 uppercase letter (A–Z).',
    'Must include at least 1 lowercase letter (a–z).',
    'Must include at least 1 number (0–9).',
    'Special characters are optional.',
    'Cannot start or end with spaces, match your email, or use a common weak password.',
  ],
};

const COMMON_WEAK_PASSWORDS = new Set([
  'password',
  'password1',
  'password123',
  'password1234',
  '12345678',
  '123456789',
  '1234567890',
  'qwerty123',
  'qwerty1234',
  'abc12345',
  'letmein123',
  'admin123',
  'admin1234',
  'student123',
  'faculty123',
  'secretary123',
  'welcome123',
  'changeme123',
  'msunaawan123',
  'docuflow123',
]);

const passwordResetTokens = new Map(); // tokenHash -> { email, userId, expiresAt, used, createdAt }
const otpFailedAttempts = new Map(); // email -> failed wrong-OTP guess count for current OTP window
const customPasswordHashes = new Map(); // email -> sha256(password)
const securityAuditLogs = []; // Sanitized security event log entries
const userManagementAuditLogs = []; // PB-43: Traceable user, role, & whitelist audit log entries
const pendingRequestedRoles = new Map(); // email -> requestedRole captured during unapproved registration
const pendingRequestedOrigins = new Map(); // email -> requestedOrigin ('CESS' | 'IDS') captured during unapproved registration

function createPolicyError(message) {
  const err = new Error(message);
  err.status = 400;
  err.code = 'PASSWORD_POLICY_VIOLATION';
  err.requirements = PASSWORD_POLICY.requirements;
  return err;
}

/**
 * Shared password limitation validator (8–64 chars, 1 uppercase, 1 lowercase, 1 number;
 * special characters optional; blocks spaces-only, leading/trailing spaces, email matches,
 * and common weak passwords).
 */
function validatePasswordPolicy(
  password,
  { confirmPassword = undefined, email = '', fieldLabel = 'password' } = {}
) {
  if (typeof password !== 'string' || !password.trim()) {
    throw createPolicyError(`Please enter a ${fieldLabel}.`);
  }

  if (password !== password.trim()) {
    throw createPolicyError(`Your ${fieldLabel} cannot begin or end with spaces.`);
  }

  if (/[\x00-\x1F\x7F]/.test(password)) {
    throw createPolicyError(`Your ${fieldLabel} contains invalid control characters.`);
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    throw createPolicyError(
      `Your ${fieldLabel} must be at least ${MIN_PASSWORD_LENGTH} characters long.`
    );
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    throw createPolicyError(
      `Your ${fieldLabel} must not exceed ${MAX_PASSWORD_LENGTH} characters.`
    );
  }

  const missing = [];
  if (!/[A-Z]/.test(password)) missing.push('1 uppercase letter (A–Z)');
  if (!/[a-z]/.test(password)) missing.push('1 lowercase letter (a–z)');
  if (!/[0-9]/.test(password)) missing.push('1 number (0–9)');
  if (missing.length > 0) {
    throw createPolicyError(
      `Your ${fieldLabel} must include at least ${missing.join(', ')}.`
    );
  }

  const lower = password.toLowerCase();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const emailPrefix = cleanEmail.includes('@') ? cleanEmail.split('@')[0] : '';
  const compactPrefix = emailPrefix.replace(/[._+-]/g, '');

  if (
    COMMON_WEAK_PASSWORDS.has(lower) ||
    (cleanEmail && lower === cleanEmail) ||
    (emailPrefix.length >= 4 && (lower === emailPrefix || lower === `${emailPrefix}123`)) ||
    (compactPrefix.length >= 4 && (lower === compactPrefix || lower === `${compactPrefix}123`))
  ) {
    throw createPolicyError(
      `Please choose a stronger ${fieldLabel} that is not based on your email or a common weak password.`
    );
  }

  if (confirmPassword !== undefined && password !== confirmPassword) {
    throw createPolicyError(`The ${fieldLabel}s you entered do not match.`);
  }
}

const PRIVILEGED_ROLES = new Set([
  ROLES.SECRETARY,
  ROLES.CHAIRPERSON,
  ROLES.IDS_PRINCIPAL,
  ROLES.DEAN,
  ROLES.OVCAA,
  ROLES.VCAF,
  ROLES.OVCSAS,
  ROLES.CHANCELLOR,
]);

function assertValidRole(role) {
  const normalized = normalizeRoleAlias(role);
  if (!normalized || !ALL_ROLES.includes(normalized)) {
    const err = new Error(`Invalid role '${role}'. Permitted roles: ${ALL_ROLES.join(', ')}.`);
    err.status = 400;
    err.code = 'INVALID_ROLE';
    throw err;
  }
  return normalized;
}

function summarizeUserSnapshot(user) {
  if (!user) return null;
  return {
    id: user.id || user.user_id,
    email: user.email,
    name: user.name,
    role: user.role,
    origin: user.origin,
    department: user.department,
    account_status: user.account_status,
    is_whitelisted: user.is_whitelisted,
    active: Boolean(user.active),
  };
}

function recordUserManagementEvent({
  action,
  actor = null,
  targetUser = null,
  targetEmail = null,
  targetId = null,
  before = null,
  after = null,
  reason = null,
  metadata = {},
}) {
  const entry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    action,
    actorId: actor?.id || actor?.user_id || null,
    actorEmail: actor?.email || null,
    actorName: actor?.name || null,
    actorRole: actor?.role || null,
    targetUserId: targetId || targetUser?.id || targetUser?.user_id || null,
    targetEmail: targetEmail || targetUser?.email || null,
    before: before ? sanitizeForLog(before) : null,
    after: after ? sanitizeForLog(after) : null,
    reason: reason || null,
    metadata: sanitizeForLog(metadata),
  };

  userManagementAuditLogs.unshift(entry);
  if (userManagementAuditLogs.length > 1000) {
    userManagementAuditLogs.length = 1000;
  }

  recordSecurityEvent({
    event: `pb43_${action}`,
    email: entry.targetEmail || entry.actorEmail,
    userId: entry.targetUserId || entry.actorId,
    status: action.includes('blocked') ? 'failure' : 'success',
    message: `[PB-43] ${action}${entry.targetEmail ? ` for ${entry.targetEmail}` : ''}${entry.actorEmail ? ` by ${entry.actorEmail}` : ''}`,
    metadata: {
      before: entry.before,
      after: entry.after,
      reason: entry.reason,
      ...entry.metadata,
    },
  });

  return entry;
}

const SENSITIVE_KEYS = new Set([
  'password',
  'currentpassword',
  'newpassword',
  'confirmpassword',
  'oldpassword',
  'password_hash',
  'passwordhash',
  'secret',
  'service_role_key',
  'supabase_secret_key',
]);

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/**
 * PB-03 Acceptance Criterion: "password is never exposed in logs"
 * Recursively strips/redacts any password or secret fields from log payloads or strings.
 */
function sanitizeForLog(input, secretsToRedact = []) {
  const secretValues = secretsToRedact
    .filter((s) => typeof s === 'string' && s.trim().length > 0)
    .map((s) => s.trim());

  const redactString = (str) => {
    let result = String(str);
    for (const sec of secretValues) {
      if (sec && result.includes(sec)) {
        result = result.split(sec).join('[REDACTED]');
      }
    }
    // Redact common key=value or JSON patterns containing passwords
    result = result.replace(
      /(["']?(?:password|currentPassword|newPassword|confirmPassword|oldPassword)["']?\s*[:=]\s*["'])([^"']*)(["'])/gi,
      '$1[REDACTED]$3'
    );
    return result;
  };

  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return redactString(input);
  if (typeof input !== 'object') return input;
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeForLog(item, secretValues));
  }

  const sanitized = {};
  for (const [key, val] of Object.entries(input)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      sanitized[key] = '[REDACTED]';
    } else if (typeof val === 'string') {
      sanitized[key] = redactString(val);
    } else if (typeof val === 'object' && val !== null) {
      sanitized[key] = sanitizeForLog(val, secretValues);
    } else {
      sanitized[key] = val;
    }
  }
  return sanitized;
}

/**
 * PB-03: Records an account security event while guaranteeing passwords are never exposed in logs.
 */
function recordSecurityEvent({
  event,
  email = null,
  userId = null,
  status = 'success',
  message = '',
  metadata = {},
  secretsToRedact = [],
}) {
  const entry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    event,
    email: email ? String(email).trim().toLowerCase() : null,
    userId: userId || null,
    status,
    message: sanitizeForLog(message, secretsToRedact),
    metadata: sanitizeForLog(metadata, secretsToRedact),
  };
  securityAuditLogs.unshift(entry);
  if (securityAuditLogs.length > 500) {
    securityAuditLogs.length = 500;
  }
  return entry;
}

/**
 * Demo/development password fallback is strictly disabled in production and off by default.
 * It can only be enabled in non-production environments with ALLOW_DEMO_AUTH=true.
 */
function isDemoAuthEnabled() {
  return process.env.NODE_ENV !== 'production' && process.env.ALLOW_DEMO_AUTH === 'true';
}

/**
 * Returns the primary role-based password (e.g. "secretary123", "student123", "faculty123")
 * and valid variations for roles with dots/underscores. Used for test seeding and explicit dev demo mode only.
 */
function getPasswordsForRole(role, origin, email = '') {
  const emailPrefix = email ? email.split('@')[0].toLowerCase() : '';
  const valid = new Set();

  if (emailPrefix) {
    valid.add(`${emailPrefix}123`);
    valid.add(`${emailPrefix.replace(/[._]/g, '')}123`);
  }

  if (role === 'faculty' && origin === 'IDS') {
    valid.add('ids.faculty123');
    valid.add('idsfaculty123');
    valid.add('faculty123');
  } else if (role === 'ids_principal') {
    valid.add('ids.principal123');
    valid.add('ids_principal123');
    valid.add('idsprincipal123');
    valid.add('principal123');
  } else if (role) {
    valid.add(`${role}123`);
  }

  const list = Array.from(valid);
  return {
    primary: list[0] || 'student123',
    validSet: valid,
  };
}

function generateStrongInitialPassword() {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const bytes = crypto.randomBytes(16);
  const chars = [
    upper[bytes[0] % upper.length],
    lower[bytes[1] % lower.length],
    digits[bytes[2] % digits.length],
    upper[bytes[3] % upper.length],
    lower[bytes[4] % lower.length],
    digits[bytes[5] % digits.length],
  ];
  for (let i = 6; i < 14; i += 1) {
    chars.push(all[bytes[i] % all.length]);
  }
  return chars.join('');
}

function splitFullName(fullName) {
  const clean = (fullName || 'University User').trim();
  const parts = clean.split(/\s+/);
  if (parts.length === 1) {
    return { firstName: parts[0], lastName: 'User' };
  }
  const lastName = parts.pop();
  const firstName = parts.join(' ');
  return { firstName, lastName };
}

/**
 * Looks up an existing Supabase Auth user by known user_id first (O(1)),
 * then falls back to paginating `listUsers` across all pages (fixing the 200-user cap).
 */
async function findSupabaseAuthUser({ existingUserId = null, email }) {
  const cleanEmail = String(email || '').trim().toLowerCase();

  if (existingUserId && typeof supabase.auth?.admin?.getUserById === 'function') {
    try {
      const { data, error } = await supabase.auth.admin.getUserById(existingUserId);
      if (!error && data?.user?.id) {
        return data.user;
      }
    } catch {
      // Fall through to paginated email lookup
    }
  }

  if (typeof supabase.auth?.admin?.listUsers === 'function') {
    const perPage = 200;
    const maxPages = 50;
    for (let page = 1; page <= maxPages; page += 1) {
      const { data: usersList, error: listErr } = await supabase.auth.admin.listUsers({
        page,
        perPage,
      });
      if (listErr) {
        throw new Error(`Auth user lookup failed: ${listErr.message}`);
      }
      const batch = usersList?.users || [];
      const match = batch.find(
        (u) => u.email && u.email.toLowerCase() === cleanEmail
      );
      if (match) return match;
      if (batch.length < perPage || usersList?.nextPage === null) break;
    }
  }

  return null;
}

const ID_NUMBER_MIN_LENGTH = 4;
const ID_NUMBER_MAX_LENGTH = 20;
const ID_NUMBER_MAX_PURE_DIGITS = 10;

const ID_NUMBER_POLICY = {
  minLength: ID_NUMBER_MIN_LENGTH,
  maxLength: ID_NUMBER_MAX_LENGTH,
  maxPureDigits: ID_NUMBER_MAX_PURE_DIGITS,
  pattern: '^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$',
  examples: {
    student: ['1270635', '2024-0012', '2026-0145'],
    employee: ['1016773', 'EMP-2026-10', 'FAC-2026-01'],
  },
  summary:
    'Numeric ID up to 10 digits (e.g. 1270635) or institutional format 4–20 characters using letters, numbers, and single hyphens (e.g. 2024-0012 or EMP-2026-10).',
};

function normalizeIdNumber(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, 50);
}

/**
 * Validates institutional Student / Employee ID numbers when provided.
 * Blocks overlong garbage (e.g. "123123123123123123123"), invalid symbols,
 * letters-only values, and repeated single-character junk ("00000000").
 */
function validateIdNumber(value, { required = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) {
      const err = new Error('Please enter your Student or Employee ID number.');
      err.status = 400;
      err.code = 'INVALID_ID_NUMBER';
      throw err;
    }
    return '';
  }

  const raw = String(value).trim();

  if (raw.length < ID_NUMBER_MIN_LENGTH || raw.length > ID_NUMBER_MAX_LENGTH) {
    const err = new Error(
      `ID number must be between ${ID_NUMBER_MIN_LENGTH} and ${ID_NUMBER_MAX_LENGTH} characters (e.g., 2024-0012 or EMP-2026-10).`
    );
    err.status = 400;
    err.code = 'INVALID_ID_NUMBER';
    throw err;
  }

  if (!/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(raw)) {
    const err = new Error(
      'ID number may only contain letters, numbers, and single hyphens (e.g., 2024-0012 or EMP-2026-10).'
    );
    err.status = 400;
    err.code = 'INVALID_ID_NUMBER';
    throw err;
  }

  if (!/[0-9]/.test(raw)) {
    const err = new Error(
      'ID number must include at least one digit (e.g., 2024-0012 or EMP-2026-10).'
    );
    err.status = 400;
    err.code = 'INVALID_ID_NUMBER';
    throw err;
  }

  if (/^\d+$/.test(raw) && raw.length > ID_NUMBER_MAX_PURE_DIGITS) {
    const err = new Error(
      `Numeric ID numbers cannot exceed ${ID_NUMBER_MAX_PURE_DIGITS} digits (e.g., 2024-0012 or 1016773).`
    );
    err.status = 400;
    err.code = 'INVALID_ID_NUMBER';
    throw err;
  }

  const compact = raw.replace(/-/g, '').toLowerCase();
  if (/^(.)\1+$/.test(compact)) {
    const err = new Error('Please enter a valid institutional Student or Employee ID number.');
    err.status = 400;
    err.code = 'INVALID_ID_NUMBER';
    throw err;
  }

  return raw;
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

function isUniqueViolationError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return code === '23505' || /duplicate key value violates unique constraint/i.test(msg);
}

/**
 * Cross-table institutional ID ownership guard matching DevOps's `uq_user_id_number_lower`
 * and `uq_masterlist_id_number_active` constraints.
 * Prevents two different accounts from claiming the same Student / Employee ID number.
 */
async function assertIdNumberAvailable(idNumber, { excludeUserId = null, email = null } = {}) {
  const cleanId = String(idNumber || '').trim();
  if (!cleanId) return;

  const cleanEmail = email ? String(email).trim().toLowerCase() : null;

  const existingUserOwner = await UserModel.findByIdNumber(cleanId).catch(() => null);
  if (
    existingUserOwner &&
    (!excludeUserId || existingUserOwner.id !== excludeUserId) &&
    (!cleanEmail || String(existingUserOwner.email || '').toLowerCase() !== cleanEmail)
  ) {
    const err = new Error(
      `Duplicate ID number prevented: ID '${cleanId}' is already assigned to another user account.`
    );
    err.status = 409;
    err.code = 'DUPLICATE_ID_NUMBER';
    throw err;
  }

  const existingMasterOwner = await MasterlistModel.findByIdNumber(cleanId, {
    includeInactive: false,
  }).catch(() => null);
  if (
    existingMasterOwner &&
    (!cleanEmail || String(existingMasterOwner.email || '').toLowerCase() !== cleanEmail) &&
    (!excludeUserId || existingMasterOwner.claimedUserId !== excludeUserId)
  ) {
    const err = new Error(
      `Duplicate ID number prevented: ID '${cleanId}' is already registered to another person on the official masterlist.`
    );
    err.status = 409;
    err.code = 'DUPLICATE_ID_NUMBER';
    throw err;
  }
}

/**
 * Provisions a user in Supabase Auth + `"User"` + `user_role` + `user_office`
 * matching `supabase/supabase_schema.sql`.
 * Preserves an existing Auth user's password unless `password` is explicitly provided.
 */
async function provisionVerifiedUser({
  existingUserId = null,
  email,
  password,
  name,
  idNumber,
  id_number,
  role,
  requestedRole = undefined,
  requestedOrigin = undefined,
  origin = 'CESS',
  department = 'CESS',
  accountStatus = 'Active',
  isWhitelisted = true,
  accountClaimed = undefined,
}) {
  const cleanEmail = email.trim().toLowerCase();
  const safeRole = normalizeRoleAlias(role) || ROLES.STUDENT;
  const safeOrigin = resolveOriginForRole(safeRole, origin, { strict: false });
  const safeDepartment = resolveDepartmentForRole(safeRole, department, {
    strict: false,
    fallback: 'CESS',
  });
  const dbRoleName = toDbRoleName(safeRole, safeOrigin);
  const { primary: rolePassword, validSet } = getPasswordsForRole(safeRole, safeOrigin, cleanEmail);
  const hasExplicitPassword = typeof password === 'string' && password.length > 0;
  const hasExplicitIdNumber = idNumber !== undefined || id_number !== undefined;
  const explicitIdNumber = hasExplicitIdNumber ? normalizeIdNumber(idNumber ?? id_number) : undefined;
  const { firstName, lastName } = splitFullName(name);

  // 1. Check or create in Supabase Auth
  const existingAuthUser = await findSupabaseAuthUser({ existingUserId, email: cleanEmail });
  let authUserId = existingAuthUser?.id;
  const resolvedIdNumber = hasExplicitIdNumber
    ? explicitIdNumber
    : normalizeIdNumber(existingAuthUser?.user_metadata?.idNumber ?? existingAuthUser?.user_metadata?.id_number);

  if (!authUserId) {
    const initialPassword = hasExplicitPassword
      ? password
      : isDemoAuthEnabled()
      ? rolePassword
      : generateStrongInitialPassword();
    const initialMetadata = {
      name,
      role: safeRole,
      department: safeDepartment,
      accountClaimed: accountClaimed !== undefined ? Boolean(accountClaimed) : true,
      ...(resolvedIdNumber ? { idNumber: resolvedIdNumber } : {}),
      ...(requestedRole !== undefined ? { requestedRole: requestedRole || null } : {}),
      ...(requestedOrigin !== undefined ? { requestedOrigin: requestedOrigin || null } : {}),
    };
    const { data: createdAuth, error: authErr } = await supabase.auth.admin.createUser({
      email: cleanEmail,
      password: initialPassword,
      email_confirm: true,
      user_metadata: initialMetadata,
    });
    if (authErr) {
      const msg = String(authErr.message || 'Unable to create authentication account.');
      const isDuplicateAuthEmail = /already been registered|already exists/i.test(msg);

      // Orphan recovery: if an Auth user exists without any matching public."User" row
      // (e.g., after a partial table reset or pagination race), adopt & resync that Auth row
      // instead of failing with 409 and leaving the applicant invisible.
      let adoptedOrphanAuth = null;
      if (isDuplicateAuthEmail && !existingUserId) {
        const dbExistingOwner = await UserModel.findByEmail(cleanEmail).catch(() => null);
        if (!dbExistingOwner) {
          const orphanCandidate = await findSupabaseAuthUser({ email: cleanEmail }).catch(() => null);
          if (orphanCandidate?.id && typeof supabase.auth?.admin?.updateUserById === 'function') {
            const { error: adoptErr } = await supabase.auth.admin.updateUserById(orphanCandidate.id, {
              email_confirm: true,
              password: initialPassword,
              user_metadata: {
                ...(orphanCandidate.user_metadata || {}),
                ...initialMetadata,
              },
            });
            if (!adoptErr) {
              adoptedOrphanAuth = orphanCandidate;
            }
          }
        }
      }

      if (adoptedOrphanAuth?.id) {
        authUserId = adoptedOrphanAuth.id;
      } else {
        const err = new Error(
          isDuplicateAuthEmail
            ? 'Unable to complete registration for this institutional email. Please check your details or contact the College Secretary.'
            : /password/i.test(msg)
            ? 'Your password does not meet account security requirements. Please choose a stronger password.'
            : `Account provisioning failed: ${msg}`
        );
        if (isDuplicateAuthEmail) {
          err.code = 'EMAIL_ALREADY_REGISTERED';
        }
        err.status = isDuplicateAuthEmail
          ? 409
          : /password|email|invalid/i.test(msg)
          ? 400
          : 503;
        throw err;
      }
    } else {
      authUserId = createdAuth.user.id;
    }

    if (validSet.has(initialPassword)) {
      customPasswordHashes.delete(cleanEmail);
    } else {
      customPasswordHashes.set(cleanEmail, sha256(initialPassword));
    }
  } else {
    const nextMetadata = {
      ...(existingAuthUser.user_metadata || {}),
      name,
      role: safeRole,
      department: safeDepartment,
    };
    if (accountClaimed !== undefined) {
      nextMetadata.accountClaimed = Boolean(accountClaimed);
    }
    if (requestedRole !== undefined) {
      nextMetadata.requestedRole = requestedRole || null;
    }
    if (requestedOrigin !== undefined) {
      nextMetadata.requestedOrigin = requestedOrigin || null;
    }
    if (hasExplicitIdNumber) {
      nextMetadata.idNumber = resolvedIdNumber;
    } else if (resolvedIdNumber && !nextMetadata.idNumber) {
      nextMetadata.idNumber = resolvedIdNumber;
    }

    const authUpdatePayload = {
      email_confirm: true,
      user_metadata: nextMetadata,
    };

    if (existingAuthUser.email && existingAuthUser.email.toLowerCase() !== cleanEmail) {
      authUpdatePayload.email = cleanEmail;
    }

    // Only update password when explicitly provided so approvals/edits never overwrite a user's chosen password
    if (hasExplicitPassword) {
      authUpdatePayload.password = password;
    }

    const { error: updateAuthErr } = await supabase.auth.admin.updateUserById(
      authUserId,
      authUpdatePayload
    );
    if (updateAuthErr) {
      const msg = String(updateAuthErr.message || 'Unable to update authentication account.');
      const err = new Error(`Account update failed: ${msg}`);
      err.status = /already|duplicate/i.test(msg) ? 409 : /password|email|invalid/i.test(msg) ? 400 : 503;
      throw err;
    }

    if (hasExplicitPassword) {
      if (validSet.has(password)) {
        customPasswordHashes.delete(cleanEmail);
      } else {
        customPasswordHashes.set(cleanEmail, sha256(password));
      }
    } else if (existingAuthUser.email && existingAuthUser.email.toLowerCase() !== cleanEmail) {
      const oldEmail = existingAuthUser.email.toLowerCase();
      if (customPasswordHashes.has(oldEmail)) {
        customPasswordHashes.set(cleanEmail, customPasswordHashes.get(oldEmail));
        customPasswordHashes.delete(oldEmail);
      }
    }
  }

  // 2. Upsert into `"User"` table (with graceful fallback if id_number column is not yet migrated)
  const coreUserRecord = {
    user_id: authUserId,
    university_email: cleanEmail,
    first_name: String(firstName || 'University').slice(0, 100),
    last_name: String(lastName || 'User').slice(0, 100),
    department_or_office: safeDepartment,
    account_status: accountStatus,
    is_whitelisted: isWhitelisted,
  };
  const shouldWriteIdNumber = hasExplicitIdNumber || Boolean(resolvedIdNumber);
  const extendedUserRecord = shouldWriteIdNumber
    ? { ...coreUserRecord, id_number: resolvedIdNumber || null }
    : coreUserRecord;

  let { error: userErr } = await supabase
    .from('User')
    .upsert(extendedUserRecord, { onConflict: 'user_id' });
  if (userErr && shouldWriteIdNumber && isMissingColumnError(userErr)) {
    ({ error: userErr } = await supabase
      .from('User')
      .upsert(coreUserRecord, { onConflict: 'user_id' }));
  }
  if (userErr) {
    if (isUniqueViolationError(userErr)) {
      const msg = String(userErr.message || '');
      if (/id_number/i.test(msg)) {
        const err = new Error(
          'This Student / Employee ID number is already assigned to another account.'
        );
        err.status = 409;
        err.code = 'DUPLICATE_ID_NUMBER';
        throw err;
      }
      const err = new Error('An account with these unique institutional details already exists.');
      err.status = 409;
      err.code = 'EMAIL_ALREADY_REGISTERED';
      throw err;
    }
    throw new Error(`"User" upsert failed: ${userErr.message}`);
  }

  if (shouldWriteIdNumber) {
    UserModel.setCachedIdNumber(authUserId, resolvedIdNumber);
  }

  // 3. Assign role in `user_role` junction table
  const roleId = await UserModel.getRoleIdByName(dbRoleName);
  if (roleId) {
    await supabase.from('user_role').delete().eq('user_id', authUserId);
    const { error: urErr } = await supabase
      .from('user_role')
      .insert({ user_id: authUserId, role_id: roleId });
    if (urErr) throw new Error(`user_role insert failed: ${urErr.message}`);
  } else if (dbRoleName) {
    let roleTablePopulated = false;
    try {
      const roleCheckQuery = supabase.from('role').select('role_id');
      if (typeof roleCheckQuery?.limit === 'function') {
        const { data: anyRoles, error: roleCheckErr } = await roleCheckQuery.limit(1);
        roleTablePopulated = !roleCheckErr && Array.isArray(anyRoles) && anyRoles.length > 0;
      }
    } catch {
      roleTablePopulated = false;
    }
    if (roleTablePopulated) {
      const err = new Error(
        `Role '${dbRoleName}' is missing from the database Role table. Please apply pending SQL role migrations before assigning this role.`
      );
      err.status = 500;
      err.code = 'MISSING_DB_ROLE';
      throw err;
    }
  }

  // 4. Assign office in `user_office` junction table ONLY when account is verified/active & whitelisted
  await supabase.from('user_office').delete().eq('user_id', authUserId);
  if (accountStatus === 'Active' && isWhitelisted === true) {
    const officeName = ROLE_TO_OFFICE_NAME[safeRole];
    if (officeName) {
      const officeId = await UserModel.getOfficeIdByName(officeName);
      if (officeId) {
        await supabase
          .from('user_office')
          .insert({ user_id: authUserId, office_id: officeId });
      }
    }
  }

  if (typeof UserModel.invalidateCache === 'function') {
    UserModel.invalidateCache(authUserId);
  }
  return UserModel.findById(authUserId);
}

const AuthService = {
  /**
   * PB-02: Sign In with Institutional Email & Role Password + Whitelist/Admin Verification Check
   */
  async loginUser(email, password, rememberMe = true) {
    const cleanEmail = (email || '').trim().toLowerCase();

    if (!isInstitutionalEmail(cleanEmail)) {
      const err = new Error('Only official university Gmail accounts (@msunaawan.edu.ph) are accepted.');
      err.status = 400;
      throw err;
    }

    if (!password) {
      const err = new Error('Please enter your password.');
      err.status = 400;
      throw err;
    }

    const profile = await UserModel.findByEmail(cleanEmail);
    if (!profile) {
      const err = new Error('Invalid email or password, or account not yet verified.');
      err.status = 401;
      throw err;
    }

    if (profile.account_status === 'Inactive') {
      const err = new Error('Your account has been deactivated by the College Secretary.');
      err.status = 403;
      throw err;
    }

    if (profile.account_status === 'Pending_Verification' || !profile.is_whitelisted) {
      const err = new Error(
        'Your registration is pending verification by the College Secretary. Please wait for approval.'
      );
      err.status = 403;
      throw err;
    }

    if (!profile.active) {
      const err = new Error('Your account has been deactivated by the College Secretary.');
      err.status = 403;
      throw err;
    }

    const demoAuthEnabled = isDemoAuthEnabled();
    let authenticatedViaDemo = false;

    if (demoAuthEnabled) {
      const { validSet } = getPasswordsForRole(profile.role, profile.origin, cleanEmail);
      const hasCustomPassword = customPasswordHashes.has(cleanEmail);
      if (hasCustomPassword) {
        if (sha256(password) !== customPasswordHashes.get(cleanEmail)) {
          recordSecurityEvent({
            event: 'login_failed',
            email: cleanEmail,
            userId: profile.id,
            status: 'failure',
            message: 'Failed sign-in attempt with invalid password.',
            secretsToRedact: [password],
          });
          const err = new Error('We couldn’t sign you in. Please check your university email and password.');
          err.status = 401;
          throw err;
        }
        authenticatedViaDemo = true;
      } else if (validSet.has(password)) {
        authenticatedViaDemo = true;
      }
    }

    if (!authenticatedViaDemo) {
      let signInRes;
      try {
        const authClient = supabase.createAuthClient();
        signInRes = await authClient.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
      } catch (authErr) {
        recordSecurityEvent({
          event: 'login_failed',
          email: cleanEmail,
          userId: profile.id,
          status: 'failure',
          message: 'Sign-in failed because Supabase Auth is unavailable.',
          secretsToRedact: [password],
        });
        const err = new Error('Authentication service is temporarily unavailable. Please try again later.');
        err.status = 503;
        throw err;
      }

      if (!signInRes || signInRes.error || !signInRes.data?.user) {
        recordSecurityEvent({
          event: 'login_failed',
          email: cleanEmail,
          userId: profile.id,
          status: 'failure',
          message: 'Failed sign-in attempt with invalid password.',
          secretsToRedact: [password],
        });
        const err = new Error('We couldn’t sign you in. Please check your university email and password.');
        err.status = 401;
        throw err;
      }
    }

    recordSecurityEvent({
      event: 'login_success',
      email: cleanEmail,
      userId: profile.id,
      status: 'success',
      message: `User ${cleanEmail} signed in successfully.`,
      secretsToRedact: [password],
    });

    // PB-04 (SRS 3.1 REQ-AUTH-14): Issue session token with Remember-Me lifecycle (7 days vs 1 day)
    const session = await SessionModel.createSession({
      userId: profile.id,
      email: cleanEmail,
      role: profile.role,
      origin: profile.origin,
      rememberMe: Boolean(rememberMe),
    });

    return {
      verified: true,
      user: profile,
      defaultRoute: getDefaultRouteForRole(profile.role),
      token: session.token,
      rememberMe: session.rememberMe,
      session: {
        sessionId: session.sessionId,
        rememberMe: session.rememberMe,
        expiresAt: session.expiresAt,
        ttlMs: session.ttlMs,
      },
    };
  },

  /**
   * PB-03 (SRS 3.1 REQ-AUTH-7): Request a password reset via registered university email.
   * - Reset uses registered university email (@msunaawan.edu.ph)
   * - Password/secrets are never exposed in logs
   * - Success and failure messages are clear
   */
  async requestPasswordReset(email, options = {}) {
    const cleanEmail = (email || '').trim().toLowerCase();

    if (!cleanEmail) {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: null,
        status: 'failure',
        message: 'Password reset request rejected: missing email address.',
      });
      const err = new Error('Please enter your registered university email address (@msunaawan.edu.ph).');
      err.status = 400;
      throw err;
    }

    if (!isInstitutionalEmail(cleanEmail)) {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: cleanEmail,
        status: 'failure',
        message: 'Password reset request rejected: non-university email domain.',
      });
      const err = new Error(
        'Only official university Gmail accounts (@msunaawan.edu.ph) are accepted for password reset.'
      );
      err.status = 400;
      throw err;
    }

    const profile = await UserModel.findByEmail(cleanEmail);
    const neutralResetResponse = () => ({
      success: true,
      email: cleanEmail,
      message: UNIFORM_PASSWORD_RESET_MESSAGE,
      expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString(),
    });

    if (!profile) {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: cleanEmail,
        status: 'failure',
        message: 'Password reset request suppressed: unregistered university email.',
      });
      return neutralResetResponse();
    }

    if (profile.account_status === 'Inactive') {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: cleanEmail,
        userId: profile.id,
        status: 'failure',
        message: 'Password reset request suppressed: account is deactivated.',
      });
      return neutralResetResponse();
    }

    if (profile.account_status === 'Pending_Verification' || !profile.is_whitelisted) {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: cleanEmail,
        userId: profile.id,
        status: 'failure',
        message: 'Password reset request suppressed: account pending College Secretary verification.',
      });
      return neutralResetResponse();
    }

    if (!profile.active) {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: cleanEmail,
        userId: profile.id,
        status: 'failure',
        message: 'Password reset request suppressed: account is deactivated.',
      });
      return neutralResetResponse();
    }

    // Generate cryptographically secure one-time recovery token & dynamic 6-digit OTP code
    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = sha256(rawToken);
    const otpCode = crypto.randomInt
      ? crypto.randomInt(100000, 1000000).toString()
      : Math.floor(100000 + Math.random() * 900000).toString();
    const scopedOtpHash = sha256(`${cleanEmail}:${otpCode}`);
    const expiresAt = Date.now() + RESET_TOKEN_TTL_MS;

    // Invalidate any prior in-memory OTP/reset records & reset brute-force counter on resend
    otpFailedAttempts.delete(cleanEmail);
    for (const existingRecord of passwordResetTokens.values()) {
      if (existingRecord.email === cleanEmail) {
        existingRecord.used = true;
      }
    }

    const tokenRecord = {
      email: cleanEmail,
      userId: profile.id,
      createdAt: Date.now(),
      expiresAt,
      used: false,
    };
    passwordResetTokens.set(tokenHash, tokenRecord);
    passwordResetTokens.set(scopedOtpHash, tokenRecord);

    // Persist SHA-256 hashed reset token & 6-digit OTP in PostgreSQL so OTPs survive Vercel cold starts
    try {
      await SessionModel.createPasswordResetTokens({
        userId: profile.id,
        email: cleanEmail,
        rawToken,
        otpCode,
        expiresAt,
        ttlMs: RESET_TOKEN_TTL_MS,
      });
    } catch (persistErr) {
      console.warn('[PB-03] Warning: Could not persist password reset OTP to DB:', persistErr.message);
    }

    // Also accept Figma demo code in non-production for instant prototyping
    if (!isProductionRuntime()) {
      passwordResetTokens.set(sha256(`${cleanEmail}:658485`), tokenRecord);
    }

    // Dispatch OTP-only email via Nodemailer and AWAIT delivery so Vercel Serverless completes SMTP before returning.
    // Note: We intentionally do NOT call supabase.auth.resetPasswordForEmail(), which sends an unbranded
    // Supabase hyperlink email without an OTP code.
    let mailResult;
    try {
      mailResult = await EmailService.sendPasswordResetEmail({
        to: cleanEmail,
        name: profile.name || cleanEmail,
        code: otpCode,
        expiresAt,
      });
    } catch (mailErr) {
      mailResult = {
        success: false,
        error: mailErr?.message || 'Email delivery failed.',
      };
    }

    if (!mailResult || mailResult.success !== true) {
      console.warn(
        `[Nodemailer] Warning: Could not deliver password reset OTP email to ${cleanEmail}:`,
        mailResult?.error || mailResult?.reason || 'unknown error'
      );
      recordSecurityEvent({
        event: 'password_reset_delivery_failed',
        email: cleanEmail,
        userId: profile.id,
        status: 'failure',
        message: `Failed to deliver password reset OTP email to ${cleanEmail}.`,
        metadata: {
          deliveryChannel: 'university_email',
          reason: mailResult?.reason || 'smtp_delivery_failed',
        },
      });

      if (isProductionRuntime()) {
        const err = new Error(
          'We could not send your 6-digit verification code right now. Please try again later or contact the College Secretary.'
        );
        err.status = 503;
        throw err;
      }
    }

    recordSecurityEvent({
      event: 'password_reset_requested',
      email: cleanEmail,
      userId: profile.id,
      status: 'success',
      message: `Password reset 6-digit OTP dispatched to registered university email (${cleanEmail}).`,
      metadata: {
        deliveryChannel: 'university_email',
        expiresAt: new Date(expiresAt).toISOString(),
      },
    });

    const response = {
      success: true,
      email: cleanEmail,
      message: UNIFORM_PASSWORD_RESET_MESSAGE,
      expiresAt: new Date(expiresAt).toISOString(),
    };

    // Never expose raw OTP or recovery token in production HTTP responses
    if (!isProductionRuntime()) {
      response.resetToken = rawToken;
      response.code = otpCode;
    }

    return response;
  },

  /**
   * PB-03 (SRS 3.1 REQ-AUTH-7): Complete password reset using recovery token & new password.
   * - Validates token, expiration, single-use, and registered university email match
   * - Enforces password strength & confirmation match
   * - Updates password securely in Supabase Auth without exposing password in logs
   */
  async confirmPasswordReset(input = {}) {
    const rawToken = (input.token || input.resetToken || input.code || '').trim();
    const providedEmail = input.email ? String(input.email).trim().toLowerCase() : null;
    const newPassword = input.newPassword ?? input.password ?? '';
    const confirmPassword = input.confirmPassword;
    const secrets = [newPassword, confirmPassword, rawToken].filter(Boolean);

    if (providedEmail && !isInstitutionalEmail(providedEmail)) {
      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: providedEmail,
        status: 'failure',
        message: 'Password reset confirmation rejected: non-university email domain.',
        secretsToRedact: secrets,
      });
      const err = new Error(
        'Only official university Gmail accounts (@msunaawan.edu.ph) are accepted for password reset.'
      );
      err.status = 400;
      throw err;
    }

    if (!rawToken) {
      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: providedEmail,
        status: 'failure',
        message: 'Password reset confirmation rejected: missing verification code.',
        secretsToRedact: secrets,
      });
      const err = new Error(
        'A 6-digit verification code (OTP) is required. Please enter the code sent to your registered university email.'
      );
      err.status = 400;
      throw err;
    }

    const scopedOtpHash = providedEmail ? sha256(`${providedEmail}:${rawToken}`) : null;
    const tokenHash = sha256(rawToken);
    let tokenRecord =
      (scopedOtpHash && passwordResetTokens.get(scopedOtpHash)) ||
      passwordResetTokens.get(tokenHash) ||
      null;

    // Fallback to PostgreSQL-persisted reset tokens (survives Vercel Serverless cold starts)
    if (!tokenRecord) {
      try {
        tokenRecord = await SessionModel.lookupPasswordResetToken({
          rawToken,
          email: providedEmail,
        });
      } catch (lookupErr) {
        console.warn('[PB-03] Warning: Could not query persisted password reset token:', lookupErr.message);
      }
    }

    // Fallback: verify Supabase Auth recovery JWT if user arrived with Supabase's access_token
    if (!tokenRecord && rawToken.split('.').length === 3) {
      try {
        const authClient = supabase.createAuthClient();
        const { data: authData, error: authErr } = await authClient.auth.getUser(rawToken);
        if (!authErr && authData?.user?.email) {
          tokenRecord = {
            email: String(authData.user.email).trim().toLowerCase(),
            userId: authData.user.id,
            createdAt: Date.now(),
            expiresAt: Date.now() + RESET_TOKEN_TTL_MS,
            used: false,
            verifiedViaSupabaseJwt: true,
          };
        }
      } catch {
        // Invalid or non-Supabase JWT falls through to standard rejection below
      }
    }

    if (!tokenRecord || tokenRecord.used || Date.now() > tokenRecord.expiresAt) {
      // Track failed OTP guesses per email to block 6-digit brute force (max 5 attempts per OTP)
      const attemptEmail = providedEmail || tokenRecord?.email || null;
      if (attemptEmail && (!tokenRecord || !tokenRecord.used)) {
        const nextAttempts = (otpFailedAttempts.get(attemptEmail) || 0) + 1;
        otpFailedAttempts.set(attemptEmail, nextAttempts);

        if (nextAttempts >= MAX_OTP_ATTEMPTS) {
          for (const rec of passwordResetTokens.values()) {
            if (rec.email === attemptEmail) {
              rec.used = true;
            }
          }
          try {
            const targetProfile = await UserModel.findByEmail(attemptEmail);
            if (targetProfile?.id) {
              await SessionModel.consumePasswordResetTokens(targetProfile.id);
            }
          } catch {
            // Best-effort DB invalidation
          }
          recordSecurityEvent({
            event: 'password_reset_otp_locked',
            email: attemptEmail,
            status: 'failure',
            message: `Invalidated active password reset OTP after ${MAX_OTP_ATTEMPTS} failed verification attempts.`,
            secretsToRedact: secrets,
          });
          const err = new Error(
            'Too many incorrect verification code attempts. Your OTP has been invalidated — please request a new 6-digit OTP.'
          );
          err.status = 429;
          err.code = 'OTP_MAX_ATTEMPTS_EXCEEDED';
          throw err;
        }
      }

      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: attemptEmail,
        userId: tokenRecord?.userId || null,
        status: 'failure',
        message: 'Password reset confirmation rejected: invalid, expired, or already-used verification code.',
        secretsToRedact: secrets,
      });
      const err = new Error(
        tokenRecord?.used
          ? 'This verification code (OTP) has already been used. Please request a new 6-digit OTP.'
          : 'Invalid or expired 6-digit verification code (OTP). Please check your email or request a new code.'
      );
      err.status = 400;
      throw err;
    }

    if (providedEmail && providedEmail !== tokenRecord.email) {
      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: providedEmail,
        userId: tokenRecord.userId,
        status: 'failure',
        message: 'Password reset confirmation rejected: email mismatch for recovery token.',
        secretsToRedact: secrets,
      });
      const err = new Error(
        'The provided email does not match the registered university email for this password reset token.'
      );
      err.status = 400;
      throw err;
    }

    const targetEmail = tokenRecord.email;

    try {
      validatePasswordPolicy(newPassword, {
        confirmPassword,
        email: targetEmail,
        fieldLabel: 'new password',
      });
    } catch (policyErr) {
      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: targetEmail,
        userId: tokenRecord.userId,
        status: 'failure',
        message: `Password reset confirmation rejected: ${policyErr.message}`,
        secretsToRedact: secrets,
      });
      throw policyErr;
    }

    const profile = await UserModel.findByEmail(targetEmail);
    if (!profile || !profile.active) {
      const err = new Error('Registered university account is no longer active.');
      err.status = 403;
      throw err;
    }

    // Update password in Supabase Auth
    const { error: updateErr } = await supabase.auth.admin.updateUserById(profile.id, {
      password: newPassword,
      email_confirm: true,
    });
    if (updateErr) {
      const err = new Error('Unable to update password at this time. Please try again.');
      err.status = 500;
      throw err;
    }

    const { validSet } = getPasswordsForRole(profile.role, profile.origin, targetEmail);
    if (validSet.has(newPassword)) {
      customPasswordHashes.delete(targetEmail);
    } else {
      customPasswordHashes.set(targetEmail, sha256(newPassword));
    }

    // Invalidate token & OTP immediately (single-use — both in-memory and in PostgreSQL)
    otpFailedAttempts.delete(targetEmail);
    tokenRecord.used = true;
    for (const rec of passwordResetTokens.values()) {
      if (rec.email === targetEmail) {
        rec.used = true;
      }
    }
    try {
      await SessionModel.consumePasswordResetTokens(profile.id);
    } catch (consumeErr) {
      console.warn('[PB-03] Warning: Could not mark persisted reset token as consumed:', consumeErr.message);
    }

    // Revoke all existing sessions for this user after successful password reset
    await SessionModel.revokeAllUserSessions(profile.id);

    recordSecurityEvent({
      event: 'password_reset_completed',
      email: targetEmail,
      userId: profile.id,
      status: 'success',
      message: `Password successfully reset via registered university email (${targetEmail}).`,
      secretsToRedact: secrets,
    });

    // Notify user of password update via Nodemailer (awaited safely for Vercel Serverless)
    await EmailService.sendPasswordChangedAlert({
      to: targetEmail,
      name: profile?.name || targetEmail,
    }).catch((err) => {
      console.warn('[Nodemailer] Warning: Could not deliver password changed alert:', err.message);
    });

    return {
      success: true,
      email: targetEmail,
      message: 'Your password has been reset successfully. You can now sign in with your new password.',
    };
  },

  /**
   * PB-03: Signed-in account security — Change password for authenticated user.
   */
  async changePassword(actor, input = {}) {
    if (!actor || !actor.email) {
      const err = new Error('Unauthorized: Please sign in to change your password.');
      err.status = 401;
      throw err;
    }

    const cleanEmail = actor.email.trim().toLowerCase();
    const currentPassword = input.currentPassword ?? '';
    const newPassword = input.newPassword ?? '';
    const confirmPassword = input.confirmPassword;
    const secrets = [currentPassword, newPassword, confirmPassword].filter(Boolean);

    if (!currentPassword) {
      recordSecurityEvent({
        event: 'password_change_failed',
        email: cleanEmail,
        userId: actor.id,
        status: 'failure',
        message: 'Password change rejected: missing current password.',
        secretsToRedact: secrets,
      });
      const err = new Error('Please enter your current password.');
      err.status = 400;
      throw err;
    }

    const demoAuthEnabled = isDemoAuthEnabled();
    const { validSet } = getPasswordsForRole(actor.role, actor.origin, cleanEmail);
    const allowStagingRestore = !isProductionRuntime() && validSet.has(newPassword);

    if (!allowStagingRestore) {
      try {
        validatePasswordPolicy(newPassword, {
          confirmPassword,
          email: cleanEmail,
          fieldLabel: 'new password',
        });
      } catch (policyErr) {
        recordSecurityEvent({
          event: 'password_change_failed',
          email: cleanEmail,
          userId: actor.id,
          status: 'failure',
          message: `Password change rejected: ${policyErr.message}`,
          secretsToRedact: secrets,
        });
        throw policyErr;
      }
    } else if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      const err = new Error('The new passwords you entered do not match.');
      err.status = 400;
      throw err;
    }

    // Verify current password (always via Supabase Auth in production and by default)
    let currentValid = false;

    if (demoAuthEnabled && customPasswordHashes.has(cleanEmail)) {
      currentValid = sha256(currentPassword) === customPasswordHashes.get(cleanEmail);
    } else if (demoAuthEnabled && validSet.has(currentPassword)) {
      currentValid = true;
    } else {
      let signInRes;
      try {
        const authClient = supabase.createAuthClient();
        signInRes = await authClient.auth.signInWithPassword({
          email: cleanEmail,
          password: currentPassword,
        });
      } catch (authErr) {
        recordSecurityEvent({
          event: 'password_change_failed',
          email: cleanEmail,
          userId: actor.id,
          status: 'failure',
          message: 'Password change failed because Supabase Auth is unavailable.',
          secretsToRedact: secrets,
        });
        const err = new Error('Authentication service is temporarily unavailable. Please try again later.');
        err.status = 503;
        throw err;
      }
      currentValid = Boolean(signInRes && !signInRes.error && signInRes.data?.user);
    }

    if (!currentValid) {
      recordSecurityEvent({
        event: 'password_change_failed',
        email: cleanEmail,
        userId: actor.id,
        status: 'failure',
        message: 'Password change rejected: incorrect current password.',
        secretsToRedact: secrets,
      });
      const err = new Error('Your current password is incorrect. Please check and try again.');
      err.status = 401;
      throw err;
    }

    if (currentPassword === newPassword) {
      const err = new Error('Your new password must be different from your current password.');
      err.status = 400;
      throw err;
    }

    const { error: updateErr } = await supabase.auth.admin.updateUserById(actor.id, {
      password: newPassword,
      email_confirm: true,
    });
    if (updateErr) {
      const err = new Error('Unable to update password at this time. Please try again.');
      err.status = 500;
      throw err;
    }

    if (validSet.has(newPassword)) {
      customPasswordHashes.delete(cleanEmail);
    } else {
      customPasswordHashes.set(cleanEmail, sha256(newPassword));
    }

    // Revoke all existing sessions (including current session) after successful password change
    await SessionModel.revokeAllUserSessions(actor.id);

    recordSecurityEvent({
      event: 'password_changed',
      email: cleanEmail,
      userId: actor.id,
      status: 'success',
      message: `Account password updated by signed-in user (${cleanEmail}).`,
      secretsToRedact: secrets,
    });

    // Notify user of password update via Nodemailer (awaited safely for Vercel Serverless)
    await EmailService.sendPasswordChangedAlert({
      to: cleanEmail,
      name: actor.name || cleanEmail,
    }).catch((err) => {
      console.warn('[Nodemailer] Warning: Could not deliver password changed alert:', err.message);
    });

    return {
      success: true,
      email: cleanEmail,
      message: 'Your account password has been changed successfully.',
    };
  },

  /**
   * PB-03: Retrieve sanitized account security logs (passwords are never exposed).
   */
  getSecurityLogs() {
    return securityAuditLogs.map((entry) => sanitizeForLog(entry));
  },

  /**
   * PB-02: Sign In with University Google Workspace (@msunaawan.edu.ph)
   *
   * Security:
   * - Production NEVER authenticates from a plain request-supplied `email`.
   * - Requires `GOOGLE_OAUTH_ENABLED=true` and a cryptographically verified Supabase-issued
   *   Google OAuth `accessToken` (verified via `supabase.auth.getUser(accessToken)`).
   * - If Google OAuth is not configured in production, returns HTTP 503.
   * - Legacy email-only demo login is permitted ONLY when `NODE_ENV !== 'production'`
   *   AND `ALLOW_DEMO_AUTH === 'true'`.
   */
  async loginWithGoogle(input, rememberMe = true) {
    const payload = typeof input === 'string' ? { email: input } : (input || {});
    const accessToken = typeof payload.accessToken === 'string' ? payload.accessToken.trim() : '';
    const idToken = typeof payload.idToken === 'string' ? payload.idToken.trim() : '';
    const googleOAuthConfigured = process.env.GOOGLE_OAUTH_ENABLED === 'true';

    let verifiedEmail = '';

    if (accessToken) {
      if (process.env.NODE_ENV === 'production' && !googleOAuthConfigured) {
        const err = new Error('Google authentication is not configured for this environment. Please sign in with your university email and password.');
        err.status = 503;
        throw err;
      }

      let authRes;
      try {
        authRes = await supabase.auth.getUser(accessToken);
      } catch (authErr) {
        const err = new Error('Authentication service is temporarily unavailable. Please try again later.');
        err.status = 503;
        throw err;
      }

      if (!authRes || authRes.error || !authRes.data?.user) {
        const err = new Error('Unauthorized: Invalid or expired Google OAuth identity token.');
        err.status = 401;
        throw err;
      }

      const authUser = authRes.data.user;
      const provider = authUser.app_metadata?.provider;
      const providers = Array.isArray(authUser.app_metadata?.providers) ? authUser.app_metadata.providers : [];
      const isGoogleProvider = provider === 'google' || providers.includes('google');
      const isEmailVerified = Boolean(authUser.email_confirmed_at || authUser.confirmed_at);

      if (!isGoogleProvider || !isEmailVerified || !authUser.email) {
        const err = new Error('Unauthorized: Google OAuth token must belong to a verified Google account.');
        err.status = 401;
        throw err;
      }

      verifiedEmail = String(authUser.email).trim().toLowerCase();
    } else if (idToken) {
      // Raw Google ID tokens require a configured Google OAuth client verifier (not configured here)
      const err = new Error(
        googleOAuthConfigured
          ? 'Unauthorized: Invalid or unsupported Google identity token. Use a verified Supabase OAuth access token.'
          : 'Google authentication is not configured for this environment. Please sign in with your university email and password.'
      );
      err.status = googleOAuthConfigured ? 401 : 503;
      throw err;
    } else if (isDemoAuthEnabled()) {
      // Explicit non-production demo mode only
      verifiedEmail = String(payload.email || '').trim().toLowerCase();
    } else {
      const err = new Error(
        googleOAuthConfigured
          ? 'Unauthorized: A verified Google OAuth token is required. Plain email-only sign-in is not permitted.'
          : 'Google authentication is not configured for this environment. Please sign in with your university email and password.'
      );
      err.status = googleOAuthConfigured ? 401 : 503;
      throw err;
    }

    if (!isInstitutionalEmail(verifiedEmail)) {
      const err = new Error('Only official university Gmail accounts (@msunaawan.edu.ph) are accepted.');
      err.status = 400;
      throw err;
    }

    const profile = await UserModel.findByEmail(verifiedEmail);
    if (!profile) {
      const err = new Error(
        'No active university account was found for this Gmail address. Please register or contact the College Secretary.'
      );
      err.status = 404;
      throw err;
    }

    if (profile.account_status === 'Pending_Verification' || !profile.is_whitelisted) {
      const err = new Error('Your account is inactive or pending College Secretary verification.');
      err.status = 403;
      throw err;
    }

    if (!profile.active) {
      const err = new Error('Your account is inactive or pending College Secretary verification.');
      err.status = 403;
      throw err;
    }

    const session = await SessionModel.createSession({
      userId: profile.id,
      email: verifiedEmail,
      role: profile.role,
      origin: profile.origin,
      rememberMe: Boolean(rememberMe),
    });

    return {
      verified: true,
      user: profile,
      defaultRoute: getDefaultRouteForRole(profile.role),
      token: session.token,
      rememberMe: session.rememberMe,
      session: {
        sessionId: session.sessionId,
        rememberMe: session.rememberMe,
        expiresAt: session.expiresAt,
        ttlMs: session.ttlMs,
      },
    };
  },

  /**
   * PB-04: Explicit logout ends the session
   */
  async logoutUser(token, user) {
    const cleanToken = token ? token.replace(/^Bearer\s+/i, '').trim() : null;
    if (cleanToken) {
      await SessionModel.revokeSession(cleanToken);
    }
    if (user?.id) {
      recordSecurityEvent({
        event: 'logout',
        email: user.email,
        userId: user.id,
        status: 'success',
        message: 'User logged out successfully. Session terminated.',
      });
    }
    return {
      success: true,
      message: 'Logged out successfully. Session terminated.',
    };
  },

  /**
   * PB-02 & PB-43: Self-Registration with Automatic Institutional Masterlist Scanning
   * - Enforces strict @msunaawan.edu.ph institutional email & password limitation policy
   * - Scans official masterlist (`masterlist_entry` + legacy unclaimed whitelisted records)
   * - Match found -> auto-verifies & activates immediately with official masterlist role/origin/dept/idNumber
   * - ID mismatch / conflict -> clear 400/409 guidance
   * - Not on masterlist -> queues safely in Pending_Verification for College Secretary review
   */
  async registerUser(input = {}) {
    const composedName =
      input.name ||
      [input.firstName ?? input.first_name, input.lastName ?? input.last_name]
        .filter((part) => typeof part === 'string' && part.trim().length > 0)
        .join(' ');
    const cleanName = String(composedName || '').trim().slice(0, 200);
    const cleanEmail = String(input.email || '').trim().toLowerCase();
    const rawIdNumberInput = input.idNumber ?? input.id_number;
    const rawDepartmentInput = input.department;
    const hasExplicitDepartmentInput =
      rawDepartmentInput !== undefined && rawDepartmentInput !== null && String(rawDepartmentInput).trim() !== '';

    if (!cleanName) {
      const err = new Error('Please enter your full name.');
      err.status = 400;
      throw err;
    }

    if (!isInstitutionalEmail(cleanEmail)) {
      const err = new Error(
        'Only valid official university email accounts (@msunaawan.edu.ph) are accepted.'
      );
      err.status = 400;
      throw err;
    }

    const cleanIdNumber = validateIdNumber(rawIdNumberInput);

    const rawPassword = typeof input.password === 'string' ? input.password : '';
    validatePasswordPolicy(rawPassword, {
      confirmPassword: input.confirmPassword,
      email: cleanEmail,
      fieldLabel: 'password',
    });

    // Validate claimed role alias and Role <-> Unit/School (`origin`) compatibility
    const rawRoleInput = input.requestedRole ?? input.role;
    const claimedRole =
      rawRoleInput !== undefined && rawRoleInput !== null && String(rawRoleInput).trim() !== ''
        ? assertValidRole(rawRoleInput)
        : ROLES.STUDENT;
    const rawOriginInput = input.origin ?? input.unit;
    const claimedOrigin = resolveOriginForRole(claimedRole, rawOriginInput, {
      strict: rawOriginInput !== undefined && rawOriginInput !== null && String(rawOriginInput).trim() !== '',
    });
    const cleanDepartment = resolveDepartmentForRole(claimedRole, rawDepartmentInput, {
      strict: hasExplicitDepartmentInput,
      fallback: 'General',
    });

    const existingUser = await UserModel.findByEmail(cleanEmail);
    const neutralPendingResponse = () => ({
      status: 'pending',
      verified: false,
      masterlistMatched: false,
      verificationSource: 'admin_verification_queue',
      message: UNIFORM_REGISTRATION_PENDING_MESSAGE,
    });

    if (existingUser && existingUser.account_status === 'Pending_Verification') {
      recordUserManagementEvent({
        action: 'duplicate_account_blocked',
        targetUser: existingUser,
        targetEmail: cleanEmail,
        reason: 'Duplicate registration attempted while already pending verification.',
      });
      return neutralPendingResponse();
    }

    if (existingUser && existingUser.account_status === 'Inactive') {
      recordUserManagementEvent({
        action: 'unapproved_access_blocked',
        targetUser: existingUser,
        targetEmail: cleanEmail,
        reason: 'Deactivated or previously rejected account attempted self-registration.',
      });
      const err = new Error(
        'This university email is currently deactivated or was previously rejected. Please contact the College Secretary to reactivate or remove the prior record before re-registering.'
      );
      err.status = 409;
      err.code = 'ACCOUNT_INACTIVE';
      throw err;
    }

    // Check if an existing Active account is already claimed vs a legacy pre-loaded unclaimed whitelist row
    let isLegacyUnclaimedWhitelist = false;
    if (existingUser && existingUser.account_status === 'Active') {
      let existingAuth = null;
      try {
        existingAuth = await findSupabaseAuthUser({
          existingUserId: existingUser.id,
          email: cleanEmail,
        });
      } catch {
        existingAuth = null;
      }
      const explicitlyUnclaimed = existingAuth?.user_metadata?.accountClaimed === false;
      const masterEntryForActive = await MasterlistModel.findByEmail(cleanEmail, { includeInactive: false });
      const unclaimedMasterlistLink = Boolean(masterEntryForActive && !masterEntryForActive.isClaimed);

      if (existingUser.is_whitelisted && (explicitlyUnclaimed || unclaimedMasterlistLink)) {
        isLegacyUnclaimedWhitelist = true;
      } else {
        recordUserManagementEvent({
          action: 'duplicate_account_blocked',
          targetUser: existingUser,
          targetEmail: cleanEmail,
          reason: 'Self-registration attempted for an already registered active account.',
        });
        return neutralPendingResponse();
      }
    }

    // 1. System automatically scans the official institutional Masterlist
    const masterlistScan = await MasterlistModel.scanApplicant({
      email: cleanEmail,
      idNumber: cleanIdNumber,
    });

    if (masterlistScan.reason === 'id_mismatch') {
      recordUserManagementEvent({
        action: 'masterlist_id_mismatch',
        targetEmail: cleanEmail,
        reason: 'Applicant ID number did not match the official masterlist record for this email.',
        metadata: { providedIdNumber: cleanIdNumber },
      });
      const err = new Error(
        'The ID number you entered does not match the official masterlist record for this university email. Please double-check your ID number or contact the College Secretary.'
      );
      err.status = 400;
      err.code = 'MASTERLIST_ID_MISMATCH';
      throw err;
    }

    if (masterlistScan.reason === 'email_id_conflict') {
      recordUserManagementEvent({
        action: 'masterlist_id_conflict',
        targetEmail: cleanEmail,
        reason: 'Applicant ID number is already linked to a different email on the official masterlist.',
        metadata: { providedIdNumber: cleanIdNumber },
      });
      const err = new Error(
        'This ID number is registered to a different university email on the official masterlist. Please double-check your details or contact the College Secretary.'
      );
      err.status = 409;
      err.code = 'MASTERLIST_ID_CONFLICT';
      throw err;
    }

    // Cross-table ID uniqueness guard against `"User".id_number` (`uq_user_id_number_lower`)
    if (cleanIdNumber) {
      const idOwner = await UserModel.findByIdNumber(cleanIdNumber).catch(() => null);
      if (idOwner && (!existingUser || idOwner.id !== existingUser.id)) {
        recordUserManagementEvent({
          action: 'duplicate_id_number_blocked',
          targetUser: idOwner,
          targetEmail: cleanEmail,
          reason: 'Self-registration attempted with an institutional ID number already assigned to another account.',
          metadata: { providedIdNumber: cleanIdNumber },
        });
        const err = new Error(
          'This Student / Employee ID number is linked to another institutional record. Please double-check your ID number or contact the College Secretary.'
        );
        err.status = 409;
        err.code = 'DUPLICATE_ID_NUMBER';
        throw err;
      }
    }

    // 2. Match found in Masterlist (or legacy unclaimed whitelisted row) -> Auto-Verify & Activate immediately!
    if (masterlistScan.matched || isLegacyUnclaimedWhitelist) {
      const matchedEntry = masterlistScan.entry;
      const officialRole = normalizeRoleAlias(matchedEntry?.role || existingUser?.role || ROLES.STUDENT) || ROLES.STUDENT;
      const officialOrigin = resolveOriginForRole(
        officialRole,
        matchedEntry?.origin || existingUser?.origin || claimedOrigin,
        { strict: false }
      );
      const officialDepartment =
        matchedEntry?.department || existingUser?.department || cleanDepartment || 'CESS';
      const officialIdNumber =
        matchedEntry?.idNumber || existingUser?.idNumber || cleanIdNumber || undefined;
      const officialName = cleanName || matchedEntry?.name || existingUser?.name || cleanEmail;

      const activated = await provisionVerifiedUser({
        existingUserId: existingUser?.id || null,
        email: cleanEmail,
        password: rawPassword,
        name: officialName,
        idNumber: officialIdNumber,
        role: officialRole,
        origin: officialOrigin,
        department: officialDepartment,
        accountStatus: 'Active',
        isWhitelisted: true,
        accountClaimed: true,
      });

      if (matchedEntry?.entry_id) {
        await MasterlistModel.markClaimed(matchedEntry.entry_id, activated.id);
      }

      recordUserManagementEvent({
        action: 'whitelist_auto_activated',
        targetUser: activated,
        before: summarizeUserSnapshot(existingUser),
        after: summarizeUserSnapshot(activated),
        reason: 'Automatically verified against the official masterlist during self-registration.',
        metadata: {
          verificationSource: 'masterlist',
          masterlistEntryId: matchedEntry?.entry_id || null,
          academicTerm: matchedEntry?.academicTerm || null,
        },
      });

      await EmailService.sendAccountActivatedEmail({
        to: cleanEmail,
        name: officialName,
        role: officialRole,
        department: officialDepartment,
      }).catch((mailErr) => {
        console.warn(`[Nodemailer] Warning: Could not deliver activation email to ${cleanEmail}:`, mailErr.message);
      });

      return {
        status: 'activated',
        verified: true,
        masterlistMatched: true,
        verificationSource: 'masterlist',
        message:
          'Account verified against the official masterlist and activated immediately. You can sign in now.',
        user: activated,
        defaultRoute: getDefaultRouteForRole(activated.role),
      };
    }

    // 3. Not on Masterlist -> Queue safely in Pending_Verification for College Secretary review.
    // PB-43 Security Criterion: Unapproved users cannot self-assign privileged roles.
    const isPrivilegedClaim = PRIVILEGED_ROLES.has(claimedRole);
    const safePendingRole = claimedRole === ROLES.FACULTY ? ROLES.FACULTY : ROLES.STUDENT;
    pendingRequestedRoles.set(cleanEmail, claimedRole);
    pendingRequestedOrigins.set(cleanEmail, claimedOrigin);

    let pendingUser;
    try {
      pendingUser = await provisionVerifiedUser({
        email: cleanEmail,
        password: rawPassword,
        name: cleanName,
        idNumber: cleanIdNumber || undefined,
        role: safePendingRole,
        requestedRole: claimedRole,
        requestedOrigin: claimedOrigin,
        origin: claimedOrigin,
        department: cleanDepartment,
        accountStatus: 'Pending_Verification',
        isWhitelisted: false,
        accountClaimed: true,
      });
    } catch (provErr) {
      if (provErr?.code === 'DUPLICATE_ID_NUMBER') {
        const err = new Error(
          'This Student / Employee ID number is linked to another institutional record. Please double-check your ID number or contact the College Secretary.'
        );
        err.status = 409;
        err.code = 'DUPLICATE_ID_NUMBER';
        throw err;
      }
      if (provErr?.code === 'EMAIL_ALREADY_REGISTERED' || provErr?.status === 409) {
        recordUserManagementEvent({
          action: 'duplicate_account_blocked',
          targetEmail: cleanEmail,
          reason: 'Concurrent or Auth-level duplicate self-registration suppressed cleanly.',
        });
        return neutralPendingResponse();
      }
      throw provErr;
    }

    if (isPrivilegedClaim) {
      recordUserManagementEvent({
        action: 'privilege_escalation_blocked',
        targetUser: pendingUser,
        targetEmail: cleanEmail,
        after: summarizeUserSnapshot(pendingUser),
        reason: `Unapproved self-registration claimed privileged role '${claimedRole}'; capped to '${safePendingRole}' pending Secretary verification.`,
        metadata: { claimedRole },
      });
    } else {
      recordUserManagementEvent({
        action: 'registration_queued',
        targetUser: pendingUser,
        after: summarizeUserSnapshot(pendingUser),
        reason: 'Applicant not found on current masterlist; queued for College Secretary verification.',
      });
    }

    await EmailService.sendRegistrationQueuedEmail({
      to: cleanEmail,
      name: cleanName,
      requestedRole: claimedRole,
      department: cleanDepartment,
    }).catch((mailErr) => {
      console.warn(`[Nodemailer] Warning: Could not deliver queued registration email to ${cleanEmail}:`, mailErr.message);
    });

    return neutralPendingResponse();
  },

  /**
   * PB-02 & PB-43: Admin (College Secretary) approves a pending registration and assigns verified role
   */
  async approvePendingRegistration(actor, registrationId, overrides = {}) {
    if (!canPerformAction(actor, 'verify_registration')) {
      const err = new Error('Forbidden: Only the College Secretary can approve pending registrations.');
      err.status = 403;
      throw err;
    }

    const reg = await UserModel.findPendingById(registrationId);
    if (!reg) {
      const err = new Error('Pending registration record not found.');
      err.status = 404;
      throw err;
    }

    if (reg.account_status !== 'Pending_Verification') {
      const err = new Error(`Registration is already processed (current status: ${reg.account_status}).`);
      err.status = 409;
      throw err;
    }

    const regEmailKey = String(reg.email || '').trim().toLowerCase();
    const rawOriginOverride = overrides.origin ?? overrides.unit;
    const hasExplicitOriginOverride =
      rawOriginOverride !== undefined && rawOriginOverride !== null && String(rawOriginOverride).trim() !== '';

    // Hydrate requestedRole & requestedOrigin across cold starts if Secretary approves without explicit overrides
    let hydratedRequestedRole = regEmailKey ? pendingRequestedRoles.get(regEmailKey) || null : null;
    let hydratedRequestedOrigin = regEmailKey ? pendingRequestedOrigins.get(regEmailKey) || null : null;
    if ((!overrides.role && !hydratedRequestedRole) || (!hasExplicitOriginOverride && !hydratedRequestedOrigin)) {
      if (reg.id && typeof supabase.auth?.admin?.getUserById === 'function') {
        try {
          const { data: authData, error: authMetaErr } = await supabase.auth.admin.getUserById(reg.id);
          if (!authMetaErr && authData?.user?.user_metadata) {
            const metaRole = normalizeRoleAlias(authData.user.user_metadata.requestedRole);
            if (metaRole && ALL_ROLES.includes(metaRole)) {
              hydratedRequestedRole = metaRole;
            }
            const metaOrigin = normalizeOriginInput(authData.user.user_metadata.requestedOrigin);
            if (metaOrigin === 'CESS' || metaOrigin === 'IDS') {
              hydratedRequestedOrigin = metaOrigin;
            }
          }
        } catch {
          // Best-effort hydration; fall back cleanly to reg.role / reg.origin
        }
      }
    }

    const verifiedRole = overrides.role
      ? assertValidRole(overrides.role)
      : (hydratedRequestedRole || reg.role);
    const hasExplicitDeptOverride =
      overrides.department !== undefined &&
      overrides.department !== null &&
      String(overrides.department).trim() !== '';
    const verifiedDepartment = resolveDepartmentForRole(
      verifiedRole,
      hasExplicitDeptOverride ? overrides.department : reg.department,
      { strict: hasExplicitDeptOverride, fallback: reg.department || 'CESS' }
    );
    const verifiedOrigin = resolveOriginForRole(
      verifiedRole,
      hasExplicitOriginOverride ? rawOriginOverride : (hydratedRequestedOrigin || reg.origin),
      { strict: hasExplicitOriginOverride }
    );

    const verifiedIdNumber =
      overrides.idNumber !== undefined || overrides.id_number !== undefined
        ? normalizeIdNumber(overrides.idNumber ?? overrides.id_number)
        : (reg.idNumber || undefined);

    const verifiedUser = await provisionVerifiedUser({
      existingUserId: reg.id,
      email: reg.email,
      password: overrides.password,
      name: reg.name,
      idNumber: verifiedIdNumber,
      role: verifiedRole,
      requestedRole: null,
      requestedOrigin: null,
      origin: verifiedOrigin,
      department: verifiedDepartment,
      accountStatus: 'Active',
      isWhitelisted: true,
      accountClaimed: true,
    });

    pendingRequestedRoles.delete(regEmailKey);
    pendingRequestedOrigins.delete(regEmailKey);

    recordUserManagementEvent({
      action: 'registration_approved',
      actor,
      targetUser: verifiedUser,
      before: summarizeUserSnapshot(reg),
      after: summarizeUserSnapshot(verifiedUser),
      reason: overrides.reason || 'Verified and approved by College Secretary.',
    });

    // Send real activation email via Nodemailer (awaited safely for Vercel Serverless)
    await EmailService.sendAccountActivatedEmail({
      to: reg.email,
      name: reg.name,
      role: verifiedRole,
      department: verifiedDepartment,
    }).catch((mailErr) => {
      console.warn(`[Nodemailer] Warning: Could not deliver approval email to ${reg.email}:`, mailErr.message);
    });

    return {
      status: 'approved',
      verifiedBy: actor.name,
      user: verifiedUser,
    };
  },

  /**
   * PB-02 & PB-43: Admin (College Secretary) rejects a pending registration
   */
  async rejectPendingRegistration(actor, registrationId, reason) {
    if (!canPerformAction(actor, 'verify_registration')) {
      const err = new Error('Forbidden: Only the College Secretary can reject registrations.');
      err.status = 403;
      throw err;
    }

    const reg = await UserModel.findPendingById(registrationId);
    if (!reg) {
      const err = new Error('Pending registration record not found.');
      err.status = 404;
      throw err;
    }

    const { error } = await supabase
      .from('User')
      .update({
        account_status: 'Inactive',
        is_whitelisted: false,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', registrationId);
    if (error) throw error;

    await UserModel.revokeUserOffices(registrationId);
    await SessionModel.revokeAllUserSessions(registrationId);
    const rejEmailKey = String(reg.email || '').toLowerCase();
    pendingRequestedRoles.delete(rejEmailKey);
    pendingRequestedOrigins.delete(rejEmailKey);
    if (typeof UserModel.invalidateCache === 'function') {
      UserModel.invalidateCache(registrationId);
    }

    const updated = await UserModel.findById(registrationId);

    recordUserManagementEvent({
      action: 'registration_rejected',
      actor,
      targetUser: updated,
      before: summarizeUserSnapshot(reg),
      after: summarizeUserSnapshot(updated),
      reason: reason || 'Application credentials could not be verified against institutional masterlists.',
    });

    // PB-02: Notify student/faculty when Secretary rejects their account (awaited safely for Vercel Serverless)
    if (reg?.email) {
      await EmailService.sendRegistrationRejectedEmail({
        to: reg.email,
        name: reg.name,
        reason: reason || 'Application credentials could not be verified against institutional masterlists.',
      }).catch((mailErr) => {
        console.warn(`[Nodemailer] Warning: Could not deliver rejection email to ${reg.email}:`, mailErr.message);
      });
    }

    return updated;
  },

  /**
   * PB-02 & PB-43: Admin (College Secretary) imports/updates Official Masterlist (`masterlist_entry`)
   * - Deduplicates batch entries without creating fake Supabase Auth accounts for unregistered people
   * - Automatically verifies & activates any already-queued Pending_Verification user matching an imported entry
   * - Keeps active existing accounts synced and linked (`claimed_user_id`)
   */
  async importWhitelist(actor, entries, term = null) {
    if (!canPerformAction(actor, 'manage_whitelist')) {
      const err = new Error('Forbidden: Only the College Secretary can manage the whitelist.');
      err.status = 403;
      throw err;
    }

    if (!Array.isArray(entries) || entries.length === 0) {
      const err = new Error('Please provide at least one whitelist entry.');
      err.status = 400;
      throw err;
    }

    const results = [];
    const seenEmails = new Set();
    const skippedDuplicates = [];
    const invalidEntries = [];
    let createdCount = 0;
    let updatedCount = 0;
    let autoVerifiedPendingCount = 0;

    for (const item of entries) {
      const cleanEmail = (item.email || '').trim().toLowerCase();
      if (!isInstitutionalEmail(cleanEmail)) {
        invalidEntries.push({ email: cleanEmail || null, reason: 'Invalid or non-institutional email.' });
        continue;
      }

      if (seenEmails.has(cleanEmail)) {
        skippedDuplicates.push({ email: cleanEmail, reason: 'Duplicate email within import batch.' });
        continue;
      }
      seenEmails.add(cleanEmail);

      const candidateRole = normalizeRoleAlias(item.role || ROLES.STUDENT);
      if (!candidateRole || !ALL_ROLES.includes(candidateRole)) {
        invalidEntries.push({ email: cleanEmail, reason: `Unsupported role '${item.role}'.` });
        continue;
      }

      const rawItemOrigin = item.origin ?? item.unit;
      let cleanOrigin;
      try {
        cleanOrigin = resolveOriginForRole(candidateRole, rawItemOrigin, {
          strict: rawItemOrigin !== undefined && rawItemOrigin !== null && String(rawItemOrigin).trim() !== '',
        });
      } catch (originErr) {
        invalidEntries.push({ email: cleanEmail, reason: originErr.message });
        continue;
      }

      const existingMaster = await MasterlistModel.findByEmail(cleanEmail, { includeInactive: true });
      const existingUser = await UserModel.findByEmail(cleanEmail);
      let entryIdNumber = '';
      try {
        entryIdNumber = validateIdNumber(item.idNumber ?? item.id_number);
        if (entryIdNumber) {
          await assertIdNumberAvailable(entryIdNumber, {
            excludeUserId: existingUser?.id || null,
            email: cleanEmail,
          });
        }
      } catch (idErr) {
        invalidEntries.push({ email: cleanEmail, reason: idErr.message });
        continue;
      }

      // Guard against violating DevOps's `sync_masterlist_entry_fields` trigger
      // (already-claimed masterlist entry cannot be silently reassigned to a different user).
      if (
        existingMaster?.claimedUserId &&
        existingUser?.id &&
        existingMaster.claimedUserId !== existingUser.id
      ) {
        invalidEntries.push({
          email: cleanEmail,
          reason: 'Masterlist entry is already claimed by another user account and must be unclaimed first.',
        });
        continue;
      }
      const cleanName = String(item.name || existingUser?.name || existingMaster?.name || cleanEmail).trim();
      const hasExplicitItemDept =
        item.department !== undefined && item.department !== null && String(item.department).trim() !== '';
      let cleanDept;
      try {
        cleanDept = resolveDepartmentForRole(
          candidateRole,
          hasExplicitItemDept ? item.department : (existingUser?.department || existingMaster?.department),
          { strict: hasExplicitItemDept, fallback: 'CESS' }
        );
      } catch (deptErr) {
        invalidEntries.push({ email: cleanEmail, reason: deptErr.message });
        continue;
      }

      let claimedUserId = existingMaster?.claimedUserId || null;
      let claimedAt = existingMaster?.claimedAt || null;

      // If an applicant is already waiting in Pending_Verification, auto-verify them immediately!
      if (existingUser && existingUser.account_status === 'Pending_Verification') {
        const activated = await provisionVerifiedUser({
          existingUserId: existingUser.id,
          email: cleanEmail,
          name: existingUser.name || cleanName,
          idNumber: entryIdNumber || existingUser.idNumber || undefined,
          role: candidateRole,
          origin: cleanOrigin,
          department: cleanDept,
          accountStatus: 'Active',
          isWhitelisted: true,
          accountClaimed: true,
        });
        claimedUserId = activated.id;
        claimedAt = new Date().toISOString();
        autoVerifiedPendingCount += 1;

        await EmailService.sendAccountActivatedEmail({
          to: cleanEmail,
          name: activated.name || cleanName,
          role: candidateRole,
          department: cleanDept,
        }).catch((mailErr) => {
          console.warn(`[Nodemailer] Warning: Could not deliver activation email to ${cleanEmail}:`, mailErr.message);
        });
      } else if (existingUser && existingUser.account_status === 'Active') {
        const synced = await provisionVerifiedUser({
          existingUserId: existingUser.id,
          email: cleanEmail,
          name: cleanName,
          idNumber: entryIdNumber || existingUser.idNumber || undefined,
          role: candidateRole,
          origin: cleanOrigin,
          department: cleanDept,
          accountStatus: 'Active',
          isWhitelisted: true,
        });
        claimedUserId = synced.id;
        claimedAt = claimedAt || new Date().toISOString();
      }

      const resolvedEntryTerm = String(item.academicTerm || item.term || term || '').trim() || null;
      const savedEntry = await MasterlistModel.upsertEntry({
        email: cleanEmail,
        name: cleanName,
        idNumber: entryIdNumber || existingUser?.idNumber || null,
        role: candidateRole,
        origin: cleanOrigin,
        department: cleanDept,
        academicTerm: resolvedEntryTerm,
        claimedUserId,
        claimedAt,
        isActive: true,
      });

      if (existingMaster || existingUser) {
        updatedCount += 1;
      } else {
        createdCount += 1;
      }
      results.push(savedEntry);
    }

    recordUserManagementEvent({
      action: 'whitelist_imported',
      actor,
      reason: `Masterlist import${term ? ` (${term})` : ''}: ${createdCount} added, ${updatedCount} updated, ${autoVerifiedPendingCount} pending auto-verified, ${skippedDuplicates.length} duplicate(s) skipped.`,
      metadata: {
        term: term || null,
        importedCount: results.length,
        createdCount,
        updatedCount,
        autoVerifiedPendingCount,
        duplicateCount: skippedDuplicates.length,
        invalidCount: invalidEntries.length,
      },
    });

    return {
      term: term || null,
      academicTerm: term || null,
      importedCount: results.length,
      createdCount,
      updatedCount,
      autoVerifiedPendingCount,
      duplicateCount: skippedDuplicates.length,
      skippedDuplicates,
      invalidEntries,
      entries: results,
    };
  },

  /**
   * PB-43: Admin adds a single masterlist / whitelist entry with duplicate prevention
   */
  async addWhitelistEntry(actor, input = {}) {
    if (!canPerformAction(actor, 'manage_whitelist')) {
      const err = new Error('Forbidden: Only the College Secretary can manage the whitelist.');
      err.status = 403;
      throw err;
    }

    const cleanEmail = (input.email || '').trim().toLowerCase();
    if (!isInstitutionalEmail(cleanEmail)) {
      const err = new Error('Only valid official university email accounts (@msunaawan.edu.ph) are accepted.');
      err.status = 400;
      throw err;
    }

    const safeRole = input.role ? assertValidRole(input.role) : ROLES.STUDENT;
    const existingMaster = await MasterlistModel.findByEmail(cleanEmail, { includeInactive: false });
    const existingUser = await UserModel.findByEmail(cleanEmail);
    if (existingMaster || (existingUser && existingUser.is_whitelisted && existingUser.account_status === 'Active')) {
      recordUserManagementEvent({
        action: 'duplicate_account_blocked',
        actor,
        targetUser: existingUser || existingMaster,
        targetEmail: cleanEmail,
        reason: 'Attempted to add an already whitelisted active email entry.',
      });
      const err = new Error(`Duplicate whitelist entry prevented: '${cleanEmail}' is already on the masterlist.`);
      err.status = 409;
      throw err;
    }

    const entryIdNumber = validateIdNumber(input.idNumber ?? input.id_number);
    if (entryIdNumber) {
      await assertIdNumberAvailable(entryIdNumber, {
        excludeUserId: existingUser?.id || null,
        email: cleanEmail,
      });
    }
    const existingAnyMaster = await MasterlistModel.findByEmail(cleanEmail, { includeInactive: true });
    if (
      existingAnyMaster?.claimedUserId &&
      existingUser?.id &&
      existingAnyMaster.claimedUserId !== existingUser.id
    ) {
      const err = new Error(
        'Masterlist entry is already claimed by another user account and must be unclaimed before reassignment.'
      );
      err.status = 409;
      err.code = 'MASTERLIST_CLAIM_CONFLICT';
      throw err;
    }
    const rawWlOrigin = input.origin ?? input.unit;
    const cleanOrigin = resolveOriginForRole(safeRole, rawWlOrigin, {
      strict: rawWlOrigin !== undefined && rawWlOrigin !== null && String(rawWlOrigin).trim() !== '',
    });
    const cleanName = String(input.name || existingUser?.name || 'University User').trim();
    const hasExplicitWlDept =
      input.department !== undefined && input.department !== null && String(input.department).trim() !== '';
    const cleanDept = resolveDepartmentForRole(
      safeRole,
      hasExplicitWlDept ? input.department : existingUser?.department,
      { strict: hasExplicitWlDept, fallback: 'CESS' }
    );

    let claimedUserId = null;
    let claimedAt = null;
    if (existingUser && existingUser.account_status === 'Pending_Verification') {
      const activated = await provisionVerifiedUser({
        existingUserId: existingUser.id,
        email: cleanEmail,
        name: existingUser.name || cleanName,
        idNumber: entryIdNumber || existingUser.idNumber || undefined,
        role: safeRole,
        origin: cleanOrigin,
        department: cleanDept,
        accountStatus: 'Active',
        isWhitelisted: true,
        accountClaimed: true,
      });
      claimedUserId = activated.id;
      claimedAt = new Date().toISOString();
    }

    const saved = await MasterlistModel.upsertEntry({
      email: cleanEmail,
      name: cleanName,
      idNumber: entryIdNumber || existingUser?.idNumber || null,
      role: safeRole,
      origin: cleanOrigin,
      department: cleanDept,
      academicTerm: input.academicTerm || input.term || null,
      claimedUserId,
      claimedAt,
      isActive: true,
    });

    recordUserManagementEvent({
      action: 'whitelist_entry_added',
      actor,
      targetUser: saved,
      before: summarizeUserSnapshot(existingUser),
      after: summarizeUserSnapshot(saved),
      reason: input.reason || 'Added to approved institutional masterlist.',
    });

    return saved;
  },

  /**
   * PB-43: Admin removes a user/entry from the approved masterlist / whitelist and revokes active access if claimed
   */
  async removeWhitelistEntry(actor, entryOrUserId, reason = null) {
    if (!canPerformAction(actor, 'manage_whitelist')) {
      const err = new Error('Forbidden: Only the College Secretary can manage the whitelist.');
      err.status = 403;
      throw err;
    }

    if (actor.id === entryOrUserId) {
      const err = new Error('You cannot remove your own active administrator account from the whitelist.');
      err.status = 400;
      throw err;
    }

    const masterBefore =
      (await MasterlistModel.findById(entryOrUserId)) ||
      (await MasterlistModel.findByClaimedUserId(entryOrUserId));
    let userBefore = await UserModel.findById(entryOrUserId);
    if (!userBefore && masterBefore?.claimedUserId) {
      userBefore = await UserModel.findById(masterBefore.claimedUserId);
    }
    if (!userBefore && masterBefore?.email) {
      userBefore = await UserModel.findByEmail(masterBefore.email);
    }

    if (!masterBefore && !userBefore) {
      const err = new Error('Whitelist / masterlist record not found.');
      err.status = 404;
      throw err;
    }

    if (userBefore && userBefore.id === actor.id) {
      const err = new Error('You cannot remove your own active administrator account from the whitelist.');
      err.status = 400;
      throw err;
    }

    let updatedMaster = null;
    if (masterBefore) {
      updatedMaster = await MasterlistModel.deactivateByIdOrEmail(masterBefore.entry_id);
    } else if (userBefore?.email) {
      updatedMaster = await MasterlistModel.deactivateByIdOrEmail(userBefore.email);
    }

    let updatedUser = null;
    if (userBefore) {
      updatedUser = await UserModel.deleteWhitelistById(userBefore.id);
      await SessionModel.revokeAllUserSessions(userBefore.id);
    }

    const result = updatedUser || updatedMaster;

    recordUserManagementEvent({
      action: 'whitelist_removed',
      actor,
      targetUser: result,
      before: summarizeUserSnapshot(userBefore || masterBefore),
      after: summarizeUserSnapshot(result),
      reason: reason || 'Removed from approved masterlist / whitelist by College Secretary.',
    });

    return result;
  },

  _resetPendingRequestedRolesCache() {
    pendingRequestedRoles.clear();
    pendingRequestedOrigins.clear();
  },

  /**
   * Lists pending registration requests enriched with the applicant's original `requestedRole`
   * and `requestedOrigin` (hydrated from in-memory cache or Supabase Auth `user_metadata` across cold starts)
   * while keeping their database `role` strictly capped to `student` / `faculty` until Secretary approval.
   */
  async listPendingRegistrations() {
    const pending = await UserModel.getAllPendingRegistrations();
    if (!Array.isArray(pending) || pending.length === 0) return [];

    const missingMetadata = pending.filter((u) => {
      const emailKey = String(u?.email || '').trim().toLowerCase();
      return u?.id && (!emailKey || !pendingRequestedRoles.has(emailKey) || !pendingRequestedOrigins.has(emailKey));
    });

    if (missingMetadata.length > 0 && typeof supabase.auth?.admin?.getUserById === 'function') {
      const CONCURRENCY = 5;
      for (let i = 0; i < missingMetadata.length; i += CONCURRENCY) {
        const batch = missingMetadata.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (u) => {
            try {
              const { data, error } = await supabase.auth.admin.getUserById(u.id);
              if (error || !data?.user?.user_metadata) return;
              const emailKey = String(u.email || '').trim().toLowerCase();
              const rawReqRole = normalizeRoleAlias(data.user.user_metadata.requestedRole);
              if (rawReqRole && ALL_ROLES.includes(rawReqRole) && emailKey) {
                pendingRequestedRoles.set(emailKey, rawReqRole);
              }
              const rawReqOrigin = normalizeOriginInput(data.user.user_metadata.requestedOrigin);
              if ((rawReqOrigin === 'CESS' || rawReqOrigin === 'IDS') && emailKey) {
                pendingRequestedOrigins.set(emailKey, rawReqOrigin);
              }
            } catch {
              // Best-effort hydration; never fail pending listing when Auth Admin lookup is unavailable
            }
          })
        );
      }
    }

    return pending.map((u) => {
      const emailKey = String(u.email || '').trim().toLowerCase();
      const storedRequested = emailKey ? pendingRequestedRoles.get(emailKey) : null;
      const requestedRole = storedRequested && ALL_ROLES.includes(storedRequested)
        ? storedRequested
        : (normalizeRoleAlias(u.requestedRole) || u.role);
      const storedOrigin = emailKey ? pendingRequestedOrigins.get(emailKey) : null;
      const resolvedOrigin = resolveOriginForRole(
        requestedRole,
        storedOrigin || u.requestedOrigin || u.origin,
        { strict: false }
      );
      const resolvedRoleLabel = getRoleLabel(requestedRole, resolvedOrigin);
      return {
        ...u,
        role: requestedRole,
        roleLabel: resolvedRoleLabel,
        assignedRole: u.role,
        origin: resolvedOrigin,
        requestedOrigin: resolvedOrigin,
        requested_origin: resolvedOrigin,
        requestedRole,
        requested_role: requestedRole,
        requestedRoleLabel: resolvedRoleLabel,
        roleClaimedRequiresVerification: Boolean(requestedRole && requestedRole !== u.role),
      };
    });
  },

  /**
   * Returns merged official Masterlist + legacy whitelisted accounts for Secretary management UI.
   */
  async getMergedMasterlist({ includeInactive = false } = {}) {
    const [masterEntries, userWhitelist] = await Promise.all([
      MasterlistModel.findAll({ includeInactive }),
      UserModel.getAllWhitelist(),
    ]);

    const byEmail = new Map();
    for (const u of userWhitelist) {
      const key = String(u.email || '').trim().toLowerCase();
      if (!key) continue;
      byEmail.set(key, {
        ...u,
        isClaimed: true,
        registrationStatus: 'Registered',
        academicTerm: null,
        academic_term: null,
        term: null,
      });
    }

    for (const m of masterEntries) {
      const key = String(m.email || '').trim().toLowerCase();
      if (!key) continue;
      const existing = byEmail.get(key);
      const resolvedTerm = m.academicTerm || m.term || null;
      if (existing) {
        byEmail.set(key, {
          ...existing,
          entry_id: m.entry_id,
          idNumber: existing.idNumber || m.idNumber || '',
          id_number: existing.idNumber || m.idNumber || '',
          academicTerm: resolvedTerm,
          academic_term: resolvedTerm,
          term: resolvedTerm,
          isClaimed: true,
          registrationStatus: 'Registered',
        });
      } else {
        byEmail.set(key, {
          ...m,
          academicTerm: resolvedTerm,
          academic_term: resolvedTerm,
          term: resolvedTerm,
        });
      }
    }

    return Array.from(byEmail.values());
  },

  /**
   * Secretary-only diagnostic scan against the official masterlist.
   */
  async scanMasterlistForAdmin(actor, { email = '', idNumber = '' } = {}) {
    if (!canPerformAction(actor, 'manage_whitelist')) {
      const err = new Error('Forbidden: Only the College Secretary can scan the masterlist.');
      err.status = 403;
      throw err;
    }

    const cleanEmail = String(email || '').trim().toLowerCase();
    if (cleanEmail && !isInstitutionalEmail(cleanEmail)) {
      const err = new Error('Only valid official university email accounts (@msunaawan.edu.ph) are accepted.');
      err.status = 400;
      throw err;
    }

    const scan = await MasterlistModel.scanApplicant({ email: cleanEmail, idNumber });
    const existingUser = cleanEmail ? await UserModel.findByEmail(cleanEmail) : null;
    return {
      ...scan,
      existingUser: existingUser ? summarizeUserSnapshot(existingUser) : null,
    };
  },

  /**
   * Public metadata describing active password limitations for client validation UX.
   */
  getPasswordPolicy() {
    return { ...PASSWORD_POLICY };
  },

  /**
   * Public metadata describing Student / Employee ID number validation rules.
   */
  getIdNumberPolicy() {
    return {
      ...ID_NUMBER_POLICY,
      examples: {
        student: [...ID_NUMBER_POLICY.examples.student],
        employee: [...ID_NUMBER_POLICY.examples.employee],
      },
    };
  },

  getRegistrationRoleCatalog() {
    return {
      roles: getRegistrationRoleCatalog(),
      units: Object.entries(ORIGIN_LABELS).map(([code, label]) => ({ code, label })),
      departments: [...REGISTRATION_DEPARTMENT_OPTIONS],
    };
  },

  /**
   * PB-02 & PB-43: Admin (College Secretary) creates a new user (duplicate-protected)
   * or updates an explicit existing user by ID.
   */
  async saveUserAccount(actor, input = {}) {
    if (!canPerformAction(actor, 'manage_users')) {
      const err = new Error('Forbidden: Only the College Secretary can manage user accounts.');
      err.status = 403;
      throw err;
    }

    const cleanEmail = (input.email || '').trim().toLowerCase();
    if (!isInstitutionalEmail(cleanEmail)) {
      const err = new Error('Email must end with @msunaawan.edu.ph.');
      err.status = 400;
      throw err;
    }

    const targetId = input.id || input.userId || null;
    const verifiedRole = input.role ? assertValidRole(input.role) : ROLES.STUDENT;
    const rawSaveOrigin = input.origin ?? input.unit;
    const hasExplicitSaveOrigin =
      rawSaveOrigin !== undefined && rawSaveOrigin !== null && String(rawSaveOrigin).trim() !== '';

    const existingByEmail = await UserModel.findByEmail(cleanEmail);
    if (!targetId && existingByEmail) {
      recordUserManagementEvent({
        action: 'duplicate_account_blocked',
        actor,
        targetUser: existingByEmail,
        targetEmail: cleanEmail,
        reason: 'Attempted to create a duplicate user account with an existing institutional email.',
      });
      const err = new Error(`Duplicate account prevented: An account with email '${cleanEmail}' already exists.`);
      err.status = 409;
      throw err;
    }

    if (targetId && existingByEmail && existingByEmail.id !== targetId) {
      const err = new Error(`Duplicate email conflict: '${cleanEmail}' belongs to another user.`);
      err.status = 409;
      throw err;
    }

    const before = targetId ? await UserModel.findById(targetId) : null;
    if (targetId && !before) {
      const err = new Error('Target user account not found.');
      err.status = 404;
      throw err;
    }

    const safeOrigin = resolveOriginForRole(
      verifiedRole,
      hasExplicitSaveOrigin ? rawSaveOrigin : before?.origin,
      { strict: hasExplicitSaveOrigin }
    );
    const hasExplicitSaveDept =
      input.department !== undefined && input.department !== null && String(input.department).trim() !== '';
    const safeDepartment = resolveDepartmentForRole(
      verifiedRole,
      hasExplicitSaveDept ? input.department : before?.department,
      { strict: hasExplicitSaveDept, fallback: 'CESS' }
    );

    let accountStatus;
    if (input.accountStatus) {
      accountStatus = input.accountStatus;
    } else if (before) {
      if (input.active === true) {
        accountStatus = 'Active';
      } else if (input.active === false) {
        // Preserve Pending_Verification when editing a pending user whose UI echoes active: false
        accountStatus =
          before.account_status === 'Pending_Verification' ? 'Pending_Verification' : 'Inactive';
      } else {
        accountStatus = before.account_status;
      }
    } else {
      accountStatus = input.active === false ? 'Inactive' : 'Active';
    }
    const isWhitelisted =
      input.isWhitelisted !== undefined ? Boolean(input.isWhitelisted) : accountStatus === 'Active';

    if (before && before.id === actor.id && (accountStatus !== 'Active' || verifiedRole !== ROLES.SECRETARY)) {
      const err = new Error('You cannot deactivate or demote your own active College Secretary account.');
      err.status = 400;
      throw err;
    }

    const nextIdNumber =
      input.idNumber !== undefined || input.id_number !== undefined
        ? validateIdNumber(input.idNumber ?? input.id_number)
        : (before?.idNumber || undefined);

    if (nextIdNumber) {
      await assertIdNumberAvailable(nextIdNumber, {
        excludeUserId: before?.id || null,
        email: cleanEmail,
      });
    }

    const hasExplicitPassword =
      typeof input.password === 'string' && input.password.length > 0;
    if (hasExplicitPassword) {
      validatePasswordPolicy(input.password, {
        confirmPassword: input.confirmPassword,
        email: cleanEmail,
        fieldLabel: 'password',
      });
    }

    const isNewAccount = !before;
    const accountClaimedFlag = isNewAccount
      ? hasExplicitPassword
      : hasExplicitPassword
      ? true
      : undefined;

    const saved = await provisionVerifiedUser({
      existingUserId: before?.id || null,
      email: cleanEmail,
      password: hasExplicitPassword ? input.password : undefined,
      name: input.name || before?.name || 'University User',
      idNumber: nextIdNumber,
      role: verifiedRole,
      origin: safeOrigin,
      department: safeDepartment,
      accountStatus,
      isWhitelisted,
      accountClaimed: accountClaimedFlag,
    });

    if (accountStatus !== 'Active' || (before && before.role !== saved.role)) {
      await SessionModel.revokeAllUserSessions(saved.id);
    }

    let onboardingEmailSent = false;
    if (isNewAccount && accountStatus === 'Active' && typeof EmailService.sendAccountCreatedByAdminEmail === 'function') {
      const mailRes = await EmailService.sendAccountCreatedByAdminEmail({
        to: cleanEmail,
        name: saved.name || input.name || cleanEmail,
        role: getRoleLabel(saved.role, saved.origin),
        department: saved.department || input.department || 'CESS',
        requiresPasswordSetup: !hasExplicitPassword,
      }).catch((mailErr) => {
        console.warn(`[Nodemailer] Warning: Could not deliver admin onboarding email to ${cleanEmail}:`, mailErr.message);
        return { success: false };
      });
      onboardingEmailSent = Boolean(mailRes && mailRes.success);
    }

    recordUserManagementEvent({
      action: before ? 'user_updated' : 'user_created',
      actor,
      targetUser: saved,
      before: summarizeUserSnapshot(before),
      after: summarizeUserSnapshot(saved),
      reason: input.reason || (before ? 'Account updated by College Secretary.' : 'Account created by College Secretary.'),
    });

    if (isNewAccount) {
      return {
        ...saved,
        accountClaimed: hasExplicitPassword,
        requiresPasswordSetup: !hasExplicitPassword,
        onboardingEmailSent,
      };
    }

    return saved;
  },

  /**
   * PB-43: Admin updates a specific user's profile, role, origin, or department
   */
  async updateUserAccount(actor, userId, input = {}) {
    if (!canPerformAction(actor, 'manage_users')) {
      const err = new Error('Forbidden: Only the College Secretary can update user accounts.');
      err.status = 403;
      throw err;
    }

    const existing = await UserModel.findById(userId);
    if (!existing) {
      const err = new Error('User account not found.');
      err.status = 404;
      throw err;
    }

    const targetEmail = input.email ? String(input.email).trim().toLowerCase() : existing.email;
    if (!isInstitutionalEmail(targetEmail)) {
      const err = new Error('Email must end with @msunaawan.edu.ph.');
      err.status = 400;
      throw err;
    }

    if (targetEmail !== existing.email) {
      const conflict = await UserModel.findByEmail(targetEmail);
      if (conflict && conflict.id !== userId) {
        recordUserManagementEvent({
          action: 'duplicate_account_blocked',
          actor,
          targetUser: existing,
          targetEmail,
          reason: `Attempted to change user email to already-registered '${targetEmail}'.`,
        });
        const err = new Error(`Duplicate account prevented: Email '${targetEmail}' is already in use.`);
        err.status = 409;
        throw err;
      }
    }

    const nextRole = input.role ? assertValidRole(input.role) : existing.role;
    const rawNextOrigin = input.origin ?? input.unit;
    const hasExplicitNextOrigin =
      rawNextOrigin !== undefined && rawNextOrigin !== null && String(rawNextOrigin).trim() !== '';
    const nextOrigin = resolveOriginForRole(
      nextRole,
      hasExplicitNextOrigin ? rawNextOrigin : existing.origin,
      { strict: hasExplicitNextOrigin }
    );
    const hasExplicitNextDept =
      input.department !== undefined && input.department !== null && String(input.department).trim() !== '';
    const nextDepartment = resolveDepartmentForRole(
      nextRole,
      hasExplicitNextDept ? input.department : existing.department,
      { strict: hasExplicitNextDept, fallback: existing.department || 'CESS' }
    );
    const nextName = input.name !== undefined ? String(input.name).trim() : existing.name;
    let nextStatus;
    if (input.accountStatus) {
      nextStatus = input.accountStatus;
    } else if (input.active === true) {
      nextStatus = 'Active';
    } else if (input.active === false) {
      // Preserve Pending_Verification when editing a pending user whose UI echoes active: false
      nextStatus =
        existing.account_status === 'Pending_Verification' ? 'Pending_Verification' : 'Inactive';
    } else {
      nextStatus = existing.account_status;
    }
    const nextWhitelisted =
      input.isWhitelisted !== undefined ? Boolean(input.isWhitelisted) : nextStatus === 'Active';

    if (existing.id === actor.id && (nextStatus !== 'Active' || nextRole !== ROLES.SECRETARY)) {
      const err = new Error('You cannot deactivate or remove your own College Secretary role.');
      err.status = 400;
      throw err;
    }

    const nextIdNumber =
      input.idNumber !== undefined || input.id_number !== undefined
        ? validateIdNumber(input.idNumber ?? input.id_number)
        : (existing.idNumber || undefined);

    if (nextIdNumber) {
      await assertIdNumberAvailable(nextIdNumber, {
        excludeUserId: existing.id,
        email: targetEmail,
      });
    }

    const updated = await provisionVerifiedUser({
      existingUserId: existing.id,
      email: targetEmail,
      password: input.password,
      name: nextName,
      idNumber: nextIdNumber,
      role: nextRole,
      origin: nextOrigin,
      department: nextDepartment,
      accountStatus: nextStatus,
      isWhitelisted: nextWhitelisted,
    });

    const hasAvatarUpdate =
      Object.prototype.hasOwnProperty.call(input, 'avatar_url') ||
      Object.prototype.hasOwnProperty.call(input, 'avatarUrl');
    const hasSignatureUpdate =
      Object.prototype.hasOwnProperty.call(input, 'signature_url') ||
      Object.prototype.hasOwnProperty.call(input, 'signatureUrl');

    let finalUser = updated;
    if (hasAvatarUpdate || hasSignatureUpdate) {
      const mediaPatch = {};
      if (hasAvatarUpdate) {
        mediaPatch.avatar_url = this.validateProfileMediaUrl(
          input.avatar_url !== undefined ? input.avatar_url : input.avatarUrl,
          'avatar URL'
        );
      }
      if (hasSignatureUpdate) {
        mediaPatch.signature_url = this.validateProfileMediaUrl(
          input.signature_url !== undefined ? input.signature_url : input.signatureUrl,
          'signature URL'
        );
      }
      const mediaUpdated = await UserModel.updateProfileMedia(existing.id, mediaPatch);
      if (mediaUpdated) finalUser = mediaUpdated;
    }

    if (nextStatus !== 'Active' || existing.role !== finalUser.role) {
      await SessionModel.revokeAllUserSessions(userId);
    }

    recordUserManagementEvent({
      action: existing.role !== finalUser.role ? 'user_role_changed' : 'user_updated',
      actor,
      targetUser: finalUser,
      before: summarizeUserSnapshot(existing),
      after: summarizeUserSnapshot(finalUser),
      reason: input.reason || 'Account updated by College Secretary.',
    });

    return finalUser;
  },

  validateProfileMediaUrl(value, fieldLabel = 'media URL') {
    if (value === null || value === undefined || String(value).trim() === '') {
      return null;
    }
    if (typeof value !== 'string') {
      const err = new Error(`Invalid ${fieldLabel}: expected a string or null.`);
      err.status = 400;
      throw err;
    }
    const trimmed = value.trim();
    if (trimmed.length > 2_500_000) {
      const err = new Error(`Invalid ${fieldLabel}: image payload exceeds 2.5 MB limit.`);
      err.status = 400;
      throw err;
    }
    const isSafeDataImage = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed);
    const isSafeHttpUrl = /^https?:\/\/[^\s<>"]+$/i.test(trimmed);
    const isSafeApiPath = /^\/api\/[^\s<>"]+$/i.test(trimmed);
    if (!isSafeDataImage && !isSafeHttpUrl && !isSafeApiPath) {
      const err = new Error(
        `Invalid ${fieldLabel}: only PNG/JPEG/WEBP/GIF data URLs, HTTP(S) URLs, or /api/ paths are permitted.`
      );
      err.status = 400;
      throw err;
    }
    return trimmed;
  },

  async updateOwnProfileMedia(actor, { avatarUrl, signatureUrl } = {}) {
    if (!actor || !actor.id || !actor.active) {
      const err = new Error('Unauthorized: Active account required.');
      err.status = 401;
      throw err;
    }
    const mediaPatch = {};
    if (avatarUrl !== undefined) {
      mediaPatch.avatar_url = this.validateProfileMediaUrl(avatarUrl, 'avatar URL');
    }
    if (signatureUrl !== undefined) {
      mediaPatch.signature_url = this.validateProfileMediaUrl(signatureUrl, 'signature URL');
    }
    if (Object.keys(mediaPatch).length === 0) {
      const err = new Error('Provide avatar_url or signature_url to update.');
      err.status = 400;
      throw err;
    }
    const updated = await UserModel.updateProfileMedia(actor.id, mediaPatch);
    return (
      updated || {
        ...actor,
        ...(Object.prototype.hasOwnProperty.call(mediaPatch, 'avatar_url')
          ? { avatarUrl: mediaPatch.avatar_url, avatar_url: mediaPatch.avatar_url }
          : {}),
        ...(Object.prototype.hasOwnProperty.call(mediaPatch, 'signature_url')
          ? { signatureUrl: mediaPatch.signature_url, signature_url: mediaPatch.signature_url }
          : {}),
      }
    );
  },

  /**
   * PB-43: Admin updates only a user's assigned role/unit cleanly
   */
  async updateUserRole(actor, userId, { role, origin, department, reason } = {}) {
    if (!role) {
      const err = new Error('role is required.');
      err.status = 400;
      throw err;
    }
    return this.updateUserAccount(actor, userId, { role, origin, department, reason: reason || 'Role assignment updated.' });
  },

  /**
   * PB-43: Admin activates or deactivates a user account
   */
  async updateUserStatus(actor, userId, { active, accountStatus, reason } = {}) {
    if (!canPerformAction(actor, 'manage_users')) {
      const err = new Error('Forbidden: Only the College Secretary can update account status.');
      err.status = 403;
      throw err;
    }

    const existing = await UserModel.findById(userId);
    if (!existing) {
      const err = new Error('User account not found.');
      err.status = 404;
      throw err;
    }

    let targetStatus = accountStatus;
    if (!targetStatus && typeof active === 'boolean') {
      targetStatus = active ? 'Active' : 'Inactive';
    }
    if (!['Active', 'Inactive', 'Pending_Verification'].includes(targetStatus)) {
      const err = new Error("Invalid status. Permitted values: 'Active', 'Inactive', or 'Pending_Verification' (or boolean active).");
      err.status = 400;
      throw err;
    }

    if (existing.id === actor.id && targetStatus !== 'Active') {
      const err = new Error('You cannot deactivate your own active College Secretary account.');
      err.status = 400;
      throw err;
    }

    const targetWhitelisted = targetStatus === 'Active';
    const { error } = await supabase
      .from('User')
      .update({
        account_status: targetStatus,
        is_whitelisted: targetWhitelisted,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId);
    if (error) throw error;

    if (targetStatus === 'Active') {
      const officeName = ROLE_TO_OFFICE_NAME[existing.role];
      await UserModel.revokeUserOffices(userId);
      if (officeName) {
        const officeId = await UserModel.getOfficeIdByName(officeName);
        if (officeId) {
          await supabase.from('user_office').insert({ user_id: userId, office_id: officeId });
        }
      }
    } else {
      await UserModel.revokeUserOffices(userId);
      await SessionModel.revokeAllUserSessions(userId);
    }

    if (typeof UserModel.invalidateCache === 'function') {
      UserModel.invalidateCache(userId);
    }
    const updated = await UserModel.findById(userId);

    recordUserManagementEvent({
      action: 'user_status_changed',
      actor,
      targetUser: updated,
      before: summarizeUserSnapshot(existing),
      after: summarizeUserSnapshot(updated),
      reason: reason || `Account status set to ${targetStatus}.`,
    });

    return updated;
  },

  /**
   * PB-43: Admin (College Secretary) permanently deletes an unused, mistaken, or duplicate account.
   * - Guards against self-deletion (400)
   * - Guards document audit integrity: refuses hard-delete (409 USER_HAS_DOCUMENTS) if the user
   *   has submitted document requests, unless `forceDeactivate: true` is passed (soft-deactivates).
   * - When no submitted documents exist, cleanly removes DB rows, unlinks masterlist claim,
   *   revokes sessions, and removes the Supabase Auth user so the email can be registered fresh.
   */
  async deleteUserAccount(actor, userId, { reason = null, forceDeactivate = false } = {}) {
    if (!canPerformAction(actor, 'manage_users')) {
      const err = new Error('Forbidden: Only the College Secretary can delete user accounts.');
      err.status = 403;
      throw err;
    }

    if (!userId) {
      const err = new Error('User ID is required.');
      err.status = 400;
      throw err;
    }

    if (actor.id === userId) {
      const err = new Error('You cannot delete your own active College Secretary account.');
      err.status = 400;
      throw err;
    }

    const existing = await UserModel.findById(userId);
    if (!existing) {
      const err = new Error('User account not found.');
      err.status = 404;
      throw err;
    }

    // Check if user has submitted any document requests (ON DELETE RESTRICT in Document_Request)
    let hasSubmittedDocuments = false;
    try {
      const { data: docs, error: docErr } = await supabase
        .from('document_request')
        .select('document_id')
        .eq('requester_id', userId)
        .limit(1);
      if (!docErr && Array.isArray(docs) && docs.length > 0) {
        hasSubmittedDocuments = true;
      }
    } catch {
      // If table unavailable in isolated mock, treat as no documents
    }

    if (hasSubmittedDocuments) {
      if (forceDeactivate) {
        const deactivated = await this.updateUserStatus(actor, userId, {
          active: false,
          reason:
            reason ||
            'Account deactivated instead of permanently deleted to preserve submitted document records.',
        });
        return {
          deleted: false,
          deactivated: true,
          mode: 'soft_deactivated',
          userId,
          user: deactivated,
          message:
            'This account has existing submitted documents and was safely deactivated instead of deleted to preserve the audit trail.',
        };
      }

      const err = new Error(
        'Cannot permanently delete this account because it has submitted document requests in the audit trail. Deactivate the account instead (or pass forceDeactivate=true).'
      );
      err.status = 409;
      err.code = 'USER_HAS_DOCUMENTS';
      throw err;
    }

    // 1. Revoke all active sessions
    await SessionModel.revokeAllUserSessions(userId);

    // 2. Unlink masterlist claim if any so the official slot remains reusable
    if (typeof MasterlistModel.clearClaimedByUserId === 'function') {
      await MasterlistModel.clearClaimedByUserId(userId).catch(() => 0);
    }

    // 3. Remove junction & auxiliary rows safely before deleting `"User"`
    await supabase.from('user_office').delete().eq('user_id', userId).catch(() => null);
    await supabase.from('user_role').delete().eq('user_id', userId).catch(() => null);
    await supabase.from('notification_preference').delete().eq('user_id', userId).catch(() => null);
    await supabase.from('notification_log').delete().eq('recipient_id', userId).catch(() => null);

    const { error: deleteUserErr } = await supabase.from('User').delete().eq('user_id', userId);
    if (deleteUserErr) {
      const msg = String(deleteUserErr.message || '');
      if (/foreign key|violates|restrict|23503/i.test(msg)) {
        const err = new Error(
          'Cannot permanently delete this account because it is referenced by existing system records. Deactivate the account instead.'
        );
        err.status = 409;
        err.code = 'USER_HAS_REFERENCES';
        throw err;
      }
      throw new Error(`Failed to delete user record: ${msg}`);
    }

    // 4. Delete from Supabase Auth (best-effort if already removed)
    if (typeof supabase.auth?.admin?.deleteUser === 'function') {
      const { error: authDelErr } = await supabase.auth.admin.deleteUser(userId);
      if (authDelErr && !/not found|does not exist/i.test(String(authDelErr.message || ''))) {
        console.warn(`[PB-43] Warning: Could not delete Supabase Auth user ${userId}:`, authDelErr.message);
      }
    }

    // 5. Clear runtime caches
    UserModel.setCachedIdNumber(userId, '');
    if (typeof UserModel.invalidateCache === 'function') {
      UserModel.invalidateCache(userId);
    }
    const cleanEmail = String(existing.email || '').trim().toLowerCase();
    if (cleanEmail) {
      pendingRequestedRoles.delete(cleanEmail);
      pendingRequestedOrigins.delete(cleanEmail);
      customPasswordHashes.delete(cleanEmail);
      otpFailedAttempts.delete(cleanEmail);
    }

    const deletedSnapshot = summarizeUserSnapshot(existing);
    recordUserManagementEvent({
      action: 'user_deleted',
      actor,
      targetUser: existing,
      before: deletedSnapshot,
      after: null,
      reason: reason || 'User account permanently removed by College Secretary.',
    });

    return {
      deleted: true,
      mode: 'hard_deleted',
      userId,
      deletedUser: deletedSnapshot,
      message: `Account for ${existing.name || existing.email} has been permanently removed.`,
    };
  },

  /**
   * PB-43: Retrieve traceable user/role/whitelist audit logs (Secretary only)
   */
  getUserManagementAuditLogs({ action = null, targetUserId = null, targetEmail = null, limit = 100 } = {}) {
    let items = userManagementAuditLogs;
    if (action) {
      items = items.filter((e) => e.action === action);
    }
    if (targetUserId) {
      items = items.filter((e) => e.targetUserId === targetUserId);
    }
    if (targetEmail) {
      const clean = String(targetEmail).trim().toLowerCase();
      items = items.filter((e) => String(e.targetEmail || '').toLowerCase() === clean);
    }
    const cap = Math.max(1, Math.min(Number(limit) || 100, 500));
    return items.slice(0, cap);
  },
};

module.exports = {
  ...AuthService,
  PASSWORD_POLICY,
  ID_NUMBER_POLICY,
  validatePasswordPolicy,
  validateIdNumber,
  provisionVerifiedUser,
  getPasswordsForRole,
  isDemoAuthEnabled,
  sanitizeForLog,
  recordSecurityEvent,
  recordUserManagementEvent,
};
