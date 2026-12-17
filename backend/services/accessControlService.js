const path = require('path');
const DocumentModel = require('../models/documentModel');
const DocumentTypeModel = require('../models/documentTypeModel');
const NotificationModel = require('../models/notificationModel');
const SignatureModel = require('../models/signatureModel');
const { ALLOWED_OFFICIAL_SIGNATORY_ROLES } = require('../utils/officialSignatoryRules');

async function resolveActionSignatureInput(user, payload = {}) {
  const direct = payload.signature || payload.signatureImage || payload.signatureData || null;
  if (direct || payload._uploadedSignature) {
    return { signatureInput: direct, uploadedFile: payload._uploadedSignature || null };
  }
  const method = String(payload.signatureMethod || payload.signature_method || '').trim().toLowerCase();
  const wantsElectronic = method === 'electronic' || payload.useSavedSignature === true;
  if (!wantsElectronic || !ALLOWED_OFFICIAL_SIGNATORY_ROLES.includes(user?.role)) {
    return { signatureInput: null, uploadedFile: null };
  }
  let savedSig = user?.signatureUrl || user?.signature_url || null;
  if (!savedSig && user?.id) {
    try {
      const freshUser = await UserModel.findById(user.id);
      savedSig = freshUser?.signatureUrl || freshUser?.signature_url || null;
    } catch {
      savedSig = null;
    }
  }
  return { signatureInput: savedSig || null, uploadedFile: null };
}
const UserModel = require('../models/userModel');
const EmailService = require('./emailService');
const FileStorageService = require('./fileStorageService');
const {
  ROLES,
  REVIEWER_ROLES,
  FINAL_APPROVAL_ROLES,
  APPROVE_DEFER_ROLES,
  ROLE_TO_OFFICE_NAME,
  normalizeOfficeNameAlias,
  canViewDocument,
  canPerformAction,
  getRoleLabel,
  getApprovedRoute,
  getDefaultNextOfficeForEndorsement,
  validateRouteTransition,
  getPermittedActions,
} = require('../utils/roles');


/**
 * PB-49 & PB-14: File Rules and Validation Limits
 * - 20 MB size limit (20,480 KB)
 * - Allowed file extensions: .pdf, .doc, .docx, .jpg, .jpeg, .png
 * - Malicious / executable format rejection
 * - Path traversal protection
 */
const ALLOWED_FILE_EXTENSIONS = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png'];
const MAX_FILE_SIZE_KB = 20480; // 20 MB

function validateAttachmentFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return;

  for (const f of files) {
    const rawName = f.file_name || f.name || '';
    if (!rawName) {
      const err = new Error('Invalid file attachment: File name is required.');
      err.status = 400;
      throw err;
    }

    if (rawName.includes('..') || rawName.includes('/') || rawName.includes('\\') || rawName.includes('\0')) {
      const err = new Error(`Invalid file name '${rawName}': Path traversal characters are not permitted.`);
      err.status = 400;
      throw err;
    }

    const ext = path.extname(rawName).toLowerCase();
    if (!ext || !ALLOWED_FILE_EXTENSIONS.includes(ext)) {
      const err = new Error(
        `Invalid file type '${ext || 'unknown'}' for file '${rawName}'. Allowed file types are: ${ALLOWED_FILE_EXTENSIONS.join(', ')}.`
      );
      err.status = 400;
      throw err;
    }

    const PROHIBITED_EXTENSIONS = ['.exe', '.bat', '.cmd', '.sh', '.vbs', '.js', '.py', '.msi', '.bin', '.php', '.phtml', '.com'];
    if (PROHIBITED_EXTENSIONS.includes(ext)) {
      const err = new Error(
        `Prohibited executable or script format '${ext}' detected in file '${rawName}'. Allowed file types are: ${ALLOWED_FILE_EXTENSIONS.join(', ')}.`
      );
      err.status = 400;
      throw err;
    }

    let sizeKb = f.file_size_kb || f.sizeKb || f.size_kb;
    if (sizeKb === undefined && (f.size || f.file_size)) {
      sizeKb = Math.ceil((f.size || f.file_size) / 1024);
    }
    if (sizeKb !== undefined && Number(sizeKb) > MAX_FILE_SIZE_KB) {
      const err = new Error(
        `File '${rawName}' (${sizeKb} KB) exceeds the maximum allowed file size limit of 20 MB (20,480 KB).`
      );
      err.status = 400;
      throw err;
    }
  }
}

function getMimeTypeFromExtension(filename) {
  const ext = path.extname(filename || '').toLowerCase();
  switch (ext) {
    case '.pdf': return 'application/pdf';
    case '.doc': return 'application/msword';
    case '.docx': return 'application/docx';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    case '.png': return 'image/png';
    default: return 'application/octet-stream';
  }
}

function resolveSafeFileType(f) {
  const typeStr = f.file_type || f.type || getMimeTypeFromExtension(f.file_name || f.name);
  return String(typeStr || 'application/pdf').slice(0, 50);
}

/**
 * Notifies all active users assigned to a target workflow office (e.g. College Secretary,
 * Department Chairperson, IDS Principal, College Dean, OVCAA, VCAF, OVCSAS, Chancellor)
 * via in-system Notification_Log and awaited Nodemailer email, strictly honoring PB-05 preferences.
 */
async function notifyOfficeUsers({
  officeName,
  documentId,
  controlNumber,
  docTitle,
  title,
  message,
  actionLabel = 'Action Needed',
  excludeUserIds = [],
}) {
  if (!officeName || typeof UserModel.findAll !== 'function') return [];
  const allUsers = await UserModel.findAll({ lite: true }).catch(() => []);
  if (!Array.isArray(allUsers) || allUsers.length === 0) return [];

  const excluded = new Set((excludeUserIds || []).filter(Boolean).map(String));
  const targetCanonical = normalizeOfficeNameAlias(officeName);
  const targetNorm = String(targetCanonical || officeName).trim().toLowerCase();

  const seenRecipientIds = new Set();
  const recipients = allUsers.filter((u) => {
    if (!u || !u.active || !u.id) return false;
    const uid = String(u.id);
    if (excluded.has(uid) || seenRecipientIds.has(uid)) return false;
    const roleOffice = normalizeOfficeNameAlias(ROLE_TO_OFFICE_NAME[u.role]);
    const matchesRole = Boolean(roleOffice && roleOffice.toLowerCase() === targetNorm);
    const matchesOffice =
      Array.isArray(u.officeNames) &&
      u.officeNames.some((n) => String(normalizeOfficeNameAlias(n) || n || '').trim().toLowerCase() === targetNorm);
    if (!matchesRole && !matchesOffice) return false;
    seenRecipientIds.add(uid);
    return true;
  });

  // Process recipients with bounded concurrency (3) — avoids serializing DB + SMTP latency
  // while keeping simultaneous unpooled SMTP connections within Gmail/SMTP safety limits.
  const CONCURRENCY = 3;
  const delivered = [];
  for (let i = 0; i < recipients.length; i += CONCURRENCY) {
    const batch = recipients.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map(async (recipient) => {
        const pref = await NotificationModel.getPreference(recipient.id).catch(() => ({
          receive_in_system: true,
          receive_email: true,
          deliveryMethod: 'Both',
        }));

        const tasks = [];
        if (pref.receive_in_system) {
          tasks.push(
            NotificationModel.createLog({
              recipientId: recipient.id,
              documentId: documentId || null,
              notificationType: 'Status_Update',
              deliveryMethod: 'In_System',
              title: String(title || `Action Needed: ${controlNumber}`).slice(0, 255),
              message: message || '',
              status: 'Sent',
            }).catch(() => null)
          );
        }

        if (pref.receive_email && recipient.email && typeof EmailService.sendWorkflowActionAlertEmail === 'function') {
          tasks.push(
            EmailService.sendWorkflowActionAlertEmail({
              to: recipient.email,
              name: recipient.name || officeName,
              title,
              message,
              controlNumber,
              documentTitle: docTitle,
              officeName,
              actionLabel,
              documentId,
              recipientId: recipient.id,
            }).catch((mailErr) => {
              console.warn(
                `[Nodemailer] Warning: Could not deliver workflow alert email to ${recipient.email}:`,
                mailErr?.message || mailErr
              );
            })
          );
        }

        await Promise.all(tasks);
        return { recipientId: recipient.id, email: recipient.email || null, officeName };
      })
    );
    delivered.push(...batchResults);
  }

  return delivered;
}

/**
 * Resolves the previous handling office before the current acting office,
 * falling back to College Secretary when deferring from the first review stage.
 */
function resolvePreviousHandlerOffice(doc, actorOfficeName) {
  const actorCanonical = normalizeOfficeNameAlias(actorOfficeName);
  const historyList = Array.isArray(doc?.document_history)
    ? doc.document_history
    : Array.isArray(doc?.history)
    ? doc.history
    : [];

  for (let i = historyList.length - 1; i >= 0; i -= 1) {
    const entry = historyList[i];
    const officeRaw =
      entry?.office?.office_name ||
      entry?.office_name ||
      (typeof entry?.office === 'string' ? entry.office : null);
    const canonical = normalizeOfficeNameAlias(officeRaw);
    if (canonical && canonical !== actorCanonical) {
      return canonical;
    }
  }
  return 'College Secretary';
}

const AccessControlService = {
  /**
   * PB-02 Acceptance Criteria:
   * - Requester (Student, CESS Faculty, IDS Faculty) sees own requests
   * - Reviewers (IDS Principal, Chairperson, Dean, OVCAA, VCAF, Chancellor) see routed records
   * - Secretary sees all
   * PB-20: Supports queue filtering (?queue=awaiting_verification, in_review, etc.)
   */
  async getVisibleDocumentsForUser(user, options = {}) {
    let docs;
    if (user.role === ROLES.STUDENT || user.role === ROLES.FACULTY) {
      docs = await DocumentModel.findByRequester(user.id);
    } else {
      const allDocs = await DocumentModel.findAll();
      docs = user.role === ROLES.SECRETARY ? allDocs : allDocs.filter((doc) => canViewDocument(user, doc));
    }

    if (options.queue) {
      const q = String(options.queue).toLowerCase();
      if (q === 'awaiting_verification' || q === 'submitted') {
        docs = docs.filter((d) => d.current_status === 'Submitted');
      } else if (q === 'in_review' || q === 'under_review') {
        docs = docs.filter((d) => d.current_status === 'Under_Review');
      } else if (q === 'ready_for_release' || q === 'ready') {
        docs = docs.filter((d) => d.current_status === 'Ready_for_Release');
      } else if (q === 'returned') {
        docs = docs.filter((d) => d.current_status === 'Returned');
      } else if (q === 'deferred') {
        docs = docs.filter((d) => d.current_status === 'Deferred');
      } else if (q === 'rejected') {
        docs = docs.filter((d) => d.current_status === 'Rejected');
      } else if (q === 'ids_handoff' || q === 'ids') {
        docs = docs.filter((d) => d.origin === 'IDS');
      }
    }

    // PB-28: Filter by lifecycle stage (?stage=awaiting_verification, in_review, ready_for_release, returned, rejected, released)
    if (options.stage) {
      const s = String(options.stage).toLowerCase();
      if (s === 'awaiting_verification' || s === 'submitted') {
        docs = docs.filter((d) => d.current_status === 'Submitted');
      } else if (s === 'in_review' || s === 'under_review') {
        docs = docs.filter((d) => d.current_status === 'Under_Review' || d.current_status === 'With_External_Office');
      } else if (s === 'ready_for_release' || s === 'ready') {
        docs = docs.filter((d) => d.current_status === 'Ready_for_Release');
      } else if (s === 'returned') {
        docs = docs.filter((d) => d.current_status === 'Returned');
      } else if (s === 'deferred') {
        docs = docs.filter((d) => d.current_status === 'Deferred');
      } else if (s === 'rejected') {
        docs = docs.filter((d) => d.current_status === 'Rejected');
      } else if (s === 'released') {
        docs = docs.filter((d) => d.current_status === 'Released');
      }
    }

    // PB-28: Filter by holding office (?office=chairperson, ?office=dean, ?officeId=2)
    if (options.office || options.officeId) {
      const targetOffice = options.office ? String(options.office).toLowerCase().trim() : null;
      const targetId = options.officeId ? Number(options.officeId) : null;

      docs = docs.filter((d) => {
        if (targetId && (d.current_office_id === targetId || d.office?.office_id === targetId)) {
          return true;
        }
        if (targetOffice) {
          const offName = (d.office?.office_name || '').toLowerCase();
          if (offName === targetOffice) return true;
          if (targetOffice === 'secretary' && offName.includes('secretary')) return true;
          if (targetOffice === 'chairperson' && offName.includes('chairperson')) return true;
          if (targetOffice === 'dean' && offName.includes('dean')) return true;
          if ((targetOffice === 'ids_principal' || targetOffice === 'principal') && offName.includes('principal')) return true;
          if (targetOffice === 'ovcaa' && offName.includes('ovcaa')) return true;
          if ((targetOffice === 'vcaf' || targetOffice === 'ovcaf') && (offName.includes('vcaf') || offName.includes('ovcaf'))) return true;
          if (targetOffice === 'ovcsas' && offName.includes('ovcsas')) return true;
          if ((targetOffice === 'chancellor' || targetOffice === 'office of the chancellor') && offName.includes('chancellor')) return true;
        }
        return false;
      });
    }

    // PB-28: Filter by overdue status (?overdue=true)
    if (options.overdue === 'true' || options.overdue === true) {
      docs = docs.filter((d) => {
        const stdDays = d.document_type?.standard_processing_days || 3;
        const stdMs = stdDays * 24 * 60 * 60 * 1000;
        return (d.timeWaitingMs || 0) > stdMs;
      });
    }

    // Filter by origin (?origin=CESS or ?origin=IDS)
    if (options.origin) {
      const orig = String(options.origin).toUpperCase();
      docs = docs.filter((d) => d.origin === orig);
    }

    // PB-35: Filter by lifecycle view (?view=active | archived | all, or ?archived=true|false)
    if (options.view !== undefined && options.view !== null && options.view !== '') {
      const v = String(options.view).toLowerCase().trim();
      if (!['active', 'archived', 'all'].includes(v)) {
        const err = new Error(`Invalid repository view '${options.view}'. Expected 'active', 'archived', or 'all'.`);
        err.status = 400;
        throw err;
      }
      if (v === 'active') {
        docs = docs.filter((d) => !DocumentModel.isArchivedDocument(d));
      } else if (v === 'archived') {
        docs = docs.filter((d) => DocumentModel.isArchivedDocument(d));
      }
    } else if (options.archived !== undefined && options.archived !== null && options.archived !== '') {
      const wantArchived = options.archived === true || String(options.archived).toLowerCase() === 'true';
      const wantActive = options.archived === false || String(options.archived).toLowerCase() === 'false';
      if (wantArchived) {
        docs = docs.filter((d) => DocumentModel.isArchivedDocument(d));
      } else if (wantActive) {
        docs = docs.filter((d) => !DocumentModel.isArchivedDocument(d));
      }
    }

    // PB-35: Filter by status (?status=Under_Review, ?status=Released,Archived, or Frontend slugs with_office/with_external/ready)
    if (options.status) {
      const STATUS_FILTER_ALIASES = {
        submitted: 'submitted',
        with_office: 'under_review',
        in_review: 'under_review',
        under_review: 'under_review',
        returned: 'returned',
        deferred: 'deferred',
        rejected: 'rejected',
        with_external: 'with_external_office',
        external: 'with_external_office',
        with_external_office: 'with_external_office',
        ready: 'ready_for_release',
        ready_for_release: 'ready_for_release',
        released: 'released',
        archived: 'archived',
      };
      const statuses = String(options.status)
        .split(',')
        .map((s) => {
          const normalized = s.trim().toLowerCase();
          return STATUS_FILTER_ALIASES[normalized] || normalized;
        })
        .filter(Boolean);
      if (statuses.length > 0) {
        docs = docs.filter((d) => statuses.includes((d.current_status || '').toLowerCase()));
      }
    }

    // PB-35: Filter by document type ID (?docTypeId=1 or ?typeId=1)
    const rawTypeId = options.docTypeId ?? options.typeId ?? options.doc_type_id;
    if (rawTypeId !== undefined && rawTypeId !== null && rawTypeId !== '') {
      const targetTypeId = Number(rawTypeId);
      if (!Number.isNaN(targetTypeId)) {
        docs = docs.filter(
          (d) => Number(d.doc_type_id || d.document_type?.doc_type_id) === targetTypeId
        );
      }
    }

    // PB-35: Filter by type/category name (?category=... or ?type=...)
    const rawCategory = options.category ?? options.type ?? options.typeName;
    if (rawCategory !== undefined && rawCategory !== null && String(rawCategory).trim() !== '') {
      const targetCat = String(rawCategory).trim().toLowerCase();
      if (/^\d+$/.test(targetCat)) {
        const numericCatId = Number(targetCat);
        docs = docs.filter(
          (d) => Number(d.doc_type_id || d.document_type?.doc_type_id) === numericCatId
        );
      } else {
        docs = docs.filter((d) => {
          const typeName = (d.typeName || d.document_type?.type_name || d.category || '').toLowerCase();
          return typeName === targetCat || typeName.includes(targetCat);
        });
      }
    }

    // PB-35: Search across control number, title, description, type, office, requester
    const rawSearch = options.search ?? options.q;
    if (rawSearch !== undefined && rawSearch !== null && String(rawSearch).trim() !== '') {
      const q = String(rawSearch).trim().toLowerCase();
      docs = docs.filter((d) => {
        const haystack = [
          d.control_number,
          d.tracking_code,
          d.title,
          d.description,
          d.typeName,
          d.document_type?.type_name,
          d.office?.office_name,
          d.requester?.name,
          d.requesterName,
          d.requester?.fullName,
          d.requester?.email,
          d.requester?.department,
          d.current_status,
          d.statusLabel,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      });
    }

    // PB-35: Date range filtering (?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD)
    if (options.dateFrom) {
      const fromMs = new Date(options.dateFrom).getTime();
      if (!Number.isNaN(fromMs)) {
        docs = docs.filter((d) => new Date(d.submitted_at || 0).getTime() >= fromMs);
      }
    }
    if (options.dateTo) {
      const toDate = new Date(options.dateTo);
      if (!Number.isNaN(toDate.getTime())) {
        // Include entire end day when date-only string is supplied
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(options.dateTo).trim())) {
          toDate.setUTCHours(23, 59, 59, 999);
        }
        const toMs = toDate.getTime();
        docs = docs.filter((d) => new Date(d.submitted_at || 0).getTime() <= toMs);
      }
    }

    // PB-29: Filter by priority (?priority=urgent or ?priority=standard)
    if (options.priority) {
      const p = String(options.priority).toLowerCase();
      docs = docs.filter((d) => (d.priority || 'standard').toLowerCase() === p);
    }

    // PB-29: Filter by expedited flag (?is_expedited=true or ?expedited=true)
    if (options.is_expedited === 'true' || options.is_expedited === true || options.expedited === 'true' || options.expedited === true) {
      docs = docs.filter((d) => Boolean(d.is_expedited));
    }

    // PB-29: First-Come, First-Served Queue Ordering (FIFO / Oldest First) with Exception Prioritization
    const sort = options.sort ? String(options.sort).toLowerCase() : 'oldest';

    if (sort === 'newest' || sort === 'desc') {
      docs.sort((a, b) => new Date(b.submitted_at || 0).getTime() - new Date(a.submitted_at || 0).getTime());
    } else if (sort === 'waiting_longest') {
      docs.sort((a, b) => (b.timeWaitingMs || 0) - (a.timeWaitingMs || 0));
    } else {
      // Default: FIFO (Oldest first: submitted_at ASC) with approved exceptions pinned to top
      docs.sort((a, b) => {
        const aExp = a.is_expedited ? 1 : 0;
        const bExp = b.is_expedited ? 1 : 0;
        if (aExp !== bExp) return bExp - aExp;

        const aTime = new Date(a.submitted_at || 0).getTime();
        const bTime = new Date(b.submitted_at || 0).getTime();
        if (aTime !== bTime) return aTime - bTime;
        return (a.control_number || '').localeCompare(b.control_number || '');
      });
    }

    return docs;
  },

  /**
   * PB-35: Central Repository grouped by type/category (or origin/audience/status),
   * strictly separating Active and Archived lifecycle views while enforcing RBAC.
   */
  async getRepository(user, options = {}) {
    const view = String(options.view || 'active').toLowerCase().trim();
    if (!['active', 'archived', 'all'].includes(view)) {
      const err = new Error(`Invalid repository view '${options.view}'. Expected 'active', 'archived', or 'all'.`);
      err.status = 400;
      throw err;
    }

    const rawGroupBy = String(options.groupBy || options.group_by || 'type').toLowerCase().trim();
    const groupBy = rawGroupBy === 'category' ? 'type' : rawGroupBy;
    if (!['type', 'origin', 'audience', 'status'].includes(groupBy)) {
      const err = new Error(`Invalid groupBy '${options.groupBy}'. Expected 'type', 'category', 'origin', 'audience', or 'status'.`);
      err.status = 400;
      throw err;
    }

    const includeEmpty = options.includeEmpty === true || String(options.includeEmpty).toLowerCase() === 'true';

    // Query user-visible docs across both views first so activeCount & archivedCount reflect current filters
    const scopedDocs = await this.getVisibleDocumentsForUser(user, {
      ...options,
      view: undefined,
      archived: undefined,
    });

    const activeDocs = scopedDocs.filter((d) => !DocumentModel.isArchivedDocument(d));
    const archivedDocs = scopedDocs.filter((d) => DocumentModel.isArchivedDocument(d));
    const targetDocs = view === 'archived' ? archivedDocs : view === 'all' ? scopedDocs : activeDocs;

    const eligibleTypes = await DocumentTypeModel.findEligibleForRole(user.role, user.origin, {
      includeInactive: true,
    });

    const typeMetaById = new Map();
    eligibleTypes.forEach((dt) => {
      typeMetaById.set(Number(dt.doc_type_id), dt);
    });

    const categoryMap = new Map();
    eligibleTypes.forEach((dt) => {
      categoryMap.set(String(dt.doc_type_id), {
        key: String(dt.doc_type_id),
        doc_type_id: dt.doc_type_id,
        type_name: dt.type_name,
        category: dt.type_name,
        origin: dt.origin,
        target_audience: dt.target_audience,
        standard_processing_days: dt.standard_processing_days,
        is_active: dt.is_active !== false,
        activeCount: 0,
        archivedCount: 0,
        totalCount: 0,
        viewCount: 0,
      });
    });

    for (const doc of scopedDocs) {
      const dtId = doc.doc_type_id || doc.document_type?.doc_type_id || null;
      const typeName = doc.typeName || doc.document_type?.type_name || 'Uncategorized';
      const catKey = dtId ? String(dtId) : `name:${typeName.toLowerCase()}`;
      if (!categoryMap.has(catKey)) {
        const dtMeta = dtId ? typeMetaById.get(Number(dtId)) : null;
        categoryMap.set(catKey, {
          key: catKey,
          doc_type_id: dtId,
          type_name: typeName,
          category: typeName,
          origin: doc.origin || dtMeta?.origin || 'CESS',
          target_audience: doc.document_type?.target_audience || dtMeta?.target_audience || null,
          standard_processing_days: doc.document_type?.standard_processing_days || dtMeta?.standard_processing_days || 3,
          is_active: dtMeta ? dtMeta.is_active !== false : true,
          activeCount: 0,
          archivedCount: 0,
          totalCount: 0,
          viewCount: 0,
        });
      }
      const entry = categoryMap.get(catKey);
      entry.totalCount += 1;
      if (DocumentModel.isArchivedDocument(doc)) {
        entry.archivedCount += 1;
      } else {
        entry.activeCount += 1;
      }
    }

    for (const doc of targetDocs) {
      const dtId = doc.doc_type_id || doc.document_type?.doc_type_id || null;
      const typeName = doc.typeName || doc.document_type?.type_name || 'Uncategorized';
      const catKey = dtId ? String(dtId) : `name:${typeName.toLowerCase()}`;
      if (categoryMap.has(catKey)) {
        categoryMap.get(catKey).viewCount += 1;
      }
    }

    const categories = Array.from(categoryMap.values()).sort((a, b) => {
      if ((a.origin || '') !== (b.origin || '')) return (a.origin || '').localeCompare(b.origin || '');
      return (a.type_name || '').localeCompare(b.type_name || '');
    });

    const groupMap = new Map();
    if (groupBy === 'type' && includeEmpty) {
      for (const cat of categories) {
        groupMap.set(cat.key, {
          key: cat.key,
          groupBy: 'type',
          doc_type_id: cat.doc_type_id,
          label: cat.type_name,
          typeName: cat.type_name,
          category: cat.type_name,
          origin: cat.origin,
          targetAudience: cat.target_audience,
          standardProcessingDays: cat.standard_processing_days,
          count: 0,
          latestActivityAt: null,
          documents: [],
        });
      }
    }

    for (const doc of targetDocs) {
      let gKey;
      let label;
      let extra = {};

      if (groupBy === 'origin') {
        gKey = doc.origin || 'Unknown';
        label = doc.origin === 'IDS' ? 'IDS (Integrated Developmental School)' : doc.origin === 'CESS' ? 'CESS (College of Education)' : gKey;
        extra = { origin: doc.origin || null };
      } else if (groupBy === 'audience') {
        const aud = doc.document_type?.target_audience || doc.origin || 'General';
        gKey = aud;
        label = aud;
        extra = { targetAudience: aud };
      } else if (groupBy === 'status') {
        gKey = doc.current_status || 'Unknown';
        label = gKey.replace(/_/g, ' ');
        extra = { status: doc.current_status, isArchived: DocumentModel.isArchivedDocument(doc) };
      } else {
        const dtId = doc.doc_type_id || doc.document_type?.doc_type_id || null;
        const typeName = doc.typeName || doc.document_type?.type_name || 'Uncategorized';
        gKey = dtId ? String(dtId) : `name:${typeName.toLowerCase()}`;
        label = typeName;
        extra = {
          doc_type_id: dtId,
          typeName,
          category: typeName,
          origin: doc.origin || doc.document_type?.origin || null,
          targetAudience: doc.document_type?.target_audience || null,
          standardProcessingDays: doc.document_type?.standard_processing_days || null,
        };
      }

      if (!groupMap.has(gKey)) {
        groupMap.set(gKey, {
          key: gKey,
          groupBy,
          label,
          ...extra,
          count: 0,
          latestActivityAt: null,
          documents: [],
        });
      }

      const group = groupMap.get(gKey);
      group.documents.push(doc);
      group.count = group.documents.length;
      const activityTs = doc.last_updated_at || doc.submitted_at || null;
      if (activityTs && (!group.latestActivityAt || new Date(activityTs).getTime() > new Date(group.latestActivityAt).getTime())) {
        group.latestActivityAt = activityTs;
      }
    }

    const groups = Array.from(groupMap.values()).sort((a, b) => (a.label || '').localeCompare(b.label || ''));

    return {
      viewer: {
        id: user.id,
        name: user.name,
        role: user.role,
        roleLabel: getRoleLabel(user.role, user.origin),
        origin: user.origin || null,
      },
      view,
      groupBy,
      summary: {
        view,
        groupBy,
        totalRecords: targetDocs.length,
        totalGroups: groups.length,
        activeCount: activeDocs.length,
        archivedCount: archivedDocs.length,
        cessCount: targetDocs.filter((d) => d.origin === 'CESS').length,
        idsCount: targetDocs.filter((d) => d.origin === 'IDS').length,
        releasedCount: archivedDocs.filter((d) => d.current_status === 'Released').length,
        rejectedCount: archivedDocs.filter((d) => d.current_status === 'Rejected').length,
        manuallyArchivedCount: archivedDocs.filter((d) => d.current_status === 'Archived').length,
      },
      categories,
      groups,
      documents: targetDocs,
    };
  },

  /**
   * PB-20: Secretary Verification Queue & Workstation
   * Separates documents into 6 agreed states:
   * 1. awaiting_verification: 'Submitted'
   * 2. in_review: 'Under_Review'
   * 3. ready_for_release: 'Ready_for_Release'
   * 4. returned: 'Returned'
   * 5. rejected: 'Rejected'
   * 6. ids_handoff: origin === 'IDS'
   */
  async getSecretaryQueues(user) {
    if (user.role !== ROLES.SECRETARY) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not authorized to access the Secretary Workstation.`
      );
      err.status = 403;
      throw err;
    }

    const allDocs = await DocumentModel.findAll();

    const awaiting_verification = allDocs.filter((d) => d.current_status === 'Submitted');
    const in_review = allDocs.filter(
      (d) => d.current_status === 'Under_Review' || d.current_status === 'With_External_Office'
    );
    const ready_for_release = allDocs.filter((d) => d.current_status === 'Ready_for_Release');
    const returned = allDocs.filter((d) => d.current_status === 'Returned');
    const deferred = allDocs.filter((d) => d.current_status === 'Deferred');
    const rejected = allDocs.filter((d) => d.current_status === 'Rejected');
    const released = allDocs.filter((d) => d.current_status === 'Released');
    const ids_handoff = allDocs.filter((d) => d.origin === 'IDS');
    const overdue = allDocs.filter((d) => Boolean(d.isOverdue));
    const aging = allDocs.filter((d) => Boolean(d.isAging || d.isOverdue));

    // PB-29 / SRS 3.9: Order all queues strictly by First-Come, First-Served (FIFO) with exceptions first
    function fifoQueueSort(a, b) {
      const aExp = a.is_expedited ? 1 : 0;
      const bExp = b.is_expedited ? 1 : 0;
      if (aExp !== bExp) return bExp - aExp;

      const aTime = new Date(a.submitted_at || 0).getTime();
      const bTime = new Date(b.submitted_at || 0).getTime();
      if (aTime !== bTime) return aTime - bTime;
      return (a.control_number || '').localeCompare(b.control_number || '');
    }

    awaiting_verification.sort(fifoQueueSort);
    in_review.sort(fifoQueueSort);
    ready_for_release.sort(fifoQueueSort);
    returned.sort(fifoQueueSort);
    deferred.sort(fifoQueueSort);
    rejected.sort(fifoQueueSort);
    released.sort(fifoQueueSort);
    ids_handoff.sort(fifoQueueSort);
    overdue.sort((a, b) => (b.overdueByDays || 0) - (a.overdueByDays || 0) || fifoQueueSort(a, b));
    aging.sort((a, b) => Number(b.isOverdue) - Number(a.isOverdue) || (b.daysWaiting || 0) - (a.daysWaiting || 0));

    return {
      counts: {
        awaiting_verification: awaiting_verification.length,
        in_review: in_review.length,
        ready_for_release: ready_for_release.length,
        returned: returned.length,
        deferred: deferred.length,
        rejected: rejected.length,
        released: released.length,
        ids_handoff: ids_handoff.length,
        overdue: overdue.length,
        aging: aging.length,
        totalActive:
          awaiting_verification.length +
          in_review.length +
          ready_for_release.length,
        total: allDocs.length,
      },
      queues: {
        awaiting_verification,
        in_review,
        ready_for_release,
        returned,
        deferred,
        rejected,
        released,
        ids_handoff,
        overdue,
        aging,
      },
    };
  },

  /**
   * Secretary Overview Dashboard: Live mutually exclusive card counts, workflow map, and overdue/aging monitor
   */
  async getSecretaryOverview(user) {
    const ALLOWED_ROLES = [
      ROLES.SECRETARY,
      ROLES.CHAIRPERSON,
      ROLES.DEAN,
      ROLES.IDS_PRINCIPAL,
      ROLES.OVCAA,
      ROLES.VCAF,
      ROLES.OVCSAS,
      ROLES.CHANCELLOR,
    ];
    if (!ALLOWED_ROLES.includes(user.role)) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not authorized to view the Secretary Overview.`
      );
      err.status = 403;
      throw err;
    }

    const allDocs = await DocumentModel.findAll();
    const mapData = await DocumentModel.getWorkflowMapData(allDocs);

    const awaiting = allDocs.filter((d) => d.current_status === 'Submitted');
    const inReview = allDocs.filter(
      (d) => d.current_status === 'Under_Review' || d.current_status === 'With_External_Office'
    );
    const ready = allDocs.filter((d) => d.current_status === 'Ready_for_Release');
    const returned = allDocs.filter((d) => d.current_status === 'Returned');
    const deferred = allDocs.filter((d) => d.current_status === 'Deferred');
    const rejected = allDocs.filter((d) => d.current_status === 'Rejected');
    const released = allDocs.filter((d) => d.current_status === 'Released');
    const overdueDocuments = allDocs
      .filter((d) => Boolean(d.isOverdue))
      .sort((a, b) => (b.overdueByDays || 0) - (a.overdueByDays || 0));
    const agingDocuments = allDocs
      .filter((d) => Boolean(d.isAging || d.isOverdue))
      .sort((a, b) => Number(b.isOverdue) - Number(a.isOverdue) || (b.daysWaiting || 0) - (a.daysWaiting || 0));

    return {
      timestamp: mapData.timestamp,
      cards: {
        awaitingVerification: awaiting.length,
        inOfficeReview: inReview.length,
        readyToRelease: ready.length,
        returnedForRevision: returned.length,
        deferredCount: deferred.length,
        disapprovedRejected: rejected.length,
        releasedCompleted: released.length,
        overdueCount: overdueDocuments.length,
        agingAndOverdueCount: agingDocuments.length,
        idsHandoffCount: allDocs.filter((d) => d.origin === 'IDS' && !DocumentModel.isArchivedDocument(d)).length,
        totalActive: awaiting.length + inReview.length + ready.length,
        totalRecords: allDocs.length,
      },
      summary: mapData.summary,
      stages: mapData.stages,
      officeCounts: mapData.officeCounts,
      routes: mapData.routes,
      overdueDocuments,
      agingDocuments,
    };
  },

  /**
   * Live Overdue & Aging Monitor for Secretary and Reviewing Offices
   */
  async getOverdueDocuments(user, options = {}) {
    const visible = await this.getVisibleDocumentsForUser(user, {
      origin: options.origin,
      office: options.office,
    });
    const includeAging = options.includeAging !== 'false' && options.includeAging !== false;
    const filtered = visible.filter((d) => (includeAging ? (d.isOverdue || d.isAging) : d.isOverdue));
    filtered.sort(
      (a, b) =>
        Number(Boolean(b.isOverdue)) - Number(Boolean(a.isOverdue)) ||
        (b.overdueByDays || 0) - (a.overdueByDays || 0) ||
        (b.daysWaiting || 0) - (a.daysWaiting || 0)
    );
    return {
      timestamp: new Date().toISOString(),
      count: filtered.length,
      overdueCount: filtered.filter((d) => d.isOverdue).length,
      agingCount: filtered.filter((d) => d.isAging && !d.isOverdue).length,
      documents: filtered,
    };
  },

  /**
   * PB-29 / SRS 3.9: Flag approved exception for expedited processing
   * Requires authorized staff role (Secretary, Reviewer, Admin)
   */
  async flagDocumentException(user, documentId, { reason, priority = 'Urgent' }) {
    const ALLOWED_STAFF_ROLES = [
      ROLES.SECRETARY,
      ROLES.CHAIRPERSON,
      ROLES.DEAN,
      ROLES.PRINCIPAL,
      ROLES.OVCAA,
      ROLES.VCAF,
      ROLES.OVCSAS,
      ROLES.CHANCELLOR,
      'admin',
    ];

    if (!ALLOWED_STAFF_ROLES.includes(user.role)) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not permitted to approve or flag priority exceptions.`
      );
      err.status = 403;
      throw err;
    }

    if (!reason || !String(reason).trim()) {
      const err = new Error('Reason is required when approving an expedited exception.');
      err.status = 400;
      throw err;
    }

    return DocumentModel.flagException(documentId, user, { reason, priority });
  },

  /**
   * PB-28: Secretary Workflow Map & Live Office Counts
   * Authorized for College Secretary, Admin, and Academic Reviewers
   */
  async getWorkflowMap(user) {
    const ALLOWED_VIEWER_ROLES = [
      ROLES.SECRETARY,
      ROLES.CHAIRPERSON,
      ROLES.DEAN,
      ROLES.PRINCIPAL,
      ROLES.OVCAA,
      ROLES.VCAF,
      ROLES.OVCSAS,
      ROLES.CHANCELLOR,
      'admin',
    ];

    if (!ALLOWED_VIEWER_ROLES.includes(user.role)) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not authorized to view the Secretary Workflow Map.`
      );
      err.status = 403;
      throw err;
    }

    return DocumentModel.getWorkflowMapData();
  },

  async getDocumentByIdForUser(user, docId, options = {}) {
    const doc = await DocumentModel.findById(docId, options);
    if (!doc) {
      const err = new Error('Document record not found.');
      err.status = 404;
      throw err;
    }

    if (!canViewDocument(user, doc)) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not authorized to view document ${doc.control_number}.`
      );
      err.status = 403;
      throw err;
    }

    const attachments = [...(doc.attachments || doc.document_attachment || [])].sort(
      (a, b) => new Date(a.uploaded_at || a.created_at || 0).getTime() - new Date(b.uploaded_at || b.created_at || 0).getTime()
    );
    const history = [...(doc.history || doc.document_history || [])].sort(
      (a, b) => new Date(a.action_timestamp || 0).getTime() - new Date(b.action_timestamp || 0).getTime()
    );

    const metadata = doc.metadata || {
      documentId: doc.document_id,
      controlNumber: doc.control_number,
      trackingCode: doc.tracking_code || doc.control_number,
      title: doc.title,
      description: doc.description || '',
      origin: doc.origin || 'CESS',
      priority: doc.priority || 'Standard',
      isExpedited: Boolean(doc.is_expedited),
      revisionNumber: doc.revision_number || 1,
      currentStatus: doc.current_status,
      isArchived: DocumentModel.isArchivedDocument(doc),
      lifecycleView: DocumentModel.isArchivedDocument(doc) ? 'archived' : 'active',
      submittedAt: doc.submitted_at,
      lastUpdatedAt: doc.last_updated_at || doc.submitted_at,
      documentType: doc.document_type || null,
      requester: doc.requester || null,
      currentOffice: doc.office || null,
      releaseInfo: doc.releaseInfo || null,
      archiveInfo: doc.archiveInfo || null,
      returnInfo: doc.returnInfo || null,
      rejectionInfo: doc.rejectionInfo || null,
    };

    const permitted = getPermittedActions(user, doc);
    const signatures = await SignatureModel.listByDocument(doc.document_id).catch(() => []);
    return {
      ...doc,
      attachments,
      history,
      signatures,
      metadata,
      permittedActions: permitted.actions,
      permittedOptions: permitted.options,
    };
  },

  /**
   * PB-24: Retrieve only the permitted actions for the caller's office on a document
   */
  async getPermittedActionsForDocument(user, docId) {
    const doc = await DocumentModel.findById(docId);
    if (!doc) {
      const err = new Error('Document record not found.');
      err.status = 404;
      throw err;
    }

    const permitted = getPermittedActions(user, doc);
    return {
      documentId: doc.document_id,
      controlNumber: doc.control_number,
      status: doc.current_status,
      statusLabel: doc.statusLabel,
      currentOffice: doc.office?.office_name || null,
      actorRole: user.role,
      actorOffice: ROLE_TO_OFFICE_NAME[user.role] || getRoleLabel(user.role, user.origin),
      isFinalAuthority: FINAL_APPROVAL_ROLES.includes(user.role),
      permittedActions: permitted.actions,
      options: permitted.options,
    };
  },

  /**
   * PB-02 & PB-10: Submit a new document request
   * Validates requester action & verifies that the document type is eligible for the user's role.
   */
  async submitDocument(user, input) {
    if (!canPerformAction(user, 'submit_document')) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' cannot submit requester documents.`
      );
      err.status = 403;
      throw err;
    }

    const origin = user.origin || input.origin || 'CESS';
    let docTypeId = input.docTypeId ?? input.doc_type_id ?? input.folderId ?? input.folder_id;

    if (!docTypeId && input.typeId) {
      const resolved = await DocumentTypeModel.findById(input.typeId);
      if (resolved && (resolved.audience === user.role || resolved.audience === 'all')) {
        docTypeId = resolved.doc_type_id;
      }
    }

    if (!docTypeId) {
      const eligibleList = await DocumentTypeModel.findEligibleForRole(user.role, origin);
      docTypeId = eligibleList[0]?.doc_type_id || (await DocumentModel.getDefaultDocTypeId(origin));
    }

    // PB-10 Acceptance Criterion: Server-side eligibility enforcement
    const eligibility = await DocumentTypeModel.isRoleEligible(docTypeId, user.role, origin);
    if (!eligibility.eligible) {
      const err = new Error(`Forbidden: ${eligibility.reason}`);
      err.status = 403;
      throw err;
    }

    if (!input.title || !String(input.title).trim()) {
      const err = new Error('Document title/subject is required.');
      err.status = 400;
      throw err;
    }

    const initialFiles = Array.isArray(input.attachments)
      ? input.attachments
      : Array.isArray(input.files)
      ? input.files
      : [];
    validateAttachmentFiles(initialFiles);

    const targetOfficeName = input.targetOfficeName || 'College Secretary';
    const currentOfficeId = await UserModel.getOfficeIdByName(targetOfficeName);

    const created = await DocumentModel.create({
      control_number:
        input.controlBase ||
        input.controlNumber ||
        `MSU-CESS-${Date.now().toString().slice(-6)}-2026`,
      current_revision_no: 1,
      requester_id: user.id,
      doc_type_id: docTypeId,
      title: String(input.title).trim(),
      description: input.description || '',
      origin,
      current_status: 'Submitted',
      current_office_id: currentOfficeId,
    });

    // PB-45: Snapshot active workflow route onto created document for in-flight continuity
    const WorkflowRouteModel = require('../models/workflowRouteModel');
    WorkflowRouteModel.assignRouteToDocument(created, user.role);

    await DocumentModel.addHistory({
      document_id: created.document_id,
      revision_no: 1,
      action_by_user_id: user.id,
      action_office_id: currentOfficeId,
      action_type: 'Submitted',
      action_remarks: 'Submitted document request.',
    });

    // PB-19 / SRS 3.2: Persist initial Revision 1 attachments
    if (initialFiles.length > 0) {
      for (const f of initialFiles) {
        const incomingBinary = FileStorageService.parseIncomingFile(f, {
          defaultName: f.file_name || f.name || 'Initial_Attachment',
          kind: 'document',
        });
        let storedPath = f.storage_path || f.storagePath || null;
        let finalFileName = f.file_name || f.name || 'Initial_Attachment.pdf';
        let finalFileType = resolveSafeFileType(f);
        let finalSizeKb = f.file_size_kb || f.sizeKb || 100;
        let finalUrl = f.file_url || f.url || null;

        if (incomingBinary) {
          const uploaded = await FileStorageService.uploadFile({
            fileName: incomingBinary.fileName,
            buffer: incomingBinary.buffer,
            mimeType: incomingBinary.mimeType,
            category: 'documents',
            scopeId: `${created.document_id}/rev1`,
            kind: 'document',
          });
          storedPath = uploaded.storagePath;
          finalFileName = uploaded.fileName;
          finalFileType = uploaded.mimeType.slice(0, 50);
          finalSizeKb = uploaded.sizeKb;
          finalUrl = uploaded.storagePath;
        }

        await DocumentModel.addAttachment({
          document_id: created.document_id,
          form_id: f.form_id || f.formId || null,
          requirementId: f.requirementId || f.requirement_id || null,
          revision_no: 1,
          file_name: finalFileName,
          file_url: finalUrl || `/uploads/${created.document_id}_rev1_${Date.now()}.pdf`,
          ...(storedPath ? { storage_path: storedPath } : {}),
          file_type: finalFileType,
          file_size_kb: finalSizeKb,
        });
      }
    }

    // PB-17 & PB-05 / PB-06: Submission Confirmation and Notification per User Preferences
    const pref = await NotificationModel.getPreference(user.id);
    if (pref.receive_in_system) {
      await NotificationModel.createLog({
        recipientId: user.id,
        documentId: created.document_id,
        notificationType: 'Status_Update',
        deliveryMethod: pref.deliveryMethod,
        title: `Request Submitted: ${created.control_number}`,
        message: `Your document request "${created.title}" was submitted successfully and assigned control number ${created.control_number}.`,
        status: 'Sent',
      }).catch(() => null);
    }

    if (pref.receive_email && user.email) {
      await EmailService.sendSubmissionConfirmationEmail({
        to: user.email,
        name: user.name || 'Requester',
        controlNumber: created.control_number,
        title: created.title,
        documentId: created.document_id,
        recipientId: user.id,
      }).catch((mailErr) => {
        console.warn(`[Nodemailer] Warning: Could not deliver submission confirmation email to ${user.email}:`, mailErr.message);
      });
    }

    // Notify College Secretary (and target intake office) via in-system log & awaited email
    await notifyOfficeUsers({
      officeName: targetOfficeName,
      documentId: created.document_id,
      controlNumber: created.control_number,
      docTitle: created.title,
      title: `New Request Awaiting Verification: ${created.control_number}`,
      message: `${user.name || user.email || 'A requester'} submitted "${created.title}" (${created.control_number}) for completeness verification.`,
      actionLabel: 'Verify Completeness & Route',
      excludeUserIds: [user.id],
    });

    return DocumentModel.findById(created.document_id);
  },

  /**
   * PB-02, PB-22 & PB-23: Completeness check (Secretary only)
   * Enforces stage eligibility, required reason when returning or rejecting a request,
   * stops normal routing on rejection, and dispatches notification per preference.
   */
  async checkRequirements(user, docId, payload = {}) {
    if (!canPerformAction(user, 'check_requirements')) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' cannot perform completeness checks. Only the College Secretary is permitted.`
      );
      err.status = 403;
      throw err;
    }

    const doc = await DocumentModel.findById(docId);
    if (!doc) {
      const err = new Error('Document not found.');
      err.status = 404;
      throw err;
    }

    // PB-23 Acceptance Criterion: Normal routing stops when a request is rejected unless reopened
    if (doc.current_status === 'Rejected') {
      const err = new Error(
        `Forbidden: Document '${doc.control_number}' has been rejected/disapproved. Normal routing has stopped unless reopened through an approved reopen path.`
      );
      err.status = 403;
      throw err;
    }

    // PB-23 Acceptance Criterion: Only permitted roles can reject/act at their stage (Secretary stage is 'Submitted')
    if (doc.current_status !== 'Submitted') {
      const err = new Error(
        `Forbidden: The College Secretary can only verify, return, or reject a request while it is in 'Submitted' status at the completeness verification stage (current status: '${doc.current_status}').`
      );
      err.status = 403;
      throw err;
    }

    const decision = String(payload.decision || payload.action || 'complete').toLowerCase();
    const isReturn = decision === 'return' || decision === 'returned';
    const isReject =
      decision === 'reject' ||
      decision === 'rejected' ||
      decision === 'disapprove' ||
      decision === 'disapproved';
    const rawRemarks = payload.reason ?? payload.remarks ?? payload.reasons ?? '';
    const cleanRemarks = String(rawRemarks).trim();

    // PB-22 Acceptance Criterion: Reason is required when returning a document
    if (isReturn && !cleanRemarks) {
      const err = new Error(
        'Reason is required when returning a document for revision. Please explain what needs to be corrected.'
      );
      err.status = 400;
      throw err;
    }

    // PB-23 Acceptance Criterion: Reason is required when rejecting/disapproving a document
    if (isReject && !cleanRemarks) {
      const err = new Error(
        'Reason is required when disapproving or rejecting a document. Please record why the request is being rejected.'
      );
      err.status = 400;
      throw err;
    }

    const isTerminalOrReturn = isReturn || isReject;
    const requesterUser = doc.requester_id
      ? await UserModel.findById(doc.requester_id).catch(() => null)
      : null;
    const requesterRole = requesterUser?.role || null;
    let routeCheck = null;
    if (!isTerminalOrReturn) {
      routeCheck = validateRouteTransition(
        doc,
        user.role,
        'complete',
        payload.nextOfficeName,
        requesterRole
      );
      if (!routeCheck.valid) {
        const err = new Error(routeCheck.error);
        err.status = routeCheck.status || 400;
        throw err;
      }
    }

    const targetOffice = isTerminalOrReturn
      ? null
      : routeCheck?.targetOffice || payload.nextOfficeName || 'Department Chairperson';
    const nextOfficeId = isTerminalOrReturn ? null : await UserModel.getOfficeIdByName(targetOffice);
    const secOfficeId = await UserModel.getOfficeIdByName('College Secretary');

    if (!isTerminalOrReturn && !nextOfficeId && secOfficeId) {
      const err = new Error(
        `Routing office '${targetOffice}' could not be resolved in the database Office table.`
      );
      err.status = 500;
      err.code = 'OFFICE_NOT_FOUND';
      throw err;
    }

    await DocumentModel.update(docId, {
      current_status: isReject ? 'Rejected' : isReturn ? 'Returned' : 'Under_Review',
      current_office_id: nextOfficeId,
    });

    await DocumentModel.addHistory({
      document_id: docId,
      revision_no: doc.current_revision_no,
      action_by_user_id: user.id,
      action_office_id: isTerminalOrReturn ? secOfficeId : nextOfficeId,
      action_type: isReject ? 'Rejected' : isReturn ? 'Returned' : 'Routed',
      action_remarks: isTerminalOrReturn
        ? cleanRemarks
        : cleanRemarks || 'Requirements verified complete and routed.',
    });

    const { signatureInput: sigInput, uploadedFile: sigFile } = isTerminalOrReturn
      ? { signatureInput: null, uploadedFile: null }
      : await resolveActionSignatureInput(user, payload);
    if (sigInput || sigFile) {
      await SignatureModel.createSignature({
        documentId: docId,
        signer: user,
        actionType: isReject ? 'Rejected' : isReturn ? 'Returned' : 'Routed',
        revisionNo: doc.current_revision_no,
        signatureInput: sigInput,
        uploadedFile: sigFile,
      });
    }

    let notification = null;
    if (isReturn || isReject) {
      const pref = await DocumentModel.getNotificationPreference(doc.requester_id);
      const rawNotif = await DocumentModel.createNotification({
        recipientId: doc.requester_id,
        documentId: docId,
        notificationType: isReturn ? 'Return_Alert' : 'Reject_Alert',
        deliveryMethod: pref.deliveryMethod,
        title: isReturn
          ? `Action needed: ${doc.title} was returned for revision`
          : `Update: ${doc.title} was rejected / disapproved`,
        message: isReturn
          ? `Your request (${doc.control_number}) was returned for revision by the College Secretary. Reason: ${cleanRemarks}`
          : `Your request (${doc.control_number}) was rejected by the College Secretary. Reason: ${cleanRemarks}`,
      });
      notification = {
        ...rawNotif,
        preference: pref.preference,
        channels: pref.channels,
        reason: cleanRemarks,
        ...(isReturn
          ? { returnedByOffice: 'College Secretary' }
          : { rejectedByOffice: 'College Secretary' }),
      };

      if (pref.receive_email) {
        const reqUser = await UserModel.findById(doc.requester_id).catch(() => null);
        if (reqUser?.email) {
          if (isReturn) {
            await EmailService.sendReturnForRevisionEmail({
              to: reqUser.email,
              name: reqUser.name,
              controlNumber: doc.control_number,
              title: doc.title,
              returnedByOffice: 'College Secretary',
              remarks: cleanRemarks,
              documentId: docId,
              recipientId: doc.requester_id,
            }).catch(() => null);
          } else {
            await EmailService.sendDocumentRejectedEmail({
              to: reqUser.email,
              name: reqUser.name,
              controlNumber: doc.control_number,
              title: doc.title,
              rejectedByOffice: 'College Secretary',
              remarks: cleanRemarks,
              documentId: docId,
              recipientId: doc.requester_id,
            }).catch(() => null);
          }
        }
      }
    } else if (targetOffice) {
      await notifyOfficeUsers({
        officeName: targetOffice,
        documentId: docId,
        controlNumber: doc.control_number,
        docTitle: doc.title,
        title: `Document Routed for Review: ${doc.control_number}`,
        message: `The College Secretary verified "${doc.title}" (${doc.control_number}) and routed it to ${targetOffice} for review.`,
        actionLabel: 'Review & Endorse',
        excludeUserIds: [user.id, doc.requester_id],
      });
    }

    const updatedDoc = await DocumentModel.findById(docId);
    const signatures = await SignatureModel.listByDocument(docId).catch(() => []);
    return notification ? { ...updatedDoc, signatures, notification } : { ...updatedDoc, signatures };
  },

  /**
   * PB-02, PB-22, PB-23 & PB-24: Review decision — Endorse / Approve / Return / Reject (Reviewers only)
   * PB-24 Acceptance Criteria:
   * - Only permitted actions appear and can be recorded by the reviewer's office
   * - Action, remarks, actor and timestamp are saved in Document_History
   * - System does not make decisions automatically (explicit human decision required)
   * - Final authority remains with designated personnel (College Dean / Chancellor)
   */
  async reviewDocument(user, docId, payload = {}) {
    const doc = await DocumentModel.findById(docId);
    if (!doc) {
      const err = new Error('Document not found.');
      err.status = 404;
      throw err;
    }

    // PB-24 Acceptance Criterion: System does not make decisions automatically
    if (payload.auto === true || payload.automated === true || payload.systemGenerated === true) {
      const err = new Error(
        'Forbidden: The system does not make review decisions automatically. Decisions must be explicitly recorded by designated personnel.'
      );
      err.status = 403;
      throw err;
    }

    const providedAction = payload.action ?? payload.kind ?? payload.decision ?? '';
    const rawAction = String(providedAction).trim().toLowerCase();
    if (!rawAction) {
      const err = new Error(
        'Explicit office decision (endorse, approve, return, or reject) is required. The system does not make decisions automatically.'
      );
      err.status = 400;
      throw err;
    }

    // PB-23 Acceptance Criterion: Normal routing stops when a document is rejected
    if (doc.current_status === 'Rejected') {
      const err = new Error(
        `Forbidden: Document '${doc.control_number}' has been rejected/disapproved. Normal routing has stopped unless reopened through an approved reopen path.`
      );
      err.status = 403;
      throw err;
    }

    // PB-23 & PB-24 Acceptance Criterion: Only permitted reviewing roles can act, and never on their own request
    const requesterId = doc.requester_id || doc.requesterId;
    if (!REVIEWER_ROLES.includes(user.role) || requesterId === user.id) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not permitted to review or record office decisions on this document.`
      );
      err.status = 403;
      throw err;
    }

    // PB-23 & PB-24 Acceptance Criterion: Only permitted roles can act at their stage
    if (doc.current_status !== 'Under_Review' || !canPerformAction(user, 'review_document', doc)) {
      const currentStageLabel = doc.office?.office_name || doc.current_status;
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' cannot act on document '${doc.control_number}' because it is not currently at their review stage (current stage: '${currentStageLabel}').`
      );
      err.status = 403;
      throw err;
    }

    const actorOfficeName = ROLE_TO_OFFICE_NAME[user.role] || getRoleLabel(user.role, user.origin);
    const permitted = getPermittedActions(user, doc);

    let canonicalAction = null;
    let dbAction = null;

    if (rawAction === 'return' || rawAction === 'returned') {
      canonicalAction = 'return';
      dbAction = 'Returned';
    } else if (rawAction === 'defer' || rawAction === 'deferred') {
      canonicalAction = 'defer';
      dbAction = 'Deferred';
    } else if (
      rawAction === 'reject' ||
      rawAction === 'rejected' ||
      rawAction === 'disapprove' ||
      rawAction === 'disapproved'
    ) {
      canonicalAction = 'reject';
      dbAction = 'Rejected';
    } else if (rawAction === 'approve' || rawAction === 'approved') {
      canonicalAction = 'approve';
      dbAction = 'Approved';
    } else if (rawAction === 'endorse_higher') {
      canonicalAction = 'endorse_higher';
      dbAction = 'Endorsed';
    } else if (rawAction === 'endorse' || rawAction === 'endorsed') {
      canonicalAction = 'endorse';
      dbAction = 'Endorsed';
    } else {
      const err = new Error(
        `Invalid office decision '${rawAction}'. Permitted actions for ${actorOfficeName}: ${permitted.actions.join(', ')}.`
      );
      err.status = 400;
      throw err;
    }

    // Role-based approval & defer authority guard (Department Chairperson, College Dean, OVCAF, OVCSAS, Chancellor)
    const canApproveRole =
      FINAL_APPROVAL_ROLES.includes(user.role) || APPROVE_DEFER_ROLES.includes(user.role);
    if (canonicalAction === 'approve' && !canApproveRole) {
      const err = new Error(
        `Forbidden: Office '${actorOfficeName}' (${getRoleLabel(user.role, user.origin)}) is an endorsing office and cannot record approval.`
      );
      err.status = 403;
      throw err;
    }

    if (canonicalAction === 'defer' && !APPROVE_DEFER_ROLES.includes(user.role)) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not authorized to defer documents.`
      );
      err.status = 403;
      throw err;
    }

    // PB-24 Acceptance Criterion: Only permitted actions for this office are allowed
    if (!permitted.actions.includes(canonicalAction)) {
      const err = new Error(
        `Forbidden: Action '${canonicalAction}' is not permitted for '${actorOfficeName}' at this stage. Permitted actions: ${permitted.actions.join(', ')}.`
      );
      err.status = 403;
      throw err;
    }

    const rawRemarks = payload.reason ?? payload.remarks ?? payload.reasons ?? '';
    const cleanRemarks = String(rawRemarks).trim();

    // PB-22 Acceptance Criterion: Reason is required when returning a request
    if (dbAction === 'Returned' && !cleanRemarks) {
      const err = new Error(
        'Reason is required when returning a document for revision. Please explain what needs to be corrected.'
      );
      err.status = 400;
      throw err;
    }

    // Deferral requirement: Reason is required when deferring a document
    if (dbAction === 'Deferred' && !cleanRemarks) {
      const err = new Error(
        'Reason is required when deferring a document. Please explain why the document is being deferred.'
      );
      err.status = 400;
      throw err;
    }

    // PB-23 Acceptance Criterion: Reason is required when rejecting/disapproving a request
    if (dbAction === 'Rejected' && !cleanRemarks) {
      const err = new Error(
        'Reason is required when disapproving or rejecting a document. Please record why the request is being rejected.'
      );
      err.status = 400;
      throw err;
    }

    // PB-25 / SRS 3.5: Fetch requester profile to handle self-submission exception
    const requesterUser = doc.requester_id ? await UserModel.findById(doc.requester_id) : null;
    const requesterRole = requesterUser?.role || null;

    // PB-25 Acceptance Criterion: Invalid transitions are blocked (REQ-ROUTE-7) & IDS Principal required (REQ-ROUTE-3)
    const requestedTargetOffice = payload.nextOfficeName || payload.targetOfficeName || payload.targetOffice;
    const transitionValidation = validateRouteTransition(
      doc,
      user.role,
      canonicalAction,
      requestedTargetOffice,
      requesterRole
    );
    if (!transitionValidation.valid) {
      const err = new Error(transitionValidation.error);
      err.status = transitionValidation.status || 400;
      throw err;
    }

    const isTerminalOrReturn =
      dbAction === 'Returned' || dbAction === 'Rejected' || dbAction === 'Deferred';
    const defaultNextOffice = getDefaultNextOfficeForEndorsement(
      user.role,
      doc.origin,
      requesterRole,
      canonicalAction,
      doc
    );
    const targetOffice = isTerminalOrReturn
      ? null
      : transitionValidation.targetOffice || requestedTargetOffice || defaultNextOffice;
    const nextOfficeId = isTerminalOrReturn ? null : await UserModel.getOfficeIdByName(targetOffice);
    const actorOfficeId = await UserModel.getOfficeIdByName(actorOfficeName);
    const previousHandlerOffice =
      dbAction === 'Deferred' ? resolvePreviousHandlerOffice(doc, actorOfficeName) : null;

    await DocumentModel.update(docId, {
      current_status:
        dbAction === 'Returned'
          ? 'Returned'
          : dbAction === 'Deferred'
          ? 'Deferred'
          : dbAction === 'Rejected'
          ? 'Rejected'
          : 'Under_Review',
      current_office_id: isTerminalOrReturn ? null : nextOfficeId,
    });

    const finalRemarks =
      cleanRemarks ||
      (dbAction === 'Endorsed' && targetOffice
        ? `Endorsed to ${targetOffice} by ${getRoleLabel(user.role, user.origin)} (${actorOfficeName}).`
        : dbAction === 'Approved' && targetOffice && targetOffice !== 'College Secretary'
        ? `Approved by ${getRoleLabel(user.role, user.origin)} (${actorOfficeName}) and routed to ${targetOffice}.`
        : `${dbAction} by ${getRoleLabel(user.role, user.origin)} (${actorOfficeName}).`);

    // PB-24 Acceptance Criterion: Action, remarks, actor and timestamp are saved in Document_History
    const historyEntry = await DocumentModel.addHistory({
      document_id: docId,
      revision_no: doc.current_revision_no,
      action_by_user_id: user.id,
      action_office_id: actorOfficeId,
      action_type: dbAction,
      action_remarks: finalRemarks,
    });

    const recordedDecision = {
      historyId: historyEntry.history_id,
      action: dbAction,
      remarks: finalRemarks,
      actorId: user.id,
      actorName: user.name,
      actorRole: user.role,
      actorRoleLabel: getRoleLabel(user.role, user.origin),
      officeId: actorOfficeId,
      office: actorOfficeName,
      timestamp: historyEntry.action_timestamp,
      revisionNo: doc.current_revision_no,
      nextOffice: isTerminalOrReturn ? null : targetOffice,
      ...(previousHandlerOffice ? { previousHandlerOffice } : {}),
    };

    let notification = null;
    if (dbAction === 'Deferred') {
      const pref = await DocumentModel.getNotificationPreference(doc.requester_id);
      const rawNotif = await DocumentModel.createNotification({
        recipientId: doc.requester_id,
        documentId: docId,
        notificationType: 'Return_Alert',
        deliveryMethod: pref.deliveryMethod,
        title: `Document Deferred: ${doc.title}`,
        message: `Your request (${doc.control_number}) was deferred by ${user.name || actorOfficeName} (${actorOfficeName}). Reason: ${cleanRemarks}`,
      });

      notification = {
        ...rawNotif,
        preference: pref.preference,
        channels: pref.channels,
        reason: cleanRemarks,
        deferredByOffice: actorOfficeName,
        previousHandlerOffice,
      };

      if (pref.receive_email) {
        const reqUser = await UserModel.findById(doc.requester_id).catch(() => null);
        if (reqUser?.email && typeof EmailService.sendReturnForRevisionEmail === 'function') {
          await EmailService.sendReturnForRevisionEmail({
            to: reqUser.email,
            name: reqUser.name,
            controlNumber: doc.control_number,
            title: `[Deferred] ${doc.title}`,
            returnedByOffice: actorOfficeName,
            remarks: `Deferred by ${user.name || actorOfficeName}: ${cleanRemarks}`,
            documentId: docId,
            recipientId: doc.requester_id,
          }).catch(() => null);
        }
      }

      if (previousHandlerOffice) {
        await notifyOfficeUsers({
          officeName: previousHandlerOffice,
          documentId: docId,
          controlNumber: doc.control_number,
          docTitle: doc.title,
          title: `Document Deferred by ${actorOfficeName}: ${doc.control_number}`,
          message: `${user.name || actorOfficeName} (${actorOfficeName}) deferred "${doc.title}" (${doc.control_number}). Reason: ${cleanRemarks}`,
          actionLabel: 'Review Deferred Document',
          excludeUserIds: [user.id, doc.requester_id],
        });
      }
    } else if (dbAction === 'Returned' || dbAction === 'Rejected') {
      const pref = await DocumentModel.getNotificationPreference(doc.requester_id);
      const isReturned = dbAction === 'Returned';
      const rawNotif = await DocumentModel.createNotification({
        recipientId: doc.requester_id,
        documentId: docId,
        notificationType: isReturned ? 'Return_Alert' : 'Reject_Alert',
        deliveryMethod: pref.deliveryMethod,
        title: isReturned
          ? `Action needed: ${doc.title} was returned for revision`
          : `Update: ${doc.title} was rejected / disapproved`,
        message: isReturned
          ? `Your request (${doc.control_number}) was returned for revision by ${actorOfficeName}. Reason: ${cleanRemarks}`
          : `Your request (${doc.control_number}) was rejected by ${actorOfficeName}. Reason: ${cleanRemarks}`,
      });

      notification = {
        ...rawNotif,
        preference: pref.preference,
        channels: pref.channels,
        reason: cleanRemarks,
        ...(isReturned
          ? { returnedByOffice: actorOfficeName }
          : { rejectedByOffice: actorOfficeName }),
      };

      if (pref.receive_email) {
        const reqUser = await UserModel.findById(doc.requester_id).catch(() => null);
        if (reqUser?.email) {
          if (isReturned) {
            await EmailService.sendReturnForRevisionEmail({
              to: reqUser.email,
              name: reqUser.name,
              controlNumber: doc.control_number,
              title: doc.title,
              returnedByOffice: actorOfficeName,
              remarks: cleanRemarks,
              documentId: docId,
              recipientId: doc.requester_id,
            }).catch(() => null);
          } else {
            await EmailService.sendDocumentRejectedEmail({
              to: reqUser.email,
              name: reqUser.name,
              controlNumber: doc.control_number,
              title: doc.title,
              rejectedByOffice: actorOfficeName,
              remarks: cleanRemarks,
              documentId: docId,
              recipientId: doc.requester_id,
            }).catch(() => null);
          }
        }
      }
    } else if (targetOffice) {
      const isFinalToSecretary = dbAction === 'Approved' && targetOffice === 'College Secretary';
      const isStageApproval = dbAction === 'Approved' && targetOffice !== 'College Secretary';
      await notifyOfficeUsers({
        officeName: targetOffice,
        documentId: docId,
        controlNumber: doc.control_number,
        docTitle: doc.title,
        title: isFinalToSecretary
          ? `Approved & Ready to Process: ${doc.control_number}`
          : isStageApproval
          ? `Document Approved & Routed to ${targetOffice}: ${doc.control_number}`
          : `Document Endorsed to ${targetOffice}: ${doc.control_number}`,
        message: isFinalToSecretary
          ? `${actorOfficeName} approved "${doc.title}" (${doc.control_number}) and returned it to ${targetOffice} for release processing.`
          : isStageApproval
          ? `${actorOfficeName} approved "${doc.title}" (${doc.control_number}) and routed it to ${targetOffice} for the next approval stage.`
          : `${actorOfficeName} endorsed "${doc.title}" (${doc.control_number}) to ${targetOffice} for review.`,
        actionLabel: isFinalToSecretary ? 'Prepare for Release' : 'Review & Approve',
        excludeUserIds: [user.id, doc.requester_id],
      });
    }

    let recordedSignature = null;
    const isNegativeReviewAction = ['Returned', 'Rejected', 'Deferred'].includes(dbAction);
    const { signatureInput: reviewSigInput, uploadedFile: reviewSigFile } =
      isNegativeReviewAction
        ? { signatureInput: null, uploadedFile: null }
        : await resolveActionSignatureInput(user, payload);
    if (reviewSigInput || reviewSigFile) {
      recordedSignature = await SignatureModel.createSignature({
        documentId: docId,
        signer: user,
        actionType: dbAction,
        revisionNo: doc.current_revision_no,
        signatureInput: reviewSigInput,
        uploadedFile: reviewSigFile,
      });
    }

    const updatedDoc = await DocumentModel.findById(docId);
    const signatures = await SignatureModel.listByDocument(docId).catch(() => []);
    const nextPermitted = getPermittedActions(user, updatedDoc);
    return {
      ...updatedDoc,
      signatures,
      ...(recordedSignature ? { recordedSignature } : {}),
      permittedActions: nextPermitted.actions,
      permittedOptions: nextPermitted.options,
      recordedDecision,
      ...(notification ? { notification } : {}),
    };
  },

  /**
   * Dedicated method for approving an assigned document and routing to the next designated workflow stage
   * (Department Chairperson, College Dean, OVCAF, OVCSAS, Chancellor).
   */
  async approveDocument(user, docId, payload = {}) {
    return this.reviewDocument(user, docId, { ...payload, action: 'approve' });
  },

  /**
   * Dedicated method for deferring an assigned document with a required reason
   * (Department Chairperson, College Dean, OVCAF, OVCSAS).
   */
  async deferDocument(user, docId, payload = {}) {
    return this.reviewDocument(user, docId, { ...payload, action: 'defer' });
  },

  /**
   * PB-22: Dedicated method for returning a document with a required reason
   */
  async returnDocument(user, docId, payload = {}) {
    if (user.role === ROLES.SECRETARY) {
      return this.checkRequirements(user, docId, { ...payload, decision: 'return' });
    }
    return this.reviewDocument(user, docId, { ...payload, action: 'returned' });
  },

  /**
   * PB-23: Dedicated method for rejecting/disapproving a document with a required reason
   */
  async rejectDocument(user, docId, payload = {}) {
    if (user.role === ROLES.SECRETARY) {
      return this.checkRequirements(user, docId, { ...payload, decision: 'reject' });
    }
    return this.reviewDocument(user, docId, { ...payload, action: 'rejected' });
  },

  /**
   * PB-23: Approved reopen path for a rejected document (College Secretary or College Dean only).
   * Without invoking this approved reopen path, normal routing remains stopped on rejected requests.
   */
  async reopenDocument(user, docId, payload = {}) {
    if (user.role !== ROLES.SECRETARY && user.role !== ROLES.DEAN) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not authorized to reopen a rejected document. Only the College Secretary or College Dean may approve reopening.`
      );
      err.status = 403;
      throw err;
    }

    const doc = await DocumentModel.findById(docId);
    if (!doc) {
      const err = new Error('Document not found.');
      err.status = 404;
      throw err;
    }

    if (doc.current_status !== 'Rejected' && doc.current_status !== 'Deferred') {
      const err = new Error(
        `Bad Request: Only rejected or deferred documents can be reopened (current status: '${doc.current_status}').`
      );
      err.status = 400;
      throw err;
    }

    const isDeferred = doc.current_status === 'Deferred';
    const rawReason = payload.reason ?? payload.remarks ?? payload.reasons ?? '';
    const cleanReason = String(rawReason).trim();
    if (!isDeferred && !cleanReason) {
      const err = new Error(
        'Reason is required when reopening a rejected document.'
      );
      err.status = 400;
      throw err;
    }

    if (isDeferred) {
      const targetOfficeName =
        normalizeOfficeNameAlias(
          payload.nextOfficeName ||
            payload.targetOfficeName ||
            doc.deferInfo?.office ||
            'Department Chairperson'
        ) || 'Department Chairperson';
      const targetOfficeId = await UserModel.getOfficeIdByName(targetOfficeName);
      const actorOfficeId = await UserModel.getOfficeIdByName(
        ROLE_TO_OFFICE_NAME[user.role] || 'College Secretary'
      );

      await DocumentModel.update(docId, {
        current_status: 'Under_Review',
        current_office_id: targetOfficeId || actorOfficeId,
      });

      await DocumentModel.addHistory({
        document_id: docId,
        revision_no: doc.current_revision_no,
        action_by_user_id: user.id,
        action_office_id: targetOfficeId || actorOfficeId,
        action_type: 'Routed',
        action_remarks: cleanReason
          ? `Resumed Deferred Document (${getRoleLabel(user.role, user.origin)}): ${cleanReason}`
          : `Deferred document resumed for review at ${targetOfficeName} by ${getRoleLabel(user.role, user.origin)}.`,
      });

      await notifyOfficeUsers({
        officeName: targetOfficeName,
        documentId: docId,
        controlNumber: doc.control_number,
        docTitle: doc.title,
        title: `Deferred Document Resumed for Review: ${doc.control_number}`,
        message: `${user.name || getRoleLabel(user.role, user.origin)} resumed deferred document "${doc.title}" (${doc.control_number}) for review at ${targetOfficeName}.`,
        actionLabel: 'Review & Approve',
        excludeUserIds: [user.id, doc.requester_id],
      });

      return DocumentModel.findById(docId);
    }

    const secOfficeId = await UserModel.getOfficeIdByName('College Secretary');

    await DocumentModel.update(docId, {
      current_status: 'Returned',
      current_office_id: null,
    });

    await DocumentModel.addHistory({
      document_id: docId,
      revision_no: doc.current_revision_no,
      action_by_user_id: user.id,
      action_office_id: secOfficeId,
      action_type: 'Returned',
      action_remarks: `Approved Reopen (${getRoleLabel(user.role, user.origin)}): ${cleanReason}`,
    });

    return DocumentModel.findById(docId);
  },

  /**
   * PB-33: Mark a processed document ready for release (Secretary only)
   * Acceptance Criteria:
   * 1. Only authorized staff (College Secretary) can mark ready
   * 2. Release date/time recorded; status set to Ready_for_Release
   * 3. Requester status updates with notification
   */
  async markReady(user, docId, payload = {}) {
    if (!canPerformAction(user, 'mark_ready')) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not authorized to mark documents ready for release. Only the College Secretary can perform this action.`
      );
      err.status = 403;
      throw err;
    }

    const doc = await DocumentModel.findById(docId);
    if (!doc) {
      const err = new Error('Document not found.');
      err.status = 404;
      throw err;
    }

    const secOfficeId = await UserModel.getOfficeIdByName('College Secretary');
    const nowIso = new Date().toISOString();
    const cleanRemarks = (payload.remarks || payload.reason || '').trim() || 'Document processed and marked ready for release by the College Secretary.';

    await DocumentModel.update(docId, {
      current_status: 'Ready_for_Release',
      current_office_id: secOfficeId,
      last_updated_at: nowIso,
    });

    const historyEntry = await DocumentModel.addHistory({
      document_id: docId,
      revision_no: doc.current_revision_no,
      action_by_user_id: user.id,
      action_office_id: secOfficeId,
      action_type: 'Ready_for_Release',
      action_remarks: cleanRemarks,
    });

    const pref = await DocumentModel.getNotificationPreference(doc.requester_id);
    const notification = await DocumentModel.createNotification({
      recipientId: doc.requester_id,
      documentId: docId,
      notificationType: 'Status_Update',
      deliveryMethod: pref.deliveryMethod,
      title: `Your document is ready for pickup: ${doc.title}`,
      message: `Good news! Your document request (${doc.control_number}) has been approved and is now ready for pickup at the College Secretary's office.`,
    });

    if (pref.receive_email) {
      const reqUser = await UserModel.findById(doc.requester_id).catch(() => null);
      if (reqUser?.email) {
        await EmailService.sendReadyForReleaseEmail({
          to: reqUser.email,
          name: reqUser.name,
          controlNumber: doc.control_number,
          title: doc.title,
          documentId: docId,
          recipientId: doc.requester_id,
        }).catch(() => null);
      }
    }

    let recordedSignature = null;
    const { signatureInput: readySigInput, uploadedFile: readySigFile } =
      await resolveActionSignatureInput(user, payload);
    if (readySigInput || readySigFile) {
      recordedSignature = await SignatureModel.createSignature({
        documentId: docId,
        signer: user,
        actionType: 'Ready_for_Release',
        revisionNo: doc.current_revision_no,
        signatureInput: readySigInput,
        uploadedFile: readySigFile,
      });
    }

    const updatedDoc = await DocumentModel.findById(docId);
    const signatures = await SignatureModel.listByDocument(docId).catch(() => []);
    return {
      ...updatedDoc,
      signatures,
      ...(recordedSignature ? { recordedSignature } : {}),
      markedReadyAt: historyEntry.action_timestamp,
      notification,
    };
  },

  /**
   * PB-33: Record document release to requester (Secretary only)
   * Acceptance Criteria:
   * 1. Only authorized staff (College Secretary) can record release
   * 2. Release date/time, recipient name, recorded_by, and optional signed copy scan saved
   * 3. Requester status updates to Released
   * 4. Final document view/download respects permissions
   */
  async recordRelease(user, docId, payload = {}) {
    if (!canPerformAction(user, 'release_document')) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not authorized to record document releases. Only the College Secretary can record releases.`
      );
      err.status = 403;
      throw err;
    }

    const doc = await DocumentModel.findById(docId);
    if (!doc) {
      const err = new Error('Document not found.');
      err.status = 404;
      throw err;
    }

    if (doc.current_status !== 'Ready_for_Release' && doc.current_status !== 'Under_Review') {
      const err = new Error(
        `Document '${doc.control_number}' is currently '${doc.current_status}' and cannot be released. Documents must be marked ready for release first.`
      );
      err.status = 400;
      throw err;
    }

    const receivedBy = (payload.receivedBy || payload.received_by || '').trim();
    if (!receivedBy) {
      const err = new Error('The name of the recipient (person receiving the document) is required.');
      err.status = 400;
      throw err;
    }

    const secOfficeId = await UserModel.getOfficeIdByName('College Secretary');
    const nowIso = new Date().toISOString();

    let signedAttachment = null;
    const incomingFile = payload.signedFile || payload.signed_file || payload.attachment;
    if (incomingFile) {
      validateAttachmentFiles([incomingFile]);
      signedAttachment = await DocumentModel.addAttachment({
        document_id: doc.document_id,
        revision_no: doc.current_revision_no,
        file_name: incomingFile.file_name || incomingFile.name || 'Signed_Final_Copy.pdf',
        file_url: incomingFile.file_url || incomingFile.url || `/uploads/${doc.document_id}_signed_${Date.now()}.pdf`,
        file_type: resolveSafeFileType(incomingFile),
        file_size_kb: incomingFile.file_size_kb || incomingFile.sizeKb || 250,
      });
    }

    const releaseRemarks = signedAttachment
      ? `Released to ${receivedBy}. Final signed copy attached (${signedAttachment.file_name}).`
      : `Released to ${receivedBy}.`;

    await DocumentModel.update(docId, {
      current_status: 'Released',
      current_office_id: null,
      last_updated_at: nowIso,
    });

    const historyEntry = await DocumentModel.addHistory({
      document_id: docId,
      revision_no: doc.current_revision_no,
      action_by_user_id: user.id,
      action_office_id: secOfficeId,
      action_type: 'Released',
      action_remarks: releaseRemarks,
    });

    const { signatureInput: releaseSigInput, uploadedFile: releaseSigFile } =
      await resolveActionSignatureInput(user, payload);
    if (releaseSigInput || releaseSigFile) {
      await SignatureModel.createSignature({
        documentId: docId,
        signer: user,
        actionType: 'Released',
        revisionNo: doc.current_revision_no,
        signatureInput: releaseSigInput,
        uploadedFile: releaseSigFile,
      });
    }

    const pref = await DocumentModel.getNotificationPreference(doc.requester_id);
    const notification = await DocumentModel.createNotification({
      recipientId: doc.requester_id,
      documentId: docId,
      notificationType: 'Release_Alert',
      deliveryMethod: pref.deliveryMethod,
      title: `Document Released: ${doc.title}`,
      message: `Your document (${doc.control_number}) was officially released to ${receivedBy}. Thank you!`,
    });

    if (pref.receive_email && typeof EmailService.sendDocumentReleasedEmail === 'function') {
      const reqUser = await UserModel.findById(doc.requester_id).catch(() => null);
      if (reqUser?.email) {
        await EmailService.sendDocumentReleasedEmail({
          to: reqUser.email,
          name: reqUser.name,
          controlNumber: doc.control_number,
          title: doc.title,
          receivedBy,
          documentId: docId,
          recipientId: doc.requester_id,
        }).catch(() => null);
      }
    }

    const updatedDoc = await DocumentModel.findById(docId);
    const signatures = await SignatureModel.listByDocument(docId).catch(() => []);
    return {
      ...updatedDoc,
      signatures,
      releaseInfo: {
        receivedBy,
        releasedAt: historyEntry.action_timestamp,
        recordedBy: user.name,
        signedAttachment,
      },
      notification,
    };
  },

  /**
   * PB-35: Archive a document record into the central archive vault.
   * Only the CESS Secretary holds permission to archive documents.
   */
  async archiveDocument(user, docId, payload = {}) {
    if (!canPerformAction(user, 'archive_document')) {
      const err = new Error('Forbidden: Only the CESS Secretary is authorized to archive documents.');
      err.status = 403;
      throw err;
    }

    const doc = await DocumentModel.findById(docId);
    if (!doc) {
      const err = new Error('Document record not found.');
      err.status = 404;
      throw err;
    }

    if (doc.current_status === 'Archived') {
      const err = new Error(`Document ${doc.control_number} is already archived.`);
      err.status = 400;
      throw err;
    }

    const secOfficeId = await UserModel.getOfficeIdByName('College Secretary');
    const note = (payload.remarks || payload.reason || payload.notes || '').trim();
    const archiveRemarks = `Archived in central repository by ${user.name}${note ? `: ${note}` : '.'}`;

    await DocumentModel.update(docId, {
      current_status: 'Archived',
      current_office_id: null,
      last_updated_at: new Date().toISOString(),
    });

    await DocumentModel.addHistory({
      document_id: docId,
      revision_no: doc.current_revision_no || 1,
      action_by_user_id: user.id,
      action_office_id: secOfficeId,
      action_type: 'Archived',
      action_remarks: archiveRemarks,
    });

    return await this.getDocumentByIdForUser(user, docId);
  },

  /**
   * Bulk-archive all non-archived documents belonging to one or more document-type folders.
   * Permitted for College Secretary and College Dean (synced with app/src/lib/supabase.ts `syncFolderArchive`).
   */
  async archiveFolderDocuments(user, payload = {}) {
    const allowed = canPerformAction(user, 'archive_document') || user?.role === ROLES.DEAN;
    if (!allowed) {
      const err = new Error('Forbidden: Only the College Secretary or College Dean may archive folder documents.');
      err.status = 403;
      throw err;
    }

    const rawTypeIds = Array.isArray(payload.typeIds) ? payload.typeIds : [];
    const rawFolderIds = Array.isArray(payload.folderIds) ? payload.folderIds : [];
    const rawTargets = [...rawTypeIds, ...rawFolderIds]
      .map((v) => String(v ?? '').trim())
      .filter(Boolean);

    if (rawTargets.length === 0) {
      const err = new Error('At least one typeId or folderId is required to archive folder documents.');
      err.status = 400;
      throw err;
    }

    const originFilter = payload.origin
      ? String(payload.origin).trim().toUpperCase()
      : null;
    if (originFilter && originFilter !== 'CESS' && originFilter !== 'IDS') {
      const err = new Error("Invalid origin filter. Use 'CESS' or 'IDS'.");
      err.status = 400;
      throw err;
    }

    const fiscalYears = Array.isArray(payload.fiscalYears)
      ? payload.fiscalYears.map((fy) => String(fy || '').trim()).filter(Boolean)
      : [];
    const fiscalYearMode = payload.fiscalYearMode === 'current' ? 'current' : 'auto';
    const parsedArchivedAt = payload.archivedAt ? new Date(payload.archivedAt) : null;
    const archivedAt =
      parsedArchivedAt && !Number.isNaN(parsedArchivedAt.getTime())
        ? parsedArchivedAt.toISOString()
        : new Date().toISOString();

    const matchedDocTypeIds = new Set();
    const rawTargetSet = new Set(rawTargets.map((t) => t.toLowerCase()));

    for (const target of rawTargets) {
      if (/^\d+$/.test(target)) {
        matchedDocTypeIds.add(Number(target));
      } else {
        const prefixed = target.match(/^(?:dt-|folder-)(\d+)$/i);
        if (prefixed) matchedDocTypeIds.add(Number(prefixed[1]));
      }
    }

    const allTypes = await DocumentTypeModel.findAll({ includeInactive: true }).catch(() => []);
    for (const dt of allTypes) {
      const idStr = String(dt.doc_type_id);
      const folderKey = String(dt.folder_id || dt.folderId || '').toLowerCase();
      const nameKey = String(dt.name || '').trim().toLowerCase();
      if (
        rawTargetSet.has(idStr) ||
        rawTargetSet.has(`dt-${idStr}`) ||
        rawTargetSet.has(`folder-${idStr}`) ||
        (folderKey && rawTargetSet.has(folderKey)) ||
        (nameKey && rawTargetSet.has(nameKey))
      ) {
        matchedDocTypeIds.add(Number(dt.doc_type_id));
      }
    }

    const allDocs = await DocumentModel.findAll();
    const toArchive = allDocs.filter((doc) => {
      if (!doc || doc.current_status === 'Archived') return false;
      const docTypeNum = Number(doc.doc_type_id);
      const docFolderKey = String(doc.folder_id || doc.folderId || '').toLowerCase();
      const matchesTarget =
        (Number.isFinite(docTypeNum) && matchedDocTypeIds.has(docTypeNum)) ||
        (docFolderKey && rawTargetSet.has(docFolderKey));
      if (!matchesTarget) return false;
      if (originFilter && String(doc.origin || 'CESS').toUpperCase() !== originFilter) {
        return false;
      }
      return true;
    });

    const actorOfficeName = user.role === ROLES.DEAN ? 'College Dean' : 'College Secretary';
    const actorOfficeId = await UserModel.getOfficeIdByName(actorOfficeName).catch(() => null);
    const fySummary = fiscalYears.length > 0 ? ` (Fiscal Year: ${fiscalYears.join(', ')})` : '';
    const archiveRemarks = `Archived via folder archive by ${user.name}${fySummary}.`;

    const archivedIds = [];
    for (const doc of toArchive) {
      const docId = doc.document_id || doc.id;
      await DocumentModel.update(docId, {
        current_status: 'Archived',
        current_office_id: null,
        last_updated_at: archivedAt,
      });
      await DocumentModel.addHistory({
        document_id: docId,
        revision_no: doc.current_revision_no || 1,
        action_by_user_id: user.id,
        action_office_id: actorOfficeId,
        action_type: 'Archived',
        action_remarks: archiveRemarks,
      });
      archivedIds.push(docId);
    }

    return {
      archivedCount: archivedIds.length,
      archivedIds,
      fiscalYears,
      fiscalYearMode,
      archivedAt,
    };
  },

  /**
   * PB-18 / REQ-SUB-7 & PB-23: Prevent editing while request is in process or rejected.
   * Only documents in 'Returned' status can be modified by the requester.
   */
  async editDocument(user, docId, updates = {}) {
    const doc = await DocumentModel.findById(docId);
    if (!doc) {
      const err = new Error('Document not found.');
      err.status = 404;
      throw err;
    }

    const requesterId = doc.requester_id || doc.requesterId;
    if (requesterId !== user.id) {
      const err = new Error(
        `Forbidden: Only the document requester can edit this request.`
      );
      err.status = 403;
      throw err;
    }

    if (doc.current_status === 'Rejected') {
      const err = new Error(
        `Forbidden: Document '${doc.control_number}' was rejected/disapproved and normal routing has stopped. Rejected requests cannot be edited unless reopened through an approved reopen path.`
      );
      err.status = 403;
      throw err;
    }

    // REQ-SUB-7: The system shall not allow a requester to change a submitted request unless it has been returned or deferred.
    if (doc.current_status !== 'Returned' && doc.current_status !== 'Deferred') {
      const err = new Error(
        `Forbidden: Document '${doc.control_number}' is currently '${doc.current_status}' and cannot be edited. Edits are only permitted when a document is returned or deferred.`
      );
      err.status = 403;
      throw err;
    }

    const allowedUpdates = {};
    if (updates.title) allowedUpdates.title = updates.title.trim();
    if (updates.description !== undefined) allowedUpdates.description = updates.description.trim();

    const updated = await DocumentModel.update(docId, allowedUpdates);
    return updated;
  },

  /**
   * PB-18, REQ-SUB-8 & PB-23: Resubmit a returned document under the same Control Number
   * with an incremented Revision Number, keeping earlier files and history.
   * Rejected documents cannot be resubmitted unless reopened through an approved reopen path.
   */
  async resubmitDocument(user, docId, input = {}) {
    const doc = await DocumentModel.findById(docId);
    if (!doc) {
      const err = new Error('Document not found.');
      err.status = 404;
      throw err;
    }

    const requesterId = doc.requester_id || doc.requesterId;
    if (requesterId !== user.id) {
      const err = new Error(
        `Forbidden: Only the document requester can resubmit this request.`
      );
      err.status = 403;
      throw err;
    }

    if (doc.current_status === 'Rejected') {
      const err = new Error(
        `Forbidden: Document '${doc.control_number}' was rejected/disapproved and normal routing has stopped. Rejected documents cannot be resubmitted unless reopened through an approved reopen path.`
      );
      err.status = 403;
      throw err;
    }

    if (doc.current_status !== 'Returned' && doc.current_status !== 'Deferred') {
      const err = new Error(
        `Forbidden: Document '${doc.control_number}' is not waiting for corrections (status: '${doc.current_status}'). Only returned or deferred documents can be resubmitted.`
      );
      err.status = 403;
      throw err;
    }

    const newRevisionNo = (doc.current_revision_no || 1) + 1;
    const secOfficeId = await UserModel.getOfficeIdByName('College Secretary');

    const updatePayload = {
      current_status: 'Submitted',
      current_revision_no: newRevisionNo,
      current_office_id: secOfficeId,
    };
    if (input.title) updatePayload.title = input.title.trim();
    if (input.description !== undefined) updatePayload.description = input.description.trim();

    await DocumentModel.update(docId, updatePayload);

    // If corrected files attached, persist them under the new revision
    const incomingFiles = Array.isArray(input.files)
      ? input.files
      : Array.isArray(input.attachments)
      ? input.attachments
      : [];

    validateAttachmentFiles(incomingFiles);
    if (incomingFiles.length > 0) {
      for (const f of incomingFiles) {
        await DocumentModel.addAttachment({
          document_id: docId,
          form_id: f.form_id || f.formId || null,
          requirementId: f.requirementId || f.requirement_id || null,
          revision_no: newRevisionNo,
          file_name: f.file_name || f.name || 'Corrected_Attachment.pdf',
          file_url: f.file_url || f.url || `/uploads/${docId}_rev${newRevisionNo}_${Date.now()}.pdf`,
          file_type: resolveSafeFileType(f),
          file_size_kb: f.file_size_kb || f.sizeKb || 100,
        });
      }
    }

    await DocumentModel.addHistory({
      document_id: docId,
      revision_no: newRevisionNo,
      action_by_user_id: user.id,
      action_office_id: secOfficeId,
      action_type: 'Submitted',
      action_remarks: input.remarks || input.note || input.notes || `Resubmitted with corrections (Revision ${newRevisionNo}).`,
    });

    await notifyOfficeUsers({
      officeName: 'College Secretary',
      documentId: docId,
      controlNumber: doc.control_number,
      docTitle: updatePayload.title || doc.title,
      title: `Resubmitted Request (Rev ${newRevisionNo}): ${doc.control_number}`,
      message: `${user.name || user.email || 'A requester'} resubmitted "${updatePayload.title || doc.title}" (${doc.control_number}, Revision ${newRevisionNo}) for completeness re-verification.`,
      actionLabel: 'Re-verify & Route',
      excludeUserIds: [user.id],
    });

    return DocumentModel.findById(docId);
  },

  /**
   * PB-19 / PB-22 / SRS 3.6: Get complete processing history, return reason & versioned attachments
   */
  async getDocumentHistory(user, docId) {
    const doc = await this.getDocumentByIdForUser(user, docId, { includeDeleted: true });
    if (!doc) return null;

    const notifications = await DocumentModel.getNotificationsForUser(doc.requester_id, docId);

    return {
      documentId: doc.document_id,
      controlNumber: doc.control_number,
      title: doc.title,
      origin: doc.origin,
      currentRevision: doc.current_revision_no,
      status: doc.current_status,
      statusLabel: doc.statusLabel,
      currentOffice: doc.office?.office_name || null,
      officeSince: doc.officeSince || null,
      timeWaitingMs: doc.timeWaitingMs || 0,
      returnReason: doc.returnReason,
      returnInfo: doc.returnInfo,
      deferReason: doc.deferReason,
      deferInfo: doc.deferInfo,
      rejectionReason: doc.rejectionReason,
      rejectionInfo: doc.rejectionInfo,
      history: doc.history || doc.document_history || [],
      timeline: doc.timeline || doc.history || doc.document_history || [],
      document_history: doc.document_history || [],
      attachments: doc.document_attachment || doc.attachments || [],
      signatures: await SignatureModel.listByDocument(doc.document_id).catch(() => []),
      notifications,
    };
  },

  /**
   * PB-25 / SRS 3.5: Inspect configured route, current step, and completed step history based on origin
   */
  async getDocumentRoute(user, docId) {
    const doc = await this.getDocumentByIdForUser(user, docId);
    if (!doc) {
      const err = new Error('Document not found or access denied.');
      err.status = 404;
      throw err;
    }

    const requesterUser = doc.requester_id ? await UserModel.findById(doc.requester_id) : null;
    const requesterRole = requesterUser?.role || null;
    const baseRoute = getApprovedRoute(doc.origin, doc.doc_type_id, requesterRole, doc);

    // Check if higher approval (OVCAA / VCAF / OVCSAS / Office of the Chancellor) was invoked in history or current office
    const history = doc.document_history || [];
    const HIGHER_OFFICES = ['OVCAA', 'VCAF', 'OVCSAS', 'Office of the Chancellor'];
    const detectedHigher = [];
    const addHigher = (name) => {
      const canonical = normalizeOfficeNameAlias(name);
      if (canonical && HIGHER_OFFICES.includes(canonical) && !detectedHigher.includes(canonical)) {
        detectedHigher.push(canonical);
      }
    };

    for (const h of history) {
      addHigher(h.office?.office_name || h.office_name || (typeof h.office === 'string' ? h.office : null));
      const remarkText = String(h.action_remarks || '');
      if (/\bovcsas\b/i.test(remarkText)) addHigher('OVCSAS');
      if (/\b(?:ovcaf|vcaf)\b/i.test(remarkText)) addHigher('VCAF');
      if (/\bovcaa\b/i.test(remarkText)) addHigher('OVCAA');
    }

    const currentOfficeCanonical = normalizeOfficeNameAlias(doc.office?.office_name);
    addHigher(currentOfficeCanonical);

    const hasGenericHigherRemark = history.some((h) =>
      String(h.action_remarks || '').toLowerCase().includes('higher approval')
    );
    if (detectedHigher.length === 0 && hasGenericHigherRemark) {
      addHigher('OVCAA');
    }

    if (
      detectedHigher.some((o) => o === 'OVCAA' || o === 'VCAF' || o === 'OVCSAS') &&
      !detectedHigher.includes('Office of the Chancellor')
    ) {
      detectedHigher.push('Office of the Chancellor');
    }

    const fullRoute = [...baseRoute];
    if (detectedHigher.length > 0) {
      const releaseIdx = fullRoute.lastIndexOf('College Secretary');
      const existingCanonical = new Set(fullRoute.map((o) => normalizeOfficeNameAlias(o)));
      const toInsert = detectedHigher.filter((o) => !existingCanonical.has(o));
      if (releaseIdx !== -1 && toInsert.length > 0) {
        fullRoute.splice(releaseIdx, 0, ...toInsert);
      }
    }

    // Determine current step index
    let currentStepIndex = 0;
    if (doc.current_status === 'Submitted') {
      currentStepIndex = 0; // Secretary completeness check
    } else if (doc.current_status === 'Ready_for_Release' || doc.current_status === 'Released') {
      currentStepIndex = fullRoute.length - 1;
    } else if (currentOfficeCanonical) {
      const idx = fullRoute.findIndex(
        (officeName, i) => i > 0 && normalizeOfficeNameAlias(officeName) === currentOfficeCanonical
      );
      currentStepIndex = idx !== -1 ? idx : 1;
    }

    const steps = fullRoute.map((officeName, idx) => {
      let stepStatus = 'pending';
      if (idx < currentStepIndex) {
        stepStatus = 'completed';
      } else if (idx === currentStepIndex) {
        stepStatus =
          doc.current_status === 'Returned'
            ? 'returned'
            : doc.current_status === 'Rejected'
            ? 'rejected'
            : 'current';
      }

      return {
        stepOrder: idx + 1,
        office: officeName,
        status: stepStatus,
      };
    });

    return {
      documentId: doc.document_id,
      controlNumber: doc.control_number,
      title: doc.title,
      origin: doc.origin,
      currentStatus: doc.current_status,
      currentOffice: doc.office?.office_name || null,
      route: fullRoute,
      steps,
      currentStepIndex,
      totalSteps: fullRoute.length,
      isIdsRoute: doc.origin === 'IDS',
      requiresIdsPrincipal: doc.origin === 'IDS' && requesterRole !== ROLES.IDS_PRINCIPAL,
    };
  },

  /**
   * PB-22 & PB-05: Get & update user notification preferences
   */
  async getNotificationPreference(user) {
    return DocumentModel.getNotificationPreference(user.id);
  },

  async updateNotificationPreference(user, payload) {
    return DocumentModel.updateNotificationPreference(user.id, payload);
  },

  async getNotifications(user, documentId = null) {
    return DocumentModel.getNotificationsForUser(user.id, documentId);
  },
  /**
   * PB-49 AC 2 / PB-37: Direct URL/API file access verification
   */
  async getDocumentAttachments(user, docId) {
    const doc = await this.getDocumentByIdForUser(user, docId);
    const attachments = doc.document_attachment || doc.attachments || [];
    return {
      documentId: doc.document_id,
      controlNumber: doc.control_number,
      count: attachments.length,
      attachments,
    };
  },

  /**
   * PB-49 AC 2 / PB-37: Get single attachment metadata with authorization check
   */
  async getAttachmentById(user, docId, attachmentId) {
    const doc = await this.getDocumentByIdForUser(user, docId);
    const attachments = doc.document_attachment || doc.attachments || [];
    const attachment = attachments.find(
      (a) => String(a.attachment_id) === String(attachmentId)
    );
    if (!attachment) {
      const err = new Error('Attachment not found for this document.');
      err.status = 404;
      throw err;
    }
    return {
      documentId: doc.document_id,
      controlNumber: doc.control_number,
      attachment,
    };
  },

  /**
   * List official e-signatures attached to a document (PB-24 / Secretary Routing)
   */
  async getDocumentSignatures(user, docId) {
    const doc = await this.getDocumentByIdForUser(user, docId);
    const signatures = await SignatureModel.listByDocument(doc.document_id);
    return {
      documentId: doc.document_id,
      controlNumber: doc.control_number,
      count: signatures.length,
      signatures,
    };
  },

  /**
   * Apply / upload an official e-signature onto a document (Authorized Secretary or assigned Reviewer only)
   */
  async addDocumentSignature(user, docId, payload = {}, uploadedFile = null) {
    const doc = await this.getDocumentByIdForUser(user, docId);
    const isSecretary = user.role === ROLES.SECRETARY;
    const isReviewer = REVIEWER_ROLES.includes(user.role);
    const requesterId = doc.requester_id || doc.requesterId;

    if ((!isSecretary && !isReviewer) || (!isSecretary && requesterId === user.id)) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not authorized to apply an e-signature on this document.`
      );
      err.status = 403;
      throw err;
    }

    const { signatureInput: resolvedSigInput, uploadedFile: resolvedSigFile } =
      await resolveActionSignatureInput(user, {
        ...payload,
        _uploadedSignature: uploadedFile,
      });
    const sigInput = resolvedSigInput || payload.signature || payload.signatureImage || payload.signatureData || payload;
    const created = await SignatureModel.createSignature({
      documentId: doc.document_id,
      signer: user,
      actionType: payload.actionType || payload.action_type || 'Signed',
      revisionNo: Number(payload.revisionNo || payload.revision || doc.current_revision_no || 1),
      signatureInput: sigInput,
      uploadedFile: resolvedSigFile || uploadedFile,
      placement: payload.placement || null,
    });

    return {
      message: 'E-signature recorded and verified successfully.',
      signature: created,
    };
  },

  async getSignatureBinary(user, docId, signatureId) {
    const doc = await this.getDocumentByIdForUser(user, docId);
    return SignatureModel.getSignatureBinary(doc.document_id, signatureId);
  },

  /**
   * PB-49 AC 2 / PB-37: Download attachment with authorization and private URL security
   */
  async getAttachmentDownload(user, docId, attachmentId) {
    const doc = await this.getDocumentByIdForUser(user, docId);
    const attachments = doc.document_attachment || doc.attachments || [];
    const attachment = attachments.find(
      (a) => String(a.attachment_id || a.id) === String(attachmentId)
    );
    if (!attachment) {
      const err = new Error('Attachment not found for this document.');
      err.status = 404;
      throw err;
    }
    const storagePath = attachment.storagePath || attachment.storage_path || null;
    const signedUrl = storagePath
      ? await FileStorageService.createSignedDownloadUrl(storagePath)
      : null;

    const resolvedAttachmentId = attachment.attachment_id || attachment.id;
    const urls = DocumentModel.buildAttachmentUrls(
      doc.document_id,
      resolvedAttachmentId,
      attachment.file_name,
      attachment.file_type
    );

    return {
      documentId: doc.document_id,
      controlNumber: doc.control_number,
      attachmentId: resolvedAttachmentId,
      fileName: attachment.file_name,
      fileType: attachment.file_type,
      fileSizeKb: attachment.file_size_kb,
      downloadUrl: signedUrl || attachment.file_url,
      streamDownloadUrl: urls.streamDownloadUrl,
      previewUrl: urls.previewUrl,
      htmlPreviewUrl: urls.htmlPreviewUrl,
      hasStoredFile: Boolean(storagePath),
    };
  },

  /**
   * Retrieve real stored binary bytes for authorized attachment download or inline preview
   */
  async getAttachmentBinary(user, docId, attachmentId) {
    const doc = await this.getDocumentByIdForUser(user, docId);
    const attachments = doc.document_attachment || doc.attachments || [];
    const attachment = attachments.find(
      (a) => String(a.attachment_id || a.id) === String(attachmentId)
    );
    if (!attachment) {
      const err = new Error('Attachment not found for this document.');
      err.status = 404;
      throw err;
    }
    const storagePath = attachment.storagePath || attachment.storage_path || null;
    if (!storagePath) {
      const err = new Error(
        `No uploaded binary file is stored for attachment '${attachment.file_name}'.`
      );
      err.status = 404;
      throw err;
    }

    const file = await FileStorageService.downloadFile(storagePath, {
      fallbackFileName: attachment.file_name,
      fallbackMimeType: attachment.file_type || 'application/octet-stream',
    });

    return {
      document: doc,
      attachment,
      ...file,
      fileName: attachment.file_name || file.fileName,
    };
  },

  /**
   * PB-49 AC 2 & 3: Add attachment to existing document with real file upload, magic-byte validation & 20 MB cap
   */
  async addAttachment(user, docId, fileInput = {}, uploadedFile = null) {
    const doc = await this.getDocumentByIdForUser(user, docId);

    const requesterId = doc.requester_id || doc.requesterId;
    const isOwner = requesterId === user.id;
    const isSecretary = user.role === ROLES.SECRETARY;

    if (!isOwner && !isSecretary) {
      const err = new Error(
        `Forbidden: Role '${getRoleLabel(user.role, user.origin)}' is not permitted to attach files to this document.`
      );
      err.status = 403;
      throw err;
    }

    const revisionNo = Number(fileInput.revision_no || fileInput.revision || doc.current_revision_no || 1);
    const incomingBinary = FileStorageService.parseIncomingFile(uploadedFile || fileInput, {
      defaultName: fileInput.file_name || fileInput.name || 'attachment',
      kind: 'document',
    });

    if (incomingBinary) {
      const stored = await FileStorageService.uploadFile({
        fileName: incomingBinary.fileName,
        buffer: incomingBinary.buffer,
        mimeType: incomingBinary.mimeType,
        category: 'documents',
        scopeId: `${doc.document_id}/rev${revisionNo}`,
        kind: 'document',
      });

      const created = await DocumentModel.addAttachment({
        document_id: doc.document_id,
        form_id: fileInput.form_id || fileInput.formId || null,
        requirementId: fileInput.requirementId || fileInput.requirement_id || null,
        revision_no: revisionNo,
        file_name: stored.fileName,
        file_url: stored.storagePath,
        storage_path: stored.storagePath,
        file_type: stored.mimeType.slice(0, 50),
        file_size_kb: stored.sizeKb,
      });

      const attachmentId = created.attachment_id || created.id;
      const urls = DocumentModel.buildAttachmentUrls(
        doc.document_id,
        attachmentId,
        stored.fileName,
        stored.mimeType
      );
      const uploadedBy = user.name || user.email || 'Requester';
      return {
        ...created,
        id: attachmentId,
        storagePath: stored.storagePath,
        ...urls,
        uploaded_by: uploadedBy,
        uploadedBy,
        sha256: stored.sha256,
      };
    }

    // Metadata-only or pre-uploaded signed storagePath path (preserves PB-49 & 20 MB signed-upload flows)
    const file = {
      file_name: fileInput.file_name || fileInput.name,
      file_url: fileInput.file_url || fileInput.url || fileInput.storagePath || fileInput.storage_path,
      storage_path: fileInput.storage_path || fileInput.storagePath || null,
      file_type: fileInput.file_type || fileInput.type,
      file_size_kb: fileInput.file_size_kb || fileInput.sizeKb,
      form_id: fileInput.form_id || fileInput.formId || null,
      revision_no: revisionNo,
    };

    validateAttachmentFiles([file]);

    const safeFileType = resolveSafeFileType(file);
    const created = await DocumentModel.addAttachment({
      document_id: doc.document_id,
      form_id: file.form_id,
      requirementId: fileInput.requirementId || fileInput.requirement_id || null,
      revision_no: file.revision_no,
      file_name: file.file_name,
      file_url: file.file_url || `/uploads/${doc.document_id}_rev${file.revision_no}_${Date.now()}.pdf`,
      ...(file.storage_path ? { storage_path: file.storage_path } : {}),
      file_type: safeFileType,
      file_size_kb: file.file_size_kb || 100,
    });

    const attachmentId = created.attachment_id || created.id;
    const urls = DocumentModel.buildAttachmentUrls(
      doc.document_id,
      attachmentId,
      created.file_name || file.file_name,
      created.file_type || safeFileType
    );
    const uploadedBy = user.name || user.email || 'Requester';
    return {
      ...created,
      id: attachmentId,
      storagePath: file.storage_path || null,
      ...urls,
      uploaded_by: uploadedBy,
      uploadedBy,
    };
  },

  validateFiles(files) {
    validateAttachmentFiles(files);
  },

};

module.exports = AccessControlService;
