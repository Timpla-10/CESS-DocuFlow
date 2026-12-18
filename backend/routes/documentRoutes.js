const express = require('express');
const router = express.Router();
const DocumentController = require('../controllers/documentController');
const { verifyUser, requireAction, requireRole } = require('../middleware/authMiddleware');
const { optionalSingleFile } = require('../middleware/uploadMiddleware');
const { ROLES } = require('../utils/roles');

// All document routes require role verification
router.use(verifyUser);

// PB-10 & PB-44: Browse and manage document types (Role-filtered / Admin-managed)
router.get('/types', DocumentController.listDocumentTypes);
router.post('/types', requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.createDocumentType);
router.post('/types/files', requireAction('manage_requirements'), optionalSingleFile(['file', 'templateFile', 'template']), DocumentController.uploadDocumentTypeFile);
router.get('/types/files/:fileId/download', DocumentController.downloadDocumentTypeFile);
router.get('/types/files/:fileId/preview', DocumentController.previewDocumentTypeFile);
router.get('/types/:id', DocumentController.getDocumentType);
router.put('/types/:id', requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.updateDocumentType);
router.delete('/types/:id', requireAction('manage_requirements'), DocumentController.deleteDocumentType);

// PB-44 / REQ-REQT-9,10: Document Type Template upload, retrieval, binary download & inline preview
router.get('/types/:id/template', DocumentController.getDocumentTypeTemplate);
router.get('/types/:id/template/download', DocumentController.downloadDocumentTypeTemplate);
router.get('/types/:id/template/preview', DocumentController.previewDocumentTypeTemplate);
router.put('/types/:id/template', requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.replaceDocumentTypeTemplate);
router.post('/types/:id/template', requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.replaceDocumentTypeTemplate);

// PB-11: Show required forms, attachments, and source office
router.get('/types/:id/requirements', DocumentController.getDocumentTypeRequirements);
router.get('/types/:id/requirements/:formId/download', DocumentController.downloadDocumentTypeRequirement);
router.get('/types/:id/requirements/:formId/preview', DocumentController.previewDocumentTypeRequirement);
router.post('/types/:id/requirements', requireAction('manage_requirements'), DocumentController.createDocumentTypeRequirement);
router.put('/types/:id/requirements/:formId', requireAction('manage_requirements'), DocumentController.updateDocumentTypeRequirement);
router.delete('/types/:id/requirements/:formId', requireAction('manage_requirements'), DocumentController.deleteDocumentTypeRequirement);

// PB WANMILYON: Secretary-managed document folders synchronized with selectable Document Types & uploaded templates
// Mounted ABOVE /:id so Express never treats "folders" as a document UUID/ID
router.get('/folders', DocumentController.listFolders);
router.post('/folders', requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.createFolder);
router.get('/folders/:id', DocumentController.getFolder);
router.put('/folders/:id', requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.updateFolder);
router.patch('/folders/:id', requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.updateFolder);
router.delete('/folders/:id', requireAction('manage_requirements'), DocumentController.deleteFolder);
router.get('/folders/:id/template', DocumentController.getDocumentTypeTemplate);
router.get('/folders/:id/template/download', DocumentController.downloadDocumentTypeTemplate);
router.get('/folders/:id/template/preview', DocumentController.previewDocumentTypeTemplate);
router.post('/folders/:id/template', requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.replaceDocumentTypeTemplate);
router.put('/folders/:id/template', requireAction('manage_requirements'), optionalSingleFile(['templateFile', 'template', 'file']), DocumentController.replaceDocumentTypeTemplate);

// PB-02: Role-filtered document listing (Requester -> own, Reviewer -> routed, Secretary -> all)
router.get('/', DocumentController.listDocuments);

// Secretary Overview live card counters & Overdue / Aging monitor (Mounted ABOVE /:id)
router.get('/overview', DocumentController.getSecretaryOverview);
router.get('/overdue', DocumentController.getOverdueDocuments);

// PB-35: Central repository (grouped by type/category, distinct active vs archived views)
router.get('/repository', DocumentController.getRepository);
router.get('/archive', DocumentController.getArchive);
router.post('/archive-folder', requireRole(ROLES.SECRETARY, ROLES.DEAN), DocumentController.archiveFolderDocuments);

// PB-28 / SRS 3.11: Secretary Workflow Map & Live Office Counts (Mutually exclusive stages & offices)
router.get('/workflow-map', DocumentController.getWorkflowMap);

// PB-20 / SRS 3.11: Secretary Verification Queue & Workstation (Agreed states & exact counts)
router.get('/queues', DocumentController.getSecretaryQueues);

// PB-22 & PB-05 / PB-06: Notification preferences and notification log
router.get('/preferences', DocumentController.getNotificationPreference);
router.put('/preferences', DocumentController.updateNotificationPreference);
router.get('/notifications', DocumentController.getNotifications);

// PB-02 & PB-24: Role-verified single document retrieval with permitted office actions
router.get('/:id', DocumentController.getDocument);

// PB-24: Retrieve permitted actions for caller's office at current stage
router.get('/:id/actions', DocumentController.getPermittedActions);

// PB-19 / PB-22 / PB-26 / SRS 3.4 REQ-REC-4 & SRS 3.6: Processing history, return reason & versioned attachments
router.get('/:id/history', DocumentController.getDocumentHistory);

// PB-48 AC 2: History immutability guards (Ordinary users and callers cannot edit or delete history)
router.post('/:id/history', (req, res) => {
  res.status(403).json({ error: 'Forbidden: Document processing history is append-only and cannot be manually inserted.' });
});
router.put('/:id/history', (req, res) => {
  res.status(403).json({ error: 'Forbidden: Document processing history is immutable and cannot be modified.' });
});
router.delete('/:id/history', (req, res) => {
  res.status(403).json({ error: 'Forbidden: Document processing history is immutable and cannot be deleted.' });
});
router.put('/:id/history/:historyId', (req, res) => {
  res.status(403).json({ error: 'Forbidden: Document processing history is immutable and cannot be modified.' });
});
router.delete('/:id/history/:historyId', (req, res) => {
  res.status(403).json({ error: 'Forbidden: Document processing history is immutable and cannot be deleted.' });
});

// PB-25 / SRS 3.5: Inspect configured route, current step, and completed step history based on origin
router.get('/:id/route', DocumentController.getDocumentRoute);

// PB-02 & PB-10: Submit document (Requesters only: Student, CESS Faculty, IDS Faculty)
router.post('/', requireAction('submit_document'), DocumentController.submitDocument);

// PB-02 & PB-22: Completeness check (Secretary only, supports optional inline e-signature)
router.post('/:id/check', requireAction('check_requirements'), optionalSingleFile(['signature', 'file']), DocumentController.checkRequirements);

// PB-29 / SRS 3.9: Flag approved exception for expedited processing (Secretary / Reviewer)
router.post('/:id/flag-exception', DocumentController.flagException);

// PB-02, PB-22, PB-23 & PB-24: Record endorsement, approval, deferral, and office decision (Reviewers only, supports optional inline e-signature)
router.post('/:id/review', optionalSingleFile(['signature', 'file']), DocumentController.reviewDocument);
router.post('/:id/decision', optionalSingleFile(['signature', 'file']), DocumentController.reviewDocument);

// Dedicated role-based approve & defer endpoints (Department Chairperson, College Dean, OVCAF, OVCSAS, Chancellor)
router.post('/:id/approve', optionalSingleFile(['signature', 'file']), DocumentController.approveDocument);
router.post('/:id/defer', DocumentController.deferDocument);

// PB-22: Dedicated return endpoint with required reason (Assigned Reviewer or Secretary)
router.post('/:id/return', DocumentController.returnDocument);

// PB-23: Dedicated reject/disapprove endpoint with required reason (Permitted Reviewer or Secretary at their stage)
router.post('/:id/reject', DocumentController.rejectDocument);

// PB-23: Approved reopen path for rejected documents (College Secretary or College Dean only)
router.post('/:id/reopen', DocumentController.reopenDocument);

// PB-33: Mark processed document ready for release (College Secretary only, supports optional e-signature)
router.post('/:id/ready', requireAction('mark_ready'), optionalSingleFile(['signature', 'file']), DocumentController.markReady);

// PB-33: Record document release to requester (College Secretary only, supports optional e-signature)
router.post('/:id/release', requireAction('release_document'), optionalSingleFile(['signature', 'file']), DocumentController.recordRelease);

// PB-35: Archive document record into the central archive vault (College Secretary only)
router.post('/:id/archive', requireAction('archive_document'), DocumentController.archiveDocument);

// PB-18 / REQ-SUB-7: Prevent editing while in process; edit allowed only when Returned
router.put('/:id', DocumentController.editDocument);

// PB-18 / REQ-SUB-8: Resubmit returned document with new revision
router.post('/:id/resubmit', requireAction('resubmit_document'), DocumentController.resubmitDocument);

// Official E-Signatures attached to document routing decisions & faculty requester signatory
router.get('/:id/signatory', DocumentController.getDocumentSignatory);
router.get('/:id/signatures', DocumentController.getDocumentSignatures);
router.post('/:id/signatures', optionalSingleFile(['signature', 'file', 'image']), DocumentController.addDocumentSignature);
router.get('/:id/signatures/:signatureId/preview', DocumentController.previewDocumentSignature);

// PB-49 / PB-37: Real document file upload, authorized download, and inline preview
router.get('/:id/attachments', DocumentController.getDocumentAttachments);
router.get('/:id/attachments/:attachmentId', DocumentController.getAttachmentById);
router.get('/:id/attachments/:attachmentId/download', DocumentController.downloadAttachment);
router.get('/:id/attachments/:attachmentId/preview', DocumentController.previewAttachment);
router.post('/:id/attachments', optionalSingleFile(['file', 'attachment', 'document']), DocumentController.addAttachment);

// PB-48 AC 3: Records and files are not hard-deleted (Soft-delete / archive guard)
router.delete('/:id', DocumentController.deleteDocument);

module.exports = router;
