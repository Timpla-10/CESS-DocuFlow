const supabase = require('../config/database');

const TABLE = 'announcement';

// Runtime fallback overlays when extended columns are not yet migrated in Supabase
const noticeOverlay = new Map(); // String(id) -> extra metadata fields
const fallbackNotices = new Map(); // String(id) -> full row if table missing/unavailable
let fallbackSeq = 900001;

const VALID_AUDIENCES = new Set(['all', 'students', 'faculty', 'reviewers', 'staff']);
const VALID_KINDS = new Set(['notice', 'minutes']);
const VALID_STATUSES = new Set(['draft', 'published']);

function createHttpError(message, status = 400, code = null) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function getTodayDateStrings(nowIso) {
  const nowDate = new Date(nowIso);
  const utcToday = nowDate.toISOString().slice(0, 10);
  let manilaToday = utcToday;
  try {
    manilaToday = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(nowDate);
  } catch {
    // Fallback to UTC date if ICU timezone data is unavailable
  }
  return { utcToday, manilaToday };
}

/**
 * Validates notice `publishDate` & `expiryDate` and enforces `expiryDate >= publishDate`
 * before hitting PostgreSQL's `chk_announcement_dates` check constraint.
 * For date-only `YYYY-MM-DD` strings matching today (PH or UTC), preserves `nowIso`
 * so freshly posted notices never drift backwards to midnight UTC ("1 hour ago").
 */
function parseAndValidateNoticeDates(publishDateRaw, expiryDateRaw, { nowIso = new Date().toISOString() } = {}) {
  let publishIso = null;
  let expiryIso = null;
  const { utcToday, manilaToday } = getTodayDateStrings(nowIso);

  if (publishDateRaw !== undefined && publishDateRaw !== null && String(publishDateRaw).trim() !== '') {
    const str = String(publishDateRaw).trim();
    if (DATE_ONLY_RE.test(str)) {
      const parsed = new Date(`${str}T00:00:00.000Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== str) {
        throw createHttpError('Invalid publishDate value. Please provide a valid ISO date/time.', 400, 'INVALID_DATE');
      }
      publishIso = (str === manilaToday || str === utcToday) ? nowIso : parsed.toISOString();
    } else {
      const parsed = new Date(str);
      if (Number.isNaN(parsed.getTime())) {
        throw createHttpError('Invalid publishDate value. Please provide a valid ISO date/time.', 400, 'INVALID_DATE');
      }
      publishIso = parsed.toISOString();
    }
  }

  if (expiryDateRaw !== undefined && expiryDateRaw !== null && String(expiryDateRaw).trim() !== '') {
    const str = String(expiryDateRaw).trim();
    if (DATE_ONLY_RE.test(str)) {
      const parsed = new Date(`${str}T23:59:59.999Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== str) {
        throw createHttpError('Invalid expiryDate value. Please provide a valid ISO date/time.', 400, 'INVALID_DATE');
      }
      expiryIso = parsed.toISOString();
    } else {
      const parsed = new Date(str);
      if (Number.isNaN(parsed.getTime())) {
        throw createHttpError('Invalid expiryDate value. Please provide a valid ISO date/time.', 400, 'INVALID_DATE');
      }
      expiryIso = parsed.toISOString();
    }
  }

  if (publishIso && expiryIso && new Date(expiryIso).getTime() < new Date(publishIso).getTime()) {
    throw createHttpError(
      'Expiry date cannot be earlier than the publish date.',
      400,
      'INVALID_DATE_RANGE'
    );
  }

  return { publishDate: publishIso, expiryDate: expiryIso };
}

function isMissingSchemaError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    code === '42P01' ||
    code === 'PGRST205' ||
    /column .* does not exist/i.test(msg) ||
    /could not find the .* column/i.test(msg) ||
    /relation .* does not exist/i.test(msg) ||
    /could not find the table/i.test(msg)
  );
}

function normalizeAudience(value) {
  if (!value) return 'all';
  const lower = String(value).trim().toLowerCase();
  if (lower === 'student' || lower === 'students') return 'students';
  if (lower === 'faculty' || lower === 'teachers') return 'faculty';
  if (lower === 'reviewer' || lower === 'reviewers') return 'reviewers';
  if (lower === 'staff' || lower === 'admin' || lower === 'secretary') return 'staff';
  if (lower === 'all' || lower === 'everyone' || lower === 'public') return 'all';
  throw createHttpError(
    `Invalid targetAudience '${value}'. Allowed values: all, students, faculty, reviewers, staff.`,
    400
  );
}

function normalizeKind(value) {
  if (!value) return 'notice';
  const lower = String(value).trim().toLowerCase();
  if (VALID_KINDS.has(lower)) return lower;
  if (lower === 'announcement' || lower === 'memo' || lower === 'advisory') return 'notice';
  return 'notice';
}

function normalizeStatus(value, isPublishedFallback = true) {
  if (value !== undefined && value !== null && String(value).trim() !== '') {
    const lower = String(value).trim().toLowerCase();
    if (!VALID_STATUSES.has(lower)) {
      throw createHttpError(`Invalid notice status '${value}'. Allowed values: draft, published.`, 400);
    }
    return lower;
  }
  return isPublishedFallback === false ? 'draft' : 'published';
}

function normalizeReadBy(rawReadBy) {
  if (Array.isArray(rawReadBy)) return Array.from(new Set(rawReadBy.map(String)));
  if (typeof rawReadBy === 'string') {
    try {
      const parsed = JSON.parse(rawReadBy);
      if (Array.isArray(parsed)) return Array.from(new Set(parsed.map(String)));
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeNoticeRow(raw) {
  if (!raw) return null;
  const id = raw.announcement_id ?? raw.id;
  const key = String(id);
  const overlay = noticeOverlay.get(key) || {};
  const merged = { ...overlay, ...raw };

  const kind = normalizeKind(merged.kind || overlay.kind || 'notice');
  const status = merged.status || overlay.status || (merged.is_published === false ? 'draft' : 'published');
  const targetAudience = (() => {
    try {
      return normalizeAudience(merged.target_audience || overlay.target_audience || 'all');
    } catch {
      return 'all';
    }
  })();

  const storagePath = merged.storage_path || overlay.storage_path || null;
  const fileName = merged.file_name || overlay.file_name || null;
  const fileUrl = merged.file_url || overlay.file_url || (storagePath ? `/api/notices/${id}/attachment/download` : null);
  const fileMimeType = merged.file_mime_type || overlay.file_mime_type || null;
  const readBy = normalizeReadBy(merged.read_by !== undefined ? merged.read_by : overlay.read_by);
  const hasAttachment = Boolean(storagePath || fileUrl || fileName);

  return {
    id,
    announcement_id: id,
    kind,
    title: merged.title || '',
    summary: merged.summary || overlay.summary || merged.content || '',
    content: merged.content || merged.summary || '',
    status,
    is_published: status === 'published',
    targetAudience,
    target_audience: targetAudience,
    postedBy: merged.posted_by_name || overlay.posted_by_name || 'College Secretary',
    postedById: merged.published_by || overlay.published_by || null,
    postedByOffice: merged.posted_by_office || overlay.posted_by_office || 'College Secretary',
    postedAt: merged.created_at || overlay.created_at || new Date().toISOString(),
    publishDate: merged.publish_date || overlay.publish_date || null,
    expiryDate: merged.expiry_date || overlay.expiry_date || null,
    fileName: fileName || '',
    file_name: fileName || null,
    fileUrl,
    file_url: fileUrl,
    storagePath,
    storage_path: storagePath,
    fileMimeType,
    attachmentDownloadUrl: hasAttachment ? `/api/notices/${id}/attachment/download` : null,
    attachmentPreviewUrl: hasAttachment ? `/api/notices/${id}/attachment/preview` : null,
    hasStoredAttachment: Boolean(storagePath),
    readBy,
    read_by: readBy,
    created_at: merged.created_at || overlay.created_at || null,
    updated_at: merged.updated_at || overlay.updated_at || merged.created_at || null,
  };
}

const NoticeModel = {
  TABLE,
  VALID_AUDIENCES,
  normalizeAudience,
  normalizeKind,
  normalizeStatus,

  _resetFallbackStore() {
    noticeOverlay.clear();
    fallbackNotices.clear();
    fallbackSeq = 900001;
  },

  async findAll() {
    const { data, error } = await supabase
      .from(TABLE)
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      if (isMissingSchemaError(error)) {
        return Array.from(fallbackNotices.values())
          .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime())
          .map(normalizeNoticeRow);
      }
      throw error;
    }

    const dbRows = Array.isArray(data) ? data : [];
    const seen = new Set(dbRows.map((r) => String(r.announcement_id)));
    const combined = [
      ...dbRows,
      ...Array.from(fallbackNotices.values()).filter((r) => !seen.has(String(r.announcement_id))),
    ];
    combined.sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
    return combined.map(normalizeNoticeRow);
  },

  async findById(id) {
    if (!id) return null;
    const key = String(id).trim();
    const numericId = Number(key);
    const isNumeric = Number.isInteger(numericId) && String(numericId) === key;

    if (isNumeric) {
      const { data, error } = await supabase
        .from(TABLE)
        .select('*')
        .eq('announcement_id', numericId)
        .maybeSingle();

      if (error && !isMissingSchemaError(error)) throw error;
      const row = Array.isArray(data) ? data[0] || null : data;
      if (row) return normalizeNoticeRow(row);
    }

    const fb = fallbackNotices.get(key) || null;
    return normalizeNoticeRow(fb);
  },

  async create(payload = {}) {
    const title = String(payload.title || '').trim().slice(0, 255);
    if (!title) {
      throw createHttpError('Notice / announcement title is required.', 400);
    }
    const summary = String(payload.summary ?? '').trim();
    const content = String(payload.content ?? summary).trim();
    if (!content) {
      throw createHttpError('Notice summary or content is required.', 400);
    }

    const kind = normalizeKind(payload.kind);
    const status = normalizeStatus(payload.status, payload.is_published);
    const targetAudience = normalizeAudience(payload.targetAudience ?? payload.target_audience ?? 'all');
    const nowIso = new Date().toISOString();
    const rawPublishDate = payload.publishDate || payload.publish_date || (status === 'published' ? nowIso : null);
    const rawExpiryDate = payload.expiryDate || payload.expiry_date || null;
    const { publishDate, expiryDate } = parseAndValidateNoticeDates(rawPublishDate, rawExpiryDate, { nowIso });

    const coreRow = {
      title,
      content,
      published_by: payload.publishedBy || null,
      target_audience: targetAudience,
      is_published: status === 'published',
    };

    const extendedRow = {
      ...coreRow,
      kind,
      summary: summary || content,
      status,
      posted_by_name: String(payload.postedBy || 'College Secretary').slice(0, 150),
      posted_by_office: String(payload.postedByOffice || 'College Secretary').slice(0, 150),
      file_name: payload.fileName || null,
      file_url: payload.fileUrl || null,
      storage_path: payload.storagePath || null,
      file_mime_type: payload.fileMimeType || null,
      publish_date: publishDate,
      expiry_date: expiryDate,
      read_by: [],
    };

    let result = await supabase
      .from(TABLE)
      .insert(extendedRow)
      .select('*')
      .single();

    if (result.error && isMissingSchemaError(result.error)) {
      result = await supabase
        .from(TABLE)
        .insert(coreRow)
        .select('*')
        .single();
    }

    let savedRow;
    if (result.error) {
      if (isMissingSchemaError(result.error)) {
        const fbId = fallbackSeq++;
        savedRow = {
          announcement_id: fbId,
          ...extendedRow,
          created_at: nowIso,
          updated_at: nowIso,
        };
        fallbackNotices.set(String(fbId), savedRow);
      } else {
        throw result.error;
      }
    } else {
      savedRow = result.data && !Array.isArray(result.data) && result.data.announcement_id
        ? result.data
        : { announcement_id: fallbackSeq++, ...extendedRow, created_at: nowIso, updated_at: nowIso };
    }

    const idKey = String(savedRow.announcement_id);
    noticeOverlay.set(idKey, {
      ...extendedRow,
      created_at: savedRow.created_at || nowIso,
      updated_at: savedRow.updated_at || nowIso,
    });

    return normalizeNoticeRow(savedRow);
  },

  async update(id, updates = {}) {
    const existing = await this.findById(id);
    if (!existing) return null;
    const key = String(existing.announcement_id);
    const nowIso = new Date().toISOString();

    const corePatch = { updated_at: nowIso };
    const extPatch = { updated_at: nowIso };

    if (updates.title !== undefined) {
      const nextTitle = String(updates.title || '').trim().slice(0, 255);
      if (!nextTitle) throw createHttpError('Notice title cannot be empty.', 400);
      corePatch.title = nextTitle;
      extPatch.title = nextTitle;
    }
    if (updates.summary !== undefined) {
      extPatch.summary = String(updates.summary || '').trim();
      if (updates.content === undefined) {
        corePatch.content = extPatch.summary || existing.content;
        extPatch.content = corePatch.content;
      }
    }
    if (updates.content !== undefined) {
      corePatch.content = String(updates.content || '').trim();
      extPatch.content = corePatch.content;
    }
    if (updates.kind !== undefined) {
      extPatch.kind = normalizeKind(updates.kind);
    }
    if (updates.targetAudience !== undefined || updates.target_audience !== undefined) {
      const nextAud = normalizeAudience(updates.targetAudience ?? updates.target_audience);
      corePatch.target_audience = nextAud;
      extPatch.target_audience = nextAud;
    }
    if (updates.status !== undefined || updates.is_published !== undefined) {
      const nextStatus = normalizeStatus(updates.status, updates.is_published);
      corePatch.is_published = nextStatus === 'published';
      extPatch.is_published = nextStatus === 'published';
      extPatch.status = nextStatus;
      if (nextStatus === 'published' && !existing.publishDate) {
        extPatch.publish_date = nowIso;
      }
    }
    if (updates.publishDate !== undefined || updates.publish_date !== undefined) {
      extPatch.publish_date = updates.publishDate ?? updates.publish_date ?? null;
    }
    if (updates.expiryDate !== undefined || updates.expiry_date !== undefined) {
      extPatch.expiry_date = updates.expiryDate ?? updates.expiry_date ?? null;
    }

    const effectivePublishRaw =
      extPatch.publish_date !== undefined ? extPatch.publish_date : existing.publishDate;
    const effectiveExpiryRaw =
      extPatch.expiry_date !== undefined ? extPatch.expiry_date : existing.expiryDate;
    const validatedDates = parseAndValidateNoticeDates(effectivePublishRaw, effectiveExpiryRaw, { nowIso });
    if (extPatch.publish_date !== undefined) {
      extPatch.publish_date = validatedDates.publishDate;
    }
    if (extPatch.expiry_date !== undefined) {
      extPatch.expiry_date = validatedDates.expiryDate;
    }
    if (updates.fileName !== undefined) extPatch.file_name = updates.fileName;
    if (updates.fileUrl !== undefined) extPatch.file_url = updates.fileUrl;
    if (updates.storagePath !== undefined) extPatch.storage_path = updates.storagePath;
    if (updates.fileMimeType !== undefined) extPatch.file_mime_type = updates.fileMimeType;
    if (updates.readBy !== undefined) extPatch.read_by = normalizeReadBy(updates.readBy);

    const numericId = Number(key);
    const isNumeric = Number.isInteger(numericId) && String(numericId) === key;

    if (isNumeric && !fallbackNotices.has(key)) {
      let res = await supabase
        .from(TABLE)
        .update(extPatch)
        .eq('announcement_id', numericId);

      if (res.error && isMissingSchemaError(res.error)) {
        if (Object.keys(corePatch).length > 1) {
          res = await supabase
            .from(TABLE)
            .update(corePatch)
            .eq('announcement_id', numericId);
        } else {
          res = { error: null };
        }
      }
      if (res.error && !isMissingSchemaError(res.error)) throw res.error;
    }

    if (fallbackNotices.has(key)) {
      const prevFb = fallbackNotices.get(key);
      fallbackNotices.set(key, { ...prevFb, ...extPatch });
    }

    const prevOverlay = noticeOverlay.get(key) || {};
    noticeOverlay.set(key, { ...prevOverlay, ...extPatch });

    return this.findById(key);
  },

  async markRead(id, userId) {
    const existing = await this.findById(id);
    if (!existing) return null;
    const readSet = new Set(existing.readBy || []);
    if (userId) readSet.add(String(userId));
    return this.update(existing.announcement_id, { readBy: Array.from(readSet) });
  },

  async remove(id) {
    const existing = await this.findById(id);
    if (!existing) return null;
    const key = String(existing.announcement_id);
    const numericId = Number(key);
    const isNumeric = Number.isInteger(numericId) && String(numericId) === key;

    if (isNumeric && !fallbackNotices.has(key)) {
      const { error } = await supabase
        .from(TABLE)
        .delete()
        .eq('announcement_id', numericId);
      if (error && !isMissingSchemaError(error)) throw error;
    }

    fallbackNotices.delete(key);
    noticeOverlay.delete(key);
    return existing;
  },
};

module.exports = NoticeModel;
