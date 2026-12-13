const NoticeModel = require('../models/noticeModel');
const UserModel = require('../models/userModel');
const NotificationModel = require('../models/notificationModel');
const EmailService = require('./emailService');
const FileStorageService = require('./fileStorageService');
const { ROLES, REVIEWER_ROLES, getRoleLabel } = require('../utils/roles');

function createHttpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function userMatchesAudience(user, audience = 'all') {
  if (!user || !user.active) return false;
  const role = String(user.role || '').toLowerCase();
  const aud = String(audience || 'all').toLowerCase();
  // Community announcements ('all') target faculty, reviewers, and administrative staff (excluding students).
  if (aud === 'all') return role !== ROLES.STUDENT;
  if (aud === 'students') return role === ROLES.STUDENT;
  if (aud === 'faculty') return role === ROLES.FACULTY;
  if (aud === 'reviewers') return REVIEWER_ROLES.includes(role);
  if (aud === 'staff') return role === ROLES.SECRETARY || REVIEWER_ROLES.includes(role);
  return role !== ROLES.STUDENT;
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

const NoticeService = {
  userMatchesAudience,
  isNoticeActiveNow,

  async listNoticesForUser(user, filters = {}) {
    const all = await NoticeModel.findAll();
    const isSecretary = user.role === ROLES.SECRETARY;
    const nowMs = Date.now();

    let visible = all.filter((n) => {
      if (isSecretary) return true;
      return isNoticeActiveNow(n, nowMs) && userMatchesAudience(user, n.targetAudience);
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
      visible = visible.filter(
        (n) =>
          String(n.title || '').toLowerCase().includes(q) ||
          String(n.summary || '').toLowerCase().includes(q) ||
          String(n.content || '').toLowerCase().includes(q) ||
          String(n.fileName || '').toLowerCase().includes(q)
      );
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
    if (user.role !== ROLES.SECRETARY) {
      if (!isNoticeActiveNow(notice) || !userMatchesAudience(user, notice.targetAudience)) {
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
    const allUsers = await UserModel.findAll({ lite: true }).catch(() => []);
    const seenRecipientIds = new Set();
    const recipients = allUsers.filter((u) => {
      if (!u || !u.active || !u.id || !userMatchesAudience(u, notice.targetAudience)) return false;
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
            const logMsg = notice.summary || notice.content || 'New notice published by the College Secretary.';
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
                postedByOffice: notice.postedByOffice || 'College Secretary',
                fileName: notice.fileName || null,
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
      triggeredBy: actor?.name || 'College Secretary',
      targetCount: recipients.length,
      inSystemSent,
      emailSent,
      emailFailed,
      skippedCount,
      deliveredAt: new Date().toISOString(),
    };
  },

  async createNotice(actor, payload = {}, uploadedFile = null) {
    if (actor.role !== ROLES.SECRETARY) {
      throw createHttpError(
        `Forbidden: Role '${getRoleLabel(actor.role, actor.origin)}' cannot publish notices or announcements. Only the College Secretary is authorized.`,
        403
      );
    }

    let fileName = payload.fileName || payload.file_name || null;
    let fileUrl = payload.fileUrl || payload.file_url || null;
    let storagePath = payload.storagePath || payload.storage_path || null;
    let fileMimeType = payload.fileMimeType || payload.file_mime_type || null;

    const incomingFile = FileStorageService.parseIncomingFile(uploadedFile || payload, {
      defaultName: fileName || 'notice_attachment',
      kind: 'document',
    });

    if (incomingFile) {
      const stored = await FileStorageService.uploadFile({
        fileName: incomingFile.fileName,
        buffer: incomingFile.buffer,
        mimeType: incomingFile.mimeType,
        category: 'notices',
        scopeId: String(actor.id || 'secretary'),
        kind: 'document',
      });
      storagePath = stored.storagePath;
      fileName = stored.fileName;
      fileMimeType = stored.mimeType;
    }

    const notice = await NoticeModel.create({
      kind: payload.kind || 'notice',
      title: payload.title,
      summary: payload.summary,
      content: payload.content || payload.summary,
      status: payload.status || 'published',
      targetAudience: payload.targetAudience || payload.target_audience || 'all',
      publishDate: payload.publishDate || payload.publish_date || null,
      expiryDate: payload.expiryDate || payload.expiry_date || null,
      publishedBy: actor.id || null,
      postedBy: actor.name || 'College Secretary',
      postedByOffice: 'College Secretary',
      fileName,
      fileUrl,
      storagePath,
      fileMimeType,
    });

    let delivery = null;
    if (notice.status === 'published') {
      delivery = await this.deliverNoticeToAudience(notice, actor);
    }

    return { notice, delivery };
  },

  async updateNotice(actor, noticeId, payload = {}, uploadedFile = null) {
    if (actor.role !== ROLES.SECRETARY) {
      throw createHttpError(
        'Forbidden: Only the College Secretary may update notices or announcements.',
        403
      );
    }

    const existing = await NoticeModel.findById(noticeId);
    if (!existing) {
      throw createHttpError('Notice / announcement not found.', 404);
    }

    const patch = { ...payload };
    const incomingFile = FileStorageService.parseIncomingFile(uploadedFile || payload, {
      defaultName: payload.fileName || existing.fileName || 'notice_attachment',
      kind: 'document',
    });
    if (incomingFile) {
      const stored = await FileStorageService.uploadFile({
        fileName: incomingFile.fileName,
        buffer: incomingFile.buffer,
        mimeType: incomingFile.mimeType,
        category: 'notices',
        scopeId: String(existing.id),
        kind: 'document',
      });
      patch.storagePath = stored.storagePath;
      patch.fileName = stored.fileName;
      patch.fileMimeType = stored.mimeType;
      patch.fileUrl = `/api/notices/${existing.id}/attachment/download`;
    }

    const wasDraft = existing.status === 'draft';
    const updated = await NoticeModel.update(noticeId, patch);

    let delivery = null;
    if (wasDraft && updated.status === 'published') {
      delivery = await this.deliverNoticeToAudience(updated, actor);
    }

    return { notice: updated, delivery };
  },

  async publishNotice(actor, noticeId) {
    if (actor.role !== ROLES.SECRETARY) {
      throw createHttpError(
        'Forbidden: Only the College Secretary may publish notices or announcements.',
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
    if (actor.role !== ROLES.SECRETARY) {
      throw createHttpError(
        'Forbidden: Only the College Secretary may delete notices or announcements.',
        403
      );
    }
    const removed = await NoticeModel.remove(noticeId);
    if (!removed) {
      throw createHttpError('Notice / announcement not found.', 404);
    }
    return removed;
  },

  async getNoticeAttachmentBinary(user, noticeId) {
    const notice = await this.getNoticeForUser(user, noticeId);
    if (!notice.storagePath) {
      throw createHttpError('No uploaded attachment file is stored for this notice.', 404);
    }
    const file = await FileStorageService.downloadFile(notice.storagePath, {
      fallbackFileName: notice.fileName || `notice_${notice.id}.pdf`,
      fallbackMimeType: notice.fileMimeType || 'application/pdf',
    });
    return {
      notice,
      ...file,
      fileName: notice.fileName || file.fileName,
    };
  },
};

module.exports = NoticeService;
