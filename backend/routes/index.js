const express = require('express');
const router = express.Router();
const authRoutes = require('./authRoutes');
const documentRoutes = require('./documentRoutes');
const workflowRouteRoutes = require('./workflowRouteRoutes');
const notificationRoutes = require('./notificationRoutes');
const directoryRoutes = require('./directoryRoutes');
const homepageRoutes = require('./homepageRoutes');
const followUpRuleRoutes = require('./followUpRuleRoutes');
const fileRoutes = require('./fileRoutes');
const noticeRoutes = require('./noticeRoutes');
const consultationRoutes = require('./consultationRoutes');
const serviceFeedbackRoutes = require('./serviceFeedbackRoutes');
const facultyProfileRoutes = require('./facultyProfileRoutes');
const DocumentController = require('../controllers/documentController');
const DirectoryController = require('../controllers/directoryController');
const { verifyUser, requireAction } = require('../middleware/authMiddleware');
const { optionalSingleFile } = require('../middleware/uploadMiddleware');

router.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'CESS-DocuFlow Backend API',
    ticket: 'PB-10 Browse Available Document Types & PB-11 Required Forms & PB-02 RBAC',
  });
});

// PB-10, PB-11 & PB-44: Alias /api/document-types for direct client access
router.get('/document-types', verifyUser, DocumentController.listDocumentTypes);
router.post('/document-types', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.createDocumentType);
router.post('/document-types/files', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['file', 'templateFile', 'template']), DocumentController.uploadDocumentTypeFile);
router.get('/document-types/files/:fileId/download', verifyUser, DocumentController.downloadDocumentTypeFile);
router.get('/document-types/files/:fileId/preview', verifyUser, DocumentController.previewDocumentTypeFile);
router.get('/document-types/:id', verifyUser, DocumentController.getDocumentType);
router.put('/document-types/:id', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.updateDocumentType);
router.delete('/document-types/:id', verifyUser, requireAction('manage_requirements'), DocumentController.deleteDocumentType);
router.get('/document-types/:id/template', verifyUser, DocumentController.getDocumentTypeTemplate);
router.get('/document-types/:id/template/download', verifyUser, DocumentController.downloadDocumentTypeTemplate);
router.get('/document-types/:id/template/preview', verifyUser, DocumentController.previewDocumentTypeTemplate);
router.put('/document-types/:id/template', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.replaceDocumentTypeTemplate);
router.post('/document-types/:id/template', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.replaceDocumentTypeTemplate);
router.get('/document-types/:id/requirements', verifyUser, DocumentController.getDocumentTypeRequirements);
router.get('/document-types/:id/requirements/:formId/download', verifyUser, DocumentController.downloadDocumentTypeRequirement);
router.get('/document-types/:id/requirements/:formId/preview', verifyUser, DocumentController.previewDocumentTypeRequirement);
router.post('/document-types/:id/requirements', verifyUser, requireAction('manage_requirements'), DocumentController.createDocumentTypeRequirement);
router.put('/document-types/:id/requirements/:formId', verifyUser, requireAction('manage_requirements'), DocumentController.updateDocumentTypeRequirement);
router.delete('/document-types/:id/requirements/:formId', verifyUser, requireAction('manage_requirements'), DocumentController.deleteDocumentTypeRequirement);

// PB WANMILYON: Alias /api/folders synchronized with /api/documents/folders and /api/document-types
router.get('/folders', verifyUser, DocumentController.listFolders);
router.post('/folders', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.createFolder);
router.get('/folders/:id', verifyUser, DocumentController.getFolder);
router.put('/folders/:id', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.updateFolder);
router.patch('/folders/:id', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.updateFolder);
router.delete('/folders/:id', verifyUser, requireAction('manage_requirements'), DocumentController.deleteFolder);
router.get('/folders/:id/template', verifyUser, DocumentController.getDocumentTypeTemplate);
router.get('/folders/:id/template/download', verifyUser, DocumentController.downloadDocumentTypeTemplate);
router.get('/folders/:id/template/preview', verifyUser, DocumentController.previewDocumentTypeTemplate);
router.post('/folders/:id/template', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.replaceDocumentTypeTemplate);
router.put('/folders/:id/template', verifyUser, requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.replaceDocumentTypeTemplate);

router.use('/auth', authRoutes);
router.use('/documents', documentRoutes);
router.use('/files', fileRoutes);
router.use('/notices', noticeRoutes);
router.use('/announcements', noticeRoutes);
router.use('/workflow/routes', workflowRouteRoutes);
router.use('/routes', workflowRouteRoutes);
router.use('/notifications', notificationRoutes);
router.use('/directory', directoryRoutes);
// Alias /api/syllabi for frontend compatibility with app/src/lib/supabase.ts
router.get('/syllabi', verifyUser, DirectoryController.listSyllabi);
router.use('/homepage', homepageRoutes);
router.use('/follow-up-rules', followUpRuleRoutes);
router.use('/consultations', consultationRoutes);
router.use('/service-feedback', serviceFeedbackRoutes);
router.use('/feedback', serviceFeedbackRoutes);
router.use('/faculty-profiles', facultyProfileRoutes);

module.exports = router;
