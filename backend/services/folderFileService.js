const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STORAGE_DIR = path.resolve(__dirname, '../uploads/folder-files');
const META_STORE_PATH = path.join(STORAGE_DIR, '_doctype-metadata.json');
const SYLLABUS_TEMPLATE_PATH = path.join(STORAGE_DIR, '_syllabus-template.json');
const MAX_BYTES = 20 * 1024 * 1024; // 20 MB

const ALLOWED_EXTS = {
  template: new Set(['.doc', '.docx']),
  requirement: new Set(['.pdf', '.doc', '.docx']),
  syllabus: new Set(['.pdf', '.doc', '.docx']),
};

const MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

function ensureStorageDir() {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true });
  }
}

function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName || '').trim()).replace(/[\r\n"\\]/g, '_');
  return base || 'document';
}

function saveFolderFile({ fileName, contentBase64, kind = 'requirement', uploadedBy = null }) {
  ensureStorageDir();

  const cleanName = sanitizeFileName(fileName);
  const ext = path.extname(cleanName).toLowerCase();
  const allowed = ALLOWED_EXTS[kind] || ALLOWED_EXTS.requirement;

  if (!allowed.has(ext)) {
    const expected = kind === 'template' ? '.doc or .docx' : '.pdf, .doc, or .docx';
    const err = new Error(`Unsupported file format "${ext || 'unknown'}". Allowed formats: ${expected}.`);
    err.status = 400;
    throw err;
  }

  if (typeof contentBase64 !== 'string' || !contentBase64.trim()) {
    const err = new Error('File content is required.');
    err.status = 400;
    throw err;
  }

  // Strip optional data URI prefix
  const stripped = contentBase64.includes(',') ? contentBase64.slice(contentBase64.indexOf(',') + 1) : contentBase64;
  const buffer = Buffer.from(stripped, 'base64');

  if (!buffer.length) {
    const err = new Error('Uploaded file cannot be empty.');
    err.status = 400;
    throw err;
  }

  if (buffer.length > MAX_BYTES) {
    const err = new Error('Uploaded file exceeds the 20 MB maximum size limit.');
    err.status = 400;
    throw err;
  }

  const fileId = crypto.randomUUID();
  const storedFilePath = path.join(STORAGE_DIR, `${fileId}${ext}`);
  const metaPath = path.join(STORAGE_DIR, `${fileId}.meta.json`);
  const mimeType = MIME_BY_EXT[ext] || 'application/octet-stream';

  const meta = {
    fileId,
    fileName: cleanName,
    ext,
    mimeType,
    sizeBytes: buffer.length,
    kind,
    uploadedBy,
    uploadedAt: new Date().toISOString(),
  };

  fs.writeFileSync(storedFilePath, buffer);
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');

  return {
    ...meta,
    fileUrl: `/api/document-types/files/${fileId}/download`,
  };
}

function getFolderFile(fileId) {
  if (!/^[a-f0-9-]{36}$/i.test(String(fileId || ''))) {
    return null;
  }

  const metaPath = path.join(STORAGE_DIR, `${fileId}.meta.json`);
  if (!fs.existsSync(metaPath)) return null;

  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const filePath = path.join(STORAGE_DIR, `${fileId}${meta.ext}`);
  if (!fs.existsSync(filePath)) return null;

  return { meta, filePath };
}

function loadDocTypeMetadata() {
  try {
    if (!fs.existsSync(META_STORE_PATH)) {
      return { types: {}, forms: {} };
    }
    const parsed = JSON.parse(fs.readFileSync(META_STORE_PATH, 'utf8'));
    return {
      types: parsed && typeof parsed.types === 'object' ? parsed.types : {},
      forms: parsed && typeof parsed.forms === 'object' ? parsed.forms : {},
    };
  } catch {
    return { types: {}, forms: {} };
  }
}

function saveDocTypeMetadata(next) {
  try {
    ensureStorageDir();
    fs.writeFileSync(META_STORE_PATH, JSON.stringify(next, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to persist document type metadata:', err.message);
  }
}

function getSyllabusTemplate() {
  try {
    return JSON.parse(fs.readFileSync(SYLLABUS_TEMPLATE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function saveSyllabusTemplate(template) {
  ensureStorageDir();
  fs.writeFileSync(SYLLABUS_TEMPLATE_PATH, JSON.stringify(template, null, 2), 'utf8');
  return template;
}

module.exports = {
  saveFolderFile,
  getFolderFile,
  loadDocTypeMetadata,
  saveDocTypeMetadata,
  getSyllabusTemplate,
  saveSyllabusTemplate,
};
