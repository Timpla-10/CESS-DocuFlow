const crypto = require('crypto');
const supabase = require('../config/database');

const TABLE = 'service_feedback';
const OTHER_COLLEGE_SERVICES = 'Other college services';
const FEEDBACK_SERVICES = [
  'Document requests',
  'Student consultations',
  OTHER_COLLEGE_SERVICES,
];
const FEEDBACK_RATINGS = [1, 2, 3, 4, 5];
const FEEDBACK_RATING_LABELS = {
  1: 'Very dissatisfied',
  2: 'Dissatisfied',
  3: 'Neutral',
  4: 'Satisfied',
  5: 'Very satisfied',
};
const FEEDBACK_COMMENT_LIMIT = 1500;
const OTHER_SPEC_MIN = 1;
const OTHER_SPEC_MAX = 150;

// In-memory fallback store used seamlessly when `public.service_feedback` is not yet migrated
const fallbackFeedback = new Map(); // id -> raw row

function createHttpError(message, status = 400, code = null) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function isMissingTableError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    /relation .* does not exist/i.test(msg) ||
    /could not find the table/i.test(msg)
  );
}

function isUniqueViolationError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return code === '23505' || /duplicate key value violates unique constraint/i.test(msg);
}

function normalizeService(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const matched = FEEDBACK_SERVICES.find((s) => s.toLowerCase() === raw.toLowerCase());
  return matched || null;
}

function normalizeOrigin(value) {
  const upper = String(value || 'CESS').trim().toUpperCase();
  return upper === 'IDS' ? 'IDS' : 'CESS';
}

function extractOtherServiceSpecification(input = {}) {
  const raw =
    input.otherServiceSpecification ??
    input.other_service_specification ??
    input.specifiedService ??
    input.specified_service ??
    input.otherService ??
    input.other_service ??
    input.serviceSpecification ??
    input.service_specification ??
    null;

  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim().replace(/\s+/g, ' ');
  return trimmed || null;
}

function normalizeFeedback(row) {
  if (!row) return null;
  const id = row.feedback_id || row.id;
  const service = normalizeService(row.service) || row.service || 'Document requests';
  const otherSpec =
    service === OTHER_COLLEGE_SERVICES && row.other_service_specification
      ? String(row.other_service_specification).trim()
      : service === OTHER_COLLEGE_SERVICES && row.otherServiceSpecification
      ? String(row.otherServiceSpecification).trim()
      : service === OTHER_COLLEGE_SERVICES && row.otherService
      ? String(row.otherService).trim()
      : null;
  const ratingNum = Number(row.rating);
  const rating = FEEDBACK_RATINGS.includes(ratingNum) ? ratingNum : 3;
  const serviceDisplay =
    service === OTHER_COLLEGE_SERVICES && otherSpec
      ? `${OTHER_COLLEGE_SERVICES} — ${otherSpec}`
      : service;

  return {
    id,
    feedback_id: id,
    requesterId: row.requester_id || row.requesterId,
    documentId: row.document_id || row.documentId || null,
    origin: normalizeOrigin(row.origin),
    service,
    otherService: otherSpec,
    otherServiceSpecification: otherSpec,
    other_service_specification: otherSpec,
    serviceDisplay,
    rating,
    ratingLabel: FEEDBACK_RATING_LABELS[rating] || 'Neutral',
    comments: row.comments || '',
    submittedAt: row.submitted_at || row.submittedAt || new Date().toISOString(),
  };
}

function validateFeedbackInput(input = {}) {
  const service = normalizeService(input.service);
  if (!service) {
    throw createHttpError(
      `Choose the service you used (${FEEDBACK_SERVICES.join(', ')}).`,
      400,
      'INVALID_FEEDBACK_SERVICE'
    );
  }

  const rawRating = input.rating;
  const rating =
    rawRating === null || rawRating === undefined || rawRating === '' ? NaN : Number(rawRating);
  if (!Number.isInteger(rating) || !FEEDBACK_RATINGS.includes(rating)) {
    throw createHttpError(
      'Select a satisfaction rating from 1 to 5.',
      400,
      'INVALID_FEEDBACK_RATING'
    );
  }

  const comments = String(input.comments ?? '').trim();
  if (comments.length > FEEDBACK_COMMENT_LIMIT) {
    throw createHttpError(
      `Comments must be ${FEEDBACK_COMMENT_LIMIT} characters or fewer.`,
      400,
      'FEEDBACK_COMMENTS_TOO_LONG'
    );
  }

  let otherServiceSpecification = null;
  if (service === OTHER_COLLEGE_SERVICES) {
    const spec = extractOtherServiceSpecification(input);
    if (!spec || spec.length < OTHER_SPEC_MIN) {
      throw createHttpError(
        `Please specify which other college service you used (${OTHER_SPEC_MIN} to ${OTHER_SPEC_MAX} characters).`,
        400,
        'OTHER_SERVICE_SPECIFICATION_REQUIRED'
      );
    }
    if (spec.length > OTHER_SPEC_MAX) {
      throw createHttpError(
        `Other service specification must be ${OTHER_SPEC_MAX} characters or fewer.`,
        400,
        'OTHER_SERVICE_SPECIFICATION_TOO_LONG'
      );
    }
    otherServiceSpecification = spec;
  }

  return {
    service,
    otherServiceSpecification,
    rating,
    comments,
  };
}

const ServiceFeedbackModel = {
  FEEDBACK_SERVICES,
  OTHER_COLLEGE_SERVICES,
  FEEDBACK_RATINGS,
  FEEDBACK_RATING_LABELS,
  FEEDBACK_COMMENT_LIMIT,
  OTHER_SPEC_MIN,
  OTHER_SPEC_MAX,

  normalizeService,
  validateFeedbackInput,

  _resetFallbackStore() {
    fallbackFeedback.clear();
  },

  async findAll() {
    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .order('submitted_at', { ascending: false });

    if (error) {
      if (isMissingTableError(error)) {
        return Array.from(fallbackFeedback.values())
          .map(normalizeFeedback)
          .sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
      }
      throw error;
    }

    const dbRows = (data || []).map(normalizeFeedback);
    const seen = new Set(dbRows.map((r) => r.id));
    for (const fb of fallbackFeedback.values()) {
      const norm = normalizeFeedback(fb);
      if (norm && !seen.has(norm.id)) {
        dbRows.push(norm);
      }
    }
    return dbRows.sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
  },

  async findByRequesterAndDocument(requesterId, documentId) {
    if (!requesterId || !documentId) return null;

    for (const fb of fallbackFeedback.values()) {
      if (fb.requester_id === requesterId && fb.document_id === documentId) {
        return normalizeFeedback(fb);
      }
    }

    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .eq('requester_id', requesterId)
      .eq('document_id', documentId)
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        return null;
      }
      throw error;
    }

    return normalizeFeedback(data);
  },

  async create({
    requesterId,
    documentId = null,
    origin = 'CESS',
    service,
    otherServiceSpecification = null,
    rating,
    comments = '',
  }) {
    const validated = validateFeedbackInput({
      service,
      otherServiceSpecification,
      rating,
      comments,
    });

    if (documentId) {
      const duplicate = await this.findByRequesterAndDocument(requesterId, documentId);
      if (duplicate) {
        throw createHttpError(
          'You already evaluated this request.',
          409,
          'DUPLICATE_DOCUMENT_FEEDBACK'
        );
      }
    }

    const nowIso = new Date().toISOString();
    const record = {
      feedback_id: crypto.randomUUID(),
      requester_id: requesterId,
      document_id: documentId || null,
      origin: normalizeOrigin(origin),
      service: validated.service,
      other_service_specification: validated.otherServiceSpecification,
      rating: validated.rating,
      comments: validated.comments,
      submitted_at: nowIso,
    };

    const { data, error } = await supabase
      .from(TABLE)
      .insert(record)
      .select('*')
      .single();

    if (error) {
      if (isUniqueViolationError(error)) {
        throw createHttpError(
          'You already evaluated this request.',
          409,
          'DUPLICATE_DOCUMENT_FEEDBACK'
        );
      }
      if (isMissingTableError(error)) {
        fallbackFeedback.set(record.feedback_id, { ...record });
        return normalizeFeedback(record);
      }
      throw error;
    }

    const saved = data && !Array.isArray(data) && data.feedback_id ? data : record;
    return normalizeFeedback(saved);
  },
};

module.exports = ServiceFeedbackModel;
