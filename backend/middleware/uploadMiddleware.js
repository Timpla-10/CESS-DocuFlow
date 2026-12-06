const multer = require('multer');
const { MAX_DOCUMENT_BYTES } = require('../services/fileStorageService');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_DOCUMENT_BYTES,
    files: 5,
  },
});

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
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            const limitErr = new Error('Uploaded file exceeds the maximum allowed size limit of 20 MB.');
            limitErr.status = 413;
            limitErr.code = 'FILE_TOO_LARGE';
            return next(limitErr);
          }
          const uploadErr = new Error(`File upload error: ${err.message}`);
          uploadErr.status = 400;
          uploadErr.code = 'UPLOAD_ERROR';
          return next(uploadErr);
        }
        return next(err);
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

module.exports = {
  optionalSingleFile,
};
