const crypto = require('crypto');
const supabase = require('../config/database');
const { isProductionRuntime } = require('../config/server');
const UserModel = require('../models/userModel');
const SessionModel = require('../models/sessionModel');
const EmailService = require('./emailService');
const {
  ROLES,
  ALL_ROLES,
  ROLE_TO_OFFICE_NAME,
  toDbRoleName,
  getRoleLabel,
  isInstitutionalEmail,
  canPerformAction,
} = require('../utils/roles');

/**
 * PB-03: Account Security & Password Reset State
 * - Stores one-time password reset token hashes (never raw passwords)
 * - Tracks custom password hashes after password reset/change
 * - Maintains sanitized account security logs where passwords are NEVER exposed
 */
const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MIN_PASSWORD_LENGTH = 8;
const passwordResetTokens = new Map(); // tokenHash -> { email, userId, expiresAt, used, createdAt }
const customPasswordHashes = new Map(); // email -> sha256(password)
const securityAuditLogs = []; // Sanitized security event log entries
const userManagementAuditLogs = []; // PB-43: Traceable user, role, & whitelist audit log entries
const pendingRequestedRoles = new Map(); // email -> requestedRole captured during unapproved registration

const PRIVILEGED_ROLES = new Set([
  ROLES.SECRETARY,
  ROLES.CHAIRPERSON,
  ROLES.IDS_PRINCIPAL,
  ROLES.DEAN,
  ROLES.OVCAA,
  ROLES.VCAF,
  ROLES.CHANCELLOR,
]);

function assertValidRole(role) {
  const normalized = String(role || '').trim().toLowerCase();
  if (!ALL_ROLES.includes(normalized)) {
    const err = new Error(`Invalid role '${role}'. Permitted roles: ${ALL_ROLES.join(', ')}.`);
    err.status = 400;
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

function normalizeIdNumber(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, 50);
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
  origin = 'CESS',
  department = 'CESS',
  accountStatus = 'Active',
  isWhitelisted = true,
}) {
  const cleanEmail = email.trim().toLowerCase();
  const safeRole = ALL_ROLES.includes(role) ? role : ROLES.STUDENT;
  const safeOrigin = origin === 'IDS' ? 'IDS' : 'CESS';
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
    const initialPassword = hasExplicitPassword ? password : rolePassword;
    const { data: createdAuth, error: authErr } = await supabase.auth.admin.createUser({
      email: cleanEmail,
      password: initialPassword,
      email_confirm: true,
      user_metadata: {
        name,
        role: safeRole,
        department,
        ...(resolvedIdNumber ? { idNumber: resolvedIdNumber } : {}),
      },
    });
    if (authErr) throw new Error(`Auth creation failed: ${authErr.message}`);
    authUserId = createdAuth.user.id;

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
      department,
    };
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
    if (updateAuthErr) throw new Error(`Auth update failed: ${updateAuthErr.message}`);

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
    first_name: firstName,
    last_name: lastName,
    department_or_office: department,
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
  if (userErr) throw new Error(`"User" upsert failed: ${userErr.message}`);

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
    if (!profile) {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: cleanEmail,
        status: 'failure',
        message: 'Password reset request rejected: unregistered university email.',
      });
      const err = new Error(
        'No registered university account was found for this email address. Please register or contact the College Secretary.'
      );
      err.status = 404;
      throw err;
    }

    if (profile.account_status === 'Inactive') {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: cleanEmail,
        userId: profile.id,
        status: 'failure',
        message: 'Password reset request rejected: account is deactivated.',
      });
      const err = new Error(
        'Password reset is unavailable because this account has been deactivated by the College Secretary.'
      );
      err.status = 403;
      throw err;
    }

    if (profile.account_status === 'Pending_Verification' || !profile.is_whitelisted) {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: cleanEmail,
        userId: profile.id,
        status: 'failure',
        message: 'Password reset request rejected: account pending College Secretary verification.',
      });
      const err = new Error(
        'Password reset is unavailable because your registration is still pending verification by the College Secretary.'
      );
      err.status = 403;
      throw err;
    }

    if (!profile.active) {
      recordSecurityEvent({
        event: 'password_reset_request_failed',
        email: cleanEmail,
        userId: profile.id,
        status: 'failure',
        message: 'Password reset request rejected: account is deactivated.',
      });
      const err = new Error(
        'Password reset is unavailable because this account has been deactivated by the College Secretary.'
      );
      err.status = 403;
      throw err;
    }

    // Generate cryptographically secure one-time recovery token & dynamic 6-digit OTP code
    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = sha256(rawToken);
    const otpCode = crypto.randomInt
      ? crypto.randomInt(100000, 1000000).toString()
      : Math.floor(100000 + Math.random() * 900000).toString();
    const scopedOtpHash = sha256(`${cleanEmail}:${otpCode}`);
    const expiresAt = Date.now() + RESET_TOKEN_TTL_MS;

    // Invalidate any prior in-memory OTP/reset records for this user on resend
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
      message: `A 6-digit verification code has been sent to your registered university email (${cleanEmail}).`,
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

    if (!rawToken) {
      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: providedEmail,
        status: 'failure',
        message: 'Password reset confirmation rejected: missing recovery token.',
        secretsToRedact: secrets,
      });
      const err = new Error(
        'Password reset token is required. Please use the reset link sent to your registered university email.'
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
      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: providedEmail || tokenRecord?.email || null,
        userId: tokenRecord?.userId || null,
        status: 'failure',
        message: 'Password reset confirmation rejected: invalid, expired, or already-used recovery token.',
        secretsToRedact: secrets,
      });
      const err = new Error(
        tokenRecord?.used
          ? 'This password reset token has already been used. Please request a new password reset link.'
          : 'Invalid or expired password reset token. Please request a new password reset link.'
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

    if (!newPassword || typeof newPassword !== 'string' || !newPassword.trim()) {
      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: targetEmail,
        userId: tokenRecord.userId,
        status: 'failure',
        message: 'Password reset confirmation rejected: empty new password.',
        secretsToRedact: secrets,
      });
      const err = new Error('Please enter a new password.');
      err.status = 400;
      throw err;
    }

    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: targetEmail,
        userId: tokenRecord.userId,
        status: 'failure',
        message: 'Password reset confirmation rejected: password shorter than minimum length.',
        secretsToRedact: secrets,
      });
      const err = new Error(`Your new password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
      err.status = 400;
      throw err;
    }

    if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      recordSecurityEvent({
        event: 'password_reset_confirm_failed',
        email: targetEmail,
        userId: tokenRecord.userId,
        status: 'failure',
        message: 'Password reset confirmation rejected: password confirmation mismatch.',
        secretsToRedact: secrets,
      });
      const err = new Error('The new passwords you entered do not match.');
      err.status = 400;
      throw err;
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

    if (!newPassword || typeof newPassword !== 'string' || !newPassword.trim()) {
      const err = new Error('Please enter a new password.');
      err.status = 400;
      throw err;
    }

    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      recordSecurityEvent({
        event: 'password_change_failed',
        email: cleanEmail,
        userId: actor.id,
        status: 'failure',
        message: 'Password change rejected: new password shorter than minimum length.',
        secretsToRedact: secrets,
      });
      const err = new Error(`Your new password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
      err.status = 400;
      throw err;
    }

    if (confirmPassword !== undefined && newPassword !== confirmPassword) {
      recordSecurityEvent({
        event: 'password_change_failed',
        email: cleanEmail,
        userId: actor.id,
        status: 'failure',
        message: 'Password change rejected: new password confirmation mismatch.',
        secretsToRedact: secrets,
      });
      const err = new Error('The new passwords you entered do not match.');
      err.status = 400;
      throw err;
    }

    // Verify current password (always via Supabase Auth in production and by default)
    const demoAuthEnabled = isDemoAuthEnabled();
    const { validSet } = getPasswordsForRole(actor.role, actor.origin, cleanEmail);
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
   * PB-02: Registration with Whitelist Auto-Verification OR Admin Verification Queue
   */
  async registerUser(input) {
    const cleanName = (input.name || '').trim();
    const cleanEmail = (input.email || '').trim().toLowerCase();

    if (!cleanName) {
      const err = new Error('Please enter your full name.');
      err.status = 400;
      throw err;
    }

    if (!isInstitutionalEmail(cleanEmail)) {
      const err = new Error('Only official university Gmail accounts (@msunaawan.edu.ph) are accepted.');
      err.status = 400;
      throw err;
    }

    const rawPassword = typeof input.password === 'string' ? input.password : '';
    if (!rawPassword.trim()) {
      const err = new Error('Please choose a password for your account.');
      err.status = 400;
      throw err;
    }

    if (rawPassword.length < MIN_PASSWORD_LENGTH) {
      const err = new Error(`Your password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
      err.status = 400;
      throw err;
    }

    const existingUser = await UserModel.findByEmail(cleanEmail);

    if (existingUser && existingUser.account_status === 'Active') {
      recordUserManagementEvent({
        action: 'duplicate_account_blocked',
        targetUser: existingUser,
        targetEmail: cleanEmail,
        reason: 'Self-registration attempted for an already active account.',
      });
      const err = new Error('An account with this institutional email already exists. Please proceed to Sign In.');
      err.status = 409;
      throw err;
    }

    const cleanIdNumber = normalizeIdNumber(input.idNumber ?? input.id_number);

    // 1. If already pre-registered in "User" with is_whitelisted = true -> Auto-Verify & Activate!
    if (existingUser && existingUser.is_whitelisted && existingUser.account_status !== 'Inactive') {
      const activated = await provisionVerifiedUser({
        existingUserId: existingUser.id,
        email: cleanEmail,
        password: rawPassword,
        name: existingUser.name || cleanName,
        idNumber: existingUser.idNumber || cleanIdNumber || undefined,
        role: existingUser.role,
        origin: existingUser.origin || input.origin || 'CESS',
        department: existingUser.department || input.department || 'CESS',
        accountStatus: 'Active',
        isWhitelisted: true,
      });

      recordUserManagementEvent({
        action: 'whitelist_auto_activated',
        targetUser: activated,
        before: summarizeUserSnapshot(existingUser),
        after: summarizeUserSnapshot(activated),
        reason: 'Verified against approved whitelist during self-registration.',
      });

      // Send real email notification via Nodemailer (awaited safely for Vercel Serverless)
      await EmailService.sendAccountActivatedEmail({
        to: cleanEmail,
        name: existingUser.name || cleanName,
        role: existingUser.role,
        department: existingUser.department || input.department || 'CESS',
      }).catch((mailErr) => {
        console.warn(`[Nodemailer] Warning: Could not deliver activation email to ${cleanEmail}:`, mailErr.message);
      });

      return {
        status: 'activated',
        verificationSource: 'whitelist',
        message: 'Account verified against the official masterlist whitelist and activated immediately.',
        user: activated,
      };
    }

    if (existingUser && existingUser.account_status === 'Pending_Verification') {
      recordUserManagementEvent({
        action: 'duplicate_account_blocked',
        targetUser: existingUser,
        targetEmail: cleanEmail,
        reason: 'Duplicate registration attempted while already pending verification.',
      });
      const err = new Error(
        'Your registration is already pending verification with the College Secretary.'
      );
      err.status = 409;
      throw err;
    }

    if (existingUser && existingUser.account_status === 'Inactive') {
      recordUserManagementEvent({
        action: 'unapproved_access_blocked',
        targetUser: existingUser,
        targetEmail: cleanEmail,
        reason: 'Deactivated or previously rejected account attempted self-registration.',
      });
      const err = new Error(
        'This account is deactivated or was previously rejected by the College Secretary. Please contact the administrator.'
      );
      err.status = 403;
      throw err;
    }

    // 2. Not on Whitelist -> Create in "User" with account_status = 'Pending_Verification', is_whitelisted = false.
    // PB-43 Security Criterion: Unapproved users cannot self-assign privileged roles.
    const claimedRole = String(input.requestedRole || ROLES.STUDENT).trim().toLowerCase();
    const isPrivilegedClaim = PRIVILEGED_ROLES.has(claimedRole);
    const safePendingRole = claimedRole === ROLES.FACULTY ? ROLES.FACULTY : ROLES.STUDENT;
    pendingRequestedRoles.set(cleanEmail, claimedRole);

    const pendingUser = await provisionVerifiedUser({
      email: cleanEmail,
      password: rawPassword,
      name: cleanName,
      idNumber: cleanIdNumber || undefined,
      role: safePendingRole,
      origin: input.origin === 'IDS' ? 'IDS' : 'CESS',
      department: (input.department || 'General').trim(),
      accountStatus: 'Pending_Verification',
      isWhitelisted: false,
    });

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
        reason: 'New unwhitelisted applicant queued for College Secretary verification.',
      });
    }

    // Send real email notification via Nodemailer (awaited safely for Vercel Serverless)
    await EmailService.sendRegistrationQueuedEmail({
      to: cleanEmail,
      name: cleanName,
      requestedRole: safePendingRole,
      department: (input.department || 'General').trim(),
    }).catch((mailErr) => {
      console.warn(`[Nodemailer] Warning: Could not deliver queued registration email to ${cleanEmail}:`, mailErr.message);
    });

    return {
      status: 'pending',
      verificationSource: 'admin_verification_queue',
      message: 'Email not found in pre-loaded whitelist. Registration queued for College Secretary verification.',
      pending: {
        ...pendingUser,
        claimedRole: isPrivilegedClaim ? claimedRole : safePendingRole,
      },
    };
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

    const verifiedRole = overrides.role ? assertValidRole(overrides.role) : reg.role;
    const verifiedDepartment = overrides.department || reg.department;
    const verifiedOrigin = overrides.origin ? (String(overrides.origin).toUpperCase() === 'IDS' ? 'IDS' : 'CESS') : (reg.origin || 'CESS');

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
      origin: verifiedOrigin,
      department: verifiedDepartment,
      accountStatus: 'Active',
      isWhitelisted: true,
    });

    pendingRequestedRoles.delete(String(reg.email || '').toLowerCase());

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
    pendingRequestedRoles.delete(String(reg.email || '').toLowerCase());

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
   * PB-02 & PB-43: Admin (College Secretary) imports/updates Whitelist Masterlist into `"User"` + `user_role`
   * Deduplicates batch entries and updates existing records in place without creating duplicates.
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

      const candidateRole = String(item.role || ROLES.STUDENT).trim().toLowerCase();
      if (!ALL_ROLES.includes(candidateRole)) {
        invalidEntries.push({ email: cleanEmail, reason: `Unsupported role '${item.role}'.` });
        continue;
      }

      const existing = await UserModel.findByEmail(cleanEmail);
      const entryIdNumber = normalizeIdNumber(item.idNumber ?? item.id_number);
      const saved = await provisionVerifiedUser({
        existingUserId: existing?.id || null,
        email: cleanEmail,
        name: (item.name || existing?.name || '').trim(),
        idNumber: entryIdNumber || existing?.idNumber || undefined,
        role: candidateRole,
        origin: item.origin === 'IDS' ? 'IDS' : 'CESS',
        department: (item.department || existing?.department || 'CESS').trim(),
        accountStatus: 'Active',
        isWhitelisted: true,
      });

      if (existing) {
        updatedCount += 1;
      } else {
        createdCount += 1;
      }
      results.push(saved);
    }

    recordUserManagementEvent({
      action: 'whitelist_imported',
      actor,
      reason: `Masterlist whitelist import${term ? ` (${term})` : ''}: ${createdCount} created, ${updatedCount} synced, ${skippedDuplicates.length} duplicate(s) skipped.`,
      metadata: {
        term: term || null,
        importedCount: results.length,
        createdCount,
        updatedCount,
        duplicateCount: skippedDuplicates.length,
        invalidCount: invalidEntries.length,
      },
    });

    return {
      importedCount: results.length,
      createdCount,
      updatedCount,
      duplicateCount: skippedDuplicates.length,
      skippedDuplicates,
      invalidEntries,
      entries: results,
    };
  },

  /**
   * PB-43: Admin adds a single whitelist entry with duplicate prevention
   */
  async addWhitelistEntry(actor, input = {}) {
    if (!canPerformAction(actor, 'manage_whitelist')) {
      const err = new Error('Forbidden: Only the College Secretary can manage the whitelist.');
      err.status = 403;
      throw err;
    }

    const cleanEmail = (input.email || '').trim().toLowerCase();
    if (!isInstitutionalEmail(cleanEmail)) {
      const err = new Error('Email must end with @msunaawan.edu.ph.');
      err.status = 400;
      throw err;
    }

    const safeRole = input.role ? assertValidRole(input.role) : ROLES.STUDENT;
    const existing = await UserModel.findByEmail(cleanEmail);
    if (existing && existing.is_whitelisted && existing.account_status === 'Active') {
      recordUserManagementEvent({
        action: 'duplicate_account_blocked',
        actor,
        targetUser: existing,
        targetEmail: cleanEmail,
        reason: 'Attempted to add an already whitelisted active email entry.',
      });
      const err = new Error(`Duplicate whitelist entry prevented: '${cleanEmail}' is already whitelisted.`);
      err.status = 409;
      throw err;
    }

    const entryIdNumber = normalizeIdNumber(input.idNumber ?? input.id_number);
    const saved = await provisionVerifiedUser({
      existingUserId: existing?.id || null,
      email: cleanEmail,
      name: (input.name || existing?.name || 'University User').trim(),
      idNumber: entryIdNumber || existing?.idNumber || undefined,
      role: safeRole,
      origin: input.origin === 'IDS' ? 'IDS' : 'CESS',
      department: (input.department || existing?.department || 'CESS').trim(),
      accountStatus: 'Active',
      isWhitelisted: true,
    });

    recordUserManagementEvent({
      action: 'whitelist_entry_added',
      actor,
      targetUser: saved,
      before: summarizeUserSnapshot(existing),
      after: summarizeUserSnapshot(saved),
      reason: input.reason || 'Added to approved institutional whitelist.',
    });

    return saved;
  },

  /**
   * PB-43: Admin removes a user from the approved whitelist and revokes active access
   */
  async removeWhitelistEntry(actor, userId, reason = null) {
    if (!canPerformAction(actor, 'manage_whitelist')) {
      const err = new Error('Forbidden: Only the College Secretary can manage the whitelist.');
      err.status = 403;
      throw err;
    }

    if (actor.id === userId) {
      const err = new Error('You cannot remove your own active administrator account from the whitelist.');
      err.status = 400;
      throw err;
    }

    const before = await UserModel.findById(userId);
    if (!before) {
      const err = new Error('Whitelist user record not found.');
      err.status = 404;
      throw err;
    }

    const updated = await UserModel.deleteWhitelistById(userId);
    await SessionModel.revokeAllUserSessions(userId);

    recordUserManagementEvent({
      action: 'whitelist_removed',
      actor,
      targetUser: updated,
      before: summarizeUserSnapshot(before),
      after: summarizeUserSnapshot(updated),
      reason: reason || 'Removed from approved whitelist by College Secretary.',
    });

    return updated;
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
    const safeOrigin = String(input.origin || 'CESS').toUpperCase() === 'IDS' ? 'IDS' : 'CESS';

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

    const accountStatus = input.accountStatus || (input.active === false ? 'Inactive' : 'Active');
    const isWhitelisted = input.isWhitelisted !== undefined ? input.isWhitelisted : (accountStatus === 'Active');

    if (before && before.id === actor.id && (accountStatus !== 'Active' || verifiedRole !== ROLES.SECRETARY)) {
      const err = new Error('You cannot deactivate or demote your own active College Secretary account.');
      err.status = 400;
      throw err;
    }

    const nextIdNumber =
      input.idNumber !== undefined || input.id_number !== undefined
        ? normalizeIdNumber(input.idNumber ?? input.id_number)
        : (before?.idNumber || undefined);

    const saved = await provisionVerifiedUser({
      existingUserId: before?.id || null,
      email: cleanEmail,
      password: input.password,
      name: input.name || before?.name || 'University User',
      idNumber: nextIdNumber,
      role: verifiedRole,
      origin: safeOrigin,
      department: input.department || before?.department || 'CESS',
      accountStatus,
      isWhitelisted,
    });

    if (accountStatus !== 'Active' || (before && before.role !== saved.role)) {
      await SessionModel.revokeAllUserSessions(saved.id);
    }

    recordUserManagementEvent({
      action: before ? 'user_updated' : 'user_created',
      actor,
      targetUser: saved,
      before: summarizeUserSnapshot(before),
      after: summarizeUserSnapshot(saved),
      reason: input.reason || (before ? 'Account updated by College Secretary.' : 'Account created by College Secretary.'),
    });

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
    const nextOrigin = input.origin ? (String(input.origin).toUpperCase() === 'IDS' ? 'IDS' : 'CESS') : existing.origin;
    const nextDepartment = input.department !== undefined ? String(input.department).trim() : existing.department;
    const nextName = input.name !== undefined ? String(input.name).trim() : existing.name;
    const nextStatus = input.accountStatus || (input.active === false ? 'Inactive' : input.active === true ? 'Active' : existing.account_status);
    const nextWhitelisted = input.isWhitelisted !== undefined ? Boolean(input.isWhitelisted) : (nextStatus === 'Active');

    if (existing.id === actor.id && (nextStatus !== 'Active' || nextRole !== ROLES.SECRETARY)) {
      const err = new Error('You cannot deactivate or remove your own College Secretary role.');
      err.status = 400;
      throw err;
    }

    const nextIdNumber =
      input.idNumber !== undefined || input.id_number !== undefined
        ? normalizeIdNumber(input.idNumber ?? input.id_number)
        : (existing.idNumber || undefined);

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

    if (nextStatus !== 'Active' || existing.role !== updated.role) {
      await SessionModel.revokeAllUserSessions(userId);
    }

    recordUserManagementEvent({
      action: existing.role !== updated.role ? 'user_role_changed' : 'user_updated',
      actor,
      targetUser: updated,
      before: summarizeUserSnapshot(existing),
      after: summarizeUserSnapshot(updated),
      reason: input.reason || 'Account updated by College Secretary.',
    });

    return updated;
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
  provisionVerifiedUser,
  getPasswordsForRole,
  isDemoAuthEnabled,
  sanitizeForLog,
  recordSecurityEvent,
  recordUserManagementEvent,
};
