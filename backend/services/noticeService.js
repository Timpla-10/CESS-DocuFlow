const crypto = require('crypto');
const NoticeModel = require('../models/noticeModel');
const UserModel = require('../models/userModel');
const NotificationModel = require('../models/notificationModel');
const EmailService = require('./emailService');
const FileStorageService = require('./fileStorageService');
const {
  ROLES,
  REVIEWER_ROLES,
  NOTICE_PUBLISHER_ROLES,
  ROLE_TO_OFFICE_NAME,
  getRoleLabel,
} = require('../utils/roles');

const MAX_NOTICE_ATTACHMENTS = 10;

function createHttpError(message, status = 400, code = null) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function isNoticePublisher(user) {
  return Boolean(user && NOTICE_PUBLISHER_ROLES.includes(user.role));
}

function getPublisherOfficeLabel(actor) {
  if (!actor) return 'College Secretary';
  return (
    ROLE_TO_OFFICE_NAME[actor.role] ||
    getRoleLabel(actor.role, actor.origin) ||
    'College Secretary'
  );
}

function userMatchesAudience(user, audienceOrNotice = 'all', targetUserIdsArg = null) {
  if (!user || !user.active) return false;
  const role = String(user.role || '').toLowerCase();
  const isNoticeObj = Boolean(audienceOrNotice && typeof audienceOrNotice === 'object');
  const aud = String(
    isNoticeObj
      ? audienceOrNotice.targetAudience || audienceOrNotice.target_audience || 'all'
      : audienceOrNotice || 'all'
  ).toLowerCase();
  const targetIds = isNoticeObj
    ? Array.isArray(audienceOrNotice.targetUserIds)
      ? audienceOrNotice.targetUserIds
      : Array.isArray(audienceOrNotice.target_user_ids)
        ? audienceOrNotice.target_user_ids
        : []
    : Array.isArray(targetUserIdsArg)
      ? targetUserIdsArg
      : [];

  // Community announcements ('all') target active registered faculty, reviewers, and administrative staff (excluding students).
  if (aud === 'all') return role !== ROLES.STUDENT;
  if (aud === 'students') return role === ROLES.STUDENT;
  // All Faculty: strictly active registered faculty members in the system
  if (aud === 'faculty') return role === ROLES.FACULTY;
  // Specific Faculty Members: strictly active registered faculty explicitly selected by Secretary/Dean
  if (aud === 'selected_faculty') {
    if (role !== ROLES.FACULTY) return false;
    const uid = String(user.id || '');
    return Boolean(uid) && targetIds.map(String).includes(uid);
  }
  if (aud === 'reviewers') return REVIEWER_ROLES.includes(role);
  if (aud === 'staff') {
    return role === ROLES.SECRETARY || role === ROLES.FACULTY || REVIEWER_ROLES.includes(role);
  }
  return role !== ROLES.STUDENT;
}

/**
 * Resolves and strictly validates selected registered faculty recipients when
 * `targetAudience === 'selected_faculty'`. Ensures only active, registered faculty
 * accounts in `"User"` can be targeted.
 */
async function resolveTargetFacultyRecipients(audience, rawTargetUserIds) {
  if (audience !== 'selected_faculty') {
    return { targetUserIds: [], targetUserNames: [] };
  }
  const requestedIds = NoticeModel.normalizeTargetUserIds(rawTargetUserIds);
  if (requestedIds.length === 0) {
    throw createHttpError(
      'Please select at least one registered faculty member for this announcement.',
      400,
      'NO_TARGET_FACULTY'
    );
  }

  const allUsers = await UserModel.findAll({ lite: true });
  const activeFacultyById = new Map();
  for (const u of allUsers || []) {
    if (u && u.active && u.id && String(u.role || '').toLowerCase() === ROLES.FACULTY) {
      activeFacultyById.set(String(u.id), u);
    }
  }

  const invalidIds = requestedIds.filter((id) => !activeFacultyById.has(id));
  if (invalidIds.length > 0) {
    throw createHttpError(
      'One or more selected recipients are not active registered faculty members in the system.',
      400,
      'INVALID_TARGET_FACULTY'
    );
  }

  const targetUserNames = requestedIds.map((id) => {
    const fac = activeFacultyById.get(id);
    return String(fac.name || fac.email || id).trim();
  });

  return { targetUserIds: requestedIds, targetUserNames };
}

function isNoticeActiveNow(notice, nowMs = Date.now()) {
  if (!notice || notice.status !== 'published') return false;
  if (notice.publishDate) {
    const pubMs = new Date(notice.publishDate).getTime();
    if (Number.isFinite(pubMs) && pubMs > nowMs) return false;
  }
  if (notice.expiryDate) {
    const expMs = new Date(notice.expiryDate).getTime();
    if (Number.isFinite(expMs) && expMs < nowMs) return false;
  }
  return true;
}

function parseJsonOrArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return trimmed
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function parseBooleanFlag(value) {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return lower === 'true' || lower === '1' || lower === 'yes';
  }
  return false;
}

/**
 * Collects incoming binary files from multipart uploads (`uploadedFilesInput`),
 * JSON `attachments` / `files` arrays, or legacy top-level base64 payload fields.
 */
function collectIncomingFiles(uploadedFilesInput = [], payload = {}, defaultBaseName = 'notice_attachment') {
  const parsed = [];

  const multerFiles = Array.isArray(uploadedFilesInput)
    ? uploadedFilesInput.filter(Boolean)
    : uploadedFilesInput
      ? [uploadedFilesInput]
      : [];

  for (let i = 0; i < multerFiles.length; i += 1) {
    const f = FileStorageService.parseIncomingFile(multerFiles[i], {
      defaultName: `${defaultBaseName}_${i + 1}`,
      kind: 'document',
    });
    if (f) parsed.push(f);
  }

  const jsonAttachmentCandidates = [
    ...parseJsonOrArray(payload?.attachments),
    ...parseJsonOrArray(payload?.files),
  ];
  for (let i = 0; i < jsonAttachmentCandidates.length; i += 1) {
    const item = jsonAttachmentCandidates[i];
    if (!item || typeof item !== 'object') continue;
    const f = FileStorageService.parseIncomingFile(item, {
      defaultName: item.fileName || item.file_name || item.name || `${defaultBaseName}_${parsed.length + 1}`,
      kind: 'document',
    });
    if (f) parsed.push(f);
  }

  // Legacy single-file JSON payload (top-level fileBase64 / contentBase64 / dataUrl)
  if (parsed.length === 0 && payload && typeof payload === 'object') {
    const single = FileStorageService.parseIncomingFile(payload, {
      defaultName: payload.fileName || payload.file_name || defaultBaseName,
      kind: 'document',
    });
    if (single) parsed.push(single);
  }

  return parsed;
}

async function uploadNoticeAttachmentList(incomingFiles, scopeId) {
  const uploaded = [];
  for (const incomingFile of incomingFiles) {
    const stored = await FileStorageService.uploadFile({
      fileName: incomingFile.fileName,
      buffer: incomingFile.buffer,
      mimeType: incomingFile.mimeType,
      category: 'notices',
      scopeId: String(scopeId || 'notice'),
      kind: 'document',
    });
    uploaded.push({
      id: crypto.randomUUID(),
      fileName: stored.fileName,
      storagePath: stored.storagePath,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
      sizeKb: stored.sizeKb,
      uploadedAt: stored.uploadedAt || new Date().toISOString(),
    });
  }
  return uploaded;
}

function findNoticeAttachment(notice, attachmentRef = null) {
  const list = Array.isArray(notice?.attachments) ? notice.attachments : [];
  if (!attachmentRef && attachmentRef !== 0) {
    if (list.length > 0) return list[0];
    if (notice?.storagePath) {
      return {
        id: 'primary',
        fileName: notice.fileName || `notice_${notice.id}.pdf`,
        storagePath: notice.storagePath,
        mimeType: notice.fileMimeType || 'application/pdf',
      };
    }
    return null;
  }

  const refStr = String(attachmentRef).trim();
  const byId = list.find((a) => String(a.id) === refStr);
  if (byId) return byId;

  if (/^\d+$/.test(refStr)) {
    const idx = Number(refStr);
    if (idx >= 0 && idx < list.length) {
      return list[idx];
    }
  }

  return null;
}

const NoticeService = {
  MAX_NOTICE_ATTACHMENTS,
  isNoticePublisher,
  getPublisherOfficeLabel,
  userMatchesAudience,
  isNoticeActiveNow,

  async listNoticesForUser(user, filters = {}) {
    const all = await NoticeModel.findAll();
    const isPublisher = isNoticePublisher(user);
    const nowMs = Date.now();

    let visible = all.filter((n) => {
      if (isPublisher) return true;
      return isNoticeActiveNow(n, nowMs) && userMatchesAudience(user, n);
    });

    if (filters.kind && filters.kind !== 'all') {
      const k = String(filters.kind).toLowerCase();
      visible = visible.filter((n) => n.kind === k);
    }
    if (filters.status && filters.status !== 'all') {
      const s = String(filters.status).toLowerCase();
      visible = visible.filter((n) => n.status === s);
    }
    if (filters.audience && filters.audience !== 'all') {
      const a = String(filters.audience).toLowerCase();
      visible = visible.filter((n) => n.targetAudience === a);
    }
    if (filters.search && String(filters.search).trim()) {
      const q = String(filters.search).trim().toLowerCase();
      visible = visible.filter((n) => {
        const attachmentNames = Array.isArray(n.attachments)
          ? n.attachments.map((a) => String(a.fileName || '').toLowerCase()).join(' ')
          : '';
        return (
          String(n.title || '').toLowerCase().includes(q) ||
          String(n.category || '').toLowerCase().includes(q) ||
          String(n.summary || '').toLowerCase().includes(q) ||
          String(n.content || '').toLowerCase().includes(q) ||
          String(n.postedBy || '').toLowerCase().includes(q) ||
          String(n.postedByOffice || '').toLowerCase().includes(q) ||
          (Array.isArray(n.targetUserNames) && n.targetUserNames.some((name) => String(name).toLowerCase().includes(q))) ||
          String(n.fileName || '').toLowerCase().includes(q) ||
          attachmentNames.includes(q)
        );
      });
    }

    const userIdStr = String(user.id || '');
    const decorated = visible.map((n) => ({
      ...n,
      isRead: Array.isArray(n.readBy) && n.readBy.includes(userIdStr),
    }));

    const unreadCount = decorated.filter((n) => n.status === 'published' && !n.isRead).length;

    return {
      count: decorated.length,
      unreadCount,
      notices: decorated,
    };
  },

  async getNoticeForUser(user, noticeId) {
    const notice = await NoticeModel.findById(noticeId);
    if (!notice) {
      throw createHttpError('Notice / announcement not found.', 404);
    }
    if (!isNoticePublisher(user)) {
      if (!isNoticeActiveNow(notice) || !userMatchesAudience(user, notice)) {
        throw createHttpError('Forbidden: You do not have access to this notice.', 403);
      }
    }
    return {
      ...notice,
      isRead: Array.isArray(notice.readBy) && notice.readBy.includes(String(user.id || '')),
    };
  },

  /**
   * Dispatches in-system Notification_Log entries AND Nodemailer emails to all matching
   * active institutional recipients, strictly respecting PB-05 Notification Preferences.
   */
  async deliverNoticeToAudience(notice, actor = null) {
    const publisherOffice = notice.postedByOffice || getPublisherOfficeLabel(actor);
    const attachmentFileNames = Array.isArray(notice.attachments)
      ? notice.attachments.map((a) => a.fileName).filter(Boolean)
      : notice.fileName
        ? [notice.fileName]
        : [];

    const allUsers = await UserModel.findAll({ lite: true }).catch(() => []);
    const seenRecipientIds = new Set();
    const recipients = allUsers.filter((u) => {
      if (!u || !u.active || !u.id || !userMatchesAudience(u, notice)) return false;
      const uid = String(u.id);
      if (seenRecipientIds.has(uid)) return false;
      seenRecipientIds.add(uid);
      return true;
    });

    let inSystemSent = 0;
    let emailSent = 0;
    let emailFailed = 0;
    let skippedCount = 0;

    // Dispatch recipient notifications with bounded concurrency (3) — prevents serializing
    // N x (DB + SMTP) round-trips while keeping unpooled SMTP connections safe for Gmail/Supabase.
    const CONCURRENCY = 3;
    for (let i = 0; i < recipients.length; i += CONCURRENCY) {
      const batch = recipients.slice(i, i + CONCURRENCY);
      const outcomes = await Promise.all(
        batch.map(async (recipient) => {
          const pref = await NotificationModel.getPreference(recipient.id);
          let gotInSystem = false;
          let gotEmail = false;
          let failedEmail = false;

          const jobs = [];
          if (pref.receive_in_system) {
            const logTitle = `${notice.kind === 'minutes' ? 'Meeting Minutes' : 'Notice'}: ${notice.title}`;
            const logMsg = notice.summary || notice.content || `New notice published by the ${publisherOffice}.`;
            jobs.push(
              NotificationModel.createLog({
                recipientId: recipient.id,
                documentId: null,
                notificationType: 'Notice_Minutes_Alert',
                deliveryMethod: 'In_System',
                title: logTitle.slice(0, 255),
                message: logMsg,
                status: 'Sent',
              })
                .then((created) => {
                  if (created) gotInSystem = true;
                })
                .catch(() => null)
            );
          }

          if (pref.receive_email && recipient.email) {
            jobs.push(
              EmailService.sendNoticeAnnouncementEmail({
                to: recipient.email,
                name: recipient.name || recipient.email,
                title: notice.title,
                summary: notice.summary,
                content: notice.content,
                kind: notice.kind,
                category: notice.category,
                postedByOffice: publisherOffice,
                fileName: attachmentFileNames[0] || notice.fileName || null,
                fileNames: attachmentFileNames,
                recipientId: recipient.id,
              })
                .then((mailRes) => {
                  if (mailRes?.success) gotEmail = true;
                  else failedEmail = true;
                })
                .catch(() => {
                  failedEmail = true;
                })
            );
          }

          await Promise.all(jobs);
          return { gotInSystem, gotEmail, failedEmail };
        })
      );

      for (const o of outcomes) {
        if (o.gotInSystem) inSystemSent += 1;
        if (o.gotEmail) emailSent += 1;
        if (o.failedEmail) emailFailed += 1;
        if (!o.gotInSystem && !o.gotEmail) skippedCount += 1;
      }
    }

    return {
      noticeId: notice.id,
      targetAudience: notice.targetAudience,
      targetUserIds: Array.isArray(notice.targetUserIds) ? notice.targetUserIds : [],
      targetUserNames: Array.isArray(notice.targetUserNames) ? notice.targetUserNames : [],
      triggeredBy: actor?.name || publisherOffice,
      postedByOffice: publisherOffice,
      targetCount: recipients.length,
      inSystemSent,
      emailSent,
      emailFailed,
      skippedCount,
      deliveredAt: new Date().toISOString(),
    };
  },

  async createNotice(actor, payload = {}, uploadedFilesInput = []) {
    if (!isNoticePublisher(actor)) {
      throw createHttpError(
        `Forbidden: Role '${getRoleLabel(actor.role, actor.origin)}' cannot publish notices or announcements. Only the College Secretary and College Dean are authorized.`,
        403
      );
    }

    const publisherOffice = getPublisherOfficeLabel(actor);
    const incomingFiles = collectIncomingFiles(uploadedFilesInput, payload, 'notice_attachment');
    if (incomingFiles.length > MAX_NOTICE_ATTACHMENTS) {
      throw createHttpError(
        `Too many attachments. Maximum ${MAX_NOTICE_ATTACHMENTS} supporting files are allowed per announcement.`,
        400,
        'TOO_MANY_ATTACHMENTS'
      );
    }

    const uploadedAttachments = await uploadNoticeAttachmentList(
      incomingFiles,
      String(actor.id || actor.role || 'publisher')
    );

    let fileName = payload.fileName || payload.file_name || null;
    let fileUrl = payload.fileUrl || payload.file_url || null;
    let storagePath = payload.storagePath || payload.storage_path || null;
    let fileMimeType = payload.fileMimeType || payload.file_mime_type || null;

    if (uploadedAttachments.length > 0) {
      fileName = uploadedAttachments[0].fileName;
      storagePath = uploadedAttachments[0].storagePath;
      fileMimeType = uploadedAttachments[0].mimeType;
    }

    const targetAudience = NoticeModel.normalizeAudience(
      payload.targetAudience || payload.target_audience || 'all'
    );
    const { targetUserIds, targetUserNames } = await resolveTargetFacultyRecipients(
      targetAudience,
      payload.targetUserIds ?? payload.target_user_ids
    );

    const notice = await NoticeModel.create({
      kind: payload.kind,
      category: payload.category ?? payload.categoryLabel ?? payload.category_label,
      title: payload.title,
      summary: payload.summary,
      content: payload.content || payload.summary,
      status: payload.status || 'published',
      targetAudience,
      targetUserIds,
      targetUserNames,
      publishDate: payload.publishDate || payload.publish_date || null,
      expiryDate: payload.expiryDate || payload.expiry_date || null,
      publishedBy: actor.id || null,
      postedBy: actor.name || publisherOffice,
      postedByOffice: publisherOffice,
      fileName,
      fileUrl,
      storagePath,
      fileMimeType,
      attachments: uploadedAttachments,
    });

    let delivery = null;
    if (notice.status === 'published') {
      delivery = await this.deliverNoticeToAudience(notice, actor);
    }

    return { notice, delivery };
  },

  async updateNotice(actor, noticeId, payload = {}, uploadedFilesInput = []) {
    if (!isNoticePublisher(actor)) {
      throw createHttpError(
        'Forbidden: Only the College Secretary and College Dean may update notices or announcements.',
        403
      );
    }

    const existing = await NoticeModel.findById(noticeId);
    if (!existing) {
      throw createHttpError('Notice / announcement not found.', 404);
    }

    const patch = { ...payload };
    delete patch.attachments;
    delete patch.files;
    delete patch.removeAttachmentIds;
    delete patch.keepAttachmentIds;
    delete patch.replaceAttachments;
    delete patch.clearAttachments;

    const effectiveAudience = NoticeModel.normalizeAudience(
      payload.targetAudience ?? payload.target_audience ?? existing.targetAudience ?? 'all'
    );
    const audienceOrTargetsChanged =
      payload.targetAudience !== undefined ||
      payload.target_audience !== undefined ||
      payload.targetUserIds !== undefined ||
      payload.target_user_ids !== undefined;
    if (audienceOrTargetsChanged) {
      const rawIds =
        payload.targetUserIds !== undefined || payload.target_user_ids !== undefined
          ? (payload.targetUserIds ?? payload.target_user_ids)
          : existing.targetUserIds;
      const resolvedTargets = await resolveTargetFacultyRecipients(effectiveAudience, rawIds);
      patch.targetAudience = effectiveAudience;
      patch.targetUserIds = resolvedTargets.targetUserIds;
      patch.targetUserNames = resolvedTargets.targetUserNames;
    }

    const incomingFiles = collectIncomingFiles(
      uploadedFilesInput,
      payload,
      payload.fileName || existing.fileName || 'notice_attachment'
    );

    const hasClear = parseBooleanFlag(payload.clearAttachments);
    const hasReplace = parseBooleanFlag(payload.replaceAttachments);
    const removeIds = parseJsonOrArray(payload.removeAttachmentIds).map(String);
    const hasKeep = payload.keepAttachmentIds !== undefined && payload.keepAttachmentIds !== null;
    const keepIds = hasKeep ? parseJsonOrArray(payload.keepAttachmentIds).map(String) : null;

    const attachmentMutationRequested =
      hasClear || hasReplace || removeIds.length > 0 || hasKeep || incomingFiles.length > 0;

    if (attachmentMutationRequested) {
      let baseAttachments = Array.isArray(existing.attachments)
        ? existing.attachments.map((a) => ({
            id: a.id,
            fileName: a.file_name || a.fileName || null,
            fileUrl: a.file_url || a.fileUrl || null,
            storagePath: a.storage_path || a.storagePath || null,
            mimeType: a.mimeType || a.fileMimeType || null,
            sizeBytes: a.sizeBytes ?? null,
            sizeKb: a.sizeKb ?? null,
            uploadedAt: a.uploadedAt || null,
          }))
        : [];

      if (hasClear) {
        baseAttachments = [];
      } else if (hasKeep) {
        const keepSet = new Set(keepIds);
        baseAttachments = baseAttachments.filter((a) => keepSet.has(String(a.id)));
      } else if (removeIds.length > 0) {
        const removeSet = new Set(removeIds);
        baseAttachments = baseAttachments.filter((a) => !removeSet.has(String(a.id)));
      } else if (hasReplace && incomingFiles.length > 0) {
        baseAttachments = [];
      }

      if (baseAttachments.length + incomingFiles.length > MAX_NOTICE_ATTACHMENTS) {
        throw createHttpError(
          `Too many attachments. Maximum ${MAX_NOTICE_ATTACHMENTS} supporting files are allowed per announcement.`,
          400,
          'TOO_MANY_ATTACHMENTS'
        );
      }

      const newlyUploaded = await uploadNoticeAttachmentList(incomingFiles, String(existing.id));
      const nextAttachments = [...baseAttachments, ...newlyUploaded];
      patch.attachments = nextAttachments;
    }

    const wasDraft = existing.status === 'draft';
    const updated = await NoticeModel.update(noticeId, patch);

    let delivery = null;
    if (wasDraft && updated.status === 'published') {
      delivery = await this.deliverNoticeToAudience(updated, actor);
    }

    return { notice: updated, delivery };
  },

  async addNoticeAttachments(actor, noticeId, uploadedFilesInput = [], payload = {}) {
    if (!isNoticePublisher(actor)) {
      throw createHttpError(
        'Forbidden: Only the College Secretary and College Dean may attach files to notices or announcements.',
        403
      );
    }

    const existing = await NoticeModel.findById(noticeId);
    if (!existing) {
      throw createHttpError('Notice / announcement not found.', 404);
    }

    const incomingFiles = collectIncomingFiles(uploadedFilesInput, payload, 'notice_attachment');
    if (incomingFiles.length === 0) {
      throw createHttpError(
        'Please attach at least one supporting file (multipart files or base64 payload).',
        400,
        'NO_FILES_PROVIDED'
      );
    }

    const existingList = Array.isArray(existing.attachments) ? existing.attachments : [];
    if (existingList.length + incomingFiles.length > MAX_NOTICE_ATTACHMENTS) {
      throw createHttpError(
        `Too many attachments. Maximum ${MAX_NOTICE_ATTACHMENTS} supporting files are allowed per announcement.`,
        400,
        'TOO_MANY_ATTACHMENTS'
      );
    }

    const added = await uploadNoticeAttachmentList(incomingFiles, String(existing.id));
    const merged = [...existingList, ...added];
    const updated = await NoticeModel.update(noticeId, { attachments: merged });

    const addedIds = new Set(added.map((a) => a.id));
    return {
      notice: updated,
      addedAttachments: (updated.attachments || []).filter((a) => addedIds.has(a.id)),
    };
  },

  async removeNoticeAttachment(actor, noticeId, attachmentId) {
    if (!isNoticePublisher(actor)) {
      throw createHttpError(
        'Forbidden: Only the College Secretary and College Dean may remove attachments from notices or announcements.',
        403
      );
    }

    const existing = await NoticeModel.findById(noticeId);
    if (!existing) {
      throw createHttpError('Notice / announcement not found.', 404);
    }

    const target = findNoticeAttachment(existing, attachmentId);
    if (!target) {
      throw createHttpError('Notice attachment not found.', 404);
    }

    const remaining = (existing.attachments || []).filter((a) => String(a.id) !== String(target.id));
    const updated = await NoticeModel.update(noticeId, { attachments: remaining });
    return {
      notice: updated,
      removedAttachment: target,
    };
  },

  async publishNotice(actor, noticeId) {
    if (!isNoticePublisher(actor)) {
      throw createHttpError(
        'Forbidden: Only the College Secretary and College Dean may publish notices or announcements.',
        403
      );
    }

    const existing = await NoticeModel.findById(noticeId);
    if (!existing) {
      throw createHttpError('Notice / announcement not found.', 404);
    }

    const published = await NoticeModel.update(noticeId, {
      status: 'published',
      is_published: true,
      publishDate: new Date().toISOString(),
    });

    const delivery = await this.deliverNoticeToAudience(published, actor);
    return { notice: published, delivery };
  },

  async markNoticeRead(user, noticeId) {
    const notice = await this.getNoticeForUser(user, noticeId);
    const updated = await NoticeModel.markRead(noticeId, user.id);
    const syncedNotificationsReadCount =
      typeof NotificationModel.markNoticeAlertLogsAsRead === 'function'
        ? await NotificationModel.markNoticeAlertLogsAsRead(user.id, notice.title, notice.kind).catch(() => 0)
        : 0;
    return {
      ...updated,
      isRead: true,
      syncedNotificationsReadCount,
    };
  },

  async deleteNotice(actor, noticeId) {
    if (!isNoticePublisher(actor)) {
      throw createHttpError(
        'Forbidden: Only the College Secretary and College Dean may delete notices or announcements.',
        403
      );
    }
    const removed = await NoticeModel.remove(noticeId);
    if (!removed) {
      throw createHttpError('Notice / announcement not found.', 404);
    }
    return removed;
  },

  async getNoticeAttachmentBinary(user, noticeId, attachmentRef = null) {
    const notice = await this.getNoticeForUser(user, noticeId);
    const target = findNoticeAttachment(notice, attachmentRef);
    if (!target) {
      throw createHttpError(
        attachmentRef !== null && attachmentRef !== undefined
          ? 'Requested notice attachment was not found.'
          : 'No uploaded attachment file is stored for this notice.',
        404
      );
    }
    if (!target.storagePath) {
      throw createHttpError('No uploaded attachment file is stored for this notice.', 404);
    }
    const file = await FileStorageService.downloadFile(target.storagePath, {
      fallbackFileName: target.fileName || `notice_${notice.id}.pdf`,
      fallbackMimeType: target.mimeType || 'application/pdf',
    });
    return {
      notice,
      attachment: target,
      ...file,
      fileName: target.fileName || file.fileName,
    };
  },
};

module.exports = NoticeService;
