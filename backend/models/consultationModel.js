const crypto = require('crypto');
const supabase = require('../config/database');

const TABLE = 'consultation';
const CONSULTATION_TEXT_LIMIT = 1500;
const VALID_STATUSES = new Set(['pending', 'responded', 'completed']);
const STATUS_LABELS = {
  pending: 'Awaiting response',
  responded: 'Responded',
  completed: 'Completed',
};

// In-memory fallback store used seamlessly when `public.consultation` is not yet migrated
const fallbackConsultations = new Map(); // id -> raw row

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

function normalizeUpdates(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeConsultation(row) {
  if (!row) return null;
  const id = row.consultation_id || row.id;
  const status = VALID_STATUSES.has(row.status) ? row.status : 'pending';
  return {
    id,
    consultation_id: id,
    studentId: row.student_id || row.studentId,
    assigneeId: row.assignee_id || row.assigneeId,
    purpose: row.purpose || '',
    status,
    statusLabel: STATUS_LABELS[status] || 'Awaiting response',
    updates: normalizeUpdates(row.updates),
    submittedAt: row.submitted_at || row.submittedAt || new Date().toISOString(),
    updatedAt: row.updated_at || row.updatedAt || row.submitted_at || new Date().toISOString(),
  };
}

const ConsultationModel = {
  CONSULTATION_TEXT_LIMIT,
  VALID_STATUSES,
  STATUS_LABELS,

  _resetFallbackStore() {
    fallbackConsultations.clear();
  },

  async findAll() {
    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .order('updated_at', { ascending: false });

    if (error) {
      if (isMissingTableError(error)) {
        return Array.from(fallbackConsultations.values())
          .map(normalizeConsultation)
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
      }
      throw error;
    }

    const dbRows = (data || []).map(normalizeConsultation);
    const seen = new Set(dbRows.map((r) => r.id));
    for (const fb of fallbackConsultations.values()) {
      const norm = normalizeConsultation(fb);
      if (norm && !seen.has(norm.id)) {
        dbRows.push(norm);
      }
    }
    return dbRows.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  },

  async findById(consultationId) {
    if (!consultationId) return null;
    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .eq('consultation_id', consultationId)
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        return normalizeConsultation(fallbackConsultations.get(String(consultationId)) || null);
      }
      throw error;
    }

    if (data) return normalizeConsultation(data);
    return normalizeConsultation(fallbackConsultations.get(String(consultationId)) || null);
  },

  async create({ studentId, assigneeId, purpose }) {
    const cleanPurpose = String(purpose || '').trim();
    if (!cleanPurpose) {
      throw createHttpError('Describe the purpose of your consultation.', 400, 'INVALID_PURPOSE');
    }
    if (cleanPurpose.length > CONSULTATION_TEXT_LIMIT) {
      throw createHttpError(
        `Consultation purpose must be ${CONSULTATION_TEXT_LIMIT} characters or fewer.`,
        400,
        'PURPOSE_TOO_LONG'
      );
    }

    const nowIso = new Date().toISOString();
    const record = {
      consultation_id: crypto.randomUUID(),
      student_id: studentId,
      assignee_id: assigneeId,
      purpose: cleanPurpose,
      status: 'pending',
      updates: [],
      submitted_at: nowIso,
      updated_at: nowIso,
    };

    const { data, error } = await supabase
      .from(TABLE)
      .insert(record)
      .select('*')
      .single();

    if (error) {
      if (isMissingTableError(error)) {
        fallbackConsultations.set(record.consultation_id, { ...record });
        return normalizeConsultation(record);
      }
      throw error;
    }

    const saved = data && !Array.isArray(data) && data.consultation_id ? data : record;
    return normalizeConsultation(saved);
  },

  async appendUpdate(consultationId, { authorId, authorName, authorRole, message, status }) {
    const existing = await this.findById(consultationId);
    if (!existing) return null;

    if (existing.status === 'completed') {
      throw createHttpError(
        'This consultation is already completed and can no longer be updated.',
        400,
        'CONSULTATION_ALREADY_COMPLETED'
      );
    }

    const cleanStatus = String(status || '').trim().toLowerCase();
    if (cleanStatus !== 'responded' && cleanStatus !== 'completed') {
      throw createHttpError(
        "Choose a valid status for this update ('responded' or 'completed').",
        400,
        'INVALID_CONSULTATION_STATUS'
      );
    }

    const cleanMessage = String(message || '').trim();
    if (!cleanMessage) {
      throw createHttpError('Enter a response for the student.', 400, 'INVALID_RESPONSE_MESSAGE');
    }
    if (cleanMessage.length > CONSULTATION_TEXT_LIMIT) {
      throw createHttpError(
        `Response message must be ${CONSULTATION_TEXT_LIMIT} characters or fewer.`,
        400,
        'MESSAGE_TOO_LONG'
      );
    }

    const nowIso = new Date().toISOString();
    const nextUpdates = [
      ...(Array.isArray(existing.updates) ? existing.updates : []),
      {
        id: crypto.randomUUID(),
        authorId: authorId || null,
        authorName: authorName || 'College Personnel',
        authorRole: authorRole || null,
        message: cleanMessage,
        status: cleanStatus,
        at: nowIso,
      },
    ];

    const { data, error } = await supabase
      .from(TABLE)
      .update({
        status: cleanStatus,
        updates: nextUpdates,
        updated_at: nowIso,
      })
      .eq('consultation_id', existing.id)
      .select('*')
      .maybeSingle();

    if (error) {
      if (isMissingTableError(error)) {
        const fb = fallbackConsultations.get(String(existing.id)) || {
          consultation_id: existing.id,
          student_id: existing.studentId,
          assignee_id: existing.assigneeId,
          purpose: existing.purpose,
          submitted_at: existing.submittedAt,
        };
        const updatedFb = {
          ...fb,
          status: cleanStatus,
          updates: nextUpdates,
          updated_at: nowIso,
        };
        fallbackConsultations.set(String(existing.id), updatedFb);
        return normalizeConsultation(updatedFb);
      }
      throw error;
    }

    if (fallbackConsultations.has(String(existing.id))) {
      const fb = fallbackConsultations.get(String(existing.id));
      fallbackConsultations.set(String(existing.id), {
        ...fb,
        status: cleanStatus,
        updates: nextUpdates,
        updated_at: nowIso,
      });
    }

    return normalizeConsultation(
      data || {
        ...existing,
        consultation_id: existing.id,
        student_id: existing.studentId,
        assignee_id: existing.assigneeId,
        status: cleanStatus,
        updates: nextUpdates,
        updated_at: nowIso,
      }
    );
  },
};

module.exports = ConsultationModel;
