const crypto = require('crypto');
const path = require('path');
const mammoth = require('mammoth');
const { renderDocxBufferToFaithfulHtml } = require('../utils/docxHtmlRenderer');
const { embedSignatoriesIntoDocxBuffer } = require('../utils/docxBinarySigner');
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

function alignFileNameExtensionWithMime(fileName, mimeType = '') {
  const safe = String(fileName || 'document').trim() || 'document';
  const expectedExt = MIME_TO_EXT[String(mimeType || '').toLowerCase()];
  if (!expectedExt) return safe;
  const currentExt = path.extname(safe).toLowerCase();
  if (currentExt === expectedExt) return safe;
  if (expectedExt === '.jpg' && currentExt === '.jpeg') return safe;
  const stem = currentExt ? safe.slice(0, -currentExt.length) : safe;
  return `${stem || 'document'}${expectedExt}`;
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
  alignFileNameExtensionWithMime,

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

  isDocxFile(fileName = '', mimeType = '') {
    const ext = path.extname(String(fileName || '')).toLowerCase();
    const mime = String(mimeType || '').toLowerCase();
    return (
      ext === '.docx' ||
      mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      mime === 'application/docx'
    );
  },

  /**
   * Builds a genuine, strictly Microsoft Word-compliant OOXML `.docx` ZIP archive
   * using pure JS (CRC-32 + uncompressed stored entries — zero native deps).
   * Emits `[Content_Types].xml`, `_rels/.rels`, `word/_rels/document.xml.rels`,
   * `word/styles.xml`, `word/document.xml` (with valid `<w:pgSz>` / `<w:pgMar>`),
   * and valid MS-DOS ZIP dates (`0x0021` instead of invalid `0x0000`) so Desktop
   * Microsoft Word, LibreOffice, Google Docs, and `mammoth` open it cleanly.
   */
  buildValidDocxBuffer({
    title = 'MSU-Naawan CESS Official Document',
    subtitle = 'College of Education and Social Sciences — Mindanao State University at Naawan',
    sections = [],
  } = {}) {
    const xmlEscape = (text) =>
      String(text ?? '')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');

    const bodyParts = [];
    if (title) {
      bodyParts.push(
        `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t xml:space="preserve">${xmlEscape(title)}</w:t></w:r></w:p>`
      );
    }
    if (subtitle) {
      bodyParts.push(
        `<w:p><w:r><w:rPr><w:i/><w:color w:val="5B21B6"/></w:rPr><w:t xml:space="preserve">${xmlEscape(subtitle)}</w:t></w:r></w:p>`
      );
    }
    for (const sec of sections) {
      if (typeof sec === 'string') {
        bodyParts.push(`<w:p><w:r><w:t xml:space="preserve">${xmlEscape(sec)}</w:t></w:r></w:p>`);
      } else if (sec && typeof sec === 'object') {
        if (sec.heading) {
          bodyParts.push(
            `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="26"/></w:rPr><w:t xml:space="preserve">${xmlEscape(sec.heading)}</w:t></w:r></w:p>`
          );
        }
        const lines = Array.isArray(sec.lines) ? sec.lines : sec.body ? [sec.body] : [];
        for (const line of lines) {
          bodyParts.push(`<w:p><w:r><w:t xml:space="preserve">${xmlEscape(line)}</w:t></w:r></w:p>`);
        }
      }
    }

    const contentTypesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>';

    const relsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>';

    const docRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';

    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults>' +
      '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
      '</w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal">' +
      '<w:name w:val="Normal"/>' +
      '</w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1">' +
      '<w:name w:val="heading 1"/>' +
      '<w:basedOn w:val="Normal"/>' +
      '<w:pPr><w:keepNext/><w:spacing w:before="200" w:after="120"/></w:pPr>' +
      '<w:rPr><w:b/><w:color w:val="2E1065"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>' +
      '</w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading2">' +
      '<w:name w:val="heading 2"/>' +
      '<w:basedOn w:val="Normal"/>' +
      '<w:pPr><w:keepNext/><w:spacing w:before="180" w:after="80"/></w:pPr>' +
      '<w:rPr><w:b/><w:color w:val="3B0764"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>' +
      '</w:style>' +
      '</w:styles>';

    const documentXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<w:body>${bodyParts.join('')}` +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>';

    const entries = [
      { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
      { name: '_rels/.rels', data: Buffer.from(relsXml, 'utf8') },
      { name: 'word/_rels/document.xml.rels', data: Buffer.from(docRelsXml, 'utf8') },
      { name: 'word/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
      { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    ];

    // Standard IEEE 802.3 CRC-32 table
    const crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      crcTable[i] = c >>> 0;
    }
    const crc32 = (buf) => {
      let crc = 0xffffffff;
      for (let i = 0; i < buf.length; i += 1) {
        crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
      }
      return (crc ^ 0xffffffff) >>> 0;
    };

    // Valid MS-DOS modification timestamp (1980-01-01 00:00:00 -> date 0x0021, time 0x0000)
    // Avoids invalid month=0/day=0 (0x0000) which Desktop Microsoft Word rejects.
    const dosModTime = 0x0000;
    const dosModDate = 0x0021;
    const utf8Flag = 0x0800;

    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBuf = Buffer.from(entry.name, 'utf8');
      const dataBuf = entry.data;
      const checksum = crc32(dataBuf);

      const localHeader = Buffer.alloc(30);
      localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
      localHeader.writeUInt16LE(20, 4); // Version needed
      localHeader.writeUInt16LE(utf8Flag, 6); // Flags: UTF-8 encoding
      localHeader.writeUInt16LE(0, 8); // Compression: store
      localHeader.writeUInt16LE(dosModTime, 10); // Mod time
      localHeader.writeUInt16LE(dosModDate, 12); // Mod date (valid 0x0021)
      localHeader.writeUInt32LE(checksum, 14);
      localHeader.writeUInt32LE(dataBuf.length, 18);
      localHeader.writeUInt32LE(dataBuf.length, 22);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      localHeader.writeUInt16LE(0, 28);

      localChunks.push(localHeader, nameBuf, dataBuf);

      const centralHeader = Buffer.alloc(46);
      centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
      centralHeader.writeUInt16LE(20, 4);
      centralHeader.writeUInt16LE(20, 6);
      centralHeader.writeUInt16LE(utf8Flag, 8);
      centralHeader.writeUInt16LE(0, 10);
      centralHeader.writeUInt16LE(dosModTime, 12);
      centralHeader.writeUInt16LE(dosModDate, 14); // Mod date (valid 0x0021)
      centralHeader.writeUInt32LE(checksum, 16);
      centralHeader.writeUInt32LE(dataBuf.length, 20);
      centralHeader.writeUInt32LE(dataBuf.length, 24);
      centralHeader.writeUInt16LE(nameBuf.length, 28);
      centralHeader.writeUInt16LE(0, 30);
      centralHeader.writeUInt16LE(0, 32);
      centralHeader.writeUInt16LE(0, 34);
      centralHeader.writeUInt16LE(0, 36);
      centralHeader.writeUInt32LE(0, 38);
      centralHeader.writeUInt32LE(offset, 42);

      centralChunks.push(centralHeader, nameBuf);
      offset += localHeader.length + nameBuf.length + dataBuf.length;
    }

    const centralDirBuf = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDirBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localChunks, centralDirBuf, eocd]);
  },

  /**
   * Converts a `.docx` binary buffer to a self-contained, sanitized HTML preview document
   * so browsers & iframes can view Word documents directly without downloading `index.html`.
   * Uses the faithful OOXML renderer first (preserving landscape width, cropped headers/footers,
   * cell shadings, table column widths, nested tables, and numbering), falling back to `mammoth`.
   */
  async convertDocxBufferToSafeHtml(buffer, fileName = 'document.docx', options = {}) {
    try {
      const faithfulHtml = await renderDocxBufferToFaithfulHtml(buffer, fileName, options);
      if (faithfulHtml) {
        return faithfulHtml;
      }
    } catch {
      // Fall back to mammoth HTML conversion below
    }

    const escapeHtml = (str) =>
      String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const sanitizeHtmlFragment = (rawHtml) =>
      String(rawHtml || '')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<(iframe|object|embed|form|meta|link|base)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<(iframe|object|embed|form|meta|link|base)\b[^>]*\/?>/gi, '')
        .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript):[^"']*\2/gi, '$1="#"');

    let bodyHtml = '';
    try {
      const converted = await mammoth.convertToHtml({ buffer });
      bodyHtml = sanitizeHtmlFragment(converted?.value || '');
    } catch {
      bodyHtml = '';
    }

    if (!bodyHtml.trim()) {
      bodyHtml =
        '<p class="empty-note">This Word document could not be rendered inline. Please use the <strong>Download</strong> button to open the original file in Microsoft Word.</p>';
    }

    const safeTitle = escapeHtml(fileName || 'document.docx');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle} — Preview</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; padding: 24px 16px 48px; background: #f5f3ff; color: #1e1035; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; line-height: 1.6; }
    .sheet { max-width: 820px; margin: 0 auto; background: #ffffff; border: 1px solid #e9d5ff; border-radius: 12px; box-shadow: 0 8px 24px rgba(76, 40, 130, 0.08); overflow: hidden; }
    .sheet-header { background: #4c2882; color: #ffffff; padding: 14px 24px; font-size: 13px; font-weight: 600; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .sheet-badge { background: rgba(255,255,255,0.16); padding: 2px 10px; border-radius: 999px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; }
    .sheet-body { padding: 28px 36px; overflow-wrap: anywhere; }
    .sheet-body h1 { font-size: 1.45rem; margin: 0 0 0.75rem; color: #2e1065; }
    .sheet-body h2 { font-size: 1.15rem; margin: 1.25rem 0 0.5rem; color: #3b0764; border-bottom: 1px solid #f3e8ff; padding-bottom: 4px; }
    .sheet-body h3 { font-size: 1rem; margin: 1rem 0 0.4rem; color: #4c1d95; }
    .sheet-body p { margin: 0 0 0.75rem; }
    .sheet-body ul, .sheet-body ol { margin: 0 0 0.85rem; padding-left: 1.5rem; }
    .sheet-body table { width: 100%; border-collapse: collapse; margin: 1rem 0; font-size: 0.92rem; }
    .sheet-body th, .sheet-body td { border: 1px solid #d8b4fe; padding: 8px 10px; text-align: left; vertical-align: top; }
    .sheet-body th { background: #faf5ff; font-weight: 600; }
    .sheet-body img { max-width: 100%; height: auto; }
    .empty-note { color: #6b7280; font-style: italic; }
  </style>
</head>
<body>
  <article class="sheet">
    <header class="sheet-header">
      <span>${safeTitle}</span>
      <span class="sheet-badge">DOCX Preview</span>
    </header>
    <main class="sheet-body">${bodyHtml}</main>
  </article>
</body>
</html>`;
  },

  /**
   * Uploads a validated binary to an explicit storage path (e.g., `doctype-files/<fileId>/<fileName>`
   * or `official-syllabus-template/current/<fileName>`) so objects remain resolvable across Vercel cold starts.
   */
  async uploadFileAtExactPath({
    storagePath,
    fileName,
    buffer,
    mimeType = '',
    kind = 'document',
    clearFolderPrefix = null,
  }) {
    const verified = validateBinaryFile({ fileName, buffer, mimeType, kind });

    let storedInSupabase = false;
    const isPlaceholderHost = String(process.env.SUPABASE_URL || '').includes('placeholder.invalid');

    if (clearFolderPrefix) {
      for (const existingKey of Array.from(memoryBlobStore.keys())) {
        if (existingKey.startsWith(`${clearFolderPrefix}/`) && existingKey !== storagePath) {
          memoryBlobStore.delete(existingKey);
        }
      }
      if (!isPlaceholderHost && storageSupabaseClient?.storage?.from) {
        try {
          const { data: oldFiles } = await storageSupabaseClient.storage
            .from(STORAGE_BUCKET)
            .list(clearFolderPrefix);
          const pathsToRemove = (oldFiles || [])
            .map((item) => (item?.name ? `${clearFolderPrefix}/${item.name}` : null))
            .filter((p) => p && p !== storagePath);
          if (pathsToRemove.length > 0 && typeof storageSupabaseClient.storage.from(STORAGE_BUCKET).remove === 'function') {
            await storageSupabaseClient.storage.from(STORAGE_BUCKET).remove(pathsToRemove).catch(() => null);
          }
        } catch {
          // Best-effort cleanup of replaced files in folder
        }
      }
    }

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
      ext: verified.ext,
      mimeType: verified.mimeType,
      sizeBytes: verified.sizeBytes,
      sizeKb: verified.sizeKb,
      sha256: verified.sha256,
      storedInSupabase,
    };
  },

  /**
   * Lists stored objects inside a bucket folder prefix (checking memory fallback + Supabase Storage)
   * so files stored under `doctype-files/<fileId>/` or `official-syllabus-template/current/`
   * survive serverless cold starts without requiring an extra database table.
   */
  async listFilesInFolder(folderPrefix, { throwOnStorageError = false } = {}) {
    const prefix = String(folderPrefix || '').replace(/^\/+|\/+$/g, '');
    if (!prefix) return [];

    const results = [];
    const seen = new Set();

    for (const [key, entry] of memoryBlobStore.entries()) {
      if (key.startsWith(`${prefix}/`)) {
        const leaf = key.slice(prefix.length + 1);
        if (!leaf || leaf.includes('/')) continue;
        seen.add(key);
        results.push({
          storagePath: key,
          fileName: entry.fileName || leaf,
          mimeType: entry.mimeType || EXT_TO_MIME[path.extname(leaf).toLowerCase()] || 'application/octet-stream',
          sizeBytes: entry.buffer?.length || 0,
          updatedAt: entry.uploadedAt || null,
        });
      }
    }

    const isPlaceholderHost = String(process.env.SUPABASE_URL || '').includes('placeholder.invalid');
    if (!isPlaceholderHost && storageSupabaseClient?.storage?.from) {
      try {
        const bucketApi = storageSupabaseClient.storage.from(STORAGE_BUCKET);
        if (typeof bucketApi.list === 'function') {
          const { data, error } = await bucketApi.list(prefix, {
            limit: 20,
            sortBy: { column: 'updated_at', order: 'desc' },
          });
          if (error) {
            if (throwOnStorageError) throw error;
          } else if (Array.isArray(data)) {
            for (const item of data) {
              if (!item?.name || item.name === '.emptyFolderPlaceholder') continue;
              const storagePath = `${prefix}/${item.name}`;
              if (seen.has(storagePath)) continue;
              seen.add(storagePath);
              const ext = path.extname(item.name).toLowerCase();
              results.push({
                storagePath,
                fileName: item.name,
                mimeType: item.metadata?.mimetype || EXT_TO_MIME[ext] || 'application/octet-stream',
                sizeBytes: Number(item.metadata?.size || 0),
                updatedAt: item.updated_at || item.created_at || null,
              });
            }
          }
        }
      } catch (err) {
        if (throwOnStorageError) throw err;
        // Ignore listing failure and return any memory fallback items
      }
    }

    results.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return results;
  },

  /**
   * Vercel-safe replacement for local-disk `folderFileService.js`.
   * Stores uploaded document-type templates & requirement files in Supabase Storage
   * under `doctype-files/<fileId>/<safeFileName>`.
   */
  async uploadDocumentTypeFile({ fileName, buffer, mimeType = '', kind = 'requirement', uploadedBy = null }) {
    const safeDisplayName = sanitizeDisplayFileName(fileName);
    const ext = path.extname(safeDisplayName).toLowerCase();
    const allowedByKind =
      kind === 'template'
        ? new Set(['.pdf', '.doc', '.docx'])
        : ALLOWED_DOCUMENT_EXTENSIONS;

    if (!allowedByKind.has(ext)) {
      const expected = kind === 'template' ? '.pdf, .doc, or .docx' : '.pdf, .doc, .docx, .jpg, .png, or .webp';
      throw createHttpError(
        `Unsupported file format '${ext || 'unknown'}'. Allowed formats: ${expected}.`,
        400,
        'UNSUPPORTED_FILE_TYPE'
      );
    }

    const fileId = crypto.randomUUID();
    const safeLeaf = sanitizeStorageSegment(safeDisplayName, `document${ext}`);
    const storagePath = `doctype-files/${fileId}/${safeLeaf}`;
    const stored = await this.uploadFileAtExactPath({
      storagePath,
      fileName: safeDisplayName,
      buffer,
      mimeType,
      kind: 'document',
    });

    return {
      fileId,
      fileName: stored.fileName,
      ext: stored.ext,
      mimeType: stored.mimeType,
      sizeBytes: stored.sizeBytes,
      sizeKb: stored.sizeKb,
      kind: kind === 'template' ? 'template' : 'requirement',
      storagePath: stored.storagePath,
      uploadedBy: uploadedBy || null,
      uploadedAt: new Date().toISOString(),
      fileUrl: `/api/document-types/files/${fileId}/download`,
      downloadUrl: `/api/document-types/files/${fileId}/download`,
      previewUrl: `/api/document-types/files/${fileId}/preview`,
    };
  },

  /**
   * Resolves a file uploaded via `POST /api/document-types/files` by its UUID across cold starts.
   */
  async resolveDocumentTypeFile(fileId) {
    if (!/^[a-f0-9-]{36}$/i.test(String(fileId || ''))) {
      return null;
    }
    const items = await this.listFilesInFolder(`doctype-files/${fileId}`);
    if (!items.length) return null;
    const target = items[0];
    const downloaded = await this.downloadFile(target.storagePath, {
      fallbackFileName: target.fileName,
      fallbackMimeType: target.mimeType,
    });
    return {
      fileId,
      storagePath: target.storagePath,
      fileName: downloaded.fileName || target.fileName,
      mimeType: downloaded.mimeType || target.mimeType,
      buffer: downloaded.buffer,
    };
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

  /**
   * Streams inline preview for any supported document:
   * - `.docx` -> converts to sanitized read-only HTML via `mammoth` so browsers & iframes display it directly
   * - PDF / PNG / JPG / WEBP / DOC (or `?raw=true`) -> streams inline binary directly
   */
  async streamPreviewResponse(
    res,
    {
      buffer,
      mimeType,
      fileName,
      raw = false,
      preparedBy = null,
      officialSignatories = null,
      interactiveSignRole = null,
    }
  ) {
    const isDocx = this.isDocxFile(fileName, mimeType);
    const hasPersonalizedSignatories = Boolean(
      preparedBy ||
        interactiveSignRole ||
        (Array.isArray(officialSignatories) &&
          officialSignatories.some((s) => s && s.status === 'signed'))
    );

    if (!raw && isDocx) {
      const html = await this.convertDocxBufferToSafeHtml(buffer, fileName, {
        preparedBy,
        officialSignatories,
        interactiveSignRole,
      });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Security-Policy',
        interactiveSignRole
          ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline';"
          : "default-src 'none'; style-src 'unsafe-inline'; img-src data:;"
      );
      res.setHeader('Cache-Control', hasPersonalizedSignatories ? 'private, no-store' : 'private, max-age=60');
      return res.status(200).send(html);
    }

    let outputBuffer = buffer;
    if (isDocx && hasPersonalizedSignatories) {
      outputBuffer = await embedSignatoriesIntoDocxBuffer(buffer, {
        preparedBy,
        officialSignatories,
      });
      res.setHeader('Cache-Control', 'private, no-store');
    }

    return this.streamFileResponse(res, {
      buffer: outputBuffer,
      mimeType,
      fileName,
      disposition: 'inline',
    });
  },
};

module.exports = FileStorageService;
