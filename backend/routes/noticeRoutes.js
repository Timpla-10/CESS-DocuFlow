const express = require('express');
const router = express.Router();
const NoticeController = require('../controllers/noticeController');
const { verifyUser, requireRole } = require('../middleware/authMiddleware');
const { optionalSingleFile } = require('../middleware/uploadMiddleware');
const { ROLES } = require('../utils/roles');

router.use(verifyUser);

router.get('/', NoticeController.listNotices);
router.post('/', requireRole(ROLES.SECRETARY), optionalSingleFile(['file', 'attachment']), NoticeController.createNotice);
router.get('/:id', NoticeController.getNotice);
router.put('/:id', requireRole(ROLES.SECRETARY), optionalSingleFile(['file', 'attachment']), NoticeController.updateNotice);
router.post('/:id/publish', requireRole(ROLES.SECRETARY), NoticeController.publishNotice);
router.post('/:id/read', NoticeController.markNoticeRead);
router.get('/:id/attachment/download', NoticeController.downloadNoticeAttachment);
router.get('/:id/attachment/preview', NoticeController.previewNoticeAttachment);
router.delete('/:id', requireRole(ROLES.SECRETARY), NoticeController.deleteNotice);

module.exports = router;
