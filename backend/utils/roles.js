/**
 * PB-02 & PB-24: Role definitions, DB enum mappings (matching supabase/supabase_schema.sql),
 * office mappings, role-based access rules, and office-permitted actions.
 */

const ROLES = {
  STUDENT: 'student',
  FACULTY: 'faculty',
  SECRETARY: 'secretary',
  CHAIRPERSON: 'chairperson',
  IDS_PRINCIPAL: 'ids_principal',
  DEAN: 'dean',
  OVCAA: 'ovcaa',
  VCAF: 'vcaf',
  OVCSAS: 'ovcsas',
  CHANCELLOR: 'chancellor',
};

const ALL_ROLES = Object.values(ROLES);
const REQUESTER_ROLES = [ROLES.STUDENT, ROLES.FACULTY];
const REVIEWER_ROLES = [
  ROLES.CHAIRPERSON,
  ROLES.IDS_PRINCIPAL,
  ROLES.DEAN,
  ROLES.OVCAA,
  ROLES.VCAF,
  ROLES.OVCSAS,
  ROLES.CHANCELLOR,
];

/**
 * PB-24: Final approval authority remains strictly with designated personnel
 * (College Dean for college-level requests, Chancellor for higher university-level requests).
 * Intermediate reviewers (Chairperson, IDS Principal, OVCAA, VCAF, OVCSAS) may only endorse, return, or reject.
 */
const FINAL_APPROVAL_ROLES = [ROLES.DEAN, ROLES.VCAF, ROLES.OVCSAS, ROLES.CHANCELLOR];
const APPROVE_DEFER_ROLES = [ROLES.CHAIRPERSON, ROLES.DEAN, ROLES.VCAF, ROLES.OVCSAS];
const NOTICE_PUBLISHER_ROLES = [ROLES.SECRETARY, ROLES.DEAN];
const ENDORSE_ONLY_REVIEWER_ROLES = [
  ROLES.IDS_PRINCIPAL,
  ROLES.OVCAA,
];

const ORIGIN_LABELS = {
  CESS: 'CESS Main Campus',
  IDS: 'Integrated Development School',
};

const IDS_PRINCIPAL_UNIT_LABEL = ORIGIN_LABELS.IDS;
const IDS_PRINCIPAL_DEPARTMENT = 'Integrated Development School (IDS Principal)';
const REGISTRATION_DEPARTMENT_OPTIONS = [
  'BSEd English',
  'BSEd Mathematics',
  'MSEd Sciences',
  'BEED General Curriculum',
  'Master of Secondary Mathematics',
  'Master of General Science',
  'Department of Secondary and Elementary Education',
  'Department of Social Sciences and Humanities',
  'Integrated Development School (Faculty)',
];

const IDS_PRINCIPAL_ACCEPTED_DEPARTMENTS = new Set([
  'integrated development school (ids principal)',
  'integrated developmental school (ids principal)',
  'integrated development school',
  'integrated developmental school',
]);

/**
 * Institutional Role <-> Unit/School (`origin`) constraints:
 * - College Dean exists only under CESS (no College Dean in IDS)
 * - IDS Principal belongs strictly to IDS
 * - Faculty and Student may belong to either CESS or IDS
 * - CESS/University-level offices belong to CESS
 */
const ROLE_ALLOWED_ORIGINS = {
  [ROLES.STUDENT]: ['CESS', 'IDS'],
  [ROLES.FACULTY]: ['CESS', 'IDS'],
  [ROLES.IDS_PRINCIPAL]: ['IDS'],
  [ROLES.DEAN]: ['CESS'],
  [ROLES.CHAIRPERSON]: ['CESS'],
  [ROLES.SECRETARY]: ['CESS'],
  [ROLES.OVCAA]: ['CESS'],
  [ROLES.VCAF]: ['CESS'],
  [ROLES.OVCSAS]: ['CESS'],
  [ROLES.CHANCELLOR]: ['CESS'],
};

const ROLE_ALIASES = {
  student: ROLES.STUDENT,
  faculty: ROLES.FACULTY,
  'faculty member': ROLES.FACULTY,
  faculty_member: ROLES.FACULTY,
  cess_faculty: ROLES.FACULTY,
  'cess faculty': ROLES.FACULTY,
  ids_faculty: ROLES.FACULTY,
  'ids faculty': ROLES.FACULTY,
  ids_principal: ROLES.IDS_PRINCIPAL,
  'ids principal': ROLES.IDS_PRINCIPAL,
  'ids-principal': ROLES.IDS_PRINCIPAL,
  principal: ROLES.IDS_PRINCIPAL,
  school_principal: ROLES.IDS_PRINCIPAL,
  'school principal': ROLES.IDS_PRINCIPAL,
  dean: ROLES.DEAN,
  college_dean: ROLES.DEAN,
  'college dean': ROLES.DEAN,
  chairperson: ROLES.CHAIRPERSON,
  dept_chairperson: ROLES.CHAIRPERSON,
  department_chairperson: ROLES.CHAIRPERSON,
  'department chairperson': ROLES.CHAIRPERSON,
  chair: ROLES.CHAIRPERSON,
  secretary: ROLES.SECRETARY,
  college_secretary_admin: ROLES.SECRETARY,
  college_secretary: ROLES.SECRETARY,
  'college secretary': ROLES.SECRETARY,
  cess_secretary: ROLES.SECRETARY,
  ovcaa: ROLES.OVCAA,
  vcaf: ROLES.VCAF,
  ovcaf: ROLES.VCAF,
  ovcsas: ROLES.OVCSAS,
  chancellor: ROLES.CHANCELLOR,
};

/**
 * Normalizes role strings & common aliases (e.g., 'principal', 'IDS_Principal', 'College_Dean')
 * to canonical app role names from `ALL_ROLES`, or `null` if unsupported.
 */
function normalizeRoleAlias(role) {
  if (role === undefined || role === null) return null;
  const raw = String(role).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!raw) return null;
  if (ALL_ROLES.includes(raw)) return raw;
  if (Object.prototype.hasOwnProperty.call(ROLE_ALIASES, raw)) {
    return ROLE_ALIASES[raw];
  }
  const underscored = raw.replace(/[\s-]+/g, '_');
  if (ALL_ROLES.includes(underscored)) return underscored;
  if (Object.prototype.hasOwnProperty.call(ROLE_ALIASES, underscored)) {
    return ROLE_ALIASES[underscored];
  }
  return null;
}

function normalizeOriginInput(origin) {
  if (origin === undefined || origin === null) return null;
  const raw = String(origin).trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (
    upper === 'IDS' ||
    upper === 'INTEGRATED DEVELOPMENT SCHOOL' ||
    upper === 'INTEGRATED DEVELOPMENTAL SCHOOL' ||
    upper === 'IDS CAMPUS'
  ) {
    return 'IDS';
  }
  if (
    upper === 'CESS' ||
    upper === 'CESS MAIN CAMPUS' ||
    upper === 'COLLEGE OF EDUCATION AND SOCIAL SCIENCES'
  ) {
    return 'CESS';
  }
  return 'INVALID';
}

function getAllowedOriginsForRole(role) {
  const canonical = normalizeRoleAlias(role);
  const allowed = (canonical && ROLE_ALLOWED_ORIGINS[canonical]) || ['CESS'];
  return [...allowed];
}

function getDefaultOriginForRole(role) {
  const raw = String(role || '').trim().toLowerCase();
  if (raw === 'ids_faculty' || raw === 'ids faculty') return 'IDS';
  return getAllowedOriginsForRole(role)[0] || 'CESS';
}

/**
 * Validates and resolves Unit/School (`origin`) for a role.
 * - Defaults to the role's canonical unit when `requestedOrigin` is omitted
 *   (e.g., `ids_principal` -> `'IDS'`, `dean` -> `'CESS'`).
 * - When `strict` is true, rejects invalid role-unit pairs with 400 (`INVALID_ROLE_ORIGIN`).
 * - When `strict` is false, coerces to the role's permitted unit cleanly.
 */
function resolveOriginForRole(role, requestedOrigin, { strict = true } = {}) {
  const canonical = normalizeRoleAlias(role) || ROLES.STUDENT;
  const allowed = getAllowedOriginsForRole(canonical);
  const normalizedOrigin = normalizeOriginInput(requestedOrigin);

  if (normalizedOrigin === null) {
    return getDefaultOriginForRole(role);
  }

  if (normalizedOrigin === 'INVALID') {
    if (strict) {
      const err = new Error(
        `Invalid Unit/School '${requestedOrigin}'. Permitted values: CESS, IDS.`
      );
      err.status = 400;
      err.code = 'INVALID_ORIGIN';
      throw err;
    }
    return allowed[0];
  }

  if (!allowed.includes(normalizedOrigin)) {
    if (strict) {
      let message;
      if (canonical === ROLES.DEAN && normalizedOrigin === 'IDS') {
        message =
          'College Dean is only available under CESS Main Campus (CESS). Integrated Developmental School (IDS) does not have a College Dean.';
      } else if (canonical === ROLES.IDS_PRINCIPAL && normalizedOrigin === 'CESS') {
        message =
          'IDS Principal must be assigned to Integrated Development School (IDS), not CESS.';
      } else {
        const roleName = getRoleLabel(canonical, allowed[0]);
        const allowedText = allowed.map((u) => `${ORIGIN_LABELS[u]} (${u})`).join(' or ');
        message = `${roleName} is only available under ${allowedText} (cannot be assigned to ${normalizedOrigin}).`;
      }
      const err = new Error(message);
      err.status = 400;
      err.code = 'INVALID_ROLE_ORIGIN';
      throw err;
    }
    return allowed[0];
  }

  return normalizedOrigin;
}

/**
 * Validates and resolves Department / Degree Program for a role.
 * - For IDS Principal, automatically assigns `'Integrated Development School (IDS Principal)'`
 *   when omitted or given a legacy IDS variant, and rejects mismatched departments with 400
 *   (`INVALID_ROLE_DEPARTMENT`) when `strict` is true.
 * - Preserves requested department values for all other roles.
 */
function resolveDepartmentForRole(role, requestedDepartment, { strict = true, fallback = 'CESS' } = {}) {
  const canonical = normalizeRoleAlias(role) || ROLES.STUDENT;
  const raw =
    requestedDepartment !== undefined && requestedDepartment !== null
      ? String(requestedDepartment).trim().slice(0, 150)
      : '';

  if (canonical === ROLES.IDS_PRINCIPAL) {
    if (!raw) {
      return IDS_PRINCIPAL_DEPARTMENT;
    }
    const normalized = raw.toLowerCase().replace(/\s+/g, ' ');
    if (IDS_PRINCIPAL_ACCEPTED_DEPARTMENTS.has(normalized)) {
      return IDS_PRINCIPAL_DEPARTMENT;
    }
    if (strict) {
      const err = new Error(
        `IDS Principal must be assigned to '${IDS_PRINCIPAL_DEPARTMENT}', not '${raw}'.`
      );
      err.status = 400;
      err.code = 'INVALID_ROLE_DEPARTMENT';
      throw err;
    }
    return IDS_PRINCIPAL_DEPARTMENT;
  }

  return raw || fallback;
}

/** Maps app role + origin to supabase_schema.sql `user_role_name` enum */
function toDbRoleName(role, origin = 'CESS') {
  const raw = String(role || '').trim().toLowerCase();
  if (raw === 'ids_faculty' || raw === 'ids faculty') return 'IDS_Faculty';
  if (raw === 'cess_faculty' || raw === 'cess faculty') return 'CESS_Faculty';

  const normalized = normalizeRoleAlias(raw) || raw;
  if (normalized === ROLES.STUDENT) return 'Student';
  if (normalized === ROLES.FACULTY) {
    return normalizeOriginInput(origin) === 'IDS' ? 'IDS_Faculty' : 'CESS_Faculty';
  }
  if (normalized === ROLES.IDS_PRINCIPAL) return 'IDS_Principal';
  if (normalized === ROLES.CHAIRPERSON) return 'Dept_Chairperson';
  if (normalized === ROLES.DEAN) return 'College_Dean';
  if (normalized === ROLES.OVCAA) return 'OVCAA';
  if (normalized === ROLES.VCAF) return 'VCAF';
  if (normalized === ROLES.OVCSAS) return 'OVCSAS';
  if (normalized === ROLES.CHANCELLOR) return 'Chancellor';
  if (normalized === ROLES.SECRETARY) return 'College_Secretary_Admin';
  return 'Student';
}

/** Maps supabase_schema.sql `user_role_name` enum back to frontend/API `{ role, origin, roleLabel }` */
function fromDbRoleName(dbRoleName) {
  switch (dbRoleName) {
    case 'Student':
      return { role: 'student', origin: 'CESS', roleLabel: 'Student' };
    case 'CESS_Faculty':
      return { role: 'faculty', origin: 'CESS', roleLabel: 'CESS Faculty' };
    case 'IDS_Faculty':
      return { role: 'faculty', origin: 'IDS', roleLabel: 'IDS Faculty' };
    case 'IDS_Principal':
      return { role: 'ids_principal', origin: 'IDS', roleLabel: 'IDS Principal' };
    case 'Dept_Chairperson':
      return { role: 'chairperson', origin: 'CESS', roleLabel: 'Department Chairperson' };
    case 'College_Dean':
      return { role: 'dean', origin: 'CESS', roleLabel: 'College Dean' };
    case 'OVCAA':
      return { role: 'ovcaa', origin: 'CESS', roleLabel: 'OVCAA' };
    case 'VCAF':
      return { role: 'vcaf', origin: 'CESS', roleLabel: 'VCAF' };
    case 'OVCSAS':
      return { role: 'ovcsas', origin: 'CESS', roleLabel: 'OVCSAS' };
    case 'Chancellor':
      return { role: 'chancellor', origin: 'CESS', roleLabel: 'Chancellor' };
    case 'College_Secretary_Admin':
      return { role: 'secretary', origin: 'CESS', roleLabel: 'College Secretary' };
    default:
      return { role: 'student', origin: 'CESS', roleLabel: 'Student' };
  }
}

/** Maps a role to its `office_name` in the `Office` table */
const ROLE_TO_OFFICE_NAME = {
  secretary: 'College Secretary',
  chairperson: 'Department Chairperson',
  ids_principal: 'IDS Principal',
  dean: 'College Dean',
  ovcaa: 'OVCAA',
  vcaf: 'VCAF',
  ovcsas: 'OVCSAS',
  chancellor: 'Office of the Chancellor',
};

const ROLE_OFFICE = {
  secretary: 'secretary',
  chairperson: 'chairperson',
  ids_principal: 'ids_principal',
  dean: 'dean',
  ovcaa: 'ovcaa',
  vcaf: 'vcaf',
  ovcsas: 'ovcsas',
  chancellor: 'chancellor',
};

function getRoleLabel(role, origin) {
  const canonical = normalizeRoleAlias(role) || role;
  if (canonical === ROLES.FACULTY) {
    return normalizeOriginInput(origin) === 'IDS' ? 'IDS Faculty' : 'CESS Faculty';
  }
  const labels = {
    student: 'Student',
    secretary: 'College Secretary',
    chairperson: 'Department Chairperson',
    ids_principal: 'IDS Principal',
    dean: 'College Dean',
    ovcaa: 'OVCAA',
    vcaf: 'VCAF',
    ovcsas: 'OVCSAS',
    chancellor: 'Chancellor',
  };
  return labels[canonical] || role;
}

/**
 * Returns the canonical role catalog and valid Unit/School (`origin`) options for registration/admin UIs.
 */
function getRegistrationRoleCatalog() {
  const orderedRoles = [
    ROLES.STUDENT,
    ROLES.FACULTY,
    ROLES.IDS_PRINCIPAL,
    ROLES.CHAIRPERSON,
    ROLES.DEAN,
    ROLES.SECRETARY,
    ROLES.OVCAA,
    ROLES.VCAF,
    ROLES.OVCSAS,
    ROLES.CHANCELLOR,
  ];

  const publicAliases = {
    [ROLES.IDS_PRINCIPAL]: ['principal', 'ids_principal'],
    [ROLES.DEAN]: ['dean', 'college_dean'],
    [ROLES.CHAIRPERSON]: ['chairperson', 'dept_chairperson'],
    [ROLES.SECRETARY]: ['secretary', 'college_secretary_admin'],
  };

  return orderedRoles.map((role) => {
    const allowedOrigins = getAllowedOriginsForRole(role);
    const defaultOrigin = allowedOrigins[0];
    return {
      role,
      label: getRoleLabel(role, defaultOrigin),
      aliases: publicAliases[role] || [role],
      dbRoleName: toDbRoleName(role, defaultOrigin),
      allowedOrigins,
      defaultOrigin,
      units: allowedOrigins.map((code) => ({
        code,
        label: ORIGIN_LABELS[code] || code,
      })),
      ...(role === ROLES.IDS_PRINCIPAL
        ? {
            autoAssignedUnit: 'IDS',
            autoAssignedUnitLabel: IDS_PRINCIPAL_UNIT_LABEL,
            autoAssignedDepartment: IDS_PRINCIPAL_DEPARTMENT,
          }
        : {}),
      requiresSecretaryVerification: !REQUESTER_ROLES.includes(role),
    };
  });
}

function isInstitutionalEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@msunaawan\.edu\.ph$/i.test(trimmed)) {
    return false;
  }
  const localPart = trimmed.split('@')[0];
  if (!localPart || localPart.includes('..')) {
    return false;
  }
  return true;
}

/**
 * Returns the authorized landing route for each role after Sign In
 * so users always land directly on their allowed workspace (never "Access Denied").
 */
function getDefaultRouteForRole(role) {
  const normalized = String(role || '').trim().toLowerCase();
  if (normalized === ROLES.SECRETARY) {
    return '/app/overview';
  }
  if (
    normalized === ROLES.STUDENT ||
    normalized === ROLES.FACULTY ||
    normalized === ROLES.CHAIRPERSON ||
    normalized === ROLES.IDS_PRINCIPAL ||
    normalized === ROLES.DEAN ||
    normalized === ROLES.OVCAA ||
    normalized === ROLES.VCAF ||
    normalized === ROLES.OVCSAS ||
    normalized === ROLES.CHANCELLOR
  ) {
    return '/app/dashboard';
  }
  return '/app/dashboard';
}

function normalizeOfficeNameAlias(name) {
  if (!name || typeof name !== 'string') return name || null;
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'secretary' || lower === 'college secretary' || lower === 'office of the college secretary') {
    return 'College Secretary';
  }
  if (
    lower === 'chairperson' ||
    lower === 'department chairperson' ||
    lower === 'dept_chairperson' ||
    lower === 'dept chairperson'
  ) {
    return 'Department Chairperson';
  }
  if (lower === 'ids_principal' || lower === 'ids principal') {
    return 'IDS Principal';
  }
  if (lower === 'dean' || lower === 'college dean' || lower === 'office of the college dean') {
    return 'College Dean';
  }
  if (lower === 'ovcaa' || lower === 'office of the vice chancellor for academic affairs') {
    return 'OVCAA';
  }
  if (
    lower === 'vcaf' ||
    lower === 'ovcaf' ||
    lower === 'vcaf / finance' ||
    lower === 'office of the vice chancellor for administration and finance'
  ) {
    return 'VCAF';
  }
  if (
    lower === 'ovcsas' ||
    lower === 'office of the vice chancellor for student affairs and services'
  ) {
    return 'OVCSAS';
  }
  if (lower === 'chancellor' || lower === 'office of the chancellor') {
    return 'Office of the Chancellor';
  }
  return trimmed;
}

/**
 * Checks whether the user belongs to the office currently holding the document.
 */
function isCurrentHoldingOffice(user, doc) {
  if (!user || !doc) return false;

  if (user.officeIds && Array.isArray(user.officeIds) && doc.current_office_id) {
    if (user.officeIds.includes(doc.current_office_id)) return true;
  }

  const expectedOfficeName = normalizeOfficeNameAlias(ROLE_TO_OFFICE_NAME[user.role]);
  const docOfficeName = normalizeOfficeNameAlias(doc.office?.office_name);
  if (expectedOfficeName && docOfficeName === expectedOfficeName) {
    return true;
  }

  return false;
}

/**
 * Checks whether a reviewing user or their office previously acted on the document in its history.
 */
function hasParticipatedInDocument(user, doc) {
  if (!user || !doc || !REVIEWER_ROLES.includes(user.role)) return false;

  const historyList = Array.isArray(doc.document_history)
    ? doc.document_history
    : Array.isArray(doc.history)
    ? doc.history
    : [];

  if (historyList.length === 0) return false;

  const expectedOfficeName = normalizeOfficeNameAlias(ROLE_TO_OFFICE_NAME[user.role]);
  const userOfficeIds = Array.isArray(user.officeIds) ? user.officeIds : [];

  return historyList.some((h) => {
    const actorId = h.action_by_user_id || h.actor_id;
    if (actorId && actorId === user.id) return true;

    const actionOfficeId = h.action_office_id || h.office_id;
    if (actionOfficeId && userOfficeIds.includes(actionOfficeId)) return true;

    const histOfficeName = normalizeOfficeNameAlias(
      h.office_name || h.office?.office_name || (typeof h.office === 'string' ? h.office : null)
    );
    if (expectedOfficeName && histOfficeName === expectedOfficeName) return true;

    return false;
  });
}

/**
 * PB-02 & PB-35 Acceptance Criteria:
 * - Secretary sees all records
 * - Requester sees own requests (active and archived)
 * - Reviewers see records currently routed to their office or previously reviewed/handled by them
 */
function canViewDocument(user, doc) {
  if (!user || !doc) return false;

  if (user.role === ROLES.SECRETARY) {
    return true;
  }

  const requesterId = doc.requester_id || doc.requesterId;
  if (requesterId === user.id) {
    return true;
  }

  if (isCurrentHoldingOffice(user, doc)) {
    return true;
  }

  if (hasParticipatedInDocument(user, doc)) {
    return true;
  }

  return false;
}

/**
 * PB-02 Acceptance Criteria:
 * Restricted actions are denied based on role and document state.
 */
function canPerformAction(user, action, doc = null) {
  if (!user || !user.active) return false;

  switch (action) {
    case 'manage_users':
    case 'manage_whitelist':
    case 'verify_registration':
    case 'check_requirements':
    case 'manage_requirements':
    case 'send_external':
    case 'mark_ready':
    case 'release_document':
    case 'archive_document':
    case 'encode_walk_in':
    case 'manage_syllabus_template':
    case 'manage_directory_listings':
    case 'manage_homepage_info':
    case 'manage_follow_up_rules':
      return user.role === ROLES.SECRETARY;

    case 'manage_notices':
      return NOTICE_PUBLISHER_ROLES.includes(user.role);

    case 'view_directory':
      return ALL_ROLES.includes(user.role);

    case 'manage_own_syllabus':
      return user.role === ROLES.FACULTY || user.role === ROLES.SECRETARY;

    case 'submit_document':
      return REQUESTER_ROLES.includes(user.role);

    case 'resubmit_document': {
      if (!REQUESTER_ROLES.includes(user.role)) return false;
      if (!doc) return true;
      const requesterId = doc.requester_id || doc.requesterId;
      return REQUESTER_ROLES.includes(user.role) && requesterId === user.id;
    }

    case 'review_document': {
      if (!REVIEWER_ROLES.includes(user.role)) return false;
      if (!doc) return true;
      const requesterId = doc.requester_id || doc.requesterId;
      if (requesterId === user.id) return false;
      return isCurrentHoldingOffice(user, doc);
    }

    default:
      return false;
  }
}

/**
 * PB-25: Approved standard review sequences by origin (SRS 3.5 REQ-ROUTE-2, REQ-ROUTE-3 & Appendix B)
 */
const CESS_BASE_ROUTE = [
  'College Secretary',
  'Department Chairperson',
  'College Dean',
  'College Secretary',
];

const IDS_BASE_ROUTE = [
  'College Secretary',
  'Department Chairperson',
  'IDS Principal',
  'College Dean',
  'College Secretary',
];

const HIGHER_APPROVAL_OFFICES = [
  'OVCAA',
  'Office of the Chancellor',
];

let WorkflowRouteModel = null;
function getWorkflowRouteModel() {
  if (!WorkflowRouteModel) {
    try {
      WorkflowRouteModel = require('../models/workflowRouteModel');
    } catch (e) {
      // Lazy load fallback
    }
  }
  return WorkflowRouteModel;
}

/**
 * Returns the approved route array of office names based on origin and requester role.
 * Includes the self-submission exception where IDS Principal requests bypass Principal review.
 * PB-45: Supports document snapshot routes and dynamically configured active routes.
 */
function getApprovedRoute(origin = 'CESS', docType = null, requesterRole = null, doc = null) {
  const model = getWorkflowRouteModel();
  if (model) {
    if (doc) {
      return model.getRouteForDocument(doc, requesterRole);
    }
    return model.getActiveRoute(origin, docType, requesterRole);
  }

  const normOrigin = String(origin || 'CESS').toUpperCase();
  if (normOrigin === 'IDS') {
    if (requesterRole === ROLES.IDS_PRINCIPAL) {
      return [...CESS_BASE_ROUTE]; // Self-submission exception: Principal cannot review own request
    }
    return [...IDS_BASE_ROUTE];
  }
  return [...CESS_BASE_ROUTE];
}

/**
 * PB-24, PB-25 & PB-45: Resolves the default next office in the routing chain when an office endorses a document.
 */
function getDefaultNextOfficeForEndorsement(role, origin = 'CESS', requesterRole = null, action = 'endorse', doc = null) {
  if (action === 'approve' && FINAL_APPROVAL_ROLES.includes(role)) {
    return 'College Secretary';
  }

  const model = getWorkflowRouteModel();
  if (model && doc) {
    const route = model.getRouteForDocument(doc, requesterRole);
    const actorOffice = ROLE_TO_OFFICE_NAME[role];
    if (actorOffice && route && route.length > 0) {
      const idx = route.findIndex((o) => normalizeOfficeNameAlias(o) === normalizeOfficeNameAlias(actorOffice));
      if (idx !== -1 && idx + 1 < route.length) {
        return route[idx + 1];
      }
    }
  }

  switch (role) {
    case ROLES.SECRETARY:
      return 'Department Chairperson';
    case ROLES.CHAIRPERSON:
      if (origin === 'IDS') {
        return requesterRole === ROLES.IDS_PRINCIPAL ? 'College Dean' : 'IDS Principal';
      }
      return 'College Dean';
    case ROLES.IDS_PRINCIPAL:
      return 'College Dean';
    case ROLES.DEAN:
      return action === 'approve' ? 'College Secretary' : 'OVCAA';
    case ROLES.OVCAA:
    case ROLES.VCAF:
    case ROLES.OVCSAS:
      return 'Office of the Chancellor';
    case ROLES.CHANCELLOR:
      return 'College Secretary';
    default:
      return 'College Secretary';
  }
}

/**
 * PB-25 / SRS 3.5 (REQ-ROUTE-1..8): Validate route transitions and block invalid transitions
 */
function validateRouteTransition(doc, actorRole, action, targetOfficeName, requesterRole = null) {
  if (!doc) {
    return { valid: false, status: 400, error: 'Document record is required for route validation.' };
  }

  const normAction = String(action || '').toLowerCase();
  const normalizedTargetOffice = targetOfficeName ? normalizeOfficeNameAlias(targetOfficeName) : targetOfficeName;
  const origin = String(doc.origin || 'CESS').toUpperCase();
  const rawAssignedRoute = getApprovedRoute(origin, doc?.doc_type_id, requesterRole, doc);
  const assignedRoute = Array.isArray(rawAssignedRoute)
    ? rawAssignedRoute
    : origin === 'IDS'
    ? [...IDS_BASE_ROUTE]
    : [...CESS_BASE_ROUTE];

  // Returns, deferrals, and rejections halt forwarding or transition to hold/terminal states; no next office handoff.
  if (normAction === 'return' || normAction === 'reject' || normAction === 'defer') {
    return { valid: true, targetOffice: null };
  }

  // Completeness check stage (status: 'Submitted')
  if (doc.current_status === 'Submitted') {
    if (actorRole !== ROLES.SECRETARY) {
      return {
        valid: false,
        status: 403,
        error: 'Forbidden: Only the College Secretary can verify and route submitted requests.',
      };
    }
    const defaultInitialOffice = (assignedRoute && assignedRoute.length > 1) ? assignedRoute[1] : 'Department Chairperson';
    if (targetOfficeName && targetOfficeName !== defaultInitialOffice) {
      return {
        valid: false,
        status: 400,
        error: `Invalid route sequence. Submitted requests must be routed to the Department Chairperson for initial review (attempted: '${targetOfficeName}').`,
      };
    }
    return { valid: true, targetOffice: defaultInitialOffice };
  }

  // Active review stage (status: 'Under_Review')
  if (doc.current_status === 'Under_Review') {
    // Current stage guard: actor must belong to the office currently assigned to doc
    const actorOfficeName = normalizeOfficeNameAlias(ROLE_TO_OFFICE_NAME[actorRole]);
    const currentDocOffice = normalizeOfficeNameAlias(doc.office?.office_name);
    if (currentDocOffice && actorOfficeName && currentDocOffice !== actorOfficeName) {
      return {
        valid: false,
        status: 403,
        error: `Forbidden: Document '${doc.control_number}' is currently assigned to '${currentDocOffice}', not '${actorOfficeName}'. Out-of-turn decisions are blocked.`,
      };
    }

    // 1. Department Chairperson
    if (actorRole === ROLES.CHAIRPERSON) {
      if (origin === 'IDS') {
        const isPrincipalRequester = requesterRole === ROLES.IDS_PRINCIPAL;
        if (isPrincipalRequester) {
          // Self-submission exception: Principal cannot endorse own request; route directly to College Dean
          if (targetOfficeName && targetOfficeName !== 'College Dean') {
            return {
              valid: false,
              status: 400,
              error: `Invalid route sequence. Chairperson endorsement for an IDS Principal self-submission must route directly to College Dean (attempted: '${targetOfficeName}').`,
            };
          }
          return { valid: true, targetOffice: 'College Dean' };
        } else {
          // Mandatory intermediate review: Chairperson MUST route to next in route (typically IDS Principal)
          const chairIdx = assignedRoute.indexOf('Department Chairperson');
          const expectedNext = (chairIdx !== -1 && chairIdx + 1 < assignedRoute.length) ? assignedRoute[chairIdx + 1] : 'IDS Principal';
          if (targetOfficeName && targetOfficeName !== expectedNext) {
            if (targetOfficeName === 'College Dean' && expectedNext === 'IDS Principal') {
              return {
                valid: false,
                status: 400,
                error: 'Invalid route sequence. IDS documents must be reviewed by the IDS Principal prior to College Dean review.',
              };
            }
            return {
              valid: false,
              status: 400,
              error: `Invalid route sequence. Department Chairperson endorsements for IDS documents must route to ${expectedNext} (attempted: '${targetOfficeName}').`,
            };
          }
          return { valid: true, targetOffice: expectedNext };
        }
      } else {
        // CESS origin: MUST NOT route to IDS Principal
        if (targetOfficeName === 'IDS Principal') {
          return {
            valid: false,
            status: 400,
            error: 'Invalid route sequence. CESS documents do not route through the IDS Principal.',
          };
        }
        const chairIdx = assignedRoute.indexOf('Department Chairperson');
        const expectedNext = (chairIdx !== -1 && chairIdx + 1 < assignedRoute.length) ? assignedRoute[chairIdx + 1] : 'College Dean';
        if (targetOfficeName && targetOfficeName !== expectedNext) {
          return {
            valid: false,
            status: 400,
            error: `Invalid route sequence. Department Chairperson endorsements for CESS documents must route to the ${expectedNext} (attempted: '${targetOfficeName}').`,
          };
        }
        return { valid: true, targetOffice: expectedNext };
      }
    }

    // 2. IDS Principal
    if (actorRole === ROLES.IDS_PRINCIPAL) {
      if (origin !== 'IDS') {
        return {
          valid: false,
          status: 403,
          error: 'Forbidden: IDS Principal review is strictly reserved for documents originating from IDS.',
        };
      }
      const prinIdx = assignedRoute.indexOf('IDS Principal');
      const expectedNext = (prinIdx !== -1 && prinIdx + 1 < assignedRoute.length) ? assignedRoute[prinIdx + 1] : 'College Dean';
      if (targetOfficeName && targetOfficeName !== expectedNext) {
        return {
          valid: false,
          status: 400,
          error: `Invalid route sequence. IDS Principal endorsements must route to the ${expectedNext} (attempted: '${targetOfficeName}').`,
        };
      }
      return { valid: true, targetOffice: expectedNext };
    }

    // 3. College Dean
    if (actorRole === ROLES.DEAN) {
      const ALLOWED_DEAN_HIGHER_TARGETS = ['OVCAA', 'VCAF', 'OVCSAS'];
      if (normAction === 'approve') {
        if (
          normalizedTargetOffice &&
          normalizedTargetOffice !== 'College Secretary' &&
          !ALLOWED_DEAN_HIGHER_TARGETS.includes(normalizedTargetOffice)
        ) {
          return {
            valid: false,
            status: 400,
            error: `Invalid route sequence. College Dean approval must route to College Secretary or a designated higher office (OVCAA, VCAF, or OVCSAS) (attempted: '${targetOfficeName}').`,
          };
        }
        return { valid: true, targetOffice: normalizedTargetOffice || 'College Secretary' };
      }
      const deanIdx = assignedRoute.findIndex((o) => normalizeOfficeNameAlias(o) === 'College Dean');
      const configuredNextAfterDean =
        deanIdx !== -1 && deanIdx + 1 < assignedRoute.length
          ? normalizeOfficeNameAlias(assignedRoute[deanIdx + 1])
          : null;
      const defaultHigherTarget = ALLOWED_DEAN_HIGHER_TARGETS.includes(configuredNextAfterDean)
        ? configuredNextAfterDean
        : 'OVCAA';

      if (
        normAction === 'endorse_higher' ||
        (normAction === 'endorse' && (!normalizedTargetOffice || ALLOWED_DEAN_HIGHER_TARGETS.includes(normalizedTargetOffice)))
      ) {
        if (normalizedTargetOffice && !ALLOWED_DEAN_HIGHER_TARGETS.includes(normalizedTargetOffice)) {
          return {
            valid: false,
            status: 400,
            error: `Invalid route sequence. Higher approval endorsements from the College Dean must route to OVCAA, VCAF, or OVCSAS prior to Office of the Chancellor review (attempted: '${targetOfficeName}').`,
          };
        }
        return { valid: true, targetOffice: normalizedTargetOffice || defaultHigherTarget };
      }
      return {
        valid: false,
        status: 400,
        error: 'Invalid route sequence. College Dean can only approve (routes to College Secretary) or endorse for higher approval (routes to OVCAA, VCAF, or OVCSAS).',
      };
    }

    // 4. OVCAA / VCAF (OVCAF) / OVCSAS
    if (actorRole === ROLES.OVCAA || actorRole === ROLES.VCAF || actorRole === ROLES.OVCSAS) {
      const actorOffice = ROLE_TO_OFFICE_NAME[actorRole];
      // OVCAF (VCAF) and OVCSAS can grant final approval for designated documents (routes to College Secretary)
      // or advance to the Office of the Chancellor when higher university sign-off is required.
      if (normAction === 'approve' && (actorRole === ROLES.VCAF || actorRole === ROLES.OVCSAS)) {
        if (
          normalizedTargetOffice &&
          normalizedTargetOffice !== 'College Secretary' &&
          normalizedTargetOffice !== 'Office of the Chancellor'
        ) {
          return {
            valid: false,
            status: 400,
            error: `Invalid route sequence. Approval by ${actorOffice} routes to College Secretary or Office of the Chancellor (attempted: '${targetOfficeName}').`,
          };
        }
        return { valid: true, targetOffice: normalizedTargetOffice || 'College Secretary' };
      }
      const normalizedActorOffice = normalizeOfficeNameAlias(actorOffice);
      const offIdx = assignedRoute.findIndex((o) => normalizeOfficeNameAlias(o) === normalizedActorOffice);
      const rawNext = offIdx !== -1 && offIdx + 1 < assignedRoute.length ? assignedRoute[offIdx + 1] : null;
      const expectedNext =
        rawNext && normalizeOfficeNameAlias(rawNext) !== 'College Secretary'
          ? normalizeOfficeNameAlias(rawNext)
          : 'Office of the Chancellor';
      if (normalizedTargetOffice && normalizedTargetOffice !== normalizeOfficeNameAlias(expectedNext)) {
        return {
          valid: false,
          status: 400,
          error: `Invalid route sequence. ${actorOffice} endorsements must route to the ${expectedNext} (attempted: '${targetOfficeName}').`,
        };
      }
      return { valid: true, targetOffice: expectedNext };
    }

    // 5. Chancellor
    if (actorRole === ROLES.CHANCELLOR) {
      if (normAction === 'approve') {
        if (normalizedTargetOffice && normalizedTargetOffice !== 'College Secretary') {
          return {
            valid: false,
            status: 400,
            error: `Invalid route sequence. Chancellor approval routes to College Secretary for counter release (attempted: '${targetOfficeName}').`,
          };
        }
        return { valid: true, targetOffice: 'College Secretary' };
      }
      return {
        valid: false,
        status: 400,
        error: `Invalid action '${normAction}' for Chancellor. Permitted actions: approve, return, reject.`,
      };
    }

    // 6. Generic/Custom Configured Review Office
    if (actorOfficeName && assignedRoute.includes(actorOfficeName)) {
      const idx = assignedRoute.indexOf(actorOfficeName);
      if (idx !== -1 && idx + 1 < assignedRoute.length) {
        const expectedNext = assignedRoute[idx + 1];
        if (targetOfficeName && targetOfficeName !== expectedNext) {
          return {
            valid: false,
            status: 400,
            error: `Invalid route sequence. Endorsement from ${actorOfficeName} must route to ${expectedNext} (attempted: '${targetOfficeName}').`,
          };
        }
        return { valid: true, targetOffice: expectedNext };
      }
    }
  }

  return { valid: true, targetOffice: targetOfficeName || 'College Secretary' };
}

/**
 * PB-24 Acceptance Criteria:
 * - Only permitted actions appear for the reviewer's office at the current stage
 * - Final authority remains with designated personnel (College Dean / Chancellor)
 */
function getPermittedActions(user, doc) {
  if (!user || !user.active || !doc) {
    return { actions: [], options: [] };
  }

  const status = doc.current_status;
  const requesterId = doc.requester_id || doc.requesterId;

  // Requester actions when document is Returned or Deferred
  if (REQUESTER_ROLES.includes(user.role) && requesterId === user.id) {
    if (status === 'Returned' || status === 'Deferred') {
      return {
        actions: ['edit', 'resubmit'],
        options: [
          { action: 'edit', label: status === 'Deferred' ? 'Edit Deferred Request' : 'Edit Returned Request', requiresRemarks: false },
          { action: 'resubmit', label: 'Resubmit Corrected Request', requiresRemarks: false },
        ],
      };
    }
    return { actions: [], options: [] };
  }

  // College Secretary actions
  if (user.role === ROLES.SECRETARY) {
    if (status === 'Deferred') {
      return {
        actions: ['reopen'],
        options: [
          { action: 'reopen', label: 'Resume Deferred Document', requiresRemarks: false },
        ],
      };
    }
    if (status === 'Submitted') {
      const firstOffice = 'Department Chairperson';
      return {
        actions: ['complete', 'return', 'reject'],
        options: [
          { action: 'complete', label: 'Verify Complete & Route', nextOffice: firstOffice, requiresRemarks: false },
          { action: 'return', label: 'Return for Revision', nextOffice: null, requiresRemarks: true },
          { action: 'reject', label: 'Reject / Disapprove', nextOffice: null, requiresRemarks: true },
        ],
      };
    }
    if (status === 'Under_Review' && doc.office?.office_name === 'College Secretary') {
      return {
        actions: ['send_external', 'mark_ready'],
        options: [
          { action: 'send_external', label: 'Forward to External Office', requiresRemarks: false },
          { action: 'mark_ready', label: 'Mark Ready for Release', requiresRemarks: false },
        ],
      };
    }
    if (status === 'Ready_for_Release') {
      return {
        actions: ['release'],
        options: [
          { action: 'release', label: 'Record Document Release', requiresRemarks: false },
        ],
      };
    }
    return { actions: [], options: [] };
  }

  // Reviewing Officer actions — only when document is 'Under_Review' AND routed to this reviewer's office
  if (
    REVIEWER_ROLES.includes(user.role) &&
    status === 'Under_Review' &&
    requesterId !== user.id &&
    isCurrentHoldingOffice(user, doc)
  ) {
    const nextOffice = getDefaultNextOfficeForEndorsement(user.role, doc.origin);

    // Department Chairperson: Approve (routes to next stage without skipping) or Defer (+ legacy endorse/return/reject)
    if (user.role === ROLES.CHAIRPERSON) {
      return {
        actions: ['approve', 'defer', 'endorse', 'return', 'reject'],
        options: [
          { action: 'approve', label: 'Approve', nextOffice, requiresRemarks: false },
          { action: 'defer', label: 'Defer', nextOffice: null, requiresRemarks: true },
          { action: 'endorse', label: `Endorse to ${nextOffice}`, nextOffice, requiresRemarks: false },
          { action: 'return', label: 'Return for Revision', nextOffice: null, requiresRemarks: true },
          { action: 'reject', label: 'Reject / Disapprove', nextOffice: null, requiresRemarks: true },
        ],
      };
    }

    // Other intermediate offices (IDS Principal, OVCAA) can endorse, return, or reject
    if (ENDORSE_ONLY_REVIEWER_ROLES.includes(user.role)) {
      return {
        actions: ['endorse', 'return', 'reject'],
        options: [
          { action: 'endorse', label: `Endorse to ${nextOffice}`, nextOffice, requiresRemarks: false },
          { action: 'return', label: 'Return for Revision', nextOffice: null, requiresRemarks: true },
          { action: 'reject', label: 'Reject / Disapprove', nextOffice: null, requiresRemarks: true },
        ],
      };
    }

    // OVCAF (VCAF) & OVCSAS: Approve, Defer, or endorse to Office of the Chancellor (+ return/reject)
    if (user.role === ROLES.VCAF || user.role === ROLES.OVCSAS) {
      return {
        actions: ['approve', 'defer', 'endorse', 'return', 'reject'],
        options: [
          { action: 'approve', label: 'Approve', nextOffice: 'College Secretary', requiresRemarks: false },
          { action: 'defer', label: 'Defer', nextOffice: null, requiresRemarks: true },
          { action: 'endorse', label: `Endorse to ${nextOffice}`, nextOffice, requiresRemarks: false },
          { action: 'return', label: 'Return for Revision', nextOffice: null, requiresRemarks: true },
          { action: 'reject', label: 'Reject / Disapprove', nextOffice: null, requiresRemarks: true },
        ],
      };
    }

    // College Dean: Designated college-level authority (Approve, Defer, or endorse higher / return / reject)
    if (user.role === ROLES.DEAN) {
      return {
        actions: ['approve', 'defer', 'endorse', 'endorse_higher', 'return', 'reject'],
        options: [
          { action: 'approve', label: 'Approve', nextOffice: 'College Secretary', requiresRemarks: false },
          { action: 'defer', label: 'Defer', nextOffice: null, requiresRemarks: true },
          { action: 'endorse_higher', label: 'Endorse for Higher Approval', nextOffice: 'OVCAA', requiresRemarks: false },
          { action: 'return', label: 'Return for Revision', nextOffice: null, requiresRemarks: true },
          { action: 'reject', label: 'Reject / Disapprove', nextOffice: null, requiresRemarks: true },
        ],
      };
    }

    // Chancellor: Designated highest university-level final authority (can approve, return, reject; no further endorsement step)
    if (user.role === ROLES.CHANCELLOR) {
      return {
        actions: ['approve', 'return', 'reject'],
        options: [
          { action: 'approve', label: 'Approve (Final University Authority)', nextOffice: 'College Secretary', requiresRemarks: false },
          { action: 'return', label: 'Return for Revision', nextOffice: null, requiresRemarks: true },
          { action: 'reject', label: 'Reject / Disapprove', nextOffice: null, requiresRemarks: true },
        ],
      };
    }
  }

  return { actions: [], options: [] };
}

/**
 * PB-38: Faculty, subjects, and syllabus directory helpers & permission rules.
 */
function normalizeUnit(value) {
  if (!value) return null;
  const str = String(value).trim().toLowerCase();
  if (str === 'ids' || str.includes('integrated developmental school') || /\bids\b/.test(str)) {
    return 'IDS';
  }
  if (str === 'cess' || str.includes('education and social sciences') || str.includes('dsee') || str.includes('dssh')) {
    return 'CESS';
  }
  return null;
}

function getUserUnit(user) {
  if (!user) return 'CESS';
  if (user.role === ROLES.IDS_PRINCIPAL) return 'IDS';
  if (normalizeUnit(user.origin) === 'IDS') return 'IDS';
  if (normalizeUnit(user.department || user.department_or_office) === 'IDS') return 'IDS';
  return 'CESS';
}

function getFacultyUnit(entry) {
  if (!entry) return 'CESS';
  if (normalizeUnit(entry.unit || entry.origin) === 'IDS') return 'IDS';
  if (normalizeUnit(entry.department) === 'IDS') return 'IDS';
  return 'CESS';
}

function getAllowedDirectoryUnits(user) {
  if (!user || !user.active) return [];
  if ([ROLES.SECRETARY, ROLES.OVCAA, ROLES.VCAF, ROLES.OVCSAS, ROLES.CHANCELLOR].includes(user.role)) {
    return ['CESS', 'IDS'];
  }
  if ([ROLES.DEAN, ROLES.CHAIRPERSON].includes(user.role)) {
    return ['CESS'];
  }
  if (user.role === ROLES.IDS_PRINCIPAL) {
    return ['IDS'];
  }
  return [getUserUnit(user)];
}

function canViewDirectoryUnit(user, unit) {
  const norm = normalizeUnit(unit);
  if (!norm) return false;
  return getAllowedDirectoryUnits(user).includes(norm);
}

function isStudentEligibleForSubject(user, subjectEntry, facultyEntry) {
  const userUnit = getUserUnit(user);
  const targetUnit = getFacultyUnit(facultyEntry || subjectEntry);
  if (userUnit !== targetUnit) return false;

  // Explicit override if user object carries enrolledSubjectCodes
  const code = String(subjectEntry?.code || subjectEntry?.subject_code || '').toUpperCase().trim();
  if (Array.isArray(user?.enrolledSubjectCodes) && user.enrolledSubjectCodes.length > 0) {
    return user.enrolledSubjectCodes.map((c) => String(c).toUpperCase().trim()).includes(code);
  }

  if (userUnit === 'IDS') {
    return true;
  }

  const dept = String(user?.department || user?.department_or_office || '').toLowerCase();
  const subjDept = String(subjectEntry?.department || facultyEntry?.department || '').toLowerCase();

  // DSSH / Social Sciences scope
  if (dept.includes('social science') || dept.includes('social studies') || dept.includes('dssh') || /\bba\b/.test(dept)) {
    return (
      subjDept.includes('social sciences') ||
      subjDept.includes('dssh') ||
      code.startsWith('SOCSCI') ||
      code.startsWith('HIST') ||
      code.startsWith('POLSCI') ||
      code.startsWith('ENG')
    );
  }

  // DSEE / BSEd / BEEd scope
  if (
    dept.includes('bsed') ||
    dept.includes('beed') ||
    dept.includes('english') ||
    dept.includes('filipino') ||
    dept.includes('elementary') ||
    dept.includes('secondary') ||
    dept.includes('science') ||
    dept.includes('math') ||
    dept.includes('dsee')
  ) {
    return (
      subjDept.includes('secondary and elementary education') ||
      subjDept.includes('dsee') ||
      code.startsWith('EDUC') ||
      code.startsWith('ENG') ||
      code.startsWith('FIL')
    );
  }

  // Default for generic CESS student department ('CESS' or general): general education / introductory CESS scope
  return true;
}

function canViewSyllabus(user, facultyEntry, subjectEntry = null) {
  if (!user || !user.active) {
    return { allowed: false, reason: 'Authentication required.' };
  }

  const targetUnit = getFacultyUnit(facultyEntry || subjectEntry);
  const facultyUserId = facultyEntry?.userId || facultyEntry?.user_id || null;

  // 1. Secretary & higher university academic executives see all syllabi across CESS and IDS
  if ([ROLES.SECRETARY, ROLES.OVCAA, ROLES.VCAF, ROLES.OVCSAS, ROLES.CHANCELLOR].includes(user.role)) {
    return { allowed: true, reason: null };
  }

  // 2. Dean & Chairperson: CESS collegiate syllabi only
  if (user.role === ROLES.DEAN || user.role === ROLES.CHAIRPERSON) {
    if (targetUnit !== 'CESS') {
      return {
        allowed: false,
        reason: `Forbidden: ${getRoleLabel(user.role, user.origin)} access is scoped to CESS collegiate units only.`,
      };
    }
    return { allowed: true, reason: null };
  }

  // 3. IDS Principal: IDS department syllabi only
  if (user.role === ROLES.IDS_PRINCIPAL) {
    if (targetUnit !== 'IDS') {
      return {
        allowed: false,
        reason: 'Forbidden: IDS Principal access is scoped to Integrated Developmental School (IDS) units only.',
      };
    }
    return { allowed: true, reason: null };
  }

  // 4. Faculty: Privacy-protected — can view/manage only their own syllabi
  if (user.role === ROLES.FACULTY) {
    if (facultyUserId && facultyUserId === user.id) {
      return { allowed: true, reason: null };
    }
    return {
      allowed: false,
      reason: 'Privacy restriction: Faculty members can only view or manage their own syllabi.',
    };
  }

  // 5. Student: Unit-scoped (CESS vs IDS) and enrolled/eligible subject scope
  if (user.role === ROLES.STUDENT) {
    if (targetUnit !== getUserUnit(user)) {
      return {
        allowed: false,
        reason: `Forbidden: ${getUserUnit(user)} students cannot access ${targetUnit} syllabi.`,
      };
    }
    if (subjectEntry && !isStudentEligibleForSubject(user, subjectEntry, facultyEntry)) {
      return {
        allowed: false,
        reason: 'Forbidden: This syllabus is restricted to students enrolled in or eligible for that subject.',
      };
    }
    return { allowed: true, reason: null };
  }

  return { allowed: false, reason: 'Forbidden: Insufficient permissions to view syllabus.' };
}

function canManageSyllabus(user, facultyEntry) {
  if (!user || !user.active) {
    return { allowed: false, reason: 'Authentication required.' };
  }
  if (user.role === ROLES.SECRETARY) {
    return { allowed: true, reason: null };
  }
  if (user.role === ROLES.FACULTY) {
    const facultyUserId = facultyEntry?.userId || facultyEntry?.user_id || null;
    if (facultyUserId && facultyUserId === user.id) {
      return { allowed: true, reason: null };
    }
    return {
      allowed: false,
      reason: 'Forbidden: Faculty members can only upload, replace, or remove their own syllabi.',
    };
  }
  return {
    allowed: false,
    reason: 'Forbidden: Only the assigned faculty member or College Secretary may modify syllabi.',
  };
}

module.exports = {
  ROLES,
  ALL_ROLES,
  REQUESTER_ROLES,
  REVIEWER_ROLES,
  FINAL_APPROVAL_ROLES,
  APPROVE_DEFER_ROLES,
  NOTICE_PUBLISHER_ROLES,
  ENDORSE_ONLY_REVIEWER_ROLES,
  ROLE_OFFICE,
  ROLE_TO_OFFICE_NAME,
  ORIGIN_LABELS,
  IDS_PRINCIPAL_UNIT_LABEL,
  IDS_PRINCIPAL_DEPARTMENT,
  REGISTRATION_DEPARTMENT_OPTIONS,
  ROLE_ALLOWED_ORIGINS,
  CESS_BASE_ROUTE,
  IDS_BASE_ROUTE,
  HIGHER_APPROVAL_OFFICES,
  normalizeRoleAlias,
  normalizeOriginInput,
  getAllowedOriginsForRole,
  getDefaultOriginForRole,
  resolveOriginForRole,
  resolveDepartmentForRole,
  getRegistrationRoleCatalog,
  toDbRoleName,
  fromDbRoleName,
  getRoleLabel,
  isInstitutionalEmail,
  getDefaultRouteForRole,
  normalizeOfficeNameAlias,
  isCurrentHoldingOffice,
  hasParticipatedInDocument,
  canViewDocument,
  canPerformAction,
  getApprovedRoute,
  getDefaultNextOfficeForEndorsement,
  validateRouteTransition,
  getPermittedActions,
  normalizeUnit,
  getUserUnit,
  getFacultyUnit,
  getAllowedDirectoryUnits,
  canViewDirectoryUnit,
  isStudentEligibleForSubject,
  canViewSyllabus,
  canManageSyllabus,
};
