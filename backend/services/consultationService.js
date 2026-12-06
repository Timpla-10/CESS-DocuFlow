const ConsultationModel = require('../models/consultationModel');
const UserModel = require('../models/userModel');
const NotificationModel = require('../models/notificationModel');
const EmailService = require('./emailService');
const { ROLES, getRoleLabel } = require('../utils/roles');

function createHttpError(message, status = 400, code = null) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function canReceiveConsultations(user) {
  return Boolean(user && user.active && user.role !== ROLES.STUDENT);
}

function enrichConsultation(item, usersById, viewer) {
  const student = usersById.get(item.studentId) || null;
  const assignee = usersById.get(item.assigneeId) || null;
  return {
    ...item,
    studentName: student?.name || 'Student',
    studentEmail: student?.email || null,
    studentDepartment: student?.department || null,
    assigneeName: assignee?.name || 'Unavailable account',
    assigneeEmail: assignee?.email || null,
    assigneeRole: assignee?.role || null,
    assigneeRoleLabel: assignee ? getRoleLabel(assignee.role, assignee.origin) : null,
    assigneeDepartment: assignee?.department || null,
    isAssignedToMe: Boolean(viewer && item.assigneeId === viewer.id),
  };
}

async function notifyConsultationParticipant({ recipient, title, message, consultation, actorName, isReply }) {
  if (!recipient || !recipient.id) return;

  const pref = await NotificationModel.getPreference(recipient.id).catch(() => ({
    receive_in_system: true,
    receive_email: true,
  }));

  if (pref.receive_in_system) {
    await NotificationModel.createLog({
      recipientId: recipient.id,
      documentId: null,
      notificationType: 'Status_Update',
      deliveryMethod: 'In_System',
      title: String(title || 'Consultation Update').slice(0, 255),
      message,
      status: 'Sent',
    }).catch(() => null);
  }

  if (pref.receive_email && recipient.email && typeof EmailService.sendConsultationNotificationEmail === 'function') {
    await EmailService.sendConsultationNotificationEmail({
      to: recipient.email,
      name: recipient.name || recipient.email,
      actorName,
      title,
      message,
      statusLabel: consultation.statusLabel,
      isReply,
      recipientId: recipient.id,
    }).catch((err) => {
      console.warn(`[Nodemailer] Warning: Could not deliver consultation email to ${recipient.email}:`, err.message);
    });
  }
}

const ConsultationService = {
  async listRecipients(actor) {
    if (!actor || !actor.active) {
      throw createHttpError('Unauthorized: Active account required.', 401);
    }
    const allUsers = await UserModel.findAll({ lite: true });
    return allUsers
      .filter(canReceiveConsultations)
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        roleLabel: getRoleLabel(u.role, u.origin),
        origin: u.origin || 'CESS',
        department: u.department || 'CESS',
        position: u.position || getRoleLabel(u.role, u.origin),
      }))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  },

  async listConsultations(actor, { status = null, scope = null } = {}) {
    if (!actor || !actor.active) {
      throw createHttpError('Unauthorized: Active account required.', 401);
    }

    const [allConsultations, allUsers] = await Promise.all([
      ConsultationModel.findAll(),
      UserModel.findAll({ lite: true }).catch(() => []),
    ]);
    const usersById = new Map(allUsers.map((u) => [u.id, u]));

    const scopeNorm = String(scope || '').trim().toLowerCase();
    let visible = allConsultations.filter((req) => {
      if (actor.role === ROLES.STUDENT) {
        return req.studentId === actor.id;
      }
      if (actor.role === ROLES.SECRETARY) {
        if (scopeNorm === 'assigned') {
          return req.assigneeId === actor.id;
        }
        return true; // College Secretary oversight across all college consultations by default
      }
      return req.assigneeId === actor.id;
    });

    const summary = {
      pending: visible.filter((c) => c.status === 'pending').length,
      responded: visible.filter((c) => c.status === 'responded').length,
      completed: visible.filter((c) => c.status === 'completed').length,
      total: visible.length,
      assignedToMeCount: visible.filter((c) => c.assigneeId === actor.id).length,
    };

    const statusNorm = status ? String(status).trim().toLowerCase() : '';
    if (statusNorm && statusNorm !== 'all') {
      visible = visible.filter((c) => c.status === statusNorm);
    }

    return {
      count: visible.length,
      summary,
      consultations: visible.map((item) => enrichConsultation(item, usersById, actor)),
    };
  },

  async getConsultationById(actor, consultationId) {
    if (!actor || !actor.active) {
      throw createHttpError('Unauthorized: Active account required.', 401);
    }

    const record = await ConsultationModel.findById(consultationId);
    if (!record) {
      throw createHttpError('Consultation request not found.', 404);
    }

    const allowed =
      actor.role === ROLES.SECRETARY ||
      record.studentId === actor.id ||
      record.assigneeId === actor.id;
    if (!allowed) {
      throw createHttpError('Forbidden: This consultation request is unavailable to your account.', 403);
    }

    const usersById = new Map([[actor.id, actor]]);
    const missingIds = [...new Set([record.studentId, record.assigneeId].filter((id) => id && !usersById.has(id)))];
    if (missingIds.length > 0) {
      const fetched = await Promise.all(missingIds.map((id) => UserModel.findById(id).catch(() => null)));
      for (const u of fetched) {
        if (u && u.id) usersById.set(u.id, u);
      }
    }
    return enrichConsultation(record, usersById, actor);
  },

  async submitConsultation(actor, { assigneeId, purpose } = {}) {
    if (!actor || !actor.active || actor.role !== ROLES.STUDENT) {
      throw createHttpError('Only active student accounts can request a consultation.', 403);
    }

    if (!assigneeId) {
      throw createHttpError('Please choose a faculty or college personnel recipient.', 400);
    }

    const assignee = await UserModel.findById(assigneeId);
    if (!assignee || !canReceiveConsultations(assignee)) {
      throw createHttpError(
        'That recipient is unavailable. Choose another faculty or personnel member.',
        400,
        'INVALID_CONSULTATION_RECIPIENT'
      );
    }

    const created = await ConsultationModel.create({
      studentId: actor.id,
      assigneeId: assignee.id,
      purpose,
    });

    const usersById = new Map([
      [actor.id, actor],
      [assignee.id, assignee],
    ]);
    const enriched = enrichConsultation(created, usersById, actor);

    // Notify assigned recipient via in-system log & email (respecting PB-05 preferences)
    await notifyConsultationParticipant({
      recipient: assignee,
      title: `New Consultation Request from ${actor.name || actor.email}`,
      message: created.purpose,
      consultation: enriched,
      actorName: actor.name || actor.email,
      isReply: false,
    });

    return enriched;
  },

  async respondToConsultation(actor, consultationId, { message, status } = {}) {
    if (!actor || !canReceiveConsultations(actor)) {
      throw createHttpError(
        'Forbidden: Only active faculty or college personnel can respond to consultations.',
        403
      );
    }

    const existing = await ConsultationModel.findById(consultationId);
    if (!existing) {
      throw createHttpError('Consultation request not found.', 404);
    }

    const isAuthorizedResponder =
      existing.assigneeId === actor.id || actor.role === ROLES.SECRETARY;
    if (!isAuthorizedResponder) {
      throw createHttpError(
        'Forbidden: This consultation request is not assigned to your account.',
        403
      );
    }

    const updated = await ConsultationModel.appendUpdate(consultationId, {
      authorId: actor.id,
      authorName: actor.name || getRoleLabel(actor.role, actor.origin),
      authorRole: actor.role,
      message,
      status,
    });

    const usersById = new Map([[actor.id, actor]]);
    const missingIds = [...new Set([updated.studentId, updated.assigneeId].filter((id) => id && !usersById.has(id)))];
    if (missingIds.length > 0) {
      const fetched = await Promise.all(missingIds.map((id) => UserModel.findById(id).catch(() => null)));
      for (const u of fetched) {
        if (u && u.id) usersById.set(u.id, u);
      }
    }
    const student = usersById.get(updated.studentId) || null;
    const enriched = enrichConsultation(updated, usersById, actor);

    // Notify the student via in-system log & email (respecting PB-05 preferences)
    if (student) {
      await notifyConsultationParticipant({
        recipient: student,
        title: `Consultation ${updated.status === 'completed' ? 'Completed' : 'Response'} from ${actor.name || getRoleLabel(actor.role, actor.origin)}`,
        message: String(message || '').trim(),
        consultation: enriched,
        actorName: actor.name || getRoleLabel(actor.role, actor.origin),
        isReply: true,
      });
    }

    return enriched;
  },
};

module.exports = ConsultationService;
