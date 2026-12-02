const NoticeService = require('../services/noticeService');
const FileStorageService = require('../services/fileStorageService');

const NoticeController = {
  /** GET /api/notices or /api/announcements */
  async listNotices(req, res, next) {
    try {
      const result = await NoticeService.listNoticesForUser(req.user, {
        kind: req.query.kind,
        status: req.query.status,
        audience: req.query.audience,
        search: req.query.search || req.query.q,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/notices/:id */
  async getNotice(req, res, next) {
    try {
      const notice = await NoticeService.getNoticeForUser(req.user, req.params.id);
      res.json({ notice });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/notices (Secretary only — creates draft or publishes & delivers to audience) */
  async createNotice(req, res, next) {
    try {
      const { notice, delivery } = await NoticeService.createNotice(
        req.user,
        req.body || {},
        req.uploadedFile || req.file || null
      );
      res.status(201).json({
        message:
          notice.status === 'published'
            ? 'Notice published and delivered to target audience.'
            : 'Draft notice saved successfully.',
        notice,
        delivery,
      });
    } catch (err) {
      next(err);
    }
  },

  /** PUT /api/notices/:id (Secretary only) */
  async updateNotice(req, res, next) {
    try {
      const { notice, delivery } = await NoticeService.updateNotice(
        req.user,
        req.params.id,
        req.body || {},
        req.uploadedFile || req.file || null
      );
      res.json({
        message: 'Notice updated successfully.',
        notice,
        ...(delivery ? { delivery } : {}),
      });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/notices/:id/publish (Secretary only — publishes draft and triggers audience delivery) */
  async publishNotice(req, res, next) {
    try {
      const { notice, delivery } = await NoticeService.publishNotice(req.user, req.params.id);
      res.json({
        message: 'Notice published and delivered to target audience.',
        notice,
        delivery,
      });
    } catch (err) {
      next(err);
    }
  },

  /** POST /api/notices/:id/read (Authenticated recipient marks notice read) */
  async markNoticeRead(req, res, next) {
    try {
      const notice = await NoticeService.markNoticeRead(req.user, req.params.id);
      res.json({
        message: 'Notice marked as read.',
        notice,
      });
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/notices/:id/attachment/download */
  async downloadNoticeAttachment(req, res, next) {
    try {
      const file = await NoticeService.getNoticeAttachmentBinary(req.user, req.params.id);
      return FileStorageService.streamFileResponse(res, {
        buffer: file.buffer,
        mimeType: file.mimeType,
        fileName: file.fileName,
        disposition: 'attachment',
      });
    } catch (err) {
      next(err);
    }
  },

  /** GET /api/notices/:id/attachment/preview */
  async previewNoticeAttachment(req, res, next) {
    try {
      const file = await NoticeService.getNoticeAttachmentBinary(req.user, req.params.id);
      return FileStorageService.streamPreviewResponse(res, {
        buffer: file.buffer,
        mimeType: file.mimeType,
        fileName: file.fileName,
        raw: req.query.raw === 'true',
      });
    } catch (err) {
      next(err);
    }
  },

  /** DELETE /api/notices/:id (Secretary only) */
  async deleteNotice(req, res, next) {
    try {
      const removed = await NoticeService.deleteNotice(req.user, req.params.id);
      res.json({
        message: 'Notice deleted successfully.',
        deleted: true,
        notice: removed,
      });
    } catch (err) {
      next(err);
    }
  },
};

module.exports = NoticeController;
