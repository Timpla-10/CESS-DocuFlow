const ServiceFeedbackModel = require('../models/serviceFeedbackModel');
const DocumentModel = require('../models/documentModel');
const UserModel = require('../models/userModel');
const {
  REQUESTER_ROLES,
  getAllowedDirectoryUnits,
  getUserUnit,
  getRoleLabel,
  normalizeUnit,
} = require('../utils/roles');

function createHttpError(message, status = 400, code = null) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function enrichFeedback(item, usersById) {
  const requester = usersById.get(item.requesterId) || null;
  return {
    ...item,
    requesterName: requester?.name || 'Requester',
    requesterRole: requester?.role || null,
    requesterRoleLabel: requester ? getRoleLabel(requester.role, requester.origin) : null,
    requesterDepartment: requester?.department || null,
  };
}

function buildAnalytics(entries) {
  const count = entries.length;
  const ratingSum = entries.reduce((sum, e) => sum + Number(e.rating || 0), 0);
  const averageRating = count > 0 ? Number((ratingSum / count).toFixed(2)) : 0;

  const breakdownByRating = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const serviceBuckets = {};
  for (const svc of ServiceFeedbackModel.FEEDBACK_SERVICES) {
    serviceBuckets[svc] = { count: 0, ratingSum: 0 };
  }
  const otherSpecMap = new Map();

  for (const entry of entries) {
    if (breakdownByRating[entry.rating] !== undefined) {
      breakdownByRating[entry.rating] += 1;
    }
    if (!serviceBuckets[entry.service]) {
      serviceBuckets[entry.service] = { count: 0, ratingSum: 0 };
    }
    serviceBuckets[entry.service].count += 1;
    serviceBuckets[entry.service].ratingSum += Number(entry.rating || 0);

    if (
      entry.service === ServiceFeedbackModel.OTHER_COLLEGE_SERVICES &&
      entry.otherServiceSpecification
    ) {
      const key = entry.otherServiceSpecification.toLowerCase();
      const prev = otherSpecMap.get(key) || {
        specification: entry.otherServiceSpecification,
        count: 0,
        ratingSum: 0,
      };
      prev.count += 1;
      prev.ratingSum += Number(entry.rating || 0);
      otherSpecMap.set(key, prev);
    }
  }

  const breakdownByService = {};
  for (const [svc, bucket] of Object.entries(serviceBuckets)) {
    breakdownByService[svc] = {
      count: bucket.count,
      averageRating:
        bucket.count > 0 ? Number((bucket.ratingSum / bucket.count).toFixed(2)) : 0,
    };
  }

  const otherServiceSpecifications = Array.from(otherSpecMap.values())
    .map((item) => ({
      specification: item.specification,
      count: item.count,
      averageRating: Number((item.ratingSum / item.count).toFixed(2)),
    }))
    .sort((a, b) => b.count - a.count || a.specification.localeCompare(b.specification));

  return {
    count,
    averageRating,
    breakdownByRating,
    breakdownByService,
    otherServiceSpecifications,
  };
}

const ServiceFeedbackService = {
  async submitFeedback(actor, input = {}) {
    if (!actor || !actor.active || !REQUESTER_ROLES.includes(actor.role)) {
      throw createHttpError(
        'Your account cannot submit a service evaluation.',
        403,
        'FEEDBACK_SUBMISSION_FORBIDDEN'
      );
    }

    const validated = ServiceFeedbackModel.validateFeedbackInput(input);
    const documentId = input.documentId || input.document_id || null;
    let origin = getUserUnit(actor);
    let verifiedDocId = null;

    if (documentId) {
      const doc = await DocumentModel.findById(documentId);
      if (!doc) {
        throw createHttpError(
          'This document is unavailable for evaluation by your account.',
          404,
          'DOCUMENT_NOT_FOUND'
        );
      }

      const docOwnerId = doc.requester_id || doc.requesterId;
      if (docOwnerId !== actor.id) {
        throw createHttpError(
          'This document is unavailable for evaluation by your account.',
          403,
          'DOCUMENT_FEEDBACK_FORBIDDEN'
        );
      }

      const normStatus = String(doc.current_status || doc.status || '').toLowerCase();
      if (
        (normStatus !== 'released' && normStatus !== 'archived') ||
        validated.service !== 'Document requests'
      ) {
        throw createHttpError(
          'This document is unavailable for evaluation by your account.',
          400,
          'DOCUMENT_NOT_ELIGIBLE_FOR_FEEDBACK'
        );
      }

      verifiedDocId = doc.document_id || doc.id;
      origin = doc.origin || origin;
    }

    const created = await ServiceFeedbackModel.create({
      requesterId: actor.id,
      documentId: verifiedDocId,
      origin,
      service: validated.service,
      otherServiceSpecification: validated.otherServiceSpecification,
      rating: validated.rating,
      comments: validated.comments,
    });

    const usersById = new Map([[actor.id, actor]]);
    return enrichFeedback(created, usersById);
  },

  async listFeedback(actor, { service = null, rating = null, unit = null, mine = false } = {}) {
    if (!actor || !actor.active) {
      throw createHttpError('Unauthorized: Active account required.', 401);
    }

    const [allEntries, allUsers] = await Promise.all([
      ServiceFeedbackModel.findAll(),
      UserModel.findAll({ lite: true }).catch(() => []),
    ]);
    const usersById = new Map(allUsers.map((u) => [u.id, u]));
    usersById.set(actor.id, actor);

    const isRequesterView = Boolean(mine) || REQUESTER_ROLES.includes(actor.role);
    const allowedUnits = isRequesterView
      ? [getUserUnit(actor)]
      : getAllowedDirectoryUnits(actor);

    let scoped = allEntries.filter((entry) => {
      if (isRequesterView) {
        return entry.requesterId === actor.id;
      }
      return allowedUnits.includes(entry.origin);
    });

    if (unit && String(unit).trim().toLowerCase() !== 'all') {
      const targetUnit = normalizeUnit(unit);
      if (targetUnit) {
        scoped = scoped.filter((entry) => entry.origin === targetUnit);
      }
    }

    if (service && String(service).trim().toLowerCase() !== 'all') {
      const normService = ServiceFeedbackModel.normalizeService(service);
      if (normService) {
        scoped = scoped.filter((entry) => entry.service === normService);
      }
    }

    if (rating !== null && rating !== undefined && String(rating).trim() !== '' && String(rating).toLowerCase() !== 'all') {
      const targetRating = Number(rating);
      if (Number.isInteger(targetRating) && ServiceFeedbackModel.FEEDBACK_RATINGS.includes(targetRating)) {
        scoped = scoped.filter((entry) => entry.rating === targetRating);
      }
    }

    const analytics = buildAnalytics(scoped);
    return {
      ...analytics,
      scope: isRequesterView ? 'mine' : 'unit',
      allowedUnits,
      feedback: scoped.map((entry) => enrichFeedback(entry, usersById)),
    };
  },
};

module.exports = ServiceFeedbackService;
