const supabase = require('../config/database');
const NotificationModel = require('./notificationModel');
const { normalizeOfficeNameAlias } = require('../utils/roles');

const DOC_SELECT = `
  *,
  requester:requester_id (
    user_id,
    first_name,
    last_name,
    university_email,
    department_or_office
  ),
  office:current_office_id (
    office_id,
    office_name,
    office_type
  ),
  document_type:doc_type_id (
    doc_type_id,
    type_name,
    origin,
    standard_processing_days
  ),
  document_attachment (*),
  document_history (
    *,
    office:action_office_id (
      office_id,
      office_name,
      office_type
    ),
    actor:action_by_user_id (
      user_id,
      first_name,
      last_name,
      university_email
    )
  )
`;

const ACTIVE_STATUSES = [
  'Submitted',
  'Under_Review',
  'Returned',
  'Deferred',
  'With_External_Office',
  'Ready_for_Release',
];

const ARCHIVED_STATUSES = ['Released', 'Archived', 'Rejected'];

const DEFERRED_REMARKS_PREFIX = '[DEFERRED] ';

function parseDeferredHistoryEntry(entry) {
  if (!entry) return entry;
  const rawAction = String(entry.action_type || '');
  const rawRemarks = String(entry.action_remarks ?? entry.remarks ?? '');
  const hasMarker = /^\[DEFERRED\]\s*/i.test(rawRemarks);
  if (rawAction === 'Deferred' || (rawAction === 'Returned' && hasMarker)) {
    const cleanRemarks = rawRemarks.replace(/^\[DEFERRED\]\s*/i, '').trim();
    return {
      ...entry,
      action_type: 'Deferred',
      action_remarks: cleanRemarks,
      remarks: cleanRemarks,
    };
  }
  return entry;
}

function isInvalidEnumValueError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`;
  return code === '22P02' || /invalid input value for enum/i.test(msg);
}

function isArchivedDocument(doc) {
  if (!doc) return false;
  return Boolean(
    doc.is_archived ||
    doc.archived ||
    doc.is_deleted ||
    ARCHIVED_STATUSES.includes(doc.current_status)
  );
}

const ACTION_TO_STATUS = {
  Submitted: 'Submitted',
  Content_Verified: 'Under_Review',
  Routed: 'Under_Review',
  Endorsed: 'Under_Review',
  Approved: 'Under_Review',
  Deferred: 'Deferred',
  Returned: 'Returned',
  Rejected: 'Rejected',
  Sent_External: 'With_External_Office',
  Returned_External: 'Under_Review',
  Ready_for_Release: 'Ready_for_Release',
  Released: 'Released',
  Archived: 'Archived',
};

const STATUS_LABELS = {
  Submitted: 'Submitted',
  Under_Review: 'Under Review',
  Returned: 'Returned for Revision',
  Deferred: 'Deferred',
  Rejected: 'Rejected / Disapproved',
  With_External_Office: 'With External Office',
  Ready_for_Release: 'Ready for Release',
  Released: 'Released',
  Archived: 'Archived',
};

const docCache = new Map();
const prefCache = new Map();
const attachmentStoragePaths = new Map();
const attachmentRequirementIds = new Map();
let officeLookupByName = {};
let officeLookupById = {};
let cachedOfficesList = [];
let officesLoadInflight = null;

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

function isForeignKeyViolationError(error, constraintHint = '') {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`;
  if (code !== '23503' && !/foreign key constraint/i.test(msg)) return false;
  if (!constraintHint) return true;
  return new RegExp(constraintHint, 'i').test(msg);
}

function isDocxAttachment(fileName = '', fileType = '') {
  const lowerName = String(fileName || '').toLowerCase();
  const lowerMime = String(fileType || '').toLowerCase();
  return (
    lowerName.endsWith('.docx') ||
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerMime === 'application/docx'
  );
}

function buildAttachmentUrls(documentId, attachmentId, fileName = '', fileType = '') {
  const metadataDownloadUrl = `/api/documents/${documentId}/attachments/${attachmentId}/download`;
  const streamDownloadUrl = `${metadataDownloadUrl}?stream=true`;
  const htmlPreviewUrl = `/api/documents/${documentId}/attachments/${attachmentId}/preview`;
  const previewUrl = isDocxAttachment(fileName, fileType)
    ? `${htmlPreviewUrl}?raw=true`
    : htmlPreviewUrl;
  return {
    downloadUrl: streamDownloadUrl,
    streamDownloadUrl,
    metadataDownloadUrl,
    previewUrl,
    htmlPreviewUrl,
  };
}

async function ensureOfficesLoaded() {
  if (cachedOfficesList.length > 0 && Object.keys(officeLookupByName).length > 0) return;
  if (!officesLoadInflight) {
    officesLoadInflight = (async () => {
      try {
        let { data, error } = await supabase
          .from('office')
          .select('office_id, office_name, office_type, is_active')
          .order('office_id', { ascending: true });
        if (error && isMissingColumnError(error)) {
          ({ data } = await supabase
            .from('office')
            .select('office_id, office_name, office_type')
            .order('office_id', { ascending: true }));
        }
        if (Array.isArray(data) && data.length > 0) {
          cachedOfficesList = data;
          for (const o of data) {
            officeLookupByName[o.office_name] = o;
            const canonical = normalizeOfficeNameAlias(o.office_name);
            if (canonical && !officeLookupByName[canonical]) {
              officeLookupByName[canonical] = o;
            }
            officeLookupById[o.office_id] = o;
          }
        }
      } finally {
        officesLoadInflight = null;
      }
    })();
  }
  await officesLoadInflight;
}

function findOfficeInLookup(officeName) {
  if (!officeName) return null;
  if (officeLookupByName[officeName]) return officeLookupByName[officeName];
  const canonical = normalizeOfficeNameAlias(officeName);
  if (canonical && officeLookupByName[canonical]) return officeLookupByName[canonical];
  if (canonical) {
    for (const officeObj of Object.values(officeLookupById)) {
      if (normalizeOfficeNameAlias(officeObj?.office_name) === canonical) {
        return officeObj;
      }
    }
  }
  return null;
}

function extractHigherTargetFromRemarks(remarks = '') {
  const text = String(remarks || '');
  if (!text) return null;
  if (/\bovcsas\b/i.test(text)) return 'OVCSAS';
  if (/\b(?:ovcaf|vcaf)\b/i.test(text)) return 'VCAF';
  if (/\bovcaa\b/i.test(text)) return 'OVCAA';
  return null;
}

function isValidEndorsementTargetForActor(actingOfficeName, candidateOfficeName, origin = 'CESS', documentId = null) {
  const acting = normalizeOfficeNameAlias(actingOfficeName);
  const candidate = normalizeOfficeNameAlias(candidateOfficeName);
  if (!acting || !candidate || acting === candidate) return false;
  if (candidate === 'College Secretary') return false;

  if (acting === 'College Dean') {
    return ['OVCAA', 'VCAF', 'OVCSAS'].includes(candidate);
  }
  if (acting === 'OVCAA' || acting === 'VCAF' || acting === 'OVCSAS') {
    return candidate === 'Office of the Chancellor';
  }
  if (acting === 'Department Chairperson') {
    if (origin === 'IDS' && candidate === 'IDS Principal') return true;
    if (candidate === 'College Dean') return true;
  }
  if (acting === 'IDS Principal' && candidate === 'College Dean') {
    return true;
  }

  if (documentId) {
    try {
      const WorkflowRouteModel = require('./workflowRouteModel');
      const route = WorkflowRouteModel.getRouteForDocument({ document_id: documentId, origin });
      if (Array.isArray(route) && route.length > 0) {
        const normalizedRoute = route.map((o) => normalizeOfficeNameAlias(o));
        const actIdx = normalizedRoute.indexOf(acting);
        const candIdx = normalizedRoute.indexOf(candidate);
        if (actIdx !== -1 && candIdx > actIdx) {
          return true;
        }
      }
    } catch {
      // Ignore fallback route errors
    }
  }

  return false;
}

function isValidApprovalTargetForActor(actingOfficeName, candidateOfficeName, origin = 'CESS', documentId = null) {
  const acting = normalizeOfficeNameAlias(actingOfficeName);
  const candidate = normalizeOfficeNameAlias(candidateOfficeName);
  if (!acting || !candidate || acting === candidate) return false;

  if (acting === 'Department Chairperson') {
    if (origin === 'IDS' && candidate === 'IDS Principal') return true;
    if (candidate === 'College Dean') return true;
    return isValidEndorsementTargetForActor(acting, candidate, origin, documentId);
  }
  if (acting === 'IDS Principal') {
    return candidate === 'College Dean';
  }
  if (acting === 'College Dean') {
    return ['College Secretary', 'OVCAA', 'VCAF', 'OVCSAS'].includes(candidate);
  }
  if (acting === 'VCAF' || acting === 'OVCSAS') {
    return candidate === 'College Secretary' || candidate === 'Office of the Chancellor';
  }
  if (acting === 'Office of the Chancellor') {
    return candidate === 'College Secretary';
  }
  return candidate === 'College Secretary';
}

function resolveNextOfficeFromDecision(actionType, actingOfficeName, origin = 'CESS', documentId = null, latestRemarks = '') {
  const canonicalActing = normalizeOfficeNameAlias(actingOfficeName);
  if (actionType === 'Approved') {
    if (canonicalActing === 'Department Chairperson') {
      if (documentId) {
        try {
          const WorkflowRouteModel = require('./workflowRouteModel');
          const route = WorkflowRouteModel.getRouteForDocument({ document_id: documentId, origin });
          if (Array.isArray(route) && route.length > 0) {
            const idx = route.findIndex((o) => normalizeOfficeNameAlias(o) === 'Department Chairperson');
            if (idx !== -1 && idx < route.length - 1) {
              const nextName = normalizeOfficeNameAlias(route[idx + 1]);
              if (nextName && nextName !== 'College Secretary') {
                const foundNext = findOfficeInLookup(nextName);
                if (foundNext) return foundNext;
              }
            }
          }
        } catch {
          // Fallback to origin-based default below
        }
      }
      const targetName = origin === 'IDS' ? 'IDS Principal' : 'College Dean';
      return findOfficeInLookup(targetName);
    }
    if (canonicalActing === 'IDS Principal') {
      return findOfficeInLookup('College Dean');
    }
    if (canonicalActing === 'College Dean') {
      const explicitHigher = extractHigherTargetFromRemarks(latestRemarks);
      if (explicitHigher && /\b(?:forward|endorse|route|next)\b/i.test(String(latestRemarks || ''))) {
        const matchedHigher = findOfficeInLookup(explicitHigher);
        if (matchedHigher) return matchedHigher;
      }
    }
    if ((canonicalActing === 'VCAF' || canonicalActing === 'OVCSAS') && /\bchancellor\b/i.test(String(latestRemarks || ''))) {
      const chan = findOfficeInLookup('Office of the Chancellor');
      if (chan) return chan;
    }
    return findOfficeInLookup('College Secretary');
  }
  if (actionType === 'Endorsed') {
    if (canonicalActing === 'College Dean') {
      const explicitHigher = extractHigherTargetFromRemarks(latestRemarks);
      if (explicitHigher) {
        const matchedHigher = findOfficeInLookup(explicitHigher);
        if (matchedHigher) return matchedHigher;
      }
    }
    if (documentId) {
      try {
        const WorkflowRouteModel = require('./workflowRouteModel');
        const route = WorkflowRouteModel.getRouteForDocument({ document_id: documentId, origin });
        if (Array.isArray(route) && route.length > 0) {
          const normActing = normalizeOfficeNameAlias(WorkflowRouteModel.normalizeOfficeName(canonicalActing));
          const idx = route.findIndex((o) => normalizeOfficeNameAlias(o) === normActing);
          if (idx !== -1 && idx < route.length - 1) {
            const nextName = normalizeOfficeNameAlias(route[idx + 1]);
            if (nextName && nextName !== 'College Secretary') {
              const foundNext = findOfficeInLookup(nextName);
              if (foundNext) return foundNext;
            }
          }
        }
      } catch (e) {
        // Fallback to static sequence below
      }
    }
    if (canonicalActing === 'Department Chairperson') {
      const targetName = origin === 'IDS' ? 'IDS Principal' : 'College Dean';
      return findOfficeInLookup(targetName);
    }
    if (canonicalActing === 'IDS Principal') {
      return findOfficeInLookup('College Dean');
    }
    if (canonicalActing === 'College Dean') {
      return findOfficeInLookup('OVCAA');
    }
    if (canonicalActing === 'OVCAA' || canonicalActing === 'VCAF' || canonicalActing === 'OVCSAS') {
      return findOfficeInLookup('Office of the Chancellor');
    }
  }
  return null;
}

function normalizeDoc(raw) {
  if (!raw) return null;
  const history = Array.isArray(raw.document_history)
    ? [...raw.document_history]
        .map((h) => {
          const withUser = h && h.actor && !h.user ? { ...h, user: h.actor } : h;
          return parseDeferredHistoryEntry(withUser);
        })
        .sort((a, b) => new Date(a.action_timestamp) - new Date(b.action_timestamp))
    : [];

  let current_status = raw.current_status;
  let current_office_id = raw.current_office_id;
  let office = raw.office;
  let is_deleted = raw.is_deleted;

  const current_revision_no = history.reduce(
    (max, h) => Math.max(max, Number(h.revision_no) || 1),
    Number(raw.current_revision_no) || 1
  );

  let returnReason = null;
  let returnInfo = null;
  let deferReason = null;
  let deferInfo = null;
  let rejectionReason = null;
  let rejectionInfo = null;
  let lastDecision = null;

  if (history.length > 0) {
    const latest = history[history.length - 1];
    if (latest.action_type === 'Archived' && latest.action_remarks === 'Archived test record.') {
      is_deleted = true;
    }
    if (ACTION_TO_STATUS[latest.action_type]) {
      current_status = ACTION_TO_STATUS[latest.action_type];
    }
    if (
      latest.action_type === 'Returned' ||
      latest.action_type === 'Deferred' ||
      latest.action_type === 'Rejected' ||
      latest.action_type === 'Archived' ||
      latest.action_type === 'Released'
    ) {
      current_office_id = null;
      office = null;
    } else if (latest.action_type === 'Endorsed' || latest.action_type === 'Approved') {
      const actingName = normalizeOfficeNameAlias(
        latest.office?.office_name || officeLookupById[latest.action_office_id]?.office_name
      );
      const persistedOfficeObj =
        raw.office || (raw.current_office_id ? officeLookupById[raw.current_office_id] : null);
      const persistedOfficeName = normalizeOfficeNameAlias(persistedOfficeObj?.office_name);
      const dbAlreadyMovedToTarget =
        raw.current_status === 'Under_Review' &&
        Boolean(raw.current_office_id) &&
        (latest.action_type === 'Approved'
          ? isValidApprovalTargetForActor(actingName, persistedOfficeName, raw.origin, raw.document_id)
          : isValidEndorsementTargetForActor(actingName, persistedOfficeName, raw.origin, raw.document_id));

      if (dbAlreadyMovedToTarget) {
        current_office_id = raw.current_office_id;
        office = persistedOfficeObj || office;
      } else {
        const nextOfficeObj = resolveNextOfficeFromDecision(
          latest.action_type,
          actingName,
          raw.origin,
          raw.document_id,
          latest.action_remarks || ''
        );
        if (nextOfficeObj) {
          current_office_id = nextOfficeObj.office_id;
          office = nextOfficeObj;
        } else if (latest.action_office_id) {
          current_office_id = latest.action_office_id;
          office = latest.office || office;
        }
      }
    } else if (latest.action_office_id) {
      current_office_id = latest.action_office_id;
      office = latest.office || office;
    }

    const decisionTypes = ['Endorsed', 'Approved', 'Deferred', 'Returned', 'Rejected'];
    const latestDecisionEntry = [...history].reverse().find((h) => decisionTypes.includes(h.action_type));
    if (latestDecisionEntry) {
      lastDecision = {
        action: latestDecisionEntry.action_type,
        remarks: latestDecisionEntry.action_remarks || '',
        actorId: latestDecisionEntry.action_by_user_id || null,
        office: latestDecisionEntry.office?.office_name || officeLookupById[latestDecisionEntry.action_office_id]?.office_name || 'Reviewing Office',
        officeId: latestDecisionEntry.action_office_id || null,
        timestamp: latestDecisionEntry.action_timestamp,
        revisionNo: latestDecisionEntry.revision_no,
      };
    }

    if (current_status === 'Returned') {
      const latestReturn = [...history].reverse().find((h) => h.action_type === 'Returned');
      if (latestReturn) {
        returnReason = latestReturn.action_remarks || null;
        returnInfo = {
          reason: latestReturn.action_remarks || '',
          reasons: latestReturn.action_remarks || '',
          office: latestReturn.office?.office_name || 'Reviewing Office',
          officeId: latestReturn.action_office_id || null,
          byUserId: latestReturn.action_by_user_id || null,
          at: latestReturn.action_timestamp,
          revisionNo: latestReturn.revision_no,
        };
      }
    }

    if (current_status === 'Deferred') {
      const latestDefer = [...history].reverse().find((h) => h.action_type === 'Deferred');
      if (latestDefer) {
        const deferActor = latestDefer.actor || latestDefer.user || null;
        const deferActorName =
          deferActor && typeof deferActor === 'object'
            ? `${deferActor.first_name || ''} ${deferActor.last_name || ''}`.trim() ||
              deferActor.name ||
              deferActor.university_email ||
              'Reviewing Officer'
            : 'Reviewing Officer';
        const deferOfficeName =
          latestDefer.office?.office_name ||
          officeLookupById[latestDefer.action_office_id]?.office_name ||
          'Reviewing Office';
        deferReason = latestDefer.action_remarks || null;
        deferInfo = {
          reason: latestDefer.action_remarks || '',
          reasons: latestDefer.action_remarks || '',
          office: deferOfficeName,
          officeId: latestDefer.action_office_id || null,
          by: deferActorName,
          byUserId: latestDefer.action_by_user_id || null,
          at: latestDefer.action_timestamp,
          revisionNo: latestDefer.revision_no,
        };
      }
    }

    if (current_status === 'Rejected') {
      const latestReject = [...history].reverse().find((h) => h.action_type === 'Rejected');
      if (latestReject) {
        rejectionReason = latestReject.action_remarks || null;
        rejectionInfo = {
          reason: latestReject.action_remarks || '',
          reasons: latestReject.action_remarks || '',
          office: latestReject.office?.office_name || 'Reviewing Office',
          officeId: latestReject.action_office_id || null,
          byUserId: latestReject.action_by_user_id || null,
          at: latestReject.action_timestamp,
          revisionNo: latestReject.revision_no,
        };
      }
    }
  }

  const cached = docCache.get(raw.document_id);
  if (cached && cached.current_office_id !== undefined && current_status === 'Under_Review') {
    current_office_id = cached.current_office_id;
    if (cached.current_office_id && officeLookupById[cached.current_office_id]) {
      office = officeLookupById[cached.current_office_id];
    }
  }

  const statusLabel = STATUS_LABELS[current_status] || current_status;

  // PB-26 / REQ-REC-4: Normalize each history milestone with actor, office, action, remarks, timestamp.
  // Keep structured Supabase relation objects (`actor`, `user`, `office`) on `document_history` for
  // frontend `mapSupabaseToDocRecord` and internal route inspection, while preserving flat string
  // `actor` / `office` summaries on `history` / `timeline` for legacy API consumers and tests.
  const historyRows = history.map((h) => {
    const rawActor = h.actor || h.user || null;
    let actorObj = null;
    if (rawActor && typeof rawActor === 'object') {
      let firstName = String(rawActor.first_name || '').trim();
      let lastName = String(rawActor.last_name || '').trim();
      if (!firstName && !lastName) {
        const fallbackFull = String(rawActor.name || rawActor.university_email || '').trim();
        if (fallbackFull) {
          const parts = fallbackFull.split(/\s+/);
          firstName = parts[0] || '';
          lastName = parts.slice(1).join(' ');
        }
      }
      actorObj = {
        user_id: rawActor.user_id || rawActor.id || h.action_by_user_id || null,
        first_name: firstName,
        last_name: lastName,
        university_email: rawActor.university_email || rawActor.email || null,
      };
    } else if (typeof rawActor === 'string' && rawActor.trim()) {
      const parts = rawActor.trim().split(/\s+/);
      actorObj = {
        user_id: h.action_by_user_id || null,
        first_name: parts[0] || '',
        last_name: parts.slice(1).join(' '),
        university_email: null,
      };
    } else if (
      raw.requester &&
      h.action_by_user_id &&
      String(h.action_by_user_id) === String(raw.requester.user_id || raw.requester_id)
    ) {
      actorObj = {
        user_id: raw.requester.user_id || h.action_by_user_id,
        first_name: raw.requester.first_name || '',
        last_name: raw.requester.last_name || '',
        university_email: raw.requester.university_email || null,
      };
    }

    const actorName = actorObj
      ? `${actorObj.first_name || ''} ${actorObj.last_name || ''}`.trim() || actorObj.university_email || null
      : null;
    const rawOffice =
      h.office && typeof h.office === 'object'
        ? h.office
        : officeLookupById[h.action_office_id] || null;
    const officeName =
      rawOffice?.office_name ||
      (typeof h.office === 'string' && h.office.trim() ? h.office.trim() : null) ||
      null;
    const officeObj = officeName
      ? {
          office_id: rawOffice?.office_id || h.action_office_id || null,
          office_name: officeName,
          office_type: rawOffice?.office_type || null,
        }
      : null;

    const baseEntry = {
      history_id: h.history_id,
      id: h.history_id,
      document_id: h.document_id,
      revision_no: Number(h.revision_no) || 1,
      action_type: h.action_type,
      action: h.action_type,
      action_remarks: h.action_remarks || '',
      remarks: h.action_remarks || '',
      action_timestamp: h.action_timestamp,
      timestamp: h.action_timestamp,
      action_by_user_id: h.action_by_user_id,
      actor_id: h.action_by_user_id,
      actor_name: actorName,
      actor_email: actorObj?.university_email || null,
      action_office_id: h.action_office_id,
      office_id: h.action_office_id,
      office_name: officeName,
    };

    return {
      relationEntry: {
        ...baseEntry,
        actor: actorObj,
        user: actorObj,
        office: officeObj,
      },
      summaryEntry: {
        ...baseEntry,
        actor: actorName,
        office: officeName,
      },
    };
  });

  const documentHistoryEntries = historyRows.map((row) => row.relationEntry);
  const normalizedHistory = historyRows.map((row) => row.summaryEntry);

  // Extract release and archive metadata from immutable audit trail (PB-33 / PB-35)
  let releaseInfo = null;
  const latestReleaseEntry = [...normalizedHistory].reverse().find((h) => h.action_type === 'Released');
  if (latestReleaseEntry) {
    const remarksStr = latestReleaseEntry.action_remarks || '';
    const recipientMatch = remarksStr.match(/^Released to ([^.]+)\.?/i);
    releaseInfo = {
      receivedBy: recipientMatch ? recipientMatch[1].trim() : null,
      releasedAt: latestReleaseEntry.action_timestamp,
      recordedBy: latestReleaseEntry.actor_name || 'College Secretary',
      remarks: remarksStr,
    };
  }

  let archiveInfo = null;
  const latestArchiveEntry = [...normalizedHistory].reverse().find((h) => h.action_type === 'Archived');
  if (latestArchiveEntry) {
    archiveInfo = {
      archivedAt: latestArchiveEntry.action_timestamp,
      archivedBy: latestArchiveEntry.actor_name || 'College Secretary',
      remarks: latestArchiveEntry.action_remarks || '',
    };
  }

  const requester = raw.requester
    ? {
        user_id: raw.requester.user_id,
        id: raw.requester.user_id,
        name: `${raw.requester.first_name || ''} ${raw.requester.last_name || ''}`.trim() || raw.requester.university_email,
        email: raw.requester.university_email || null,
        department: raw.requester.department_or_office || null,
      }
    : null;

  // Normalize attachments chronologically with convenient field aliases (PB-35 / PB-19)
  const rawAttachments = Array.isArray(raw.document_attachment) ? [...raw.document_attachment] : [];
  rawAttachments.sort((a, b) => {
    const revDiff = (Number(a.revision_no) || 1) - (Number(b.revision_no) || 1);
    if (revDiff !== 0) return revDiff;
    return new Date(a.uploaded_at || 0).getTime() - new Date(b.uploaded_at || 0).getTime();
  });
  const normalizedAttachments = rawAttachments.map((a) => {
    const attachmentId = a.attachment_id || a.id;
    const inferredStoragePath =
      a.storage_path ||
      attachmentStoragePaths.get(attachmentId) ||
      (a.file_url &&
      !String(a.file_url).startsWith('/') &&
      !String(a.file_url).startsWith('http://') &&
      !String(a.file_url).startsWith('https://')
        ? a.file_url
        : null);
    const urls = buildAttachmentUrls(raw.document_id, attachmentId, a.file_name, a.file_type);
    const uploadedBy = a.uploaded_by || a.uploadedBy || requester?.name || 'Requester';
    const resolvedFormId =
      a.form_id !== undefined && a.form_id !== null && String(a.form_id).trim() !== ''
        ? String(a.form_id).trim()
        : attachmentRequirementIds.get(attachmentId) || null;
    return {
      ...a,
      id: attachmentId,
      form_id: resolvedFormId,
      formId: resolvedFormId,
      requirementId: resolvedFormId,
      name: a.file_name,
      url: a.file_url,
      storagePath: inferredStoragePath,
      storage_path: inferredStoragePath,
      ...urls,
      type: a.file_type,
      sizeKb: a.file_size_kb,
      revision: Number(a.revision_no) || 1,
      uploaded_by: uploadedBy,
      uploadedBy,
      is_signed_copy:
        Boolean(a.is_signed_copy) ||
        /signed/i.test(a.file_name || '') ||
        (releaseInfo?.remarks && releaseInfo.remarks.includes(a.file_name || '')),
    };
  });

  // PB-26 / PB-30 / REQ-TRK-2: Office waiting duration, SLA deadline, and Overdue / Aging signaling
  let officeSince = raw.submitted_at || null;
  if (history.length > 0) {
    const latestAction = history[history.length - 1];
    officeSince = latestAction.action_timestamp || raw.submitted_at;
  }
  const nowMs = Date.now();
  const officeSinceDate = officeSince ? new Date(officeSince) : new Date(nowMs);
  const submittedDate = raw.submitted_at ? new Date(raw.submitted_at) : officeSinceDate;
  const timeWaitingMs = Math.max(0, nowMs - officeSinceDate.getTime());
  const totalElapsedMs = Math.max(0, nowMs - submittedDate.getTime());
  const DAY_MS = 24 * 60 * 60 * 1000;
  const daysWaiting = Math.floor(timeWaitingMs / DAY_MS);
  const totalDaysElapsed = Math.floor(totalElapsedMs / DAY_MS);
  const standardProcessingDays = Number(raw.document_type?.standard_processing_days) || 3;
  const slaMs = standardProcessingDays * DAY_MS;
  const dueAt = new Date(submittedDate.getTime() + slaMs).toISOString();
  const isTrackableActive =
    !is_deleted &&
    ['Submitted', 'Under_Review', 'With_External_Office', 'Ready_for_Release'].includes(current_status);
  const effectiveElapsedMs = Math.max(timeWaitingMs, totalElapsedMs);
  const isOverdue = isTrackableActive && effectiveElapsedMs > slaMs;
  const overdueByDays = isOverdue ? Math.max(1, Math.ceil((effectiveElapsedMs - slaMs) / DAY_MS)) : 0;
  const daysRemaining = isTrackableActive ? Math.max(0, Math.ceil((slaMs - effectiveElapsedMs) / DAY_MS)) : 0;
  const isAging = isTrackableActive && !isOverdue && (daysWaiting >= 3 || effectiveElapsedMs >= slaMs * 0.75);
  const slaStatus = !isTrackableActive
    ? 'completed'
    : isOverdue
    ? 'overdue'
    : isAging
    ? 'aging'
    : 'on_track';
  const overdueSignal = {
    isOverdue,
    isAging,
    slaStatus,
    severity: isOverdue ? 'critical' : isAging ? 'warning' : 'normal',
    label: isOverdue
      ? `Overdue by ${overdueByDays} day${overdueByDays === 1 ? '' : 's'}`
      : isAging
      ? `Aging (${daysWaiting}d waiting)`
      : isTrackableActive
      ? 'On Track'
      : 'Completed',
    daysWaiting,
    totalDaysElapsed,
    standardProcessingDays,
    overdueByDays,
    daysRemaining,
    dueAt,
  };

  // PB-29 / SRS 3.9: Approved Exceptions and Priority Flagging
  let is_expedited = Boolean(raw.is_expedited);
  let priority = raw.priority || 'Standard';
  let exception_info = null;

  const exceptionEntry = [...history].reverse().find(
    (h) => (h.action_remarks && h.action_remarks.includes('[EXPEDITED EXCEPTION]')) ||
           (h.remarks && h.remarks.includes('[EXPEDITED EXCEPTION]')) ||
           h.action_type === 'Exception_Flagged' ||
           h.action_type === 'Expedited' ||
           h.action_type === 'Exception_Granted'
  );

  const titleOrDescHasExpedited =
    /\[(EXPEDITED|URGENT|EXCEPTION)\]/i.test(raw.title || '') ||
    /\[(EXPEDITED|URGENT|EXCEPTION)\]/i.test(raw.description || '');

  if (exceptionEntry) {
    is_expedited = true;
    priority = 'Urgent';
    exception_info = {
      isApproved: true,
      reason: exceptionEntry.action_remarks || 'Official priority exception granted.',
      approvedBy: exceptionEntry.actor_name || 'Approving Authority',
      approvedAt: exceptionEntry.action_timestamp,
      actorId: exceptionEntry.action_by_user_id || null,
    };
  } else if (titleOrDescHasExpedited || is_expedited) {
    is_expedited = true;
    priority = 'Urgent';
    exception_info = {
      isApproved: true,
      reason: raw.description || 'Priority processing requested.',
      approvedBy: 'Staff',
      approvedAt: raw.submitted_at,
      actorId: null,
    };
  }

  const archived = Boolean(is_deleted || ARCHIVED_STATUSES.includes(current_status));
  const lifecycleView = archived ? 'archived' : 'active';
  const typeName = raw.document_type?.type_name || null;

  const metadata = {
    documentId: raw.document_id,
    controlNumber: raw.control_number,
    title: raw.title,
    description: raw.description || '',
    docTypeId: raw.doc_type_id,
    typeName,
    category: typeName,
    documentType: raw.document_type || null,
    origin: raw.origin,
    status: current_status,
    statusLabel,
    currentRevision: current_revision_no,
    currentOffice: office?.office_name || null,
    currentOfficeId: current_office_id || null,
    submittedAt: raw.submitted_at,
    lastUpdatedAt: raw.last_updated_at || raw.submitted_at,
    officeSince,
    timeWaitingMs,
    daysWaiting,
    totalDaysElapsed,
    standardProcessingDays,
    dueAt,
    isOverdue,
    overdueByDays,
    daysRemaining,
    isAging,
    slaStatus,
    overdueSignal,
    priority,
    isExpedited: is_expedited,
    isArchived: archived,
    lifecycleView,
    requester,
    releaseInfo,
    archiveInfo,
    returnInfo,
    deferInfo,
    rejectionInfo,
    lastDecision,
  };

  return {
    ...raw,
    id: raw.document_id,
    requester,
    requesterName: requester?.name || null,
    typeName,
    category: typeName,
    current_status,
    statusLabel,
    current_office_id,
    current_revision_no,
    office,
    officeSince,
    timeWaitingMs,
    daysWaiting,
    totalDaysElapsed,
    standardProcessingDays,
    dueAt,
    isOverdue,
    overdueByDays,
    daysRemaining,
    isAging,
    slaStatus,
    overdueSignal,
    is_expedited,
    priority,
    exception_info,
    is_deleted,
    archived,
    isArchived: archived,
    is_archived: archived,
    lifecycleView,
    releaseInfo,
    archiveInfo,
    metadata,
    returnReason,
    returnInfo,
    deferReason,
    deferInfo,
    rejectionReason,
    rejectionInfo,
    lastDecision,
    document_history: documentHistoryEntries,
    history: normalizedHistory,
    timeline: normalizedHistory,
    document_attachment: normalizedAttachments,
    attachments: normalizedAttachments,
  };
}

function mapPreferenceRow(row) {
  const receiveEmail = row ? Boolean(row.receive_email) : true;
  const receiveInSystem = row ? Boolean(row.receive_in_system) : true;

  let deliveryMethod = 'Both';
  let preference = 'both';
  let channels = ['email', 'in_system'];

  if (receiveEmail && !receiveInSystem) {
    deliveryMethod = 'Email';
    preference = 'email_only';
    channels = ['email'];
  } else if (!receiveEmail && receiveInSystem) {
    deliveryMethod = 'In_System';
    preference = 'in_system_only';
    channels = ['in_system'];
  }

  return {
    receive_email: receiveEmail,
    receive_in_system: receiveInSystem,
    deliveryMethod,
    preference,
    channels,
  };
}

function applyCacheOverride(doc, cached) {
  if (!doc || !cached) return doc;
  const officeId = cached.current_office_id !== undefined ? cached.current_office_id : doc.current_office_id;
  const officeObj = officeId === null ? null : (officeId && officeLookupById[officeId]) || cached.office || doc.office;
  const status = cached.current_status || doc.current_status;
  const statusLabel = STATUS_LABELS[status] || doc.statusLabel;
  const title = cached.title !== undefined ? cached.title : doc.title;
  const description = cached.description !== undefined ? cached.description : doc.description;
  const lastUpdatedAt = cached.last_updated_at || doc.last_updated_at;
  const archived = isArchivedDocument({ ...doc, current_status: status });
  const lifecycleView = archived ? 'archived' : 'active';

  return {
    ...doc,
    title,
    description,
    last_updated_at: lastUpdatedAt,
    current_status: status,
    statusLabel,
    current_office_id: officeId,
    office: officeObj,
    archived,
    isArchived: archived,
    is_archived: archived,
    lifecycleView,
    metadata: doc.metadata
      ? {
          ...doc.metadata,
          title,
          description,
          status,
          statusLabel,
          currentOffice: officeObj?.office_name || null,
          currentOfficeId: officeId || null,
          lastUpdatedAt,
          isArchived: archived,
          lifecycleView,
        }
      : doc.metadata,
    is_expedited: cached.is_expedited !== undefined ? cached.is_expedited : doc.is_expedited,
    priority: cached.priority || doc.priority,
    exception_info: cached.exception_info || doc.exception_info,
  };
}

const DocumentModel = {
  async findAll(options = {}) {
    await ensureOfficesLoaded();
    const sort = options.sort || 'oldest';
    const ascending = sort === 'oldest' || sort === 'asc';

    const { data, error } = await supabase
      .from('document_request')
      .select(DOC_SELECT)
      .eq('is_deleted', false)
      .order('submitted_at', { ascending });
    if (error) throw error;

    const docs = (data || []).map(normalizeDoc).filter((d) => !d.is_deleted);
    return docs.map((d) => applyCacheOverride(d, docCache.get(d.document_id)));
  },

  async findById(id, { includeDeleted = false } = {}) {
    await ensureOfficesLoaded();
    const { data, error } = await supabase
      .from('document_request')
      .select(DOC_SELECT)
      .eq('document_id', id)
      .maybeSingle();
    if (error) throw error;
    const doc = normalizeDoc(data);
    if (!doc || (!includeDeleted && doc.is_deleted)) return null;
    return applyCacheOverride(doc, docCache.get(id));
  },

  async findByRequester(requesterId, { includeDeleted = false } = {}) {
    await ensureOfficesLoaded();
    let query = supabase
      .from('document_request')
      .select(DOC_SELECT)
      .eq('requester_id', requesterId)
      .order('submitted_at', { ascending: false });

    if (!includeDeleted) {
      query = query.eq('is_deleted', false);
    }

    const { data, error } = await query;
    if (error) throw error;
    const docs = (data || []).map(normalizeDoc).filter((d) => includeDeleted || !d.is_deleted);
    return docs.map((d) => applyCacheOverride(d, docCache.get(d.document_id)));
  },

  async getDefaultDocTypeId(origin = 'CESS') {
    const { data } = await supabase
      .from('document_type')
      .select('doc_type_id')
      .eq('origin', origin)
      .limit(1)
      .maybeSingle();
    if (data?.doc_type_id) return data.doc_type_id;

    const { data: fallback } = await supabase
      .from('document_type')
      .select('doc_type_id')
      .limit(1)
      .maybeSingle();
    return fallback?.doc_type_id || 1;
  },

  async create(docPayload) {
    const { data, error } = await supabase
      .from('document_request')
      .insert(docPayload)
      .select(DOC_SELECT)
      .single();
    if (error) throw error;
    return normalizeDoc(data);
  },

  async update(id, updates) {
    let { data, error } = await supabase
      .from('document_request')
      .update({ ...updates, last_updated_at: new Date().toISOString() })
      .eq('document_id', id)
      .select(DOC_SELECT)
      .single();

    // Compatibility fallback if Postgres document_status enum has not yet added 'Deferred'
    if (error && updates?.current_status === 'Deferred' && isInvalidEnumValueError(error)) {
      ({ data, error } = await supabase
        .from('document_request')
        .update({ ...updates, current_status: 'Returned', last_updated_at: new Date().toISOString() })
        .eq('document_id', id)
        .select(DOC_SELECT)
        .single());
    }

    if (error) {
      // Fallback if DB trigger `trg_doc_request_updated_at` references `NEW.updated_at` instead of `NEW.last_updated_at`
      if (error.code === '42703') {
        const current = await this.findById(id);
        const nowIso = new Date().toISOString();
        const nextCache = {
          ...(docCache.get(id) || {}),
          ...updates,
          last_updated_at: updates.last_updated_at || nowIso,
        };
        if (updates.current_office_id !== undefined) {
          nextCache.current_office_id = updates.current_office_id;
          nextCache.office = (updates.current_office_id && officeLookupById[updates.current_office_id]) || null;
        }
        docCache.set(id, nextCache);
        return applyCacheOverride(current, nextCache);
      }
      throw error;
    }
    const existingCache = docCache.get(id);
    if (existingCache) {
      const { current_office_id: _co, office: _o, current_status: _cs, ...rest } = existingCache;
      if (Object.keys(rest).length > 0) docCache.set(id, rest);
      else docCache.delete(id);
    }
    return normalizeDoc(data);
  },

  async addAttachment(attachmentEntry) {
    const rawFormId = attachmentEntry?.form_id;
    const rawExplicitReqId = attachmentEntry?.requirementId ?? attachmentEntry?.requirement_id ?? null;
    let normalizedFormId = null;
    let customRequirementId = null;

    if (rawFormId !== undefined && rawFormId !== null && String(rawFormId).trim() !== '') {
      const trimmedFormId = String(rawFormId).trim();
      if (/^\d+$/.test(trimmedFormId)) {
        const parsed = Number(trimmedFormId);
        if (Number.isInteger(parsed) && parsed > 0) {
          normalizedFormId = parsed;
        }
      } else {
        customRequirementId = trimmedFormId;
      }
    }

    if (!customRequirementId && rawExplicitReqId !== undefined && rawExplicitReqId !== null && String(rawExplicitReqId).trim() !== '') {
      const trimmedReqId = String(rawExplicitReqId).trim();
      if (!normalizedFormId && /^\d+$/.test(trimmedReqId)) {
        const parsed = Number(trimmedReqId);
        if (Number.isInteger(parsed) && parsed > 0) {
          normalizedFormId = parsed;
        }
      } else if (!/^\d+$/.test(trimmedReqId)) {
        customRequirementId = trimmedReqId;
      }
    }

    const { requirementId: _r1, requirement_id: _r2, ...dbEntry } = attachmentEntry || {};
    const payload = {
      ...dbEntry,
      form_id: normalizedFormId,
    };

    let result;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      result = await supabase
        .from('document_attachment')
        .insert(payload)
        .select()
        .single();

      if (!result.error) {
        const attId = result.data?.attachment_id;
        if (attId && attachmentEntry.storage_path) {
          attachmentStoragePaths.set(attId, attachmentEntry.storage_path);
        }
        if (attId && result.data?.form_id == null && customRequirementId) {
          attachmentRequirementIds.set(attId, customRequirementId);
        }
        const resolvedReqId =
          result.data?.form_id != null
            ? String(result.data.form_id)
            : customRequirementId || null;
        return {
          ...result.data,
          ...(attachmentEntry.storage_path && !result.data?.storage_path
            ? { storage_path: attachmentEntry.storage_path }
            : {}),
          requirementId: resolvedReqId,
        };
      }

      if (payload.storage_path && isMissingColumnError(result.error)) {
        delete payload.storage_path;
        continue;
      }

      if (payload.form_id != null && isForeignKeyViolationError(result.error, 'form_id|required_form')) {
        payload.form_id = null;
        continue;
      }

      throw result.error;
    }

    throw result.error;
  },

  async addHistory(historyEntry) {
    if (historyEntry.document_id) {
      const cached = docCache.get(historyEntry.document_id);
      if (cached) {
        delete cached.document_history;
        delete cached.history;
        delete cached.timeline;
      }
    }
    let { data, error } = await supabase
      .from('document_history')
      .insert(historyEntry)
      .select()
      .single();

    // Compatibility fallback if Postgres action_type enum has not yet added 'Deferred'
    if (error && historyEntry?.action_type === 'Deferred' && isInvalidEnumValueError(error)) {
      const rawRemarks = String(historyEntry.action_remarks || '').trim();
      const markedRemarks = /^\[DEFERRED\]/i.test(rawRemarks)
        ? rawRemarks
        : `${DEFERRED_REMARKS_PREFIX}${rawRemarks}`;
      ({ data, error } = await supabase
        .from('document_history')
        .insert({
          ...historyEntry,
          action_type: 'Returned',
          action_remarks: markedRemarks,
        })
        .select()
        .single());
    }

    if (error) throw error;
    return parseDeferredHistoryEntry(data);
  },

  /**
   * PB-22 & PB-05: Get user's notification delivery preference
   */
  async getNotificationPreference(userId) {
    return NotificationModel.getPreference(userId);
  },

  /**
   * PB-22 & PB-05: Update user's notification delivery preference
   */
  async updateNotificationPreference(userId, input = {}) {
    return NotificationModel.updatePreference(userId, input);
  },

  /**
   * PB-22 & PB-06: Record a notification in `notification_log` following user's preference
   */
  async createNotification(payload) {
    return NotificationModel.createLog(payload);
  },

  /**
   * PB-22 & PB-06: List notifications for a user (optionally filtered by document_id)
   */
  async getNotificationsForUser(recipientId, documentId = null) {
    return NotificationModel.getNotificationsForUser(recipientId, { documentId });
  },

  
  async findAttachmentById(attachmentId) {
    const { data, error } = await supabase
      .from('document_attachment')
      .select('*')
      .eq('attachment_id', attachmentId)
      .maybeSingle();
    if (error) throw error;
    return data;
  },

  async getAttachmentsByDocumentId(documentId) {
    const { data, error } = await supabase
      .from('document_attachment')
      .select('*')
      .eq('document_id', documentId)
      .order('revision_no', { ascending: true });
    if (error) throw error;
    return data || [];
  },

  async updateHistory() {
    const err = new Error('Forbidden: Document processing history is immutable and cannot be updated.');
    err.status = 403;
    throw err;
  },

  async deleteHistory() {
    const err = new Error('Forbidden: Document processing history is immutable and cannot be deleted.');
    err.status = 403;
    throw err;
  },

  async deleteDocument(id, forceHardDelete = false) {
    if (forceHardDelete) {
      const err = new Error('Forbidden: Permanent deletion of document records and files is disabled to preserve audit integrity. Use archive instead.');
      err.status = 403;
      throw err;
    }
    return this.softDelete(id);
  },
  async softDelete(id) {
    const { error } = await supabase
      .from('document_request')
      .update({ is_deleted: true })
      .eq('document_id', id);

    if (error && error.code === '42703') {
      await supabase.from('document_history').insert({
        document_id: id,
        revision_no: 1,
        action_type: 'Archived',
        action_remarks: 'Archived test record.',
      });
    }
  },
  /**
   * PB-29 / SRS 3.9: Flag approved exception for expedited processing
   * Records immutable audit milestone and surfaces document to top of FIFO queue.
   */
  async flagException(documentId, user, { reason, priority = 'Urgent' }) {
    await ensureOfficesLoaded();
    const doc = await this.findById(documentId);
    if (!doc) {
      const err = new Error('Document record not found.');
      err.status = 404;
      throw err;
    }

    const trimmedReason = String(reason || '').trim();
    if (!trimmedReason) {
      const err = new Error('A detailed reason is required to approve and flag an expedited exception.');
      err.status = 400;
      throw err;
    }

    const timestamp = new Date().toISOString();
    const actorName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.name || user.email;

    // Insert audit history milestone (PB-48 compliance)
    // Note: Postgres enum action_type restricts values to ['Submitted', 'Content_Verified', 'Routed', 'Endorsed', 'Approved', 'Returned', 'Rejected', 'Ready_for_Release', 'Released', 'Archived']
    const latestAction = doc.document_history && doc.document_history.length > 0
      ? doc.document_history[doc.document_history.length - 1].action_type
      : 'Submitted';

    const validActionType = ['Submitted', 'Content_Verified', 'Routed', 'Endorsed', 'Approved', 'Returned', 'Ready_for_Release'].includes(latestAction)
      ? latestAction
      : 'Submitted';

    const { error: histErr } = await supabase.from('document_history').insert({
      document_id: documentId,
      revision_no: doc.current_revision_no || 1,
      action_type: validActionType,
      action_remarks: `[EXPEDITED EXCEPTION] ${trimmedReason}`,
      action_by_user_id: user.id,
      action_office_id: doc.current_office_id || null,
      action_timestamp: timestamp,
    });
    if (histErr) throw histErr;

    const exceptionInfo = {
      isApproved: true,
      reason: trimmedReason,
      approvedBy: actorName,
      approvedAt: timestamp,
      actorId: user.id,
    };

    // Cache updated state
    const cached = docCache.get(documentId) || {};
    docCache.set(documentId, {
      ...cached,
      is_expedited: true,
      priority: priority || 'Urgent',
      exception_info: exceptionInfo,
    });

    // Notify requester of approved expedited processing (PB-06)
    if (doc.requester_id) {
      try {
        await NotificationModel.createLog({
          recipientId: doc.requester_id,
          documentId,
          notificationType: 'Action_Taken',
          title: `[Priority Approved] Exception Flagged: ${doc.control_number}`,
          message: `Your request (${doc.control_number}) has been granted approved priority processing. Reason: ${trimmedReason}`,
          deliveryMethod: 'Both',
        });
      } catch (e) {
        // Notification logging does not block exception approval
      }
    }

    return this.findById(documentId);
  },

  /**
   * PB-28: Secretary Workflow Map and Live Office Counts (SRS 3.11)
   * Guaranteed Zero Double-Counting: Every document belongs to strictly one stage
   * and at most one active holding office at any instant.
   */
  async getWorkflowMapData(preloadedDocs = null) {
    await ensureOfficesLoaded();
    const WorkflowRouteModel = require('./workflowRouteModel');
    const allDocs = Array.isArray(preloadedDocs) ? preloadedDocs : await this.findAll();

    let offices = cachedOfficesList.length > 0 ? cachedOfficesList : Object.values(officeLookupById);
    if (offices.length === 0) {
      const { data: allOffices } = await supabase
        .from('office')
        .select('office_id, office_name, office_type, is_active')
        .order('office_id', { ascending: true });
      offices = Array.isArray(allOffices) ? allOffices : [];
    }

    // 1. Mutually Exclusive Lifecycle Stages
    const awaiting_verification = allDocs.filter((d) => d.current_status === 'Submitted');
    const in_review = allDocs.filter((d) => d.current_status === 'Under_Review');
    const with_external = allDocs.filter((d) => d.current_status === 'With_External_Office');
    const ready_for_release = allDocs.filter((d) => d.current_status === 'Ready_for_Release');
    const returned = allDocs.filter((d) => d.current_status === 'Returned');
    const deferred = allDocs.filter((d) => d.current_status === 'Deferred');
    const rejected = allDocs.filter((d) => d.current_status === 'Rejected');
    const released = allDocs.filter((d) => d.current_status === 'Released');

    // Helper to calculate if document has exceeded standard turnaround time (SLA Overdue)
    const isOverdue = (d) => Boolean(d.isOverdue);
    const isAging = (d) => Boolean(d.isAging);
    const ids_handoff = allDocs.filter((d) => d.origin === 'IDS' && !isArchivedDocument(d));
    const overdueDocs = allDocs.filter(isOverdue);
    const agingDocs = allDocs.filter(isAging);

    // 2. Compute counts by Office (Zero Double-Counting)
    const officeCounts = offices.map((off) => {
      let holdingDocs = [];
      let awaitingCount = 0;
      let readyCount = 0;
      let inReviewCount = 0;
      let externalCount = 0;

      if (off.office_name === 'College Secretary') {
        awaitingCount = awaiting_verification.length;
        readyCount = ready_for_release.length;
        const secInReview = in_review.filter(
          (d) => d.current_office_id === off.office_id || d.office?.office_name === off.office_name
        );
        inReviewCount = secInReview.length;
        holdingDocs = [...awaiting_verification, ...secInReview, ...ready_for_release];
      } else if (off.office_type === 'External_Office') {
        holdingDocs = with_external.filter(
          (d) => d.current_office_id === off.office_id || d.office?.office_name === off.office_name
        );
        externalCount = holdingDocs.length;
      } else {
        // Internal Review offices (Chairperson, Dean, Principal, etc.)
        holdingDocs = in_review.filter(
          (d) => d.current_office_id === off.office_id || d.office?.office_name === off.office_name
        );
        inReviewCount = holdingDocs.length;
      }

      const overdueCount = holdingDocs.filter(isOverdue).length;

      return {
        officeId: off.office_id,
        officeName: off.office_name,
        officeType: off.office_type,
        count: holdingDocs.length,
        overdueCount,
        stages: {
          awaiting_verification: awaitingCount,
          in_review: inReviewCount,
          with_external: externalCount,
          ready_for_release: readyCount,
        },
      };
    });

    // 3. Stage metadata
    const stages = [
      {
        key: 'awaiting_verification',
        label: 'Awaiting Verification',
        count: awaiting_verification.length,
        holdingOffice: 'College Secretary',
        overdueCount: awaiting_verification.filter(isOverdue).length,
        description: 'Passed completeness check; awaiting content check and initial routing.',
      },
      {
        key: 'in_review',
        label: 'In Office Review',
        count: in_review.length + with_external.length,
        internalReviewCount: in_review.length,
        externalReviewCount: with_external.length,
        holdingOffice: 'Reviewing Bodies',
        overdueCount: [...in_review, ...with_external].filter(isOverdue).length,
        description: 'Currently under endorsement or approval review across academic offices.',
      },
      {
        key: 'ready_for_release',
        label: 'Ready for Release',
        count: ready_for_release.length,
        holdingOffice: 'College Secretary',
        overdueCount: ready_for_release.filter(isOverdue).length,
        description: 'Approved documents awaiting requester collection at the counter.',
      },
      {
        key: 'returned',
        label: 'Returned for Revision',
        count: returned.length,
        holdingOffice: 'Requester',
        overdueCount: 0,
        description: 'With requesters for corrections (missing files or required updates).',
      },
      {
        key: 'deferred',
        label: 'Deferred',
        count: deferred.length,
        holdingOffice: null,
        overdueCount: 0,
        description: 'Deferred by a reviewing office pending clarification or re-submission.',
      },
      {
        key: 'rejected',
        label: 'Disapproved / Rejected',
        count: rejected.length,
        holdingOffice: null,
        overdueCount: 0,
        description: 'Officially disapproved and closed records.',
      },
      {
        key: 'released',
        label: 'Released & Completed',
        count: released.length,
        holdingOffice: null,
        overdueCount: 0,
        description: 'Successfully collected by requester.',
      },
    ];

    // 4. Active Workflow Routes
    let routes = {};
    try {
      routes = await WorkflowRouteModel.getAllRoutes();
    } catch (e) {
      routes = {
        CESS: { sequence: ['College Secretary', 'Department Chairperson', 'College Dean', 'College Secretary'] },
        IDS: { sequence: ['College Secretary', 'Department Chairperson', 'IDS Principal', 'College Dean', 'College Secretary'] },
      };
    }

    return {
      timestamp: new Date().toISOString(),
      summary: {
        awaitingVerification: awaiting_verification.length,
        totalActive: awaiting_verification.length + in_review.length + with_external.length + ready_for_release.length,
        totalInReview: in_review.length + with_external.length,
        readyForRelease: ready_for_release.length,
        totalReturned: returned.length,
        totalDeferred: deferred.length,
        totalRejected: rejected.length,
        totalReleased: released.length,
        idsHandoff: ids_handoff.length,
        totalOverdue: overdueDocs.length,
        totalAging: agingDocs.length,
        totalRecords: allDocs.length,
      },
      stages,
      officeCounts,
      routes,
    };
  },
  isArchivedDocument,
  isDocxAttachment,
  buildAttachmentUrls,
  ACTIVE_STATUSES,
  ARCHIVED_STATUSES,
};

module.exports = DocumentModel;

