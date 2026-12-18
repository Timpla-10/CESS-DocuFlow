const FileStorageService = require('../services/fileStorageService');

const FileController = {
  /**
   * POST /api/files/upload
   * Real authenticated file upload (multipart/form-data OR base64 JSON)
   * Categories: documents | templates | signatures | notices
   */
  async uploadFile(req, res, next) {
    try {
      const category = String(req.body?.category || 'documents').trim().toLowerCase();
      const scopeId = String(req.body?.scopeId || req.body?.documentId || req.user?.id || 'general');
      const kind = category === 'signatures' || req.body?.kind === 'signature' ? 'signature' : 'document';

      const incoming = FileStorageService.parseIncomingFile(
        req.uploadedFile || req.file || req.body,
        { defaultName: kind === 'signature' ? 'signature' : 'document', kind }
      );
      if (!incoming) {
        return res.status(400).json({
          error: 'No file provided. Upload a multipart file field ("file") or supply base64 fileData/fileBase64.',
        });
      }

      const stored = await FileStorageService.uploadFile({
        fileName: incoming.fileName,
        buffer: incoming.buffer,
        mimeType: incoming.mimeType,
        category,
        scopeId,
        kind,
      });

      const signedUrl = await FileStorageService.createSignedDownloadUrl(stored.storagePath);

      res.status(201).json({
        message: 'File uploaded and verified successfully.',
        file: {
          ...stored,
          fileUrl: stored.storagePath,
          signedUrl,
        },
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/files/upload-url
   * Generates a short-lived Supabase Storage signed upload URL for large files up to 20 MB
   * (bypasses Vercel Serverless 4.5 MB request body limit cleanly).
   */
  async createUploadUrl(req, res, next) {
    try {
      const fileName = req.body?.fileName || req.body?.file_name || req.body?.name;
      const mimeType = req.body?.mimeType || req.body?.file_type || req.body?.type || '';
      const category = String(req.body?.category || 'documents').trim().toLowerCase();
      const scopeId = String(req.body?.scopeId || req.body?.documentId || req.user?.id || 'general');
      const kind = category === 'signatures' || req.body?.kind === 'signature' ? 'signature' : 'document';

      if (!fileName) {
        return res.status(400).json({ error: 'fileName is required.' });
      }

      const signed = await FileStorageService.createSignedUploadUrl({
        fileName,
        mimeType,
        category,
        scopeId,
        kind,
      });

      res.status(201).json({
        message: 'Signed upload URL generated.',
        upload: signed,
      });
    } catch (err) {
      next(err);
    }
  },
};

module.exports = FileController;
