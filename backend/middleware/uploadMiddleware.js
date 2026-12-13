const multer = require('multer');
const { MAX_DOCUMENT_BYTES } = require('../services/fileStorageService');

const MAX_MULTI_FILES_DEFAULT = 10;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_DOCUMENT_BYTES,
    files: 5,
  },
});

function handleMulterError(err, maxFiles) {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      const limitErr = new Error('Uploaded file exceeds the maximum allowed size limit of 20 MB.');
      limitErr.status = 413;
      limitErr.code = 'FILE_TOO_LARGE';
      return limitErr;
    }
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
      const countErr = new Error(
        `Too many files uploaded or unexpected file field. Maximum ${maxFiles} file(s) allowed per request.`
      );
      countErr.status = 400;
      countErr.code = 'TOO_MANY_FILES';
      return countErr;
    }
    const uploadErr = new Error(`File upload error: ${err.message}`);
    uploadErr.status = 400;
    uploadErr.code = 'UPLOAD_ERROR';
    return uploadErr;
  }
  return err;
}

/**
 * Wraps multer so routes seamlessly accept EITHER `multipart/form-data` (real binary upload)
 * OR standard `application/json` (base64 / metadata), with clean 400/413 error handling.
 */
function optionalSingleFile(fieldNames = ['file']) {
  const fields = (Array.isArray(fieldNames) ? fieldNames : [fieldNames]).map((name) => ({
    name,
    maxCount: 1,
  }));
  const middleware = upload.fields(fields);

  return (req, res, next) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.startsWith('multipart/form-data')) {
      return next();
    }

    middleware(req, res, (err) => {
      if (err) {
        return next(handleMulterError(err, 1));
      }

      if (req.files && typeof req.files === 'object') {
        for (const f of fields) {
          const arr = req.files[f.name];
          if (Array.isArray(arr) && arr.length > 0) {
            req.uploadedFile = arr[0];
            if (!req.file) req.file = arr[0];
            break;
          }
        }
      }
      return next();
    });
  };
}

/**
 * Wraps multer to accept zero, one, or multiple files via `multipart/form-data`
 * (or passes through `application/json` untouched).
 * Populates `req.uploadedFiles` (array) and preserves `req.uploadedFile` / `req.file`
 * pointing to the first file for backward compatibility.
 */
function optionalMultipleFiles(
  fieldNames = ['files', 'attachments', 'file', 'attachment'],
  maxFiles = MAX_MULTI_FILES_DEFAULT
) {
  const safeMax = Math.max(1, Math.min(20, Number(maxFiles) || MAX_MULTI_FILES_DEFAULT));
  const multiUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_DOCUMENT_BYTES,
      files: safeMax,
    },
  });

  const names = Array.isArray(fieldNames) ? fieldNames : [fieldNames];
  const fields = names.map((name) => ({ name, maxCount: safeMax }));
  const middleware = multiUpload.fields(fields);

  return (req, res, next) => {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (!contentType.startsWith('multipart/form-data')) {
      return next();
    }

    middleware(req, res, (err) => {
      if (err) {
        return next(handleMulterError(err, safeMax));
      }

      const collected = [];
      if (req.files && typeof req.files === 'object') {
        for (const name of names) {
          const arr = req.files[name];
          if (Array.isArray(arr) && arr.length > 0) {
            for (const item of arr) {
              collected.push(item);
            }
          }
        }
      }

      req.uploadedFiles = collected;
      if (collected.length > 0) {
        req.uploadedFile = collected[0];
        if (!req.file) req.file = collected[0];
      }
      return next();
    });
  };
}

module.exports = {
  optionalSingleFile,
  optionalMultipleFiles,
  MAX_MULTI_FILES_DEFAULT,
};
