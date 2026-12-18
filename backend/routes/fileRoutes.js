const express = require('express');
const router = express.Router();
const { verifyUser } = require('../middleware/authMiddleware');
const { optionalSingleFile } = require('../middleware/uploadMiddleware');
const FileController = require('../controllers/fileController');

router.use(verifyUser);

router.post('/upload', optionalSingleFile(['file', 'document', 'template', 'signature', 'attachment']), FileController.uploadFile);
router.post('/upload-url', FileController.createUploadUrl);

module.exports = router;
