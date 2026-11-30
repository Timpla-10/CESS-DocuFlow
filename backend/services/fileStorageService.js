const crypto = require('crypto');
const path = require('path');
const defaultSupabase = require('../config/database');
const { isProductionRuntime } = require('../config/server');

const STORAGE_BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'docuflow-documents';
const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024; // 20 MB (PB-14 / PB-49)
const MAX_SIGNATURE_BYTES = 5 * 1024 * 1024; // 5 MB for e-signature images

const ALLOWED_DOCUMENT_EXTENSIONS = new Set(['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.webp']);
const ALLOWED_SIGNATURE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const PROHIBITED_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.sh', '.vbs', '.js', '.mjs', '.cjs',
  '.py', '.msi', '.bin', '.php', '.phtml', '.com', '.svg', '.html', '.htm',
]);

const EXT_TO_MIME = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

const MIME_TO_EXT = {
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/docx': '.docx',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

let storageSupabaseClient = defaultSupabase;
let bucketEnsured = false;

// In-memory blob fallback for isolated mock tests & non-production when Supabase Storage is unavailable
const memoryBlobStore = new Map(); // storagePath -> { buffer, mimeType, fileName, uploadedAt }

function createHttpError(message, status = 400, code = null) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function sanitizeDisplayFileName(rawName) {
  const name = String(rawName || '').trim();
  if (!name) {
    throw createHttpError('File name is required.', 400, 'INVALID_FILE_NAME');
  }
  if (name.includes('..') || name.includes('/') || name.includes('\\') || name.includes('\0')) {
    throw createHttpError(
      `Invalid file name '${name}': Path traversal characters are not permitted.`,
      400,
      'PATH_TRAVERSAL_BLOCKED'
    );
  }
  return name.slice(0, 255);
}

function sanitizeStorageSegment(value, fallback = 'general') {
  const cleaned = String(value || fallback)
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function detectMagicMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  // PDF: %PDF-
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46
  ) {
    return 'application/pdf';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  // DOCX (ZIP): PK\x03\x04 / PK\x05\x06 / PK\x07\x08
  if (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
  ) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  // DOC (OLE2 Compound File): D0 CF 11 E0 A1 B1 1A E1
  if (
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0
  ) {
    return 'application/msword';
  }
  return null;
}

function decodeBase64Input(rawBase64OrDataUrl) {
  if (typeof rawBase64OrDataUrl !== 'string' || !rawBase64OrDataUrl.trim()) {
    return null;
  }
  const trimmed = rawBase64OrDataUrl.trim();
  let detectedMime = null;
  let b64 = trimmed;

  const dataUrlMatch = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    detectedMime = dataUrlMatch[1].trim().toLowerCase();
    b64 = dataUrlMatch[2].replace(/\s+/g, '');
  } else {
    b64 = trimmed.replace(/\s+/g, '');
  }

  if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) {
    throw createHttpError('Invalid base64 file payload.', 400, 'INVALID_FILE_DATA');
  }

  const buffer = Buffer.from(b64, 'base64');
  if (!buffer || buffer.length === 0) {
    throw createHttpError('Uploaded file is empty.', 400, 'EMPTY_FILE');
  }

  return { buffer, detectedMime };
}

function parseIncomingFile(input, { defaultName = 'document', kind = 'document' } = {}) {
  if (!input) return null;

  // Multer file object
  if (Buffer.isBuffer(input.buffer)) {
    const fileName = sanitizeDisplayFileName(input.originalname || input.fileName || input.name || defaultName);
    const ext = path.extname(fileName).toLowerCase();
    const mimeType = (input.mimetype || EXT_TO_MIME[ext] || 'application/octet-stream').toLowerCase();
    return {
      fileName,
      mimeType,
      buffer: input.buffer,
      sizeBytes: input.buffer.length,
      sizeKb: Math.max(1, Math.ceil(input.buffer.length / 1024)),
      ext,
    };
  }

  // Raw data URL string (commonly used for e-signature canvas PNGs)
  if (typeof input === 'string' && input.trim().startsWith('data:')) {
    const decoded = decodeBase64Input(input);
    const ext = MIME_TO_EXT[decoded.detectedMime] || (kind === 'signature' ? '.png' : '.pdf');
    const fileName = sanitizeDisplayFileName(`${defaultName}${ext}`);
    return {
      fileName,
      mimeType: decoded.detectedMime || EXT_TO_MIME[ext],
      buffer: decoded.buffer,
      sizeBytes: decoded.buffer.length,
      sizeKb: Math.max(1, Math.ceil(decoded.buffer.length / 1024)),
      ext,
    };
  }

  // JSON object with base64 / dataUrl / image
  const rawPayload =
    input.fileBase64 ||
    input.base64 ||
    input.dataUrl ||
    input.fileData ||
    input.contentBase64 ||
    (kind === 'signature' ? input.image : null);

  if (!rawPayload) return null;

  const decoded = decodeBase64Input(rawPayload);
  const declaredMime = String(input.mimeType || input.file_type || input.type || decoded.detectedMime || '').toLowerCase();
  let fileName = input.fileName || input.file_name || input.name || '';
  if (!fileName) {
    const inferredExt = MIME_TO_EXT[declaredMime] || (kind === 'signature' ? '.png' : '.pdf');
    fileName = `${defaultName}${inferredExt}`;
  }
  fileName = sanitizeDisplayFileName(fileName);
  const ext = path.extname(fileName).toLowerCase();
  const mimeType = declaredMime || EXT_TO_MIME[ext] || 'application/octet-stream';

  return {
    fileName,
    mimeType,
    buffer: decoded.buffer,
    sizeBytes: decoded.buffer.length,
    sizeKb: Math.max(1, Math.ceil(decoded.buffer.length / 1024)),
    ext,
  };
}

function validateFileMetadata({ fileName, sizeBytes = null, kind = 'document' }) {
  const safeName = sanitizeDisplayFileName(fileName);
  const ext = path.extname(safeName).toLowerCase();
  const allowedSet = kind === 'signature' ? ALLOWED_SIGNATURE_EXTENSIONS : ALLOWED_DOCUMENT_EXTENSIONS;
  const maxBytes = kind === 'signature' ? MAX_SIGNATURE_BYTES : MAX_DOCUMENT_BYTES;

  if (PROHIBITED_EXTENSIONS.has(ext)) {
    throw createHttpError(
      `Prohibited executable or script format '${ext}' detected in file '${safeName}'.`,
      400,
      'PROHIBITED_FILE_TYPE'
    );
  }

  if (!ext || !allowedSet.has(ext)) {
    throw createHttpError(
      `Unsupported file type '${ext || 'unknown'}' for '${safeName}'. Allowed formats: ${Array.from(allowedSet).join(', ')}.`,
      400,
      'UNSUPPORTED_FILE_TYPE'
    );
  }

  if (sizeBytes !== null && sizeBytes !== undefined) {
    if (sizeBytes <= 0) {
      throw createHttpError(`File '${safeName}' is empty.`, 400, 'EMPTY_FILE');
    }
    if (sizeBytes > maxBytes) {
      const maxMb = Math.round(maxBytes / (1024 * 1024));
      throw createHttpError(
        `File '${safeName}' exceeds the maximum allowed size of ${maxMb} MB.`,
        413,
        'FILE_TOO_LARGE'
      );
    }
  }

  return { safeName, ext, canonicalMime: EXT_TO_MIME[ext] || 'application/octet-stream' };
}

function validateBinaryFile({ fileName, buffer, mimeType = '', kind = 'document' }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw createHttpError('Uploaded file content is empty.', 400, 'EMPTY_FILE');
  }

  const { safeName, ext, canonicalMime } = validateFileMetadata({
    fileName,
    sizeBytes: buffer.length,
    kind,
  });

  const magicMime = detectMagicMime(buffer);
  if (!magicMime) {
    throw createHttpError(
      `File '${safeName}' failed binary format verification. Please upload a genuine ${kind === 'signature' ? 'PNG, JPG, or WEBP image' : 'PDF, DOC, DOCX, JPG, or PNG document'}.`,
      400,
      'INVALID_FILE_SIGNATURE'
    );
  }

  const expectedGroup = canonicalMime;
  if (magicMime !== expectedGroup) {
    throw createHttpError(
      `File '${safeName}' content (${magicMime}) does not match its extension (${ext}).`,
      400,
      'MIME_MISMATCH'
    );
  }

  return {
    fileName: safeName,
    ext,
    mimeType: magicMime || mimeType || canonicalMime,
    sizeBytes: buffer.length,
    sizeKb: Math.max(1, Math.ceil(buffer.length / 1024)),
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
  };
}

async function ensureStorageBucket() {
  if (bucketEnsured) return true;
  if (!storageSupabaseClient?.storage?.createBucket) return false;
  try {
    const { error } = await storageSupabaseClient.storage.createBucket(STORAGE_BUCKET, {
      public: false,
      fileSizeLimit: MAX_DOCUMENT_BYTES,
      allowedMimeTypes: Object.values(EXT_TO_MIME),
    });
    if (!error || /already exists|duplicate/i.test(String(error.message || ''))) {
      bucketEnsured = true;
      return true;
    }
  } catch {
    // Ignore auto-create failure; upload will surface real storage error if bucket is truly missing
  }
  return false;
}

const FileStorageService = {
  STORAGE_BUCKET,
  MAX_DOCUMENT_BYTES,
  MAX_SIGNATURE_BYTES,
  ALLOWED_DOCUMENT_EXTENSIONS,
  ALLOWED_SIGNATURE_EXTENSIONS,
  EXT_TO_MIME,

  _setStorageClient(client) {
    storageSupabaseClient = client || defaultSupabase;
    bucketEnsured = false;
  },

  _resetStorageClient() {
    storageSupabaseClient = defaultSupabase;
    bucketEnsured = false;
  },

  _clearMemoryStore() {
    memoryBlobStore.clear();
  },

  parseIncomingFile,
  validateFileMetadata,
  validateBinaryFile,
  detectMagicMime,

  async uploadFile({
    fileName,
    buffer,
    mimeType = '',
    category = 'documents',
    scopeId = 'general',
    kind = 'document',
  }) {
    const verified = validateBinaryFile({ fileName, buffer, mimeType, kind });
    const safeCategory = sanitizeStorageSegment(category, 'documents');
    const safeScope = sanitizeStorageSegment(scopeId, 'general');
    const safeLeaf = sanitizeStorageSegment(verified.fileName, `file${verified.ext}`);
    const uniquePrefix = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const storagePath = `${safeCategory}/${safeScope}/${uniquePrefix}_${safeLeaf}`;

    let storedInSupabase = false;
    const isPlaceholderHost = String(process.env.SUPABASE_URL || '').includes('placeholder.invalid');

    if (!isPlaceholderHost && storageSupabaseClient?.storage?.from) {
      let uploadRes = await storageSupabaseClient.storage
        .from(STORAGE_BUCKET)
        .upload(storagePath, buffer, {
          contentType: verified.mimeType,
          upsert: true,
        });

      if (uploadRes?.error && /bucket not found|not found/i.test(String(uploadRes.error.message || ''))) {
        await ensureStorageBucket();
        uploadRes = await storageSupabaseClient.storage
          .from(STORAGE_BUCKET)
          .upload(storagePath, buffer, {
            contentType: verified.mimeType,
            upsert: true,
          });
      }

      if (uploadRes?.error) {
        if (isProductionRuntime()) {
          throw createHttpError(
            `File storage upload failed: ${uploadRes.error.message}`,
            503,
            'STORAGE_UPLOAD_FAILED'
          );
        }
      } else {
        storedInSupabase = true;
      }
    }

    if (!storedInSupabase) {
      memoryBlobStore.set(storagePath, {
        buffer: Buffer.from(buffer),
        mimeType: verified.mimeType,
        fileName: verified.fileName,
        uploadedAt: new Date().toISOString(),
      });
    }

    return {
      bucket: STORAGE_BUCKET,
      storagePath,
      fileName: verified.fileName,
      mimeType: verified.mimeType,
      sizeBytes: verified.sizeBytes,
      sizeKb: verified.sizeKb,
      sha256: verified.sha256,
      storedInSupabase,
    };
  },

  async createSignedUploadUrl({
    fileName,
    mimeType = '',
    category = 'documents',
    scopeId = 'general',
    kind = 'document',
  }) {
    const { safeName, ext, canonicalMime } = validateFileMetadata({ fileName, kind });
    const resolvedMime = mimeType || canonicalMime;
    const safeCategory = sanitizeStorageSegment(category, 'documents');
    const safeScope = sanitizeStorageSegment(scopeId, 'general');
    const safeLeaf = sanitizeStorageSegment(safeName, `file${ext}`);
    const storagePath = `${safeCategory}/${safeScope}/${Date.now()}_${crypto.randomBytes(6).toString('hex')}_${safeLeaf}`;

    const isPlaceholderHost = String(process.env.SUPABASE_URL || '').includes('placeholder.invalid');
    if (!isPlaceholderHost && storageSupabaseClient?.storage?.from) {
      let res = await storageSupabaseClient.storage
        .from(STORAGE_BUCKET)
        .createSignedUploadUrl(storagePath);

      if (res?.error && /bucket not found|not found/i.test(String(res.error.message || ''))) {
        await ensureStorageBucket();
        res = await storageSupabaseClient.storage
          .from(STORAGE_BUCKET)
          .createSignedUploadUrl(storagePath);
      }

      if (res?.error) {
        throw createHttpError(
          `Could not create signed upload URL: ${res.error.message}`,
          503,
          'SIGNED_UPLOAD_URL_FAILED'
        );
      }

      return {
        bucket: STORAGE_BUCKET,
        storagePath: res.data?.path || storagePath,
        uploadUrl: res.data?.signedUrl || null,
        token: res.data?.token || null,
        fileName: safeName,
        mimeType: resolvedMime,
        maxSizeBytes: kind === 'signature' ? MAX_SIGNATURE_BYTES : MAX_DOCUMENT_BYTES,
      };
    }

    return {
      bucket: STORAGE_BUCKET,
      storagePath,
      uploadUrl: null,
      token: null,
      fileName: safeName,
      mimeType: resolvedMime,
      maxSizeBytes: kind === 'signature' ? MAX_SIGNATURE_BYTES : MAX_DOCUMENT_BYTES,
    };
  },

  async createSignedDownloadUrl(storagePath, expiresInSeconds = 300) {
    if (!storagePath || String(storagePath).startsWith('http://') || String(storagePath).startsWith('https://')) {
      return storagePath || null;
    }
    const isPlaceholderHost = String(process.env.SUPABASE_URL || '').includes('placeholder.invalid');
    if (isPlaceholderHost || !storageSupabaseClient?.storage?.from) {
      return null;
    }
    try {
      const { data, error } = await storageSupabaseClient.storage
        .from(STORAGE_BUCKET)
        .createSignedUrl(storagePath, expiresInSeconds);
      if (error || !data?.signedUrl) return null;
      return data.signedUrl;
    } catch {
      return null;
    }
  },

  async downloadFile(storagePath, { fallbackFileName = 'document', fallbackMimeType = 'application/octet-stream' } = {}) {
    if (!storagePath) {
      throw createHttpError('No stored file exists for this record.', 404, 'FILE_NOT_FOUND');
    }

    if (memoryBlobStore.has(storagePath)) {
      const entry = memoryBlobStore.get(storagePath);
      return {
        buffer: entry.buffer,
        mimeType: entry.mimeType || fallbackMimeType,
        fileName: entry.fileName || fallbackFileName,
      };
    }

    const isPlaceholderHost = String(process.env.SUPABASE_URL || '').includes('placeholder.invalid');
    if (!isPlaceholderHost && storageSupabaseClient?.storage?.from) {
      const { data, error } = await storageSupabaseClient.storage
        .from(STORAGE_BUCKET)
        .download(storagePath);

      if (error || !data) {
        throw createHttpError(
          'The requested file could not be retrieved from storage.',
          404,
          'FILE_NOT_FOUND'
        );
      }

      let buffer;
      if (Buffer.isBuffer(data)) {
        buffer = data;
      } else if (typeof data.arrayBuffer === 'function') {
        buffer = Buffer.from(await data.arrayBuffer());
      } else {
        buffer = Buffer.from(data);
      }

      const detectedMime = detectMagicMime(buffer);
      return {
        buffer,
        mimeType: detectedMime || data.type || fallbackMimeType,
        fileName: fallbackFileName,
      };
    }

    throw createHttpError('The requested file is unavailable in storage.', 404, 'FILE_NOT_FOUND');
  },

  hasStoredFile(storagePath) {
    return Boolean(storagePath && memoryBlobStore.has(storagePath));
  },

  streamFileResponse(res, { buffer, mimeType, fileName, disposition = 'inline' }) {
    const safeName = String(fileName || 'document')
      .replace(/["\\\r\n]/g, '_')
      .slice(0, 200);
    const encodedName = encodeURIComponent(safeName);
    const mode = disposition === 'attachment' ? 'attachment' : 'inline';

    res.setHeader('Content-Type', mimeType || 'application/octet-stream');
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Content-Disposition', `${mode}; filename="${safeName}"; filename*=UTF-8''${encodedName}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=60');
    return res.status(200).send(buffer);
  },
};

module.exports = FileStorageService;
