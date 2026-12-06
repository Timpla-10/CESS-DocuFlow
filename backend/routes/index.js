const express = require('express');
const router = express.Router();
const authRoutes = require('./authRoutes');
const documentRoutes = require('./documentRoutes');
const workflowRouteRoutes = require('./workflowRouteRoutes');
const notificationRoutes = require('./notificationRoutes');
const DocumentController = require('../controllers/documentController');
const { verifyUser, requireAction, requireRole } = require('../middleware/authMiddleware');
const { ROLES } = require('../utils/roles');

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
router.post('/document-types/files', verifyUser, requireAction('manage_requirements'), DocumentController.uploadDocumentTypeFile);
router.get('/document-types/files/:fileId/download', verifyUser, DocumentController.downloadDocumentTypeFile);
router.post(
  '/syllabi/files',
  verifyUser,
  requireRole(ROLES.FACULTY, ROLES.CHAIRPERSON, ROLES.IDS_PRINCIPAL, ROLES.DEAN, ROLES.SECRETARY, ROLES.OVCAA, ROLES.VCAF, ROLES.OVCSAS, ROLES.CHANCELLOR),
  DocumentController.uploadSyllabusFile,
);
router.get('/directory/template', verifyUser, DocumentController.getSyllabusTemplate);
router.put('/directory/template', verifyUser, requireRole(ROLES.SECRETARY), DocumentController.updateSyllabusTemplate);
router.get('/document-types/:id', verifyUser, DocumentController.getDocumentType);
router.put('/document-types/:id', verifyUser, requireAction('manage_requirements'), DocumentController.updateDocumentType);
router.delete('/document-types/:id', verifyUser, requireAction('manage_requirements'), DocumentController.deleteDocumentType);
router.get('/document-types/:id/template', verifyUser, DocumentController.getDocumentTypeTemplate);
router.put('/document-types/:id/template', verifyUser, requireAction('manage_requirements'), DocumentController.replaceDocumentTypeTemplate);
router.get('/document-types/:id/requirements', verifyUser, DocumentController.getDocumentTypeRequirements);
router.post('/document-types/:id/requirements', verifyUser, requireAction('manage_requirements'), DocumentController.createDocumentTypeRequirement);
router.put('/document-types/:id/requirements/:formId', verifyUser, requireAction('manage_requirements'), DocumentController.updateDocumentTypeRequirement);
router.delete('/document-types/:id/requirements/:formId', verifyUser, requireAction('manage_requirements'), DocumentController.deleteDocumentTypeRequirement);

router.use('/auth', authRoutes);
router.use('/documents', documentRoutes);
router.use('/workflow/routes', workflowRouteRoutes);
router.use('/routes', workflowRouteRoutes);
router.use('/notifications', notificationRoutes);

module.exports = router;
