const AuthService = require('../services/authService');
const UserModel = require('../models/userModel');
const { isHeaderAuthAllowed } = require('../middleware/authMiddleware');
const { getRoleLabel, getDefaultRouteForRole } = require('../utils/roles');

function sortByCreatedAt(items = [], sortParam = '', defaultOrder = 'newest') {
  const norm = String(sortParam || defaultOrder || 'newest').trim().toLowerCase();
  const ascending = norm === 'oldest' || norm === 'asc';
  const getTime = (item) => {
    const raw = item?.created_at || item?.createdAt || item?.updated_at || item?.updatedAt || null;
    if (!raw) return null;
    const ms = new Date(raw).getTime();
    return Number.isFinite(ms) ? ms : null;
  };
  return [...items].sort((a, b) => {
    const ta = getTime(a);
    const tb = getTime(b);
    if (ta === null && tb === null) return 0;
    if (ta === null) return 1;
    if (tb === null) return -1;
    return ascending ? ta - tb : tb - ta;
  });
}

function paginateArray(items = [], query = {}) {
  const total = items.length;
  const rawPage = query?.page;
  const rawLimit = query?.limit ?? query?.pageSize;
  const hasPagination =
    (rawPage !== undefined && rawPage !== null && String(rawPage).trim() !== '') ||
    (rawLimit !== undefined && rawLimit !== null && String(rawLimit).trim() !== '');

  if (!hasPagination) {
    return {
      items,
      count: total,
      total,
      pagination: null,
    };
  }

  const parsedLimit = Number(rawLimit);
  const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1
    ? Math.min(100, Math.floor(parsedLimit))
    : 15;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const parsedPage = Number(rawPage);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1
    ? Math.min(totalPages, Math.floor(parsedPage))
    : 1;
  const start = (page - 1) * limit;
  const sliced = items.slice(start, start + limit);

  return {
    items: sliced,
    count: sliced.length,
    total,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    },
  };
}

const AuthController = {
  /** GET /api/auth/password-policy — Public password & ID number limitation rules for Sign Up / Reset UI */
  async getPasswordPolicy(req, res) {
    res.json({
      policy: AuthService.getPasswordPolicy(),
      idNumberPolicy: AuthService.getIdNumberPolicy(),
    });
  },

  /** GET /api/auth/roles & /api/auth/registration-options — Public role catalog & allowed Unit/School (origin) constraints */
  async getRegistrationRoles(req, res) {
    res.json(AuthService.getRegistrationRoleCatalog());
  },

  /** POST /api/auth/login — Sign In with Email & Password */
  async login(req, res, next) {
    try {
      const { email, password, rememberMe } = req.body;
      const result = await AuthService.loginUser(email, password, rememberMe);
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/google — Sign In with University Google Workspace */
  async loginGoogle(req, res, next) {
    try {
      const { email, accessToken, idToken, rememberMe } = req.body || {};
      const result = await AuthService.loginWithGoogle({ email, accessToken, idToken }, rememberMe);
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/register — Register via Whitelist Auto-Verify or Admin Approval Queue */
  async register(req, res, next) {
    try {
      const result = await AuthService.registerUser(req.body);
      const statusCode = result.status === 'activated' ? 201 : 202;
      res.status(statusCode).json(result);
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/logout — Explicit logout ending the session (PB-04) */
  async logout(req, res, next) {
    try {
      const token =
        req.headers.authorization ||
        (isHeaderAuthAllowed() ? req.headers['x-session-token'] : null);
      const result = await AuthService.logoutUser(token, req.user);
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/auth/me — Verify current user session, role, default landing route & Remember-Me metadata */
  async me(req, res) {
    res.json({
      verified: true,
      user: req.user,
      defaultRoute: getDefaultRouteForRole(req.user.role),
      session: req.session
        ? {
            sessionId: req.session.sessionId,
            rememberMe: Boolean(req.session.rememberMe),
            expiresAt: req.session.expiresAt,
            lastActiveAt: req.session.lastActiveAt,
            ttlMs: req.session.ttlMs,
          }
        : null,
    });
  },

  /** PATCH/PUT /api/auth/me/avatar — Authenticated user updates or clears own profile photo */
  async updateMyAvatar(req, res, next) {
    try {
      const body = req.body || {};
      const expectedUserId = String(
        body.expectedUserId ?? body.expected_user_id ?? body.userId ?? body.user_id ?? req.headers['x-expected-user-id'] ?? ''
      ).trim();
      if (expectedUserId && expectedUserId !== String(req.user?.id || '')) {
        return res.status(409).json({
          code: 'ACCOUNT_SESSION_MISMATCH',
          error:
            'Your browser session changed to another account. Please refresh the page before updating your profile photo.',
        });
      }
      const avatarUrl =
        Object.prototype.hasOwnProperty.call(body, 'avatar_url')
          ? body.avatar_url
          : Object.prototype.hasOwnProperty.call(body, 'avatarUrl')
          ? body.avatarUrl
          : undefined;
      const updated = await AuthService.updateOwnProfileMedia(req.user, { avatarUrl });
      res.json({
        message: updated.avatarUrl ? 'Profile photo updated.' : 'Profile photo removed.',
        avatarUrl: updated.avatarUrl,
        avatar_url: updated.avatar_url,
        user: updated,
      });
    } catch (err) {
      next(err);
    }
  },

  /** PATCH/PUT /api/auth/me/signature — Authenticated user updates or clears own e-signature */
  async updateMySignature(req, res, next) {
    try {
      const body = req.body || {};
      const expectedUserId = String(
        body.expectedUserId ?? body.expected_user_id ?? body.userId ?? body.user_id ?? req.headers['x-expected-user-id'] ?? ''
      ).trim();
      if (expectedUserId && expectedUserId !== String(req.user?.id || '')) {
        return res.status(409).json({
          code: 'ACCOUNT_SESSION_MISMATCH',
          error:
            'Your browser session changed to another account. Please refresh the page before updating your e-signature.',
        });
      }
      const signatureUrl =
        Object.prototype.hasOwnProperty.call(body, 'signature_url')
          ? body.signature_url
          : Object.prototype.hasOwnProperty.call(body, 'signatureUrl')
          ? body.signatureUrl
          : undefined;
      const updated = await AuthService.updateOwnProfileMedia(req.user, { signatureUrl });
      res.json({
        message: updated.signatureUrl ? 'E-signature updated.' : 'E-signature removed.',
        signatureUrl: updated.signatureUrl,
        signature_url: updated.signature_url,
        user: updated,
      });
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/auth/directory — Active institutional directory for authenticated users */
  async getDirectory(req, res, next) {
    try {
      const people = await UserModel.findAll({ lite: true });
      const includeIdNumber = req.user.role === 'secretary';
      const users = people
        .filter((person) => person.active && (includeIdNumber || person.role !== 'student'))
        .map(({ id, idNumber, name, email, role, origin, department, position, active }) => ({
          id,
          ...(includeIdNumber && { idNumber: idNumber || '' }),
          name,
          email,
          role,
          origin,
          department,
          position,
          active,
        }));
      res.json({ users });
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/auth/whitelist or /api/auth/masterlist — List official masterlist & whitelisted users (Secretary only, PB-43) */
  async getWhitelist(req, res, next) {
    try {
      const includeInactive = req.query?.includeInactive === 'true';
      let list = await AuthService.getMergedMasterlist({ includeInactive });
      const { role, origin, unit, status, search, registrationStatus, term, academicTerm, sort } = req.query || {};
      const unitFilter = origin || unit;
      const termFilter = term ?? academicTerm;
      if (role && role !== 'all') {
        list = list.filter((u) => u.role === String(role).toLowerCase());
      }
      if (unitFilter && unitFilter !== 'all') {
        list = list.filter((u) => String(u.origin || 'CESS').toUpperCase() === String(unitFilter).toUpperCase());
      }
      if (termFilter && String(termFilter).trim() && String(termFilter).trim().toLowerCase() !== 'all') {
        const tq = String(termFilter).trim().toLowerCase();
        list = list.filter((u) => String(u.academicTerm || u.term || '').toLowerCase().includes(tq));
      }
      if (status && status !== 'all') {
        const s = String(status).toLowerCase();
        list = list.filter((u) =>
          s === 'active' ? u.active : s === 'inactive' ? !u.active : String(u.account_status || '').toLowerCase() === s
        );
      }
      if (registrationStatus && registrationStatus !== 'all') {
        const regTarget = String(registrationStatus).toLowerCase();
        list = list.filter((u) => String(u.registrationStatus || '').toLowerCase() === regTarget);
      }
      if (search && String(search).trim()) {
        const q = String(search).trim().toLowerCase();
        list = list.filter(
          (u) =>
            String(u.name || '').toLowerCase().includes(q) ||
            String(u.email || '').toLowerCase().includes(q) ||
            String(u.idNumber || '').toLowerCase().includes(q) ||
            String(u.department || '').toLowerCase().includes(q) ||
            String(u.academicTerm || u.term || '').toLowerCase().includes(q)
        );
      }
      list = sortByCreatedAt(list, sort, 'newest');
      const paged = paginateArray(list, req.query);
      res.json({
        count: paged.count,
        total: paged.total,
        pagination: paged.pagination,
        whitelist: paged.items,
        masterlist: paged.items,
      });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/masterlist/scan — Secretary preview scan against official masterlist */
  async scanMasterlist(req, res, next) {
    try {
      const result = await AuthService.scanMasterlistForAdmin(req.user, req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/whitelist — Add a single entry to approved whitelist (duplicate prevented, PB-43) */
  async addWhitelistEntry(req, res, next) {
    try {
      const saved = await AuthService.addWhitelistEntry(req.user, req.body || {});
      res.status(201).json({ user: saved });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/whitelist/import — Import masterlist entries (Secretary only) */
  async importWhitelist(req, res, next) {
    try {
      const { entries, term, academicTerm } = req.body || {};
      const resolvedTerm = term !== undefined && term !== null ? term : academicTerm;
      const result = await AuthService.importWhitelist(req.user, entries, resolvedTerm);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  },

  /** DELETE /api/auth/whitelist/:id — Remove whitelist entry & revoke access (Secretary only, PB-43) */
  async deleteWhitelist(req, res, next) {
    try {
      const reason = req.body?.reason || req.query?.reason || null;
      const updated = await AuthService.removeWhitelistEntry(req.user, req.params.id, reason);
      res.json({ deleted: true, user: updated });
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/auth/pending — List pending registration requests (Secretary only) */
  async getPendingRegistrations(req, res, next) {
    try {
      let pending = await AuthService.listPendingRegistrations();
      const { search, sort } = req.query || {};
      if (search && String(search).trim()) {
        const q = String(search).trim().toLowerCase();
        pending = pending.filter(
          (u) =>
            String(u.name || '').toLowerCase().includes(q) ||
            String(u.email || '').toLowerCase().includes(q) ||
            String(u.idNumber || '').toLowerCase().includes(q) ||
            String(u.department || '').toLowerCase().includes(q) ||
            String(u.requestedRole || '').toLowerCase().includes(q) ||
            String(u.requestedRoleLabel || '').toLowerCase().includes(q)
        );
      }
      pending = sortByCreatedAt(pending, sort, 'newest');
      const paged = paginateArray(pending, req.query);
      res.json({
        count: paged.count,
        total: paged.total,
        pagination: paged.pagination,
        pendingRegistrations: paged.items,
      });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/pending/:id/approve — Approve pending registration & assign role (Secretary only) */
  async approveRegistration(req, res, next) {
    try {
      const result = await AuthService.approvePendingRegistration(
        req.user,
        req.params.id,
        req.body
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/pending/:id/reject — Reject pending registration (Secretary only) */
  async rejectRegistration(req, res, next) {
    try {
      const result = await AuthService.rejectPendingRegistration(
        req.user,
        req.params.id,
        req.body.reason
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/auth/users — List all users with role/origin/status filters (Secretary only, PB-43) */
  async getAllUsers(req, res, next) {
    try {
      const users = await UserModel.findAll();
      let formatted = users.map((u) => ({
        ...u,
        roleLabel: getRoleLabel(u.role, u.origin),
      }));

      const { role, origin, unit, status, search, includePending, sort } = req.query || {};
      const unitFilter = origin || unit;
      const statusNorm = status ? String(status).toLowerCase() : '';
      const explicitlyRequestedPending =
        statusNorm === 'pending' ||
        statusNorm === 'pending_verification' ||
        String(includePending || '').toLowerCase() === 'true';

      // Exclude Pending_Verification accounts from the Active User Directory by default
      // so unapproved signups remain strictly in GET /api/auth/pending instead of showing as Deactivated.
      if (!explicitlyRequestedPending) {
        formatted = formatted.filter((u) => u.account_status !== 'Pending_Verification');
      }

      if (role && role !== 'all') {
        formatted = formatted.filter((u) => u.role === String(role).toLowerCase());
      }
      if (unitFilter && unitFilter !== 'all') {
        formatted = formatted.filter(
          (u) => String(u.origin || 'CESS').toUpperCase() === String(unitFilter).toUpperCase()
        );
      }
      if (status && statusNorm !== 'all') {
        formatted = formatted.filter((u) => {
          if (statusNorm === 'active') return u.active;
          if (statusNorm === 'inactive') return u.account_status === 'Inactive';
          if (statusNorm === 'pending' || statusNorm === 'pending_verification') {
            return u.account_status === 'Pending_Verification';
          }
          return String(u.account_status || '').toLowerCase() === statusNorm;
        });
      }
      if (search && String(search).trim()) {
        const q = String(search).trim().toLowerCase();
        formatted = formatted.filter(
          (u) =>
            String(u.name || '').toLowerCase().includes(q) ||
            String(u.email || '').toLowerCase().includes(q) ||
            String(u.idNumber || '').toLowerCase().includes(q) ||
            String(u.department || '').toLowerCase().includes(q) ||
            String(u.roleLabel || '').toLowerCase().includes(q)
        );
      }

      formatted = sortByCreatedAt(formatted, sort, 'newest');
      const paged = paginateArray(formatted, req.query);
      res.json({
        count: paged.count,
        total: paged.total,
        pagination: paged.pagination,
        users: paged.items,
      });
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/auth/users/:id — Inspect single user account & role (Secretary only, PB-43) */
  async getUserById(req, res, next) {
    try {
      const user = await UserModel.findById(req.params.id);
      if (!user) {
        return res.status(404).json({ error: 'User account not found.' });
      }
      res.json({
        user: {
          ...user,
          roleLabel: getRoleLabel(user.role, user.origin),
        },
      });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/users — Direct Admin User creation with duplicate prevention (Secretary only, PB-43) */
  async saveUser(req, res, next) {
    try {
      const saved = await AuthService.saveUserAccount(req.user, req.body);
      res.status(201).json({
        user: saved,
        ...(saved?.accountClaimed !== undefined ? { accountClaimed: saved.accountClaimed } : {}),
        ...(saved?.requiresPasswordSetup !== undefined
          ? { requiresPasswordSetup: saved.requiresPasswordSetup }
          : {}),
        ...(saved?.onboardingEmailSent !== undefined
          ? { onboardingEmailSent: saved.onboardingEmailSent }
          : {}),
      });
    } catch (err) {
      next(err);
    }
  },

  /** PUT/PATCH /api/auth/users/:id — Update user profile/role/status (Secretary only, PB-43) */
  async updateUser(req, res, next) {
    try {
      const updated = await AuthService.updateUserAccount(req.user, req.params.id, req.body || {});
      res.json({ user: updated });
    } catch (err) {
      next(err);
    }
  },

  /** PATCH /api/auth/users/:id/role — Assign/change verified role (Secretary only, PB-43) */
  async updateUserRole(req, res, next) {
    try {
      const updated = await AuthService.updateUserRole(req.user, req.params.id, req.body || {});
      res.json({ user: updated });
    } catch (err) {
      next(err);
    }
  },

  /** PATCH /api/auth/users/:id/status — Activate or deactivate account (Secretary only, PB-43) */
  async updateUserStatus(req, res, next) {
    try {
      const updated = await AuthService.updateUserStatus(req.user, req.params.id, req.body || {});
      res.json({ user: updated });
    } catch (err) {
      next(err);
    }
  },

  /** DELETE /api/auth/users/:id — Permanently remove an unused/mistaken user account (Secretary only, PB-43) */
  async deleteUser(req, res, next) {
    try {
      const reason = req.body?.reason || req.query?.reason || null;
      const forceDeactivate =
        req.body?.forceDeactivate === true ||
        String(req.query?.forceDeactivate || '').toLowerCase() === 'true';
      const result = await AuthService.deleteUserAccount(req.user, req.params.id, {
        reason,
        forceDeactivate,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/auth/audit-logs — Traceable user/role/whitelist change logs (Secretary only, PB-43) */
  async getUserManagementAuditLogs(req, res, next) {
    try {
      const { action, targetUserId, targetEmail, limit } = req.query || {};
      const logs = AuthService.getUserManagementAuditLogs({
        action,
        targetUserId,
        targetEmail,
        limit,
      });
      res.json({ count: logs.length, logs });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/forgot-password — Request password reset via registered university email (PB-03) */
  async requestPasswordReset(req, res, next) {
    try {
      const { email, redirectTo } = req.body || {};
      const result = await AuthService.requestPasswordReset(email, {
        redirectTo,
        origin: req.headers.origin,
        referer: req.headers.referer,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/reset-password — Confirm password reset with recovery token & new password (PB-03) */
  async confirmPasswordReset(req, res, next) {
    try {
      const result = await AuthService.confirmPasswordReset(req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/auth/change-password — Signed-in user changes account password (PB-03) */
  async changePassword(req, res, next) {
    try {
      const result = await AuthService.changePassword(req.user, req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/auth/security-logs — Inspect sanitized account security logs (Secretary only, PB-03) */
  async getSecurityLogs(req, res, next) {
    try {
      const logs = AuthService.getSecurityLogs();
      res.json({ count: logs.length, logs });
    } catch (err) {
      next(err);
    }
  },
};

module.exports = AuthController;
