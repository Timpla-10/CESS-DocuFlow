const crypto = require('crypto');
const supabase = require('../config/database');

const TABLE = 'announcement';

// Runtime fallback overlays when extended columns are not yet migrated in Supabase
const noticeOverlay = new Map(); // String(id) -> extra metadata fields
const fallbackNotices = new Map(); // String(id) -> full row if table missing/unavailable
let fallbackSeq = 900001;

const VALID_AUDIENCES = new Set(['all', 'students', 'faculty', 'selected_faculty', 'reviewers', 'staff']);
const VALID_KINDS = new Set(['notice', 'minutes']);
const VALID_STATUSES = new Set(['draft', 'published']);

function normalizeCategory(value, kindFallback = 'notice') {
  if (value !== undefined && value !== null) {
    const cleaned = String(value).trim().replace(/\s+/g, ' ').slice(0, 100);
    if (cleaned) return cleaned;
  }
  return kindFallback === 'minutes' ? 'Approved Minutes of Meeting' : 'Official College Notice';
}

function normalizeTargetUserIds(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        list = Array.isArray(parsed) ? parsed : [trimmed];
      } catch {
        list = trimmed.split(',');
      }
    }
  }
  return Array.from(new Set(list.map((v) => String(v || '').trim()).filter(Boolean)));
}

function normalizeTargetUserNames(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        list = Array.isArray(parsed) ? parsed : [trimmed];
      } catch {
        list = trimmed.split(',');
      }
    }
  }
  return Array.from(new Set(list.map((v) => String(v || '').trim()).filter(Boolean)));
}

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
  if (lower === 'faculty' || lower === 'all faculty' || lower === 'all_faculty' || lower === 'teachers') return 'faculty';
  if (
    lower === 'selected_faculty' ||
    lower === 'specific_faculty' ||
    lower === 'selected faculty' ||
    lower === 'specific faculty'
  ) {
    return 'selected_faculty';
  }
  if (lower === 'reviewer' || lower === 'reviewers') return 'reviewers';
  if (lower === 'staff' || lower === 'admin' || lower === 'secretary') return 'staff';
  if (lower === 'all' || lower === 'everyone' || lower === 'public') return 'all';
  throw createHttpError(
    `Invalid targetAudience '${value}'. Allowed values: all, students, faculty, selected_faculty, reviewers, staff.`,
    400
  );
}

function normalizeKind(value, categoryFallback = '') {
  if (value) {
    const lower = String(value).trim().toLowerCase();
    if (VALID_KINDS.has(lower)) return lower;
    if (lower.includes('minute')) return 'minutes';
    if (lower === 'announcement' || lower === 'memo' || lower === 'advisory') return 'notice';
  }
  if (categoryFallback && /minute/i.test(String(categoryFallback))) {
    return 'minutes';
  }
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

function extractReadByMeta(rawReadBy) {
  let list = [];
  if (Array.isArray(rawReadBy)) {
    list = rawReadBy;
  } else if (typeof rawReadBy === 'string') {
    try {
      const parsed = JSON.parse(rawReadBy);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  let meta = null;
  const userIds = [];
  for (const entry of list) {
    if (entry && typeof entry === 'object' && entry.__noticeMeta === true) {
      meta = entry;
    } else if (typeof entry === 'string' || typeof entry === 'number') {
      const idStr = String(entry).trim();
      if (idStr) userIds.push(idStr);
    }
  }
  return {
    readBy: Array.from(new Set(userIds)),
    meta,
  };
}

function normalizeReadBy(rawReadBy) {
  return extractReadByMeta(rawReadBy).readBy;
}

function encodeReadByWithMeta(readByList = [], meta = null) {
  const cleanIds = normalizeReadBy(readByList);
  if (
    meta &&
    (meta.category ||
      (Array.isArray(meta.targetUserIds) && meta.targetUserIds.length > 0) ||
      (Array.isArray(meta.targetUserNames) && meta.targetUserNames.length > 0))
  ) {
    return [
      ...cleanIds,
      {
        __noticeMeta: true,
        ...(meta.category ? { category: meta.category } : {}),
        ...(Array.isArray(meta.targetUserIds) ? { targetUserIds: meta.targetUserIds } : {}),
        ...(Array.isArray(meta.targetUserNames) ? { targetUserNames: meta.targetUserNames } : {}),
      },
    ];
  }
  return cleanIds;
}

function parseAttachmentsArray(rawAttachments) {
  if (Array.isArray(rawAttachments)) return rawAttachments;
  if (typeof rawAttachments === 'string') {
    const trimmed = rawAttachments.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return [];
    }
  }
  return [];
}

function serializeAttachmentForStorage(item, index = 0) {
  if (!item || typeof item !== 'object') return null;
  const storagePath = item.storagePath || item.storage_path || null;
  const fileName = item.fileName || item.file_name || item.name || null;
  const fileUrl = item.fileUrl || item.file_url || null;
  if (!storagePath && !fileUrl && !fileName) return null;

  const mimeType = item.mimeType || item.fileMimeType || item.file_mime_type || null;
  const sizeBytesRaw = item.sizeBytes ?? item.size_bytes;
  const sizeBytes = Number.isFinite(Number(sizeBytesRaw)) && Number(sizeBytesRaw) > 0
    ? Number(sizeBytesRaw)
    : null;
  const sizeKbRaw = item.sizeKb ?? item.size_kb;
  const sizeKb = Number.isFinite(Number(sizeKbRaw)) && Number(sizeKbRaw) > 0
    ? Number(sizeKbRaw)
    : sizeBytes
      ? Math.max(1, Math.ceil(sizeBytes / 1024))
      : null;

  const id = String(item.id || item.attachment_id || crypto.randomUUID() || `att-${index + 1}`).trim();

  return {
    id,
    fileName: fileName || null,
    fileUrl: fileUrl || null,
    storagePath,
    mimeType,
    sizeBytes,
    sizeKb,
    uploadedAt: item.uploadedAt || item.uploaded_at || new Date().toISOString(),
  };
}

function serializeAttachmentsForDb(rawList = []) {
  const list = parseAttachmentsArray(rawList);
  const seen = new Set();
  const cleaned = [];
  for (let i = 0; i < list.length; i += 1) {
    const serialized = serializeAttachmentForStorage(list[i], i);
    if (!serialized) continue;
    let uniqueId = serialized.id;
    if (seen.has(uniqueId)) {
      uniqueId = `${uniqueId}-${i + 1}`;
      serialized.id = uniqueId;
    }
    seen.add(uniqueId);
    cleaned.push(serialized);
  }
  return cleaned;
}

function isDocxNoticeFile(fileName = '', mimeType = '') {
  const lowerName = String(fileName || '').toLowerCase();
  const lowerMime = String(mimeType || '').toLowerCase();
  return (
    lowerName.endsWith('.docx') ||
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerMime === 'application/docx'
  );
}

function normalizeAttachmentRecord(item, noticeId, index = 0) {
  if (!item || typeof item !== 'object') return null;
  const storagePath = item.storagePath || item.storage_path || null;
  const fileName = item.fileName || item.file_name || item.name || null;
  const explicitUrl = item.fileUrl || item.file_url || null;
  if (!storagePath && !explicitUrl && !fileName) return null;

  const id = String(item.id || item.attachment_id || (index === 0 ? 'primary' : `att-${index + 1}`)).trim();
  const mimeType = item.mimeType || item.fileMimeType || item.file_mime_type || null;
  const sizeBytesRaw = item.sizeBytes ?? item.size_bytes;
  const sizeBytes = Number.isFinite(Number(sizeBytesRaw)) && Number(sizeBytesRaw) > 0
    ? Number(sizeBytesRaw)
    : null;
  const sizeKbRaw = item.sizeKb ?? item.size_kb;
  const sizeKb = Number.isFinite(Number(sizeKbRaw)) && Number(sizeKbRaw) > 0
    ? Number(sizeKbRaw)
    : sizeBytes
      ? Math.max(1, Math.ceil(sizeBytes / 1024))
      : null;

  const downloadUrl = `/api/notices/${noticeId}/attachments/${encodeURIComponent(id)}/download`;
  const htmlPreviewUrl = `/api/notices/${noticeId}/attachments/${encodeURIComponent(id)}/preview`;
  const previewUrl = isDocxNoticeFile(fileName, mimeType)
    ? `${htmlPreviewUrl}?raw=true`
    : htmlPreviewUrl;
  const fileUrl = explicitUrl || (storagePath ? downloadUrl : null);

  return {
    id,
    attachment_id: id,
    fileName: fileName || '',
    file_name: fileName || null,
    fileUrl,
    file_url: fileUrl,
    storagePath,
    storage_path: storagePath,
    mimeType,
    fileMimeType: mimeType,
    file_mime_type: mimeType,
    sizeBytes,
    sizeKb,
    downloadUrl,
    previewUrl,
    htmlPreviewUrl,
    hasStoredAttachment: Boolean(storagePath),
    uploadedAt: item.uploadedAt || item.uploaded_at || null,
  };
}

function normalizeNoticeRow(raw) {
  if (!raw) return null;
  const id = raw.announcement_id ?? raw.id;
  const key = String(id);
  const overlay = noticeOverlay.get(key) || {};
  const merged = { ...overlay, ...raw };

  const rawReadField = merged.read_by !== undefined ? merged.read_by : overlay.read_by;
  const { readBy, meta: embeddedMeta } = extractReadByMeta(rawReadField);

  const rawCategory =
    merged.category ??
    overlay.category ??
    embeddedMeta?.category ??
    null;
  const kind = normalizeKind(merged.kind || overlay.kind, rawCategory || '');
  const category = normalizeCategory(rawCategory, kind);
  const status = merged.status || overlay.status || (merged.is_published === false ? 'draft' : 'published');
  const targetAudience = (() => {
    try {
      return normalizeAudience(merged.target_audience || overlay.target_audience || 'all');
    } catch {
      return 'all';
    }
  })();

  const targetUserIds = normalizeTargetUserIds(
    merged.target_user_ids !== undefined
      ? merged.target_user_ids
      : overlay.target_user_ids !== undefined
        ? overlay.target_user_ids
        : embeddedMeta?.targetUserIds ?? [],
  );
  const targetUserNames = normalizeTargetUserNames(
    merged.target_user_names !== undefined
      ? merged.target_user_names
      : overlay.target_user_names !== undefined
        ? overlay.target_user_names
        : embeddedMeta?.targetUserNames ?? [],
  );

  // Resolve attachments list: prefer DB `raw.attachments` when migrated, otherwise fall back
  // to runtime `overlay.attachments`, and finally synthesize from legacy scalar columns.
  const hasRawAttachments = raw.attachments !== undefined && raw.attachments !== null;
  const hasOverlayAttachments = overlay.attachments !== undefined && overlay.attachments !== null;

  let rawAttachmentsSource = null;
  if (hasRawAttachments) {
    const dbList = parseAttachmentsArray(raw.attachments);
    const ovList = hasOverlayAttachments ? parseAttachmentsArray(overlay.attachments) : null;
    if (dbList.length > 0 || !ovList || ovList.length === 0) {
      rawAttachmentsSource = dbList;
    } else {
      rawAttachmentsSource = ovList;
    }
  } else if (hasOverlayAttachments) {
    rawAttachmentsSource = parseAttachmentsArray(overlay.attachments);
  }

  let attachments = Array.isArray(rawAttachmentsSource)
    ? rawAttachmentsSource
        .map((item, idx) => normalizeAttachmentRecord(item, id, idx))
        .filter(Boolean)
    : [];

  const legacyStoragePath = merged.storage_path || overlay.storage_path || null;
  const legacyFileName = merged.file_name || overlay.file_name || null;
  const legacyFileUrl = merged.file_url || overlay.file_url || null;
  const legacyFileMimeType = merged.file_mime_type || overlay.file_mime_type || null;

  if (
    attachments.length === 0 &&
    (legacyStoragePath || legacyFileUrl || legacyFileName)
  ) {
    const synthesized = normalizeAttachmentRecord(
      {
        id: 'primary',
        fileName: legacyFileName,
        fileUrl: legacyFileUrl,
        storagePath: legacyStoragePath,
        mimeType: legacyFileMimeType,
        uploadedAt: merged.created_at || overlay.created_at || null,
      },
      id,
      0
    );
    if (synthesized) attachments = [synthesized];
  }

  const primary = attachments[0] || null;
  const storagePath = primary ? primary.storagePath : null;
  const fileName = primary ? primary.file_name : null;
  const fileUrl = primary
    ? primary.fileUrl || (primary.storagePath ? `/api/notices/${id}/attachment/download` : null)
    : null;
  const fileMimeType = primary ? primary.mimeType : null;
  const hasAttachment = attachments.length > 0;
  const hasStoredAttachment = attachments.some((a) => a.hasStoredAttachment);

  return {
    id,
    announcement_id: id,
    kind,
    category,
    title: merged.title || '',
    summary: merged.summary || overlay.summary || merged.content || '',
    content: merged.content || merged.summary || '',
    status,
    is_published: status === 'published',
    targetAudience,
    target_audience: targetAudience,
    targetUserIds,
    target_user_ids: targetUserIds,
    targetUserNames,
    target_user_names: targetUserNames,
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
    attachmentPreviewUrl: hasAttachment
      ? isDocxNoticeFile(fileName, fileMimeType)
        ? `/api/notices/${id}/attachment/preview?raw=true`
        : `/api/notices/${id}/attachment/preview`
      : null,
    attachmentHtmlPreviewUrl: hasAttachment ? `/api/notices/${id}/attachment/preview` : null,
    hasStoredAttachment,
    attachmentCount: attachments.length,
    attachments,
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
  normalizeCategory,
  normalizeTargetUserIds,
  normalizeTargetUserNames,
  normalizeStatus,
  serializeAttachmentsForDb,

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

    const rawCategoryInput = payload.category ?? payload.categoryLabel ?? payload.category_label;
    const kind = normalizeKind(payload.kind, rawCategoryInput || '');
    const category = normalizeCategory(rawCategoryInput, kind);
    const status = normalizeStatus(payload.status, payload.is_published);
    const targetAudience = normalizeAudience(payload.targetAudience ?? payload.target_audience ?? 'all');
    const targetUserIds =
      targetAudience === 'selected_faculty'
        ? normalizeTargetUserIds(payload.targetUserIds ?? payload.target_user_ids)
        : [];
    const targetUserNames =
      targetAudience === 'selected_faculty'
        ? normalizeTargetUserNames(payload.targetUserNames ?? payload.target_user_names)
        : [];
    const isDefaultCategory =
      (kind === 'minutes' && category === 'Approved Minutes of Meeting') ||
      (kind === 'notice' && category === 'Official College Notice');
    const hasExtendedMeta = Boolean(!isDefaultCategory || targetUserIds.length > 0);
    const encodedReadBy = hasExtendedMeta
      ? encodeReadByWithMeta([], { category, targetUserIds, targetUserNames })
      : [];
    const nowIso = new Date().toISOString();
    const rawPublishDate = payload.publishDate || payload.publish_date || (status === 'published' ? nowIso : null);
    const rawExpiryDate = payload.expiryDate || payload.expiry_date || null;
    const { publishDate, expiryDate } = parseAndValidateNoticeDates(rawPublishDate, rawExpiryDate, { nowIso });

    let attachments = serializeAttachmentsForDb(payload.attachments || []);
    if (attachments.length === 0 && (payload.storagePath || payload.fileUrl || payload.fileName)) {
      attachments = serializeAttachmentsForDb([
        {
          id: 'primary',
          fileName: payload.fileName || null,
          fileUrl: payload.fileUrl || null,
          storagePath: payload.storagePath || null,
          mimeType: payload.fileMimeType || null,
          uploadedAt: nowIso,
        },
      ]);
    }
    const primaryAtt = attachments[0] || null;

    const coreRow = {
      title,
      content,
      published_by: payload.publishedBy || null,
      target_audience: targetAudience,
      is_published: status === 'published',
    };

    const extendedLegacyRow = {
      ...coreRow,
      kind,
      summary: summary || content,
      status,
      posted_by_name: String(payload.postedBy || 'College Secretary').slice(0, 150),
      posted_by_office: String(payload.postedByOffice || 'College Secretary').slice(0, 150),
      file_name: primaryAtt?.fileName || null,
      file_url: primaryAtt?.fileUrl || null,
      storage_path: primaryAtt?.storagePath || null,
      file_mime_type: primaryAtt?.mimeType || null,
      publish_date: publishDate,
      expiry_date: expiryDate,
      read_by: encodedReadBy,
    };

    const extendedRowWithAttachments = {
      ...extendedLegacyRow,
      attachments,
    };

    const extendedRowFull = {
      ...extendedRowWithAttachments,
      category,
      target_user_ids: targetUserIds,
      target_user_names: targetUserNames,
      read_by: [],
    };

    // 4-tier schema fallback:
    //   1. Full schema with `category`, `target_user_ids`, `target_user_names`, `attachments`
    //   2. 20261214 schema with `attachments` JSONB + embedded cold-start metadata in `read_by`
    //   3. 20261130 extended schema without `attachments` + embedded cold-start metadata in `read_by`
    //   4. Base core `announcement` columns only
    let result = await supabase
      .from(TABLE)
      .insert(extendedRowFull)
      .select('*')
      .single();

    if (result.error && isMissingSchemaError(result.error)) {
      result = await supabase
        .from(TABLE)
        .insert(extendedRowWithAttachments)
        .select('*')
        .single();
    }

    if (result.error && isMissingSchemaError(result.error)) {
      result = await supabase
        .from(TABLE)
        .insert(extendedLegacyRow)
        .select('*')
        .single();
    }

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
          ...extendedRowFull,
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
        : { announcement_id: fallbackSeq++, ...extendedRowFull, created_at: nowIso, updated_at: nowIso };
    }

    const idKey = String(savedRow.announcement_id);
    noticeOverlay.set(idKey, {
      ...extendedRowFull,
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
    const extLegacyPatch = { updated_at: nowIso };
    const extAttPatch = { updated_at: nowIso };
    const extFullPatch = { updated_at: nowIso };

    const assignExt = (field, val) => {
      extLegacyPatch[field] = val;
      extAttPatch[field] = val;
      extFullPatch[field] = val;
    };

    if (updates.title !== undefined) {
      const nextTitle = String(updates.title || '').trim().slice(0, 255);
      if (!nextTitle) throw createHttpError('Notice title cannot be empty.', 400);
      corePatch.title = nextTitle;
      assignExt('title', nextTitle);
    }
    if (updates.summary !== undefined) {
      const nextSummary = String(updates.summary || '').trim();
      assignExt('summary', nextSummary);
      if (updates.content === undefined) {
        corePatch.content = nextSummary || existing.content;
        assignExt('content', corePatch.content);
      }
    }
    if (updates.content !== undefined) {
      corePatch.content = String(updates.content || '').trim();
      assignExt('content', corePatch.content);
    }
    const hasCategoryUpdate =
      updates.category !== undefined ||
      updates.categoryLabel !== undefined ||
      updates.category_label !== undefined;
    const rawNextCategory = updates.category ?? updates.categoryLabel ?? updates.category_label;
    const nextKind =
      updates.kind !== undefined
        ? normalizeKind(updates.kind, hasCategoryUpdate ? rawNextCategory : existing.category)
        : hasCategoryUpdate
          ? normalizeKind(null, rawNextCategory)
          : existing.kind;
    if (updates.kind !== undefined || hasCategoryUpdate) {
      assignExt('kind', nextKind);
    }
    const nextCategory = hasCategoryUpdate
      ? normalizeCategory(rawNextCategory, nextKind)
      : existing.category;
    if (hasCategoryUpdate) {
      extFullPatch.category = nextCategory;
    }

    let nextAudience = existing.targetAudience;
    if (updates.targetAudience !== undefined || updates.target_audience !== undefined) {
      nextAudience = normalizeAudience(updates.targetAudience ?? updates.target_audience);
      corePatch.target_audience = nextAudience;
      assignExt('target_audience', nextAudience);
    }

    const hasTargetUsersUpdate =
      updates.targetUserIds !== undefined ||
      updates.target_user_ids !== undefined ||
      updates.targetUserNames !== undefined ||
      updates.target_user_names !== undefined ||
      nextAudience !== existing.targetAudience;
    const nextTargetUserIds =
      nextAudience === 'selected_faculty'
        ? normalizeTargetUserIds(
            updates.targetUserIds !== undefined || updates.target_user_ids !== undefined
              ? (updates.targetUserIds ?? updates.target_user_ids)
              : existing.targetUserIds,
          )
        : [];
    const nextTargetUserNames =
      nextAudience === 'selected_faculty'
        ? normalizeTargetUserNames(
            updates.targetUserNames !== undefined || updates.target_user_names !== undefined
              ? (updates.targetUserNames ?? updates.target_user_names)
              : existing.targetUserNames,
          )
        : [];
    if (hasTargetUsersUpdate) {
      extFullPatch.target_user_ids = nextTargetUserIds;
      extFullPatch.target_user_names = nextTargetUserNames;
    }
    if (updates.status !== undefined || updates.is_published !== undefined) {
      const nextStatus = normalizeStatus(updates.status, updates.is_published);
      corePatch.is_published = nextStatus === 'published';
      assignExt('is_published', nextStatus === 'published');
      assignExt('status', nextStatus);
      if (nextStatus === 'published' && !existing.publishDate) {
        assignExt('publish_date', nowIso);
      }
    }
    if (updates.publishDate !== undefined || updates.publish_date !== undefined) {
      assignExt('publish_date', updates.publishDate ?? updates.publish_date ?? null);
    }
    if (updates.expiryDate !== undefined || updates.expiry_date !== undefined) {
      assignExt('expiry_date', updates.expiryDate ?? updates.expiry_date ?? null);
    }

    const effectivePublishRaw =
      extFullPatch.publish_date !== undefined ? extFullPatch.publish_date : existing.publishDate;
    const effectiveExpiryRaw =
      extFullPatch.expiry_date !== undefined ? extFullPatch.expiry_date : existing.expiryDate;
    const validatedDates = parseAndValidateNoticeDates(effectivePublishRaw, effectiveExpiryRaw, { nowIso });
    if (extFullPatch.publish_date !== undefined) {
      assignExt('publish_date', validatedDates.publishDate);
    }
    if (extFullPatch.expiry_date !== undefined) {
      assignExt('expiry_date', validatedDates.expiryDate);
    }

    if (updates.attachments !== undefined) {
      const nextAttachments = serializeAttachmentsForDb(updates.attachments);
      const primaryAtt = nextAttachments[0] || null;
      extAttPatch.attachments = nextAttachments;
      extFullPatch.attachments = nextAttachments;
      assignExt('file_name', primaryAtt?.fileName || null);
      assignExt('file_url', primaryAtt?.fileUrl || null);
      assignExt('storage_path', primaryAtt?.storagePath || null);
      assignExt('file_mime_type', primaryAtt?.mimeType || null);
    } else {
      if (updates.fileName !== undefined) assignExt('file_name', updates.fileName);
      if (updates.fileUrl !== undefined) assignExt('file_url', updates.fileUrl);
      if (updates.storagePath !== undefined) assignExt('storage_path', updates.storagePath);
      if (updates.fileMimeType !== undefined) assignExt('file_mime_type', updates.fileMimeType);
    }

    const nextReadByIds =
      updates.readBy !== undefined ? normalizeReadBy(updates.readBy) : existing.readBy || [];
    const isDefaultNextCategory =
      (nextKind === 'minutes' && nextCategory === 'Approved Minutes of Meeting') ||
      (nextKind === 'notice' && nextCategory === 'Official College Notice');
    const needsExtendedMeta = Boolean(!isDefaultNextCategory || nextTargetUserIds.length > 0);
    if (updates.readBy !== undefined || hasCategoryUpdate || hasTargetUsersUpdate) {
      const legacyEncodedReadBy = needsExtendedMeta
        ? encodeReadByWithMeta(nextReadByIds, {
            category: nextCategory,
            targetUserIds: nextTargetUserIds,
            targetUserNames: nextTargetUserNames,
          })
        : nextReadByIds;
      extLegacyPatch.read_by = legacyEncodedReadBy;
      extAttPatch.read_by = legacyEncodedReadBy;
      if (updates.readBy !== undefined) {
        extFullPatch.read_by = nextReadByIds;
        if (needsExtendedMeta) {
          extFullPatch.category = nextCategory;
          extFullPatch.target_user_ids = nextTargetUserIds;
          extFullPatch.target_user_names = nextTargetUserNames;
        }
      }
    }

    const numericId = Number(key);
    const isNumeric = Number.isInteger(numericId) && String(numericId) === key;

    if (isNumeric && !fallbackNotices.has(key)) {
      let res = await supabase
        .from(TABLE)
        .update(extFullPatch)
        .eq('announcement_id', numericId);

      if (res.error && isMissingSchemaError(res.error)) {
        res = await supabase
          .from(TABLE)
          .update(extAttPatch)
          .eq('announcement_id', numericId);
      }

      if (res.error && isMissingSchemaError(res.error)) {
        res = await supabase
          .from(TABLE)
          .update(extLegacyPatch)
          .eq('announcement_id', numericId);
      }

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
      fallbackNotices.set(key, { ...prevFb, ...extFullPatch });
    }

    const prevOverlay = noticeOverlay.get(key) || {};
    noticeOverlay.set(key, { ...prevOverlay, ...extFullPatch });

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
