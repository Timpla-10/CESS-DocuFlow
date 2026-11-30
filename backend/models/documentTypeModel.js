const supabase = require('../config/database');
const FileStorageService = require('../services/fileStorageService');
const { ROLES } = require('../utils/roles');

/**
 * Standard description / summary metadata for document types
 */
const DEFAULT_TYPE_DESCRIPTIONS = {
  1: 'Official completion form for removing an Incomplete (INC) academic grade within the prescribed 1-year residency.',
  2: 'Petition for change of matriculation, dropping an enrolled class, or adding an authorized subject section.',
  3: 'Official clearance and diploma application for graduating undergraduate students.',
  4: 'Official leave endorsement form for college faculty members endorsed by Department Chairperson and College Dean.',
  5: 'Official request for institutional travel, workshop attendance, or field visit endorsement for faculty personnel.',
  6: 'Comprehensive institutional clearance checklist for Integrated Developmental School students.',
};

const TYPE_DESCRIPTIONS = { ...DEFAULT_TYPE_DESCRIPTIONS };

/**
 * In-memory runtime fallback stores for custom folder/type metadata
 * Used seamlessly when extended columns are not yet migrated in Supabase
 */
const TYPE_AUDIENCES = {};
const TYPE_TEMPLATES = {};
const TYPE_TEMPLATE_NAMES = {};
const TYPE_TEMPLATE_MIMES = {};
const TYPE_TEMPLATE_STORAGE_PATHS = {};
const TYPE_CATEGORIES = {};
const TYPE_PURPOSES = {};
const TYPE_UPDATED_AT = {};
const TYPE_CREATED_BY = {};

function parseRequirementsInput(rawReqs) {
  if (!rawReqs) return [];
  let list = rawReqs;
  if (typeof list === 'string') {
    const trimmed = list.trim();
    if (!trimmed) return [];
    try {
      list = JSON.parse(trimmed);
    } catch {
      list = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    }
  }
  if (!Array.isArray(list)) return [];
  const normalized = [];
  for (const item of list) {
    if (typeof item === 'string') {
      const label = item.trim();
      if (label) {
        normalized.push({
          form_name: label,
          is_required: true,
          source_office: 'College Secretary',
          template_url: null,
        });
      }
    } else if (item && (item.form_name || item.label || item.name)) {
      normalized.push({
        form_name: String(item.form_name || item.label || item.name).trim(),
        is_required:
          item.is_required !== undefined
            ? Boolean(item.is_required)
            : Boolean(item.required ?? true),
        source_office: String(item.source_office || item.source || 'Not specified').trim(),
        template_url: item.template_url || item.templateUrl || null,
      });
    }
  }
  return normalized;
}

function extractIncomingTemplateFile(payload = {}, uploadedFile = null) {
  if (uploadedFile) {
    return FileStorageService.parseIncomingFile(uploadedFile, {
      defaultName: payload.templateName || payload.template_name || 'template',
      kind: 'document',
    });
  }
  const candidate = payload.templateFile || payload.template_file || null;
  if (candidate && typeof candidate === 'object') {
    return FileStorageService.parseIncomingFile(candidate, {
      defaultName: payload.templateName || payload.template_name || 'template',
      kind: 'document',
    });
  }
  const rawBase64 =
    payload.templateBase64 ||
    payload.template_base64 ||
    payload.templateDataUrl ||
    payload.template_data_url ||
    payload.fileBase64 ||
    payload.dataUrl ||
    null;
  if (rawBase64) {
    return FileStorageService.parseIncomingFile(
      {
        fileName: payload.templateName || payload.template_name || payload.fileName || payload.name || '',
        mimeType: payload.templateMimeType || payload.template_mime_type || payload.mimeType || '',
        fileBase64: rawBase64,
      },
      { defaultName: 'template', kind: 'document' }
    );
  }
  return null;
}

const STANDARD_FOLDER_CATEGORIES = new Set([
  'academic',
  'administrative',
  'accreditation',
  'financial',
  'general',
]);

/**
 * Standard checklist requirements for document types (REQ-REQT-1,2,7)
 */
const DEFAULT_REQUIREMENTS = {
  1: [
    { form_name: 'Official INC Completion Form', is_required: true, source_office: "Registrar's Office", template_url: '/templates/INC_Form_Template.pdf' },
    { form_name: 'Affidavit / Grade Slip Copy', is_required: true, source_office: "Registrar's Office", template_url: null },
    { form_name: 'Official Assessment Receipt', is_required: false, source_office: 'Cashier / Accounting', template_url: null },
  ],
  2: [
    { form_name: 'Adding/Dropping/Changing Form', is_required: true, source_office: "Registrar's Office", template_url: '/templates/Add_Drop_Form_Template.pdf' },
    { form_name: 'Instructor Endorsement Slip', is_required: true, source_office: 'Department Chairperson', template_url: null },
  ],
  3: [
    { form_name: 'Application for Graduation Form', is_required: true, source_office: 'College Secretary', template_url: '/templates/Graduation_Application_Template.pdf' },
    { form_name: 'Transcript of Records / Evaluation Copy', is_required: true, source_office: "Registrar's Office", template_url: null },
    { form_name: 'Birth Certificate (PSA copy)', is_required: true, source_office: 'Philippine Statistics Authority', template_url: null },
  ],
  4: [
    { form_name: 'Civil Service Form No. 6 (Application for Leave)', is_required: true, source_office: 'HRMO', template_url: '/templates/CSC_Form_6_Leave.pdf' },
    { form_name: 'Medical Certificate / Clearance (if sick leave > 5 days)', is_required: false, source_office: 'University Clinic', template_url: null },
  ],
  5: [
    { form_name: 'Travel Order Request Form', is_required: true, source_office: 'HRMO / College Secretary', template_url: '/templates/Travel_Order_Template.pdf' },
    { form_name: 'Official Invitation Letter or Training Memo', is_required: true, source_office: 'Organizing Agency / Host', template_url: null },
    { form_name: 'Detailed Activity Design (DAD)', is_required: false, source_office: 'College Secretary', template_url: null },
  ],
  6: [
    { form_name: 'IDS Student Clearance Form', is_required: true, source_office: 'IDS Principal Office', template_url: '/templates/IDS_Clearance_Template.pdf' },
    { form_name: 'Library Clearance Slip', is_required: true, source_office: 'Campus Library', template_url: null },
  ],
};

const SLUG_MAP = {
  'inc': 1,
  'add-drop': 2,
  'graduation': 3,
  'leave': 4,
  'travel-order': 5,
  'clearance': 6,
};

function createHttpError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function isMissingColumnError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '');
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    /column .* does not exist/i.test(msg) ||
    /could not find the .* column/i.test(msg)
  );
}

function escapeIlikePattern(value) {
  return String(value || '').replace(/[\\%_]/g, '\\$&');
}

function normalizeAudience(value, { strict = true } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return null;
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'student' || normalized === 'students') return 'student';
  if (normalized === 'faculty' || normalized === 'teacher' || normalized === 'teachers') return 'faculty';
  if (
    normalized === 'all' ||
    normalized === 'both' ||
    normalized === 'student_and_faculty' ||
    normalized === 'students_and_faculty'
  ) {
    return 'all';
  }
  if (!strict) return null;
  throw createHttpError(
    `Invalid audience '${value}'. Allowed values are 'student', 'faculty', or 'all'.`,
    400
  );
}

function normalizeOrigin(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return 'CESS';
  }
  const normalized = String(value).trim().toUpperCase();
  if (normalized === 'CESS' || normalized === 'IDS') {
    return normalized;
  }
  throw createHttpError(
    `Invalid origin '${value}'. Allowed values are 'CESS' or 'IDS'.`,
    400
  );
}

function normalizeCategory(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return 'general';
  }
  const trimmed = String(value).trim().slice(0, 50);
  const lower = trimmed.toLowerCase();
  return STANDARD_FOLDER_CATEGORIES.has(lower) ? lower : trimmed;
}

function normalizeProcessingDays(value, fallback = 3) {
  if (value === undefined || value === null || value === '') {
    return fallback;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
    throw createHttpError('standard_processing_days must be a positive integer.', 400);
  }
  return num;
}

function getAudienceForType(typeName = '') {
  const lower = typeName.toLowerCase();
  if (
    lower.includes('faculty') ||
    lower.includes('travel order') ||
    lower.includes('teaching load') ||
    lower.includes('service record') ||
    lower.includes('ipcr')
  ) {
    return 'faculty';
  }
  return 'student';
}

function normalizeRequirement(f, defaultDocTypeId = null) {
  if (!f) return null;
  const isReq = f.is_required !== undefined ? Boolean(f.is_required) : Boolean(f.required);
  return {
    form_id: f.form_id || f.id || null,
    id: f.form_id || f.id || null,
    doc_type_id: f.doc_type_id || defaultDocTypeId,
    form_name: f.form_name || f.label || 'Document Attachment',
    label: f.form_name || f.label || 'Document Attachment',
    is_required: isReq,
    required: isReq,
    source_office: f.source_office || f.source || 'Not specified',
    source: f.source_office || f.source || 'Not specified',
    template_url: f.template_url || f.templateUrl || null,
    templateUrl: f.template_url || f.templateUrl || null,
  };
}

function normalizeDocType(raw) {
  if (!raw) return null;
  const docTypeId = raw.doc_type_id;
  const dbAudience = normalizeAudience(raw.audience, { strict: false });
  const customAudience = normalizeAudience(TYPE_AUDIENCES[docTypeId], { strict: false });
  const audience = dbAudience || customAudience || getAudienceForType(raw.type_name);
  const summary =
    raw.summary ||
    raw.description ||
    TYPE_DESCRIPTIONS[docTypeId] ||
    `${raw.type_name} document processing.`;
  const category = raw.category || TYPE_CATEGORIES[docTypeId] || 'general';
  const purpose = raw.purpose !== undefined && raw.purpose !== null
    ? raw.purpose
    : (TYPE_PURPOSES[docTypeId] ?? null);
  const updatedAt = raw.updated_at || TYPE_UPDATED_AT[docTypeId] || raw.created_at || null;

  const dbForms = Array.isArray(raw.required_form) && raw.required_form.length > 0 ? raw.required_form : [];
  const rawRequirements = dbForms.length > 0 ? dbForms : DEFAULT_REQUIREMENTS[docTypeId] || [];
  const requirements = rawRequirements.map((f) => normalizeRequirement(f, docTypeId));

  const customTemplate = TYPE_TEMPLATES[docTypeId];
  const primaryTemplate =
    raw.template_url ||
    customTemplate ||
    (requirements.find((r) => r.template_url)?.template_url) ||
    null;
  const templateStoragePath =
    raw.template_storage_path || TYPE_TEMPLATE_STORAGE_PATHS[docTypeId] || null;
  const templateName =
    raw.template_name ||
    TYPE_TEMPLATE_NAMES[docTypeId] ||
    (primaryTemplate ? String(primaryTemplate).split('/').pop().split('?')[0] : null);
  const templateMimeType =
    raw.template_mime_type || TYPE_TEMPLATE_MIMES[docTypeId] || null;
  const hasStoredTemplate = Boolean(templateStoragePath);
  const templateDownloadUrl =
    hasStoredTemplate || primaryTemplate
      ? `/api/document-types/${docTypeId}/template/download`
      : null;
  const templatePreviewUrl =
    hasStoredTemplate || primaryTemplate
      ? `/api/document-types/${docTypeId}/template/preview`
      : null;

  return {
    id: docTypeId,
    doc_type_id: docTypeId,
    name: raw.type_name,
    type_name: raw.type_name,
    origin: raw.origin,
    audience,
    target_audience: audience,
    configured_audience: audience,
    is_shared_audience: audience === 'all',
    standard_processing_days: raw.standard_processing_days,
    standardProcessingDays: raw.standard_processing_days,
    summary,
    description: summary,
    category,
    purpose,
    template_url: primaryTemplate,
    templateUrl: primaryTemplate,
    template_name: templateName,
    templateName,
    template_mime_type: templateMimeType,
    templateMimeType,
    template_storage_path: templateStoragePath,
    templateStoragePath,
    hasStoredTemplate,
    templateDownloadUrl,
    templatePreviewUrl,
    is_active: raw.is_active ?? true,
    isSystem: Number(docTypeId) <= 6,
    requirements,
    required_forms: requirements,
    created_at: raw.created_at,
    updated_at: updatedAt,
  };
}

function toFolderRecord(docType, actor = null) {
  if (!docType) return null;
  const creator = TYPE_CREATED_BY[docType.id] || actor || null;
  const configuredAudience = docType.configured_audience || docType.audience;
  return {
    id: docType.id,
    doc_type_id: docType.id,
    name: docType.name,
    type_name: docType.type_name,
    description: docType.description,
    summary: docType.summary,
    category: docType.category || 'general',
    purpose: docType.purpose || null,
    origin: docType.origin,
    audience: configuredAudience,
    target_audience: configuredAudience,
    is_shared_audience: configuredAudience === 'all',
    standard_processing_days: docType.standard_processing_days,
    standardProcessingDays: docType.standardProcessingDays,
    template_url: docType.template_url,
    templateUrl: docType.templateUrl,
    template_name: docType.templateName || null,
    templateName: docType.templateName || null,
    templateMimeType: docType.templateMimeType || null,
    hasStoredTemplate: Boolean(docType.hasStoredTemplate),
    templateDownloadUrl: docType.templateDownloadUrl || null,
    templatePreviewUrl: docType.templatePreviewUrl || null,
    is_active: docType.is_active,
    isSystem: Boolean(docType.isSystem ?? Number(docType.id) <= 6),
    requirements: docType.requirements || [],
    createdBy: creator?.id || null,
    createdByName: creator?.name || 'College Secretary',
    createdByRole: creator?.role || ROLES.SECRETARY,
    created_at: docType.created_at,
    createdAt: docType.created_at,
    updated_at: docType.updated_at || docType.created_at,
    updatedAt: docType.updated_at || docType.created_at,
  };
}

const DocumentTypeModel = {
  toFolderRecord,

  /**
   * Resets runtime fallback caches (intended for isolated unit/mock tests)
   */
  _resetRuntimeCaches() {
    for (const key of Object.keys(TYPE_DESCRIPTIONS)) delete TYPE_DESCRIPTIONS[key];
    Object.assign(TYPE_DESCRIPTIONS, DEFAULT_TYPE_DESCRIPTIONS);
    for (const key of Object.keys(TYPE_AUDIENCES)) delete TYPE_AUDIENCES[key];
    for (const key of Object.keys(TYPE_TEMPLATES)) delete TYPE_TEMPLATES[key];
    for (const key of Object.keys(TYPE_TEMPLATE_NAMES)) delete TYPE_TEMPLATE_NAMES[key];
    for (const key of Object.keys(TYPE_TEMPLATE_MIMES)) delete TYPE_TEMPLATE_MIMES[key];
    for (const key of Object.keys(TYPE_TEMPLATE_STORAGE_PATHS)) delete TYPE_TEMPLATE_STORAGE_PATHS[key];
    for (const key of Object.keys(TYPE_CATEGORIES)) delete TYPE_CATEGORIES[key];
    for (const key of Object.keys(TYPE_PURPOSES)) delete TYPE_PURPOSES[key];
    for (const key of Object.keys(TYPE_UPDATED_AT)) delete TYPE_UPDATED_AT[key];
    for (const key of Object.keys(TYPE_CREATED_BY)) delete TYPE_CREATED_BY[key];
  },

  /**
   * Fetches all document types with requirements joined
   * Defaults to active-only unless options.includeInactive is true
   */
  async findAll(options = {}) {
    let query = supabase
      .from('document_type')
      .select('*, required_form (*)')
      .order('doc_type_id', { ascending: true });

    if (!options.includeInactive) {
      query = query.eq('is_active', true);
    }

    const { data, error } = await query;

    if (error) throw error;
    return (data || []).map(normalizeDocType);
  },

  /**
   * PB-10, PB-44 & PB WANMILYON: Returns document types eligible for the caller's role and origin.
   * Shared ('all') folders/types are visible to both Students and Faculty.
   */
  async findEligibleForRole(role, origin = 'CESS', options = {}) {
    const all = await this.findAll(options);

    if (role === ROLES.SECRETARY) {
      return all;
    }

    let filtered = all.filter((t) => t.is_active);

    if (role === ROLES.STUDENT) {
      filtered = filtered.filter((t) => t.audience === 'student' || t.audience === 'all');
    } else if (role === ROLES.FACULTY) {
      filtered = filtered.filter((t) => t.audience === 'faculty' || t.audience === 'all');
    }

    if (origin && origin !== 'ALL') {
      filtered = filtered.filter((t) => !t.origin || t.origin === 'ALL' || t.origin === origin);
    }

    // For requester catalog dropdowns (NewRequestPage & PB-10), project shared ('all') types
    // onto the requester's role audience while preserving target_audience/configured_audience='all'
    if (!options.preserveConfiguredAudience && (role === ROLES.STUDENT || role === ROLES.FACULTY)) {
      return filtered.map((t) =>
        t.audience === 'all'
          ? {
              ...t,
              audience: role,
              target_audience: 'all',
              configured_audience: 'all',
              is_shared_audience: true,
            }
          : t
      );
    }

    return filtered;
  },

  /**
   * Fetches a single document type by its ID or slug
   */
  async findById(docTypeIdOrSlug) {
    if (!docTypeIdOrSlug) return null;

    let numericId = Number(docTypeIdOrSlug);
    if (isNaN(numericId)) {
      numericId = SLUG_MAP[String(docTypeIdOrSlug).toLowerCase()] || null;
    }

    if (!numericId) {
      const escaped = escapeIlikePattern(docTypeIdOrSlug);
      const { data } = await supabase
        .from('document_type')
        .select('*, required_form (*)')
        .ilike('type_name', `%${escaped}%`)
        .maybeSingle();
      return normalizeDocType(data);
    }

    const { data, error } = await supabase
      .from('document_type')
      .select('*, required_form (*)')
      .eq('doc_type_id', numericId)
      .maybeSingle();

    if (error) throw error;
    return normalizeDocType(data);
  },

  /**
   * PB-10, PB-44 & PB WANMILYON: Server-side eligibility validation before submission
   */
  async isRoleEligible(docTypeIdOrSlug, role, origin = 'CESS') {
    const docType = await this.findById(docTypeIdOrSlug);
    if (!docType) {
      return { eligible: false, reason: 'Document type not found.' };
    }

    if (!docType.is_active) {
      return { eligible: false, reason: `Document type '${docType.name}' is currently inactive.` };
    }

    if (role === ROLES.SECRETARY) {
      return { eligible: true, docType };
    }

    const canonicalAudience = docType.configured_audience || docType.audience;

    if (role === ROLES.STUDENT) {
      if (canonicalAudience !== 'student' && canonicalAudience !== 'all') {
        return {
          eligible: false,
          docType,
          reason: `Document type '${docType.name}' is reserved for faculty and cannot be submitted by a Student.`,
        };
      }
    } else if (role === ROLES.FACULTY) {
      if (canonicalAudience !== 'faculty' && canonicalAudience !== 'all') {
        return {
          eligible: false,
          docType,
          reason: `Document type '${docType.name}' is reserved for students and cannot be submitted by Faculty.`,
        };
      }
    } else {
      return {
        eligible: false,
        docType,
        reason: `Role '${role}' is not authorized to submit document requests.`,
      };
    }

    // Origin check (CESS vs IDS)
    if (origin && docType.origin && docType.origin !== 'ALL' && origin !== 'ALL') {
      if (docType.origin !== origin) {
        return {
          eligible: false,
          docType,
          reason: `Document type '${docType.name}' is designated for ${docType.origin} and cannot be submitted under ${origin}.`,
        };
      }
    }

    return { eligible: true, docType };
  },

  /**
   * Helper to resolve numeric doc_type_id from ID, slug, or name
   */
  async resolveNumericId(docTypeIdOrSlug) {
    if (!docTypeIdOrSlug) return null;
    let numericId = Number(docTypeIdOrSlug);
    if (!isNaN(numericId)) return numericId;

    const mapped = SLUG_MAP[String(docTypeIdOrSlug).toLowerCase()];
    if (mapped) return mapped;

    const found = await this.findById(docTypeIdOrSlug);
    return found ? found.doc_type_id : null;
  },

  /**
   * PB-11: Fetch all required forms/attachments for a document type with source office
   */
  async getRequirementsByDocTypeId(docTypeIdOrSlug) {
    const numericId = await this.resolveNumericId(docTypeIdOrSlug);
    if (!numericId) return null;

    const { data, error } = await supabase
      .from('required_form')
      .select('*')
      .eq('doc_type_id', numericId)
      .order('is_required', { ascending: false })
      .order('form_id', { ascending: true });

    if (error) throw error;

    const forms = (data && data.length > 0) ? data : (DEFAULT_REQUIREMENTS[numericId] || []);
    return forms.map((f) => normalizeRequirement(f, numericId));
  },

  /**
   * PB-11 / REQ-REQT-1: Secretary / Admin adds a required form/attachment
   */
  async createRequirement(docTypeIdOrSlug, payload) {
    const numericId = await this.resolveNumericId(docTypeIdOrSlug);
    if (!numericId) {
      throw createHttpError('Document type not found.', 404);
    }

    const formName = (payload.form_name || payload.label || '').trim();
    if (!formName) {
      throw createHttpError('Form name is required.', 400);
    }

    const sourceOffice = (payload.source_office || payload.source || '').trim();
    const isRequired = payload.is_required !== undefined
      ? Boolean(payload.is_required)
      : (payload.required !== undefined ? Boolean(payload.required) : true);
    const templateUrl = payload.template_url || payload.templateUrl || null;

    const { data, error } = await supabase
      .from('required_form')
      .insert({
        doc_type_id: numericId,
        form_name: formName,
        is_required: isRequired,
        source_office: sourceOffice || 'Not specified',
        template_url: templateUrl,
      })
      .select()
      .single();

    if (error) throw error;
    return normalizeRequirement(data, numericId);
  },

  /**
   * PB-11 / REQ-REQT-1: Secretary / Admin updates a required form/attachment
   */
  async updateRequirement(formId, payload) {
    const numericFormId = Number(formId);
    if (isNaN(numericFormId)) {
      throw createHttpError('Invalid form ID.', 400);
    }

    const updates = {};
    if (payload.form_name !== undefined || payload.label !== undefined) {
      updates.form_name = (payload.form_name || payload.label || '').trim();
    }
    if (payload.is_required !== undefined) {
      updates.is_required = Boolean(payload.is_required);
    } else if (payload.required !== undefined) {
      updates.is_required = Boolean(payload.required);
    }
    if (payload.source_office !== undefined || payload.source !== undefined) {
      updates.source_office = (payload.source_office || payload.source || '').trim();
    }
    if (payload.template_url !== undefined || payload.templateUrl !== undefined) {
      updates.template_url = payload.template_url || payload.templateUrl || null;
    }

    const { data, error } = await supabase
      .from('required_form')
      .update(updates)
      .eq('form_id', numericFormId)
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!data) return null;
    return normalizeRequirement(data, data.doc_type_id);
  },

  /**
   * PB-11 / REQ-REQT-1: Secretary / Admin deletes a requirement
   */
  async deleteRequirement(formId) {
    const numericFormId = Number(formId);
    if (isNaN(numericFormId)) {
      throw createHttpError('Invalid form ID.', 400);
    }

    const { data, error } = await supabase
      .from('required_form')
      .delete()
      .eq('form_id', numericFormId)
      .select()
      .maybeSingle();

    if (error) throw error;
    return data ? normalizeRequirement(data, data.doc_type_id) : null;
  },

  /**
   * PB-44 / PB WANMILYON / REQ-REQT-1: Secretary / Admin creates a new document type or folder
   */
  async createDocumentType(payload = {}, options = {}) {
    const typeName = String(payload.type_name ?? payload.name ?? '').trim();
    if (!typeName) {
      throw createHttpError('Document type / folder name is required.', 400);
    }

    const origin = normalizeOrigin(payload.origin);
    const processingDays = normalizeProcessingDays(
      payload.standard_processing_days ?? payload.standardProcessingDays ?? payload.processingDays,
      3
    );
    const isActive = payload.is_active !== undefined ? Boolean(payload.is_active) : true;

    const explicitAudience = normalizeAudience(payload.audience ?? payload.target_audience, { strict: true });
    const resolvedAudience =
      explicitAudience ||
      (options.defaultAudienceAll ? 'all' : getAudienceForType(typeName));

    const descriptionRaw = payload.description ?? payload.summary;
    const description =
      descriptionRaw !== undefined && descriptionRaw !== null && String(descriptionRaw).trim() !== ''
        ? String(descriptionRaw).trim()
        : null;
    const category = normalizeCategory(payload.category);
    const purposeRaw = payload.purpose;
    const purpose =
      purposeRaw !== undefined && purposeRaw !== null && String(purposeRaw).trim() !== ''
        ? String(purposeRaw).trim()
        : null;
    let templateUrl = payload.template_url || payload.templateUrl || null;
    let templateName = payload.template_name || payload.templateName || null;
    let templateMimeType = payload.template_mime_type || payload.templateMimeType || null;
    let templateStoragePath = payload.template_storage_path || payload.templateStoragePath || null;
    const incomingTemplate = extractIncomingTemplateFile(payload, options.uploadedFile || null);
    if (incomingTemplate) {
      const storedTemplate = await FileStorageService.uploadFile({
        fileName: incomingTemplate.fileName,
        buffer: incomingTemplate.buffer,
        mimeType: incomingTemplate.mimeType,
        category: 'templates',
        scopeId: typeName,
        kind: 'document',
      });
      templateStoragePath = storedTemplate.storagePath;
      templateName = templateName || storedTemplate.fileName;
      templateMimeType = storedTemplate.mimeType;
    }
    const nowIso = new Date().toISOString();

    // Prevent duplicate active document type / folder names within the same origin
    if (isActive) {
      const existingActive = await this.findAll({ includeInactive: false });
      const duplicate = existingActive.find(
        (row) =>
          row.name.trim().toLowerCase() === typeName.toLowerCase() &&
          (row.origin || 'CESS').toUpperCase() === origin
      );
      if (duplicate) {
        throw createHttpError(
          `A document type / folder named '${typeName}' already exists for ${origin}.`,
          409
        );
      }
    }

    const coreRecord = {
      type_name: typeName,
      origin,
      standard_processing_days: processingDays,
      is_active: isActive,
    };

    const extendedRecord = {
      ...coreRecord,
      audience: resolvedAudience,
      description,
      category,
      purpose,
      template_url: templateUrl,
      template_name: templateName,
      template_mime_type: templateMimeType,
      template_storage_path: templateStoragePath,
      updated_at: nowIso,
    };

    let insertResult = await supabase
      .from('document_type')
      .insert(extendedRecord)
      .select()
      .single();

    if (insertResult.error && isMissingColumnError(insertResult.error)) {
      insertResult = await supabase
        .from('document_type')
        .insert(coreRecord)
        .select()
        .single();
    }

    if (insertResult.error) throw insertResult.error;
    const newId = insertResult.data.doc_type_id;

    // If a binary template file was uploaded without an explicit templateUrl, bind the canonical download URL
    if (templateStoragePath && !templateUrl) {
      templateUrl = `/api/document-types/${newId}/template/download`;
      const urlPatch = await supabase
        .from('document_type')
        .update({ template_url: templateUrl })
        .eq('doc_type_id', newId);
      if (urlPatch.error && !isMissingColumnError(urlPatch.error)) {
        throw urlPatch.error;
      }
    }

    // Populate runtime fallback caches for unmigrated environments
    TYPE_AUDIENCES[newId] = resolvedAudience;
    if (description) {
      TYPE_DESCRIPTIONS[newId] = description;
    }
    TYPE_CATEGORIES[newId] = category;
    if (purpose !== null) {
      TYPE_PURPOSES[newId] = purpose;
    }
    if (templateUrl) {
      TYPE_TEMPLATES[newId] = templateUrl;
    }
    if (templateName) {
      TYPE_TEMPLATE_NAMES[newId] = templateName;
    }
    if (templateMimeType) {
      TYPE_TEMPLATE_MIMES[newId] = templateMimeType;
    }
    if (templateStoragePath) {
      TYPE_TEMPLATE_STORAGE_PATHS[newId] = templateStoragePath;
    }
    TYPE_UPDATED_AT[newId] = nowIso;
    if (options.actor) {
      TYPE_CREATED_BY[newId] = {
        id: options.actor.id || null,
        name: options.actor.name || 'College Secretary',
        role: options.actor.role || ROLES.SECRETARY,
      };
    }

    const parsedReqs = parseRequirementsInput(payload.requirements ?? payload.required_forms);
    if (parsedReqs.length > 0) {
      for (let i = 0; i < parsedReqs.length; i += 1) {
        const r = parsedReqs[i];
        await this.createRequirement(newId, {
          form_name: r.form_name,
          is_required: r.is_required,
          source_office: r.source_office,
          template_url: r.template_url || (i === 0 ? templateUrl : null),
        });
      }
    }

    return await this.findById(newId);
  },

  /**
   * PB-44 / PB WANMILYON / REQ-REQT-1: Secretary / Admin updates an existing document type or folder
   */
  async updateDocumentType(docTypeIdOrSlug, payload = {}, options = {}) {
    const existing = await this.findById(docTypeIdOrSlug);
    if (!existing) {
      return null;
    }
    const numericId = existing.doc_type_id;
    const nowIso = new Date().toISOString();

    const coreUpdates = {};
    const extendedUpdates = {};

    let nextName = existing.name;
    if (payload.type_name !== undefined || payload.name !== undefined) {
      nextName = String(payload.type_name ?? payload.name ?? '').trim();
      if (!nextName) {
        throw createHttpError('Document type / folder name cannot be empty.', 400);
      }
      coreUpdates.type_name = nextName;
    }

    let nextOrigin = (existing.origin || 'CESS').toUpperCase();
    if (payload.origin !== undefined) {
      nextOrigin = normalizeOrigin(payload.origin);
      coreUpdates.origin = nextOrigin;
    }

    if (
      payload.standard_processing_days !== undefined ||
      payload.standardProcessingDays !== undefined ||
      payload.processingDays !== undefined
    ) {
      coreUpdates.standard_processing_days = normalizeProcessingDays(
        payload.standard_processing_days ?? payload.standardProcessingDays ?? payload.processingDays
      );
    }

    let nextActive = existing.is_active;
    if (payload.is_active !== undefined) {
      nextActive = Boolean(payload.is_active);
      coreUpdates.is_active = nextActive;
    }

    // Check active-name uniqueness if name, origin, or active state is changing
    if (
      nextActive &&
      (nextName.toLowerCase() !== existing.name.trim().toLowerCase() ||
        nextOrigin !== (existing.origin || 'CESS').toUpperCase() ||
        !existing.is_active)
    ) {
      const existingActive = await this.findAll({ includeInactive: false });
      const duplicate = existingActive.find(
        (row) =>
          Number(row.id) !== Number(numericId) &&
          row.name.trim().toLowerCase() === nextName.toLowerCase() &&
          (row.origin || 'CESS').toUpperCase() === nextOrigin
      );
      if (duplicate) {
        throw createHttpError(
          `A document type / folder named '${nextName}' already exists for ${nextOrigin}.`,
          409
        );
      }
    }

    let nextAudience;
    if (payload.audience !== undefined || payload.target_audience !== undefined) {
      nextAudience = normalizeAudience(payload.audience ?? payload.target_audience, { strict: true });
      if (nextAudience) {
        extendedUpdates.audience = nextAudience;
      }
    }

    let nextDescription;
    if (payload.description !== undefined || payload.summary !== undefined) {
      const descRaw = payload.description ?? payload.summary;
      nextDescription = descRaw !== null && descRaw !== undefined ? String(descRaw).trim() : null;
      extendedUpdates.description = nextDescription;
    }

    let nextCategory;
    if (payload.category !== undefined) {
      nextCategory = normalizeCategory(payload.category);
      extendedUpdates.category = nextCategory;
    }

    let nextPurpose;
    if (payload.purpose !== undefined) {
      nextPurpose = payload.purpose !== null ? String(payload.purpose).trim() : null;
      extendedUpdates.purpose = nextPurpose;
    }

    let nextTemplateUrl;
    let nextTemplateName;
    let nextTemplateMime;
    let nextTemplateStoragePath;

    const incomingTemplate = extractIncomingTemplateFile(payload, options.uploadedFile || null);
    if (incomingTemplate) {
      const storedTemplate = await FileStorageService.uploadFile({
        fileName: incomingTemplate.fileName,
        buffer: incomingTemplate.buffer,
        mimeType: incomingTemplate.mimeType,
        category: 'templates',
        scopeId: String(numericId),
        kind: 'document',
      });
      nextTemplateStoragePath = storedTemplate.storagePath;
      nextTemplateName = payload.templateName || payload.template_name || storedTemplate.fileName;
      nextTemplateMime = storedTemplate.mimeType;
      nextTemplateUrl = payload.template_url || payload.templateUrl || `/api/document-types/${numericId}/template/download`;
      extendedUpdates.template_url = nextTemplateUrl;
      extendedUpdates.template_name = nextTemplateName;
      extendedUpdates.template_mime_type = nextTemplateMime;
      extendedUpdates.template_storage_path = nextTemplateStoragePath;
    } else {
      if (payload.template_url !== undefined || payload.templateUrl !== undefined) {
        nextTemplateUrl = payload.template_url || payload.templateUrl || null;
        extendedUpdates.template_url = nextTemplateUrl;
      }
      if (payload.template_name !== undefined || payload.templateName !== undefined) {
        nextTemplateName = payload.template_name || payload.templateName || null;
        extendedUpdates.template_name = nextTemplateName;
      }
    }

    const fullUpdates = {
      ...coreUpdates,
      ...extendedUpdates,
      updated_at: nowIso,
    };

    if (Object.keys(coreUpdates).length > 0 || Object.keys(extendedUpdates).length > 0) {
      let updateResult = await supabase
        .from('document_type')
        .update(fullUpdates)
        .eq('doc_type_id', numericId);

      if (updateResult.error && isMissingColumnError(updateResult.error)) {
        if (Object.keys(coreUpdates).length > 0) {
          updateResult = await supabase
            .from('document_type')
            .update(coreUpdates)
            .eq('doc_type_id', numericId);
        } else {
          updateResult = { error: null };
        }
      }

      if (updateResult.error) throw updateResult.error;
    }

    if (nextAudience !== undefined) {
      TYPE_AUDIENCES[numericId] = nextAudience;
    }
    if (nextDescription !== undefined) {
      TYPE_DESCRIPTIONS[numericId] = nextDescription;
    }
    if (nextCategory !== undefined) {
      TYPE_CATEGORIES[numericId] = nextCategory;
    }
    if (nextPurpose !== undefined) {
      TYPE_PURPOSES[numericId] = nextPurpose;
    }
    if (nextTemplateUrl !== undefined) {
      TYPE_TEMPLATES[numericId] = nextTemplateUrl;
    }
    if (nextTemplateName !== undefined) {
      TYPE_TEMPLATE_NAMES[numericId] = nextTemplateName;
    }
    if (nextTemplateMime !== undefined) {
      TYPE_TEMPLATE_MIMES[numericId] = nextTemplateMime;
    }
    if (nextTemplateStoragePath !== undefined) {
      TYPE_TEMPLATE_STORAGE_PATHS[numericId] = nextTemplateStoragePath;
    }
    TYPE_UPDATED_AT[numericId] = nowIso;

    return await this.findById(numericId);
  },

  /**
   * PB-44 / REQ-REQT-1: Secretary / Admin toggles active status of document type
   */
  async setDocumentTypeActive(docTypeIdOrSlug, isActive) {
    const existing = await this.findById(docTypeIdOrSlug);
    if (!existing) {
      return null;
    }
    const numericId = existing.doc_type_id;
    const nowIso = new Date().toISOString();

    let result = await supabase
      .from('document_type')
      .update({ is_active: Boolean(isActive), updated_at: nowIso })
      .eq('doc_type_id', numericId);

    if (result.error && isMissingColumnError(result.error)) {
      result = await supabase
        .from('document_type')
        .update({ is_active: Boolean(isActive) })
        .eq('doc_type_id', numericId);
    }

    if (result.error) throw result.error;
    TYPE_UPDATED_AT[numericId] = nowIso;
    return await this.findById(numericId);
  },

  /**
   * PB-44 / REQ-REQT-1: Secretary / Admin soft-deletes/disables a document type
   * Keeps existing requests and historical records 100% intact
   */
  async deleteDocumentType(docTypeIdOrSlug) {
    return await this.setDocumentTypeActive(docTypeIdOrSlug, false);
  },

  /**
   * PB-44 / REQ-REQT-9,10: Secretary / Admin replaces document blank template (URL or real uploaded file)
   */
  async replaceTemplate(docTypeIdOrSlug, templateUrl, formId = null, options = {}) {
    const existing = await this.findById(docTypeIdOrSlug);
    if (!existing) {
      throw createHttpError('Document type not found.', 404);
    }
    const numericId = existing.doc_type_id;
    const nowIso = new Date().toISOString();

    let resolvedUrl = templateUrl || null;
    let templateName = options.templateName || null;
    let templateMimeType = options.templateMimeType || null;
    let templateStoragePath = null;

    const incomingTemplate = extractIncomingTemplateFile(options.payload || {}, options.uploadedFile || null);
    if (incomingTemplate) {
      const stored = await FileStorageService.uploadFile({
        fileName: incomingTemplate.fileName,
        buffer: incomingTemplate.buffer,
        mimeType: incomingTemplate.mimeType,
        category: 'templates',
        scopeId: String(numericId),
        kind: 'document',
      });
      templateStoragePath = stored.storagePath;
      templateName = templateName || stored.fileName;
      templateMimeType = stored.mimeType;
      resolvedUrl = resolvedUrl || `/api/document-types/${numericId}/template/download`;
    }

    if (!resolvedUrl) {
      throw createHttpError('A template file or template_url is required.', 400);
    }

    TYPE_TEMPLATES[numericId] = resolvedUrl;
    if (templateName) TYPE_TEMPLATE_NAMES[numericId] = templateName;
    if (templateMimeType) TYPE_TEMPLATE_MIMES[numericId] = templateMimeType;
    if (templateStoragePath) TYPE_TEMPLATE_STORAGE_PATHS[numericId] = templateStoragePath;
    TYPE_UPDATED_AT[numericId] = nowIso;

    const dbPatch = {
      template_url: resolvedUrl,
      updated_at: nowIso,
    };
    if (templateName) dbPatch.template_name = templateName;
    if (templateMimeType) dbPatch.template_mime_type = templateMimeType;
    if (templateStoragePath) dbPatch.template_storage_path = templateStoragePath;

    const templateUpdate = await supabase
      .from('document_type')
      .update(dbPatch)
      .eq('doc_type_id', numericId);
    if (templateUpdate.error && !isMissingColumnError(templateUpdate.error)) {
      throw templateUpdate.error;
    }

    if (formId) {
      await this.updateRequirement(formId, { template_url: resolvedUrl });
    } else {
      const forms = await this.getRequirementsByDocTypeId(numericId);
      if (forms && forms.length > 0 && forms[0].id) {
        await this.updateRequirement(forms[0].id, { template_url: resolvedUrl });
      }
    }

    return await this.findById(numericId);
  },

  /**
   * Retrieve real stored binary template file for download or inline preview
   */
  async getTemplateBinary(docTypeIdOrSlug) {
    const docType = await this.findById(docTypeIdOrSlug);
    if (!docType) {
      throw createHttpError('Document type / folder not found.', 404);
    }
    if (!docType.templateStoragePath) {
      throw createHttpError(
        `No uploaded binary template file is stored for '${docType.name}'.`,
        404
      );
    }
    const file = await FileStorageService.downloadFile(docType.templateStoragePath, {
      fallbackFileName: docType.templateName || `${docType.name}_template.pdf`,
      fallbackMimeType: docType.templateMimeType || 'application/pdf',
    });
    return {
      docType,
      ...file,
      fileName: docType.templateName || file.fileName,
    };
  },

  /**
   * PB WANMILYON: List folders backed by the canonical document_type catalog
   */
  async listFolders(user, options = {}) {
    const includeInactive = Boolean(options.includeInactive) && user.role === ROLES.SECRETARY;
    const effectiveOrigin =
      user.role === ROLES.SECRETARY ? (options.origin || null) : (user.origin || 'CESS');

    let types = await this.findEligibleForRole(user.role, effectiveOrigin || 'ALL', {
      includeInactive,
      preserveConfiguredAudience: true,
    });

    if (options.origin && String(options.origin).toUpperCase() !== 'ALL') {
      const targetOrigin = normalizeOrigin(options.origin);
      types = types.filter((t) => (t.origin || 'CESS').toUpperCase() === targetOrigin);
    }

    if (options.audience) {
      const targetAudience = normalizeAudience(options.audience, { strict: true });
      types = types.filter((t) => {
        const aud = t.configured_audience || t.audience;
        return aud === targetAudience || (targetAudience !== 'all' && aud === 'all');
      });
    }

    if (options.category) {
      const targetCat = String(options.category).trim().toLowerCase();
      types = types.filter((t) => String(t.category || 'general').toLowerCase() === targetCat);
    }

    return types.map((t) => toFolderRecord(t));
  },

  /**
   * PB WANMILYON: Fetch a single folder by ID or slug
   */
  async getFolderById(folderIdOrSlug) {
    const docType = await this.findById(folderIdOrSlug);
    if (!docType) return null;
    return {
      folder: toFolderRecord(docType),
      documentType: docType,
    };
  },

  /**
   * PB WANMILYON: Secretary creates a folder that immediately becomes an active Document Type choice
   * with optional uploaded blank template file and required forms checklist
   */
  async createFolder(payload = {}, actor = null, options = {}) {
    const created = await this.createDocumentType(payload, {
      defaultAudienceAll: true,
      actor,
      uploadedFile: options.uploadedFile || null,
    });
    return {
      folder: toFolderRecord(created, actor),
      documentType: created,
    };
  },

  /**
   * PB WANMILYON: Secretary updates/renames a folder and immediately syncs Document Type choices
   */
  async updateFolder(folderIdOrSlug, payload = {}, actor = null, options = {}) {
    const updated = await this.updateDocumentType(folderIdOrSlug, payload, {
      uploadedFile: options.uploadedFile || null,
    });
    if (!updated) return null;
    return {
      folder: toFolderRecord(updated, actor),
      documentType: updated,
    };
  },

  /**
   * PB WANMILYON: Secretary soft-deactivates a folder, removing it from active request dropdowns
   * while preserving existing document requests intact
   */
  async deleteFolder(folderIdOrSlug, actor = null) {
    const deactivated = await this.deleteDocumentType(folderIdOrSlug);
    if (!deactivated) return null;
    return {
      folder: toFolderRecord(deactivated, actor),
      documentType: deactivated,
    };
  },
};

module.exports = DocumentTypeModel;
