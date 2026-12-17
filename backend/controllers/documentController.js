const AccessControlService = require('../services/accessControlService');
const DocumentTypeModel = require('../models/documentTypeModel');
const DocumentModel = require('../models/documentModel');
const FileStorageService = require('../services/fileStorageService');
const { resolveFacultyPreparedBy } = require('../utils/facultySignatory');
const { resolveDocumentOfficialSignatories } = require('../utils/officialSignatories');
const { ALLOWED_OFFICIAL_SIGNATORY_ROLES } = require('../utils/officialSignatoryRules');
const { embedSignatoriesIntoDocxBuffer } = require('../utils/docxBinarySigner');
const { ROLES } = require('../utils/roles');

async function resolveDocumentFacultyPreparedBy(doc) {
  if (!doc) return null;
  const requester = doc.requester || null;
  const requesterId = doc.requester_id || doc.requesterId || requester?.id || requester?.user_id || null;
  const requesterEmail = doc.requester_email || doc.requesterEmail || requester?.email || null;
  const requesterName = doc.requester_name || doc.requesterName || requester?.name || '';
  const roleHint = doc.requester_role || doc.requesterRole || requester?.role || null;

  return resolveFacultyPreparedBy({
    userId: requesterId,
    email: requesterEmail,
    fallbackName: requesterName,
    roleHint,
    requireFacultyRole: true,
  });
}

function assertUserCanAccessDocType(user, owningType) {
  if (!user || !owningType) return;
  if (user.role !== ROLES.STUDENT && user.role !== ROLES.FACULTY) return;

  const expectedAudience = user.role === ROLES.STUDENT ? 'student' : 'faculty';
  const targetAud = String(
    owningType.configured_audience || owningType.target_audience || owningType.audience || 'all'
  ).toLowerCase();

  if (
    owningType.hasExplicitAudience !== false &&
    targetAud &&
    targetAud !== 'both' &&
    targetAud !== 'all' &&
    targetAud !== expectedAudience
  ) {
    const err = new Error(
      'Forbidden: You do not have permission to access attachments for this document audience.'
    );
    err.status = 403;
    throw err;
  }

  if (
    user.origin &&
    owningType.origin &&
    owningType.origin !== 'ALL' &&
    user.origin !== 'ALL' &&
    owningType.origin !== user.origin
  ) {
    const err = new Error('Forbidden: This attachment belongs to a different academic unit.');
    err.status = 403;
    throw err;
  }
}

async function verifyDocumentTypeFileAccess(user, fileId) {
  let owner = null;
  try {
    owner = await DocumentTypeModel.findOwnerByFileId(fileId);
  } catch {
    return null;
  }
  if (owner?.docType) {
    assertUserCanAccessDocType(user, owner.docType);
  }
  return owner;
}

function paginateArray(items = [], query = {}) {
  const total = items.length;
  const rawPage = query?.page;
  const rawLimit = query?.limit ?? query?.pageSize;
  const hasPagination =
    (rawPage !== undefined && rawPage !== null && String(rawPage).trim() !== '') ||
    (rawLimit !== undefined && rawLimit !== null && String(rawLimit).trim() !== '');

  if (!hasPagination) {
    return {
      items,
      count: total,
      total,
      pagination: null,
    };
  }

  const parsedLimit = Number(rawLimit);
  const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1
    ? Math.min(100, Math.floor(parsedLimit))
    : 15;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const parsedPage = Number(rawPage);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1
    ? Math.min(totalPages, Math.floor(parsedPage))
    : 1;
  const start = (page - 1) * limit;
  const sliced = items.slice(start, start + limit);

  return {
    items: sliced,
    count: sliced.length,
    total,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    },
  };
}

const DocumentController = {
  /**
   * GET /api/documents/types or GET /api/document-types
   * PB-10 & PB-44: Browse available document types filtered by authenticated user's role and origin
   */
  async listDocumentTypes(req, res, next) {
    try {
      const includeInactive = req.query.includeInactive === 'true' || req.query.all === 'true';
      let types = await DocumentTypeModel.findEligibleForRole(req.user.role, req.user.origin, { includeInactive });
      const searchRaw = req.query.search || req.query.q;
      if (searchRaw && String(searchRaw).trim()) {
        const q = String(searchRaw).trim().toLowerCase();
        types = types.filter((t) =>
          [t.name, t.type_name, t.description, t.summary, t.category, t.origin, t.audience]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(q)
        );
      }
      const paged = paginateArray(types, req.query);
      res.json({
        role: req.user.role,
        origin: req.user.origin,
        roleLabel: req.user.roleLabel,
        count: paged.count,
        total: paged.total,
        pagination: paged.pagination,
        documentTypes: paged.items,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/types or POST /api/document-types
   * PB-44 / REQ-REQT-1: Admin (College Secretary) adds a new document type (supports multipart template file)
   */
  async createDocumentType(req, res, next) {
    try {
      const created = await DocumentTypeModel.createDocumentType(req.body, {
        actor: req.user,
        uploadedFile: req.uploadedFile || req.file || null,
      });
      res.status(201).json({
        message: 'Document type created successfully.',
        documentType: created,
        folder: DocumentTypeModel.toFolderRecord(created, req.user),
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PUT /api/documents/types/:id or PUT /api/document-types/:id
   * PB-44 / REQ-REQT-1: Admin (College Secretary) updates an existing document type
   */
  async updateDocumentType(req, res, next) {
    try {
      const updated = await DocumentTypeModel.updateDocumentType(req.params.id, req.body, {
        uploadedFile: req.uploadedFile || req.file || null,
      });
      if (!updated) {
        return res.status(404).json({ error: 'Document type not found.' });
      }
      res.json({
        message: 'Document type updated successfully.',
        documentType: updated,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * DELETE /api/documents/types/:id or DELETE /api/document-types/:id
   * PB-44 / REQ-REQT-1: Admin (College Secretary) disables/deactivates a document type
   * Soft-deactivates so existing requests remain intact
   */
  async deleteDocumentType(req, res, next) {
    try {
      const deactivated = await DocumentTypeModel.deleteDocumentType(req.params.id);
      if (!deactivated) {
        return res.status(404).json({ error: 'Document type not found.' });
      }
      res.json({
        message: 'Document type successfully deactivated. Existing requests remain intact.',
        documentType: deactivated,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PUT/POST /api/documents/types/:id/template or /api/documents/folders/:id/template
   * PB-44 / REQ-REQT-10: Admin replaces downloadable form template (URL, base64, or multipart file upload)
   */
  async replaceDocumentTypeTemplate(req, res, next) {
    try {
      const templateUrl = req.body?.template_url || req.body?.templateUrl || null;
      const uploadedFile = req.uploadedFile || req.file || null;
      const hasBase64 = Boolean(
        req.body?.templateBase64 ||
        req.body?.templateDataUrl ||
        req.body?.templateFile ||
        req.body?.fileBase64 ||
        req.body?.dataUrl
      );
      if (!templateUrl && !uploadedFile && !hasBase64) {
        return res.status(400).json({ error: 'A template file or template_url is required.' });
      }
      const updated = await DocumentTypeModel.replaceTemplate(
        req.params.id,
        templateUrl,
        req.body?.formId || null,
        {
          uploadedFile,
          payload: req.body || {},
          templateName: req.body?.templateName || req.body?.template_name || null,
        }
      );
      res.json({
        message: 'Document template updated successfully.',
        documentType: updated,
        folder: DocumentTypeModel.toFolderRecord(updated, req.user),
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/types/:id/template or GET /api/document-types/:id/template
   * PB-44 / REQ-REQT-9: Retrieve active blank template metadata & download/preview links
   */
  async getDocumentTypeTemplate(req, res, next) {
    try {
      const docType = await DocumentTypeModel.findById(req.params.id);
      if (!docType) {
        return res.status(404).json({ error: 'Document type not found.' });
      }
      res.json({
        docTypeId: docType.doc_type_id,
        name: docType.name,
        templateName: docType.templateName || null,
        templateMimeType: docType.templateMimeType || null,
        templateUrl: docType.template_url,
        template_url: docType.template_url,
        downloadUrl: docType.templateDownloadUrl,
        previewUrl: docType.templatePreviewUrl,
        hasStoredTemplate: Boolean(docType.hasStoredTemplate),
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/document-types/:id/template/download (and /folders/:id/template/download)
   * Streams actual uploaded blank template file for requesters and Secretary
   */
  async downloadDocumentTypeTemplate(req, res, next) {
    try {
      const file = await DocumentTypeModel.getTemplateBinary(req.params.id);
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

  /**
   * POST /api/document-types/files or POST /api/documents/types/files
   * Vercel-safe Supabase Storage upload for folder templates, syllabus templates & required form files.
   * Accepts either JSON (`{ fileName, mimeType, contentBase64, kind }`) or multipart/form-data.
   */
  async uploadDocumentTypeFile(req, res, next) {
    try {
      const uploaded = req.uploadedFile || req.file || null;
      const incoming = FileStorageService.parseIncomingFile(uploaded || req.body || {}, {
        defaultName: req.body?.fileName || 'document',
        kind: 'document',
      });
      if (!incoming) {
        return res.status(400).json({
          error: 'A file payload (multipart file or contentBase64) is required.',
        });
      }

      const kind = req.body?.kind === 'template' ? 'template' : 'requirement';
      const saved = await FileStorageService.uploadDocumentTypeFile({
        fileName: req.body?.fileName || incoming.fileName,
        buffer: incoming.buffer,
        mimeType: req.body?.mimeType || incoming.mimeType,
        kind,
        uploadedBy: req.user?.id || null,
      });

      res.status(201).json(saved);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/document-types/files/:fileId/download
   * Authenticated & role-checked binary download for uploaded template / requirement files.
   * Gracefully falls back to a strict Microsoft Word-valid starter `.docx` when an older
   * pre-Storage UUID is still linked to an active document type or required form.
   */
  async downloadDocumentTypeFile(req, res, next) {
    try {
      const owner = await verifyDocumentTypeFileAccess(req.user, req.params.fileId);
      const record = await FileStorageService.resolveDocumentTypeFile(req.params.fileId);
      if (record) {
        return FileStorageService.streamFileResponse(res, {
          buffer: record.buffer,
          mimeType: record.mimeType,
          fileName: FileStorageService.alignFileNameExtensionWithMime(record.fileName, record.mimeType),
          disposition: 'attachment',
        });
      }

      if (owner?.docType && owner.docType.is_active !== false) {
        const starter = DocumentTypeModel.buildStarterTemplateBinary(owner.docType, owner.requirement);
        return FileStorageService.streamFileResponse(res, {
          buffer: starter.buffer,
          mimeType: starter.mimeType,
          fileName: starter.fileName,
          disposition: 'attachment',
        });
      }

      return res.status(404).json({ error: 'Requested attachment was not found.' });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/document-types/files/:fileId/preview
   * Authenticated inline preview (converts `.docx` to clean sanitized HTML; streams PDF/images inline).
   */
  async previewDocumentTypeFile(req, res, next) {
    try {
      const owner = await verifyDocumentTypeFileAccess(req.user, req.params.fileId);
      const record = await FileStorageService.resolveDocumentTypeFile(req.params.fileId);
      if (record) {
        return FileStorageService.streamPreviewResponse(res, {
          buffer: record.buffer,
          mimeType: record.mimeType,
          fileName: FileStorageService.alignFileNameExtensionWithMime(record.fileName, record.mimeType),
          raw: req.query.raw === 'true',
        });
      }

      if (owner?.docType && owner.docType.is_active !== false) {
        const starter = DocumentTypeModel.buildStarterTemplateBinary(owner.docType, owner.requirement);
        return FileStorageService.streamPreviewResponse(res, {
          buffer: starter.buffer,
          mimeType: starter.mimeType,
          fileName: starter.fileName,
          raw: req.query.raw === 'true',
        });
      }

      return res.status(404).json({ error: 'Requested attachment was not found.' });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/document-types/:id/template/preview (and /folders/:id/template/preview)
   * Streams inline preview of uploaded blank template file for requesters and Secretary (renders `.docx` as HTML)
   */
  async previewDocumentTypeTemplate(req, res, next) {
    try {
      const file = await DocumentTypeModel.getTemplateBinary(req.params.id);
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

  /**
   * GET /api/documents/types/:id
   * PB-10: Single document type details with required forms and templates (PB-11, PB-12)
   */
  async getDocumentType(req, res, next) {
    try {
      const docType = await DocumentTypeModel.findById(req.params.id);
      if (!docType) {
        return res.status(404).json({ error: 'Document type not found.' });
      }
      res.json({ documentType: docType });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/document-types/:id/requirements or GET /api/documents/types/:id/requirements
   * PB-11: Shows required forms, attachments, and source office
   */
  async getDocumentTypeRequirements(req, res, next) {
    try {
      const requirements = await DocumentTypeModel.getRequirementsByDocTypeId(req.params.id);
      if (!requirements) {
        return res.status(404).json({ error: 'Document type not found.' });
      }
      res.json({
        docTypeId: req.params.id,
        count: requirements.length,
        requirements,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/document-types/:id/requirements/:formId/download
   * Streams the requirement's uploaded blank form file or a strict Microsoft Word-valid
   * `.docx` blank starter form tailored to that specific requirement.
   */
  async downloadDocumentTypeRequirement(req, res, next) {
    try {
      const file = await DocumentTypeModel.getRequirementTemplateBinary(
        req.params.id,
        req.params.formId
      );
      assertUserCanAccessDocType(req.user, file.docType);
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

  /**
   * GET /api/document-types/:id/requirements/:formId/preview
   * Streams inline preview for a specific required form's blank copy.
   */
  async previewDocumentTypeRequirement(req, res, next) {
    try {
      const file = await DocumentTypeModel.getRequirementTemplateBinary(
        req.params.id,
        req.params.formId
      );
      assertUserCanAccessDocType(req.user, file.docType);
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

  /**
   * POST /api/document-types/:id/requirements
   * PB-11 / REQ-REQT-1: Secretary/Admin adds a required form
   */
  async createDocumentTypeRequirement(req, res, next) {
    try {
      const created = await DocumentTypeModel.createRequirement(req.params.id, req.body);
      res.status(201).json({ requirement: created });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PUT /api/document-types/:id/requirements/:formId
   * PB-11 / REQ-REQT-1: Secretary/Admin updates a required form
   */
  async updateDocumentTypeRequirement(req, res, next) {
    try {
      const updated = await DocumentTypeModel.updateRequirement(req.params.formId, req.body);
      if (!updated) {
        return res.status(404).json({ error: 'Requirement not found.' });
      }
      res.json({ requirement: updated });
    } catch (err) {
      next(err);
    }
  },

  /**
   * DELETE /api/document-types/:id/requirements/:formId
   * PB-11 / REQ-REQT-1: Secretary/Admin removes a required form
   */
  async deleteDocumentTypeRequirement(req, res, next) {
    try {
      const deleted = await DocumentTypeModel.deleteRequirement(req.params.formId);
      if (!deleted) {
        return res.status(404).json({ error: 'Requirement not found.' });
      }
      res.json({
        message: 'Requirement successfully removed.',
        requirement: deleted,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/folders or GET /api/folders
   * PB WANMILYON: List document folders backed by the canonical document_type catalog
   */
  async listFolders(req, res, next) {
    try {
      const includeInactive = req.query.includeInactive === 'true' || req.query.all === 'true';
      let folders = await DocumentTypeModel.listFolders(req.user, {
        includeInactive,
        origin: req.query.origin,
        audience: req.query.audience,
        category: req.query.category,
      });
      const searchRaw = req.query.search || req.query.q;
      if (searchRaw && String(searchRaw).trim()) {
        const q = String(searchRaw).trim().toLowerCase();
        folders = folders.filter((f) =>
          [f.name, f.description, f.purpose, f.category, f.origin, f.audience]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(q)
        );
      }
      const paged = paginateArray(folders, req.query);
      res.json({
        role: req.user.role,
        origin: req.user.origin,
        roleLabel: req.user.roleLabel,
        count: paged.count,
        total: paged.total,
        pagination: paged.pagination,
        folders: paged.items,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/folders/:id or GET /api/folders/:id
   * PB WANMILYON: Retrieve a single folder and its synchronized document type record
   */
  async getFolder(req, res, next) {
    try {
      const result = await DocumentTypeModel.getFolderById(req.params.id);
      if (!result) {
        return res.status(404).json({ error: 'Document folder not found.' });
      }
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/folders or POST /api/folders
   * PB WANMILYON: College Secretary creates a folder (with optional uploaded template file & required forms)
   * that immediately appears in requester Document Type choices
   */
  async createFolder(req, res, next) {
    try {
      const { folder, documentType } = await DocumentTypeModel.createFolder(req.body, req.user, {
        uploadedFile: req.uploadedFile || req.file || null,
      });
      res.status(201).json({
        message: 'Document folder created and added to available document types.',
        folder,
        documentType,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PUT /api/documents/folders/:id or PUT /api/folders/:id
   * PB WANMILYON: College Secretary updates/renames a folder (and optional template file) and immediately syncs Document Type choices
   */
  async updateFolder(req, res, next) {
    try {
      const result = await DocumentTypeModel.updateFolder(req.params.id, req.body, req.user, {
        uploadedFile: req.uploadedFile || req.file || null,
      });
      if (!result) {
        return res.status(404).json({ error: 'Document folder not found.' });
      }
      res.json({
        message: 'Document folder updated successfully.',
        folder: result.folder,
        documentType: result.documentType,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * DELETE /api/documents/folders/:id or DELETE /api/folders/:id
   * PB WANMILYON: College Secretary soft-deactivates a folder, hiding it from new request choices
   * while keeping existing submitted documents intact
   */
  async deleteFolder(req, res, next) {
    try {
      const result = await DocumentTypeModel.deleteFolder(req.params.id, req.user);
      if (!result) {
        return res.status(404).json({ error: 'Document folder not found.' });
      }
      res.json({
        message: 'Document folder deactivated and removed from active request choices. Existing requests remain intact.',
        deleted: true,
        folder: result.folder,
        documentType: result.documentType,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents
   * PB-02: Returns only documents visible to the authenticated user's role:
   * - Student / CESS Faculty / IDS Faculty -> own requests only
   * - Reviewers (Chairperson, IDS Principal, Dean, OVCAA, VCAF, Chancellor) -> routed records only
   * - Secretary -> all records
   * PB-20: Supports ?queue= filtering (awaiting_verification, in_review, ready_for_release, returned, rejected, ids_handoff)
   */
  async listDocuments(req, res, next) {
    try {
      const filters = {
        queue: req.query.queue,
        stage: req.query.stage,
        office: req.query.office,
        officeId: req.query.officeId,
        overdue: req.query.overdue,
        origin: req.query.origin,
        sort: req.query.sort,
        priority: req.query.priority,
        is_expedited: req.query.is_expedited || req.query.expedited,
        view: req.query.view,
        archived: req.query.archived,
        docTypeId: req.query.docTypeId || req.query.typeId || req.query.doc_type_id,
        category: req.query.category || req.query.type || req.query.typeName,
        status: req.query.status,
        search: req.query.search || req.query.q,
        dateFrom: req.query.dateFrom,
        dateTo: req.query.dateTo,
        includeEmpty: req.query.includeEmpty,
      };

      if (req.query.groupBy || req.query.group_by) {
        const repo = await AccessControlService.getRepository(req.user, {
          ...filters,
          groupBy: req.query.groupBy || req.query.group_by,
          view: filters.view || 'all',
        });
        return res.json({
          viewer: repo.viewer,
          count: repo.documents.length,
          view: repo.view,
          groupBy: repo.groupBy,
          summary: repo.summary,
          categories: repo.categories,
          groups: repo.groups,
          documents: repo.documents,
        });
      }

      const docs = await AccessControlService.getVisibleDocumentsForUser(req.user, filters);
      res.json({
        viewer: {
          id: req.user.id,
          name: req.user.name,
          role: req.user.role,
          origin: req.user.origin,
          roleLabel: req.user.roleLabel,
        },
        count: docs.length,
        documents: docs,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/repository
   * PB-35: Central repository grouped by type/category with distinct active & archived views
   */
  async getRepository(req, res, next) {
    try {
      const repo = await AccessControlService.getRepository(req.user, {
        view: req.query.view || 'active',
        groupBy: req.query.groupBy || req.query.group_by || 'type',
        origin: req.query.origin,
        status: req.query.status,
        stage: req.query.stage,
        office: req.query.office,
        officeId: req.query.officeId,
        priority: req.query.priority,
        is_expedited: req.query.is_expedited || req.query.expedited,
        docTypeId: req.query.docTypeId || req.query.typeId || req.query.doc_type_id,
        category: req.query.category || req.query.type || req.query.typeName,
        search: req.query.search || req.query.q,
        dateFrom: req.query.dateFrom,
        dateTo: req.query.dateTo,
        sort: req.query.sort,
        includeEmpty: req.query.includeEmpty,
      });
      res.json(repo);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/archive
   * PB-35: Distinct archived repository view (Released, Rejected, Archived)
   */
  async getArchive(req, res, next) {
    try {
      const repo = await AccessControlService.getRepository(req.user, {
        view: 'archived',
        groupBy: req.query.groupBy || req.query.group_by || 'type',
        origin: req.query.origin,
        status: req.query.status,
        docTypeId: req.query.docTypeId || req.query.typeId || req.query.doc_type_id,
        category: req.query.category || req.query.type || req.query.typeName,
        search: req.query.search || req.query.q,
        dateFrom: req.query.dateFrom,
        dateTo: req.query.dateTo,
        sort: req.query.sort || 'newest',
        includeEmpty: req.query.includeEmpty,
      });
      res.json(repo);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/overview
   * Live Secretary Overview card counters, workflow map, and aging/overdue document monitor
   */
  async getSecretaryOverview(req, res, next) {
    try {
      const overview = await AccessControlService.getSecretaryOverview(req.user);
      res.json({
        viewer: {
          id: req.user.id,
          name: req.user.name,
          role: req.user.role,
          origin: req.user.origin,
          roleLabel: req.user.roleLabel,
        },
        ...overview,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/overdue
   * Live overdue & aging document detector and monitor
   */
  async getOverdueDocuments(req, res, next) {
    try {
      const result = await AccessControlService.getOverdueDocuments(req.user, {
        origin: req.query.origin,
        office: req.query.office,
        includeAging: req.query.includeAging,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/workflow-map
   * PB-28: Secretary Workflow Map & Live Office Counts (SRS 3.11)
   */
  async getWorkflowMap(req, res, next) {
    try {
      const mapData = await AccessControlService.getWorkflowMap(req.user);
      res.json({
        viewer: {
          id: req.user.id,
          name: req.user.name,
          role: req.user.role,
          origin: req.user.origin,
          roleLabel: req.user.roleLabel,
        },
        ...mapData,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/queues
   * PB-20: Returns Secretary Workstation Queues categorized into 6 agreed states with exact counts
   */
  async getSecretaryQueues(req, res, next) {
    try {
      const queuesData = await AccessControlService.getSecretaryQueues(req.user);
      res.json({
        viewer: {
          id: req.user.id,
          name: req.user.name,
          role: req.user.role,
          origin: req.user.origin,
          roleLabel: req.user.roleLabel,
        },
        ...queuesData,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/preferences
   * PB-22 & PB-05: Get current user's notification preferences
   */
  async getNotificationPreference(req, res, next) {
    try {
      const pref = await AccessControlService.getNotificationPreference(req.user);
      res.json({ preference: pref });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PUT /api/documents/preferences
   * PB-22 & PB-05: Update current user's notification preferences
   */
  async updateNotificationPreference(req, res, next) {
    try {
      const pref = await AccessControlService.updateNotificationPreference(req.user, req.body);
      res.json({ preference: pref });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/notifications
   * PB-22 & PB-06: List notifications for current user
   */
  async getNotifications(req, res, next) {
    try {
      const notifications = await AccessControlService.getNotifications(
        req.user,
        req.query.documentId || null
      );
      res.json({
        count: notifications.length,
        notifications,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id
   * PB-02 & PB-24: Enforces role-based view permission and includes office-permitted actions
   */
  async getDocument(req, res, next) {
    try {
      const doc = await AccessControlService.getDocumentByIdForUser(req.user, req.params.id);
      res.json({
        document: doc,
        metadata: doc.metadata || null,
        attachments: doc.attachments || [],
        history: doc.history || [],
        signatures: doc.signatures || [],
        permittedActions: doc.permittedActions || [],
        permittedOptions: doc.permittedOptions || [],
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/actions
   * PB-24: Returns only the permitted actions for the caller's office on this document
   */
  async getPermittedActions(req, res, next) {
    try {
      const result = await AccessControlService.getPermittedActionsForDocument(
        req.user,
        req.params.id
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents
   * PB-02 & PB-10: Submit new document request with role eligibility check
   */
  async submitDocument(req, res, next) {
    try {
      const created = await AccessControlService.submitDocument(req.user, req.body);
      res.status(201).json({ document: created });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/check
   * PB-02 & PB-22: Completeness check (Secretary only)
   */
  async checkRequirements(req, res, next) {
    try {
      const updated = await AccessControlService.checkRequirements(
        req.user,
        req.params.id,
        { ...(req.body || {}), _uploadedSignature: req.uploadedFile || req.file || null }
      );
      res.json({
        document: updated,
        notification: updated?.notification || null,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/flag-exception
   * PB-29 / SRS 3.9: Flag approved exception for expedited processing
   */
  async flagException(req, res, next) {
    try {
      const updated = await AccessControlService.flagDocumentException(
        req.user,
        req.params.id,
        req.body
      );
      res.json({
        message: 'Approved exception flagged successfully. Document prioritized in queue.',
        document: updated,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/review & POST /api/documents/:id/decision
   * PB-02, PB-22, PB-23 & PB-24: Record endorsement, approval, and office decision (Assigned Reviewer only)
   */
  async reviewDocument(req, res, next) {
    try {
      const updated = await AccessControlService.reviewDocument(
        req.user,
        req.params.id,
        { ...(req.body || {}), _uploadedSignature: req.uploadedFile || req.file || null }
      );
      res.json({
        document: updated,
        decision: updated?.recordedDecision || updated?.lastDecision || null,
        signature: updated?.recordedSignature || null,
        notification: updated?.notification || null,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/approve
   * Role-based document approval (Department Chairperson, College Dean, OVCAF, OVCSAS, Chancellor)
   * Routes automatically to the next designated workflow stage without skipping stages.
   */
  async approveDocument(req, res, next) {
    try {
      const updated = await AccessControlService.approveDocument(
        req.user,
        req.params.id,
        { ...(req.body || {}), _uploadedSignature: req.uploadedFile || req.file || null }
      );
      res.json({
        message: 'Document approved and routed to the next stage.',
        document: updated,
        decision: updated?.recordedDecision || updated?.lastDecision || null,
        signature: updated?.recordedSignature || null,
        notification: updated?.notification || null,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/defer
   * Role-based document deferral with required reason (Department Chairperson, College Dean, OVCAF, OVCSAS)
   */
  async deferDocument(req, res, next) {
    try {
      const updated = await AccessControlService.deferDocument(
        req.user,
        req.params.id,
        req.body || {}
      );
      res.json({
        message: 'Document deferred successfully.',
        document: updated,
        decision: updated?.recordedDecision || updated?.lastDecision || null,
        notification: updated?.notification || null,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/return
   * PB-22: Return a request with required reason (Assigned Reviewer or Secretary)
   */
  async returnDocument(req, res, next) {
    try {
      const updated = await AccessControlService.returnDocument(
        req.user,
        req.params.id,
        req.body
      );
      res.json({
        document: updated,
        notification: updated?.notification || null,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/reject
   * PB-23: Reject/disapprove a request with required reason (Permitted Reviewer or Secretary at their stage)
   */
  async rejectDocument(req, res, next) {
    try {
      const updated = await AccessControlService.rejectDocument(
        req.user,
        req.params.id,
        req.body
      );
      res.json({
        document: updated,
        notification: updated?.notification || null,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/reopen
   * PB-23: Approved reopen path for a rejected document (College Secretary or College Dean only)
   */
  async reopenDocument(req, res, next) {
    try {
      const reopened = await AccessControlService.reopenDocument(
        req.user,
        req.params.id,
        req.body
      );
      res.json({ document: reopened });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/ready
   * PB-33: Mark a processed document ready for release (College Secretary only)
   */
  async markReady(req, res, next) {
    try {
      const updated = await AccessControlService.markReady(
        req.user,
        req.params.id,
        { ...(req.body || {}), _uploadedSignature: req.uploadedFile || req.file || null }
      );
      res.json({
        message: 'Document successfully marked ready for release.',
        document: updated,
        signature: updated?.recordedSignature || null,
        notification: updated?.notification || null,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/release
   * PB-33: Record document release to requester (College Secretary only)
   */
  async recordRelease(req, res, next) {
    try {
      const updated = await AccessControlService.recordRelease(
        req.user,
        req.params.id,
        { ...(req.body || {}), _uploadedSignature: req.uploadedFile || req.file || null }
      );
      res.json({
        message: 'Document release successfully recorded.',
        document: updated,
        releaseInfo: updated?.releaseInfo || null,
        notification: updated?.notification || null,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/archive-folder
   * Bulk-archive all non-archived documents inside selected document-type folder(s) (Secretary or Dean)
   */
  async archiveFolderDocuments(req, res, next) {
    try {
      const result = await AccessControlService.archiveFolderDocuments(req.user, req.body || {});
      res.json({
        message:
          result.archivedCount > 0
            ? `Archived ${result.archivedCount} document(s) into the central archive vault.`
            : 'No unarchived documents matched the selected folder(s).',
        ...result,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/archive
   * PB-35: Archive a document record into the central archive vault (Secretary only)
   */
  async archiveDocument(req, res, next) {
    try {
      const archived = await AccessControlService.archiveDocument(
        req.user,
        req.params.id,
        req.body
      );
      res.json({
        message: 'Document archived in central repository.',
        document: archived,
        archiveInfo: archived?.archiveInfo || null,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * PUT /api/documents/:id
   * PB-18 / REQ-SUB-7: Prevent editing while request is in process.
   * Only allowed when current_status === 'Returned'.
   */
  async editDocument(req, res, next) {
    try {
      const updated = await AccessControlService.editDocument(
        req.user,
        req.params.id,
        req.body
      );
      res.json({ document: updated });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/resubmit
   * PB-18 / REQ-SUB-8: Resubmit returned document with new revision and corrected files.
   */
  async resubmitDocument(req, res, next) {
    try {
      const resubmitted = await AccessControlService.resubmitDocument(
        req.user,
        req.params.id,
        req.body
      );
      res.json({ document: resubmitted });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/history
   * PB-19 / PB-22 / SRS 3.6: Get complete processing history, return reason & versioned attachments
   */
  async getDocumentHistory(req, res, next) {
    try {
      const historyData = await AccessControlService.getDocumentHistory(
        req.user,
        req.params.id
      );
      if (!historyData) {
        return res.status(404).json({ error: 'Document not found or access denied.' });
      }
      res.json(historyData);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/route
   * PB-25 / SRS 3.5: Inspect configured route, current step, and completed steps based on origin
   */
  async getDocumentRoute(req, res, next) {
    try {
      const routeData = await AccessControlService.getDocumentRoute(
        req.user,
        req.params.id
      );
      res.json(routeData);
    } catch (err) {
      next(err);
    }
  },
  /**
   * DELETE /api/documents/:id
   * PB-48 AC 3: Permanent hard deletion is blocked; records and files are preserved via soft-delete / archive
   */
  async deleteDocument(req, res, next) {
    try {
      const isHard = req.query.hard === 'true' || req.body?.hard === true;
      if (isHard) {
        return res.status(403).json({
          error: 'Forbidden: Permanent deletion of document records and files is prohibited. Records must be preserved for audit trail and compliance (PB-48).',
        });
      }
      await DocumentModel.softDelete(req.params.id);
      res.json({
        message: 'Document successfully archived. Audit trail and file attachments remain preserved.',
        documentId: req.params.id,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/attachments
   * PB-49 AC 2 / PB-37: Direct URL access & unauthorized file access protection
   */
  async getDocumentAttachments(req, res, next) {
    try {
      const data = await AccessControlService.getDocumentAttachments(
        req.user,
        req.params.id
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/attachments/:attachmentId
   * PB-49 AC 2 / PB-37: Direct access to single attachment metadata with authorization check
   */
  async getAttachmentById(req, res, next) {
    try {
      const data = await AccessControlService.getAttachmentById(
        req.user,
        req.params.id,
        req.params.attachmentId
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/signatures
   * List official e-signatures attached to a document
   */
  async getDocumentSignatures(req, res, next) {
    try {
      const data = await AccessControlService.getDocumentSignatures(req.user, req.params.id);
      res.json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/signatures
   * Apply or upload an official e-signature image onto a document
   */
  async addDocumentSignature(req, res, next) {
    try {
      const data = await AccessControlService.addDocumentSignature(
        req.user,
        req.params.id,
        req.body || {},
        req.uploadedFile || req.file || null
      );
      res.status(201).json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/signatures/:signatureId/preview
   * Stream authorized e-signature image inline
   */
  async previewDocumentSignature(req, res, next) {
    try {
      const file = await AccessControlService.getSignatureBinary(
        req.user,
        req.params.id,
        req.params.signatureId
      );
      return FileStorageService.streamFileResponse(res, {
        buffer: file.buffer,
        mimeType: file.mimeType,
        fileName: file.fileName,
        disposition: 'inline',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/attachments/:attachmentId/download
   * PB-49 AC 2 / PB-37: Download attachment with authorization and private URL security.
   * Streams binary file bytes when `?stream=true` or non-JSON `Accept`; returns signed URL metadata JSON otherwise.
   */
  async downloadAttachment(req, res, next) {
    try {
      const wantStream =
        req.query.stream === 'true' ||
        req.query.raw === 'true' ||
        req.query.download === '1';

      if (wantStream) {
        const file = await AccessControlService.getAttachmentBinary(
          req.user,
          req.params.id,
          req.params.attachmentId
        );
        let outputBuffer = file.buffer;
        if (FileStorageService.isDocxFile(file.fileName, file.mimeType)) {
          const [preparedBy, officialData] = await Promise.all([
            resolveDocumentFacultyPreparedBy(file.document),
            resolveDocumentOfficialSignatories(file.document, { docxBuffer: file.buffer }),
          ]);
          const hasSigned = Boolean(
            preparedBy ||
              (Array.isArray(officialData?.officialSignatories) &&
                officialData.officialSignatories.some((s) => s.status === 'signed'))
          );
          if (hasSigned) {
            outputBuffer = await embedSignatoriesIntoDocxBuffer(file.buffer, {
              preparedBy,
              officialSignatories: officialData.officialSignatories,
            });
            res.setHeader('Cache-Control', 'private, no-store');
          }
        }
        return FileStorageService.streamFileResponse(res, {
          buffer: outputBuffer,
          mimeType: file.mimeType,
          fileName: file.fileName,
          disposition: 'attachment',
        });
      }

      const data = await AccessControlService.getAttachmentDownload(
        req.user,
        req.params.id,
        req.params.attachmentId
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/signatory
   * Returns:
   *  - `preparedBy`: owning Faculty requester's name & Account Settings signature (or null for non-faculty)
   *  - `detectedSignatories`: which of `{ secretary, chairperson, dean }` have signatory slots detected
   *    in the submitted document (`.docx` scan with route fallback, strictly capped at Sec / Dept Chair / Dean)
   *  - `officialSignatories`: live signed/pending status + e-signature images for `{ secretary, chairperson, dean }`
   */
  async getDocumentSignatory(req, res, next) {
    try {
      const doc = await AccessControlService.getDocumentByIdForUser(req.user, req.params.id);
      const preparedBy = await resolveDocumentFacultyPreparedBy(doc);

      // Inspect the latest `.docx` attachment (if present & stored) to detect exact in-document signatory slots
      let docxBuffer = null;
      const attachments = Array.isArray(doc?.attachments)
        ? doc.attachments
        : Array.isArray(doc?.document_attachment)
        ? doc.document_attachment
        : [];
      const currentRev = Number(doc?.current_revision_no || doc?.revision || 1);
      const docxAtt =
        attachments.find(
          (a) =>
            Number(a?.revision_no || a?.revision || currentRev) === currentRev &&
            FileStorageService.isDocxFile(a?.file_name || a?.name, a?.file_type || a?.mimeType) &&
            (a?.storagePath || a?.storage_path)
        ) ||
        attachments.find(
          (a) =>
            FileStorageService.isDocxFile(a?.file_name || a?.name, a?.file_type || a?.mimeType) &&
            (a?.storagePath || a?.storage_path)
        );

      if (docxAtt) {
        try {
          const downloaded = await FileStorageService.downloadFile(
            docxAtt.storagePath || docxAtt.storage_path,
            {
              fallbackFileName: docxAtt.file_name || docxAtt.name,
              fallbackMimeType: docxAtt.file_type || docxAtt.mimeType,
            }
          );
          docxBuffer = downloaded?.buffer || null;
        } catch {
          docxBuffer = null;
        }
      }

      const { detectedSignatories, officialSignatories } =
        await resolveDocumentOfficialSignatories(doc, { docxBuffer });

      res.setHeader('Cache-Control', 'private, no-store');
      res.json({
        preparedBy: preparedBy || null,
        detectedSignatories,
        officialSignatories,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * GET /api/documents/:id/attachments/:attachmentId/preview
   * Authorized inline preview of uploaded PDF/DOC/DOCX/image document attachments (renders `.docx` as HTML).
   * - For Faculty-submitted documents, automatically injects the Faculty's Account Settings signature & printed name
   *   into the "Prepared by" section of rendered `.docx` previews.
   * - For any submitted document signed by College Secretary, Department Chairperson, and/or College Dean
   *   (strictly capped at these 3 offices), injects each signed official's e-signature, name & Date Signed into
   *   their detected signatory slot.
   */
  async previewAttachment(req, res, next) {
    try {
      const file = await AccessControlService.getAttachmentBinary(
        req.user,
        req.params.id,
        req.params.attachmentId
      );
      const isDocx = FileStorageService.isDocxFile(file.fileName, file.mimeType);
      const [preparedBy, officialData] = await Promise.all([
        resolveDocumentFacultyPreparedBy(file.document),
        resolveDocumentOfficialSignatories(file.document, {
          docxBuffer: isDocx ? file.buffer : null,
        }),
      ]);
      const callerRole = String(req.user?.role || '').trim().toLowerCase();
      const requestedInteractive = String(req.query.interactiveSign || '').trim().toLowerCase();
      const interactiveSignRole =
        requestedInteractive &&
        requestedInteractive === callerRole &&
        ALLOWED_OFFICIAL_SIGNATORY_ROLES.includes(callerRole)
          ? callerRole
          : null;

      return FileStorageService.streamPreviewResponse(res, {
        buffer: file.buffer,
        mimeType: file.mimeType,
        fileName: file.fileName,
        raw: req.query.raw === 'true',
        preparedBy,
        officialSignatories: officialData.officialSignatories,
        interactiveSignRole,
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * POST /api/documents/:id/attachments
   * PB-49 AC 2 & 3: Attach a file to an existing document (multipart/form-data OR base64 JSON OR signed storagePath)
   */
  async addAttachment(req, res, next) {
    try {
      const added = await AccessControlService.addAttachment(
        req.user,
        req.params.id,
        req.body || {},
        req.uploadedFile || req.file || null
      );
      res.status(201).json({
        message: 'Attachment successfully added.',
        attachment: added,
      });
    } catch (err) {
      next(err);
    }
  },
};

module.exports = DocumentController;
