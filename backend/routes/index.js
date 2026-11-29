const express = require('express');
const router = express.Router();
const authRoutes = require('./authRoutes');
const documentRoutes = require('./documentRoutes');
const workflowRouteRoutes = require('./workflowRouteRoutes');
const notificationRoutes = require('./notificationRoutes');
const directoryRoutes = require('./directoryRoutes');
const homepageRoutes = require('./homepageRoutes');
const followUpRuleRoutes = require('./followUpRuleRoutes');
const DocumentController = require('../controllers/documentController');
const DirectoryController = require('../controllers/directoryController');
const { verifyUser, requireAction } = require('../middleware/authMiddleware');

router.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'CESS-DocuFlow Backend API',
    ticket: 'PB-10 Browse Available Document Types & PB-11 Required Forms & PB-02 RBAC',
  });
});

// PB-10, PB-11 & PB-44: Alias /api/document-types for direct client access
router.get('/document-types', verifyUser, DocumentController.listDocumentTypes);
router.post('/document-types', verifyUser, requireAction('manage_requirements'), DocumentController.createDocumentType);
router.get('/document-types/:id', verifyUser, DocumentController.getDocumentType);
router.put('/document-types/:id', verifyUser, requireAction('manage_requirements'), DocumentController.updateDocumentType);
router.delete('/document-types/:id', verifyUser, requireAction('manage_requirements'), DocumentController.deleteDocumentType);
router.get('/document-types/:id/template', verifyUser, DocumentController.getDocumentTypeTemplate);
router.put('/document-types/:id/template', verifyUser, requireAction('manage_requirements'), DocumentController.replaceDocumentTypeTemplate);
router.get('/document-types/:id/requirements', verifyUser, DocumentController.getDocumentTypeRequirements);
router.post('/document-types/:id/requirements', verifyUser, requireAction('manage_requirements'), DocumentController.createDocumentTypeRequirement);
router.put('/document-types/:id/requirements/:formId', verifyUser, requireAction('manage_requirements'), DocumentController.updateDocumentTypeRequirement);
router.delete('/document-types/:id/requirements/:formId', verifyUser, requireAction('manage_requirements'), DocumentController.deleteDocumentTypeRequirement);

// PB WANMILYON: Alias /api/folders synchronized with /api/documents/folders and /api/document-types
router.get('/folders', verifyUser, DocumentController.listFolders);
router.post('/folders', verifyUser, requireAction('manage_requirements'), DocumentController.createFolder);
router.get('/folders/:id', verifyUser, DocumentController.getFolder);
router.put('/folders/:id', verifyUser, requireAction('manage_requirements'), DocumentController.updateFolder);
router.delete('/folders/:id', verifyUser, requireAction('manage_requirements'), DocumentController.deleteFolder);

router.use('/auth', authRoutes);
router.use('/documents', documentRoutes);
router.use('/workflow/routes', workflowRouteRoutes);
router.use('/routes', workflowRouteRoutes);
router.use('/notifications', notificationRoutes);
router.use('/directory', directoryRoutes);
// Alias /api/syllabi for frontend compatibility with app/src/lib/supabase.ts
router.get('/syllabi', verifyUser, DirectoryController.listSyllabi);
router.use('/homepage', homepageRoutes);
router.use('/follow-up-rules', followUpRuleRoutes);

module.exports = router;
