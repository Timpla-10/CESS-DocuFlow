const UserModel = require('../models/userModel');
const { ROLES } = require('./roles');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves a Faculty member's printed name and Account Settings uploaded signature
 * (`"User".signature_url`) for automatic display in the "Prepared by" section of
 * faculty documents (Syllabi, Document Request attachments, TOS, Class Records, Credentials).
 *
 * When `requireFacultyRole` is true (e.g. Document Requests that may belong to either
 * students or faculty), returns `null` for non-faculty accounts so student documents
 * are never stamped with a faculty "Prepared by" signature.
 */
async function resolveFacultyPreparedBy({
  userId = null,
  email = null,
  fallbackName = '',
  roleHint = null,
  requireFacultyRole = false,
} = {}) {
  let userRecord = null;
  try {
    if (userId && UUID_RE.test(String(userId))) {
      userRecord = await UserModel.findById(String(userId));
    }
    if (!userRecord && email) {
      userRecord = await UserModel.findByEmail(String(email));
    }
  } catch {
    // Graceful fallback to supplied metadata when user lookup fails
  }

  const effectiveRole = String(userRecord?.role || roleHint || '').trim().toLowerCase();
  if (requireFacultyRole && effectiveRole !== ROLES.FACULTY) {
    return null;
  }

  const name = String(userRecord?.name || fallbackName || '').trim();
  const signatureUrl = userRecord?.signatureUrl || userRecord?.signature_url || null;
  if (!name && !signatureUrl) return null;
  return { name, signatureUrl };
}

module.exports = {
  UUID_RE,
  resolveFacultyPreparedBy,
};
