const express = require('express');
const router = express.Router();
const NoticeController = require('../controllers/noticeController');
const { verifyUser, requireRole } = require('../middleware/authMiddleware');
const { optionalMultipleFiles } = require('../middleware/uploadMiddleware');
const { ROLES } = require('../utils/roles');

const NOTICE_ATTACHMENT_FIELDS = ['files', 'attachments', 'file', 'attachment'];
const MAX_NOTICE_FILES = 10;

router.use(verifyUser);

router.get('/', NoticeController.listNotices);
router.post(
  '/',
  requireRole(ROLES.SECRETARY, ROLES.DEAN),
  optionalMultipleFiles(NOTICE_ATTACHMENT_FIELDS, MAX_NOTICE_FILES),
  NoticeController.createNotice
);
router.get('/:id', NoticeController.getNotice);
router.put(
  '/:id',
  requireRole(ROLES.SECRETARY, ROLES.DEAN),
  optionalMultipleFiles(NOTICE_ATTACHMENT_FIELDS, MAX_NOTICE_FILES),
  NoticeController.updateNotice
);
router.post('/:id/publish', requireRole(ROLES.SECRETARY, ROLES.DEAN), NoticeController.publishNotice);
router.post('/:id/read', NoticeController.markNoticeRead);

// Multi-attachment management & per-attachment download/preview
router.post(
  '/:id/attachments',
  requireRole(ROLES.SECRETARY, ROLES.DEAN),
  optionalMultipleFiles(NOTICE_ATTACHMENT_FIELDS, MAX_NOTICE_FILES),
  NoticeController.addNoticeAttachments
);
router.delete(
  '/:id/attachments/:attachmentId',
  requireRole(ROLES.SECRETARY, ROLES.DEAN),
  NoticeController.removeNoticeAttachment
);
router.get('/:id/attachments/:attachmentId/download', NoticeController.downloadNoticeAttachment);
router.get('/:id/attachments/:attachmentId/preview', NoticeController.previewNoticeAttachment);

// Legacy single-attachment download/preview (defaults to first attachment or accepts ?attachmentId= / ?index=)
router.get('/:id/attachment/download', NoticeController.downloadNoticeAttachment);
router.get('/:id/attachment/preview', NoticeController.previewNoticeAttachment);

router.delete('/:id', requireRole(ROLES.SECRETARY, ROLES.DEAN), NoticeController.deleteNotice);

module.exports = router;
