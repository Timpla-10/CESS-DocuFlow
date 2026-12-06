const supabase = require('../config/database');
const { ROLES } = require('../utils/roles');
const { loadDocTypeMetadata, saveDocTypeMetadata } = require('../services/folderFileService');

/**
 * Standard description / summary metadata for document types
 */
const TYPE_DESCRIPTIONS = {
  1: 'Official completion form for removing an Incomplete (INC) academic grade within the prescribed 1-year residency.',
  2: 'Petition for change of matriculation, dropping an enrolled class, or adding an authorized subject section.',
  3: 'Official clearance and diploma application for graduating undergraduate students.',
  4: 'Official leave endorsement form for college faculty members endorsed by Department Chairperson and College Dean.',
  5: 'Official request for institutional travel, workshop attendance, or field visit endorsement for faculty personnel.',
  6: 'Comprehensive institutional clearance checklist for Integrated Developmental School students.',
};

/**
 * Persistent + in-memory metadata store for audiences, template names/URLs, and form file names
 */
const persistedMeta = loadDocTypeMetadata();
const TYPE_AUDIENCES = {};
const TYPE_TEMPLATES = {};
const TYPE_TEMPLATE_NAMES = {};
const TYPE_EXPLICIT_TEMPLATE = {};
const FORM_FILE_NAMES = {};

for (const [id, meta] of Object.entries(persistedMeta.types || {})) {
  if (meta.audience) TYPE_AUDIENCES[id] = meta.audience;
  if (meta.summary) TYPE_DESCRIPTIONS[id] = meta.summary;
  if ('template_url' in meta) {
    TYPE_TEMPLATES[id] = meta.template_url;
    TYPE_EXPLICIT_TEMPLATE[id] = true;
  }
  if (meta.template_name) TYPE_TEMPLATE_NAMES[id] = meta.template_name;
}
for (const [formId, fileName] of Object.entries(persistedMeta.forms || {})) {
  if (fileName) FORM_FILE_NAMES[formId] = fileName;
}

function persistTypeMeta(docTypeId, patch) {
  const key = String(docTypeId);
  persistedMeta.types[key] = { ...(persistedMeta.types[key] || {}), ...patch };
  saveDocTypeMetadata(persistedMeta);
}

function persistFormFileName(formId, fileName) {
  const key = String(formId);
  if (fileName) {
    FORM_FILE_NAMES[key] = fileName;
    persistedMeta.forms[key] = fileName;
  } else {
    delete FORM_FILE_NAMES[key];
    delete persistedMeta.forms[key];
  }
  saveDocTypeMetadata(persistedMeta);
}

const SLUG_MAP = {
  'inc': 1,
  'add-drop': 2,
  'graduation': 3,
  'leave': 4,
  'travel-order': 5,
  'clearance': 6,
};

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

function normalizeRequirement(f, defaultDocTypeId = null, index = 0) {
  if (!f) return null;
  const isReq = f.is_required !== undefined ? Boolean(f.is_required) : Boolean(f.required);
  const fid = f.form_id ?? f.id ?? f.req_id ?? f.required_form_id ?? `${defaultDocTypeId ?? 'dt'}-req-${index}`;
  const formFileName = f.form_file_name || f.formName || (fid ? FORM_FILE_NAMES[String(fid)] : null) || null;
  return {
    form_id: fid,
    id: fid,
    doc_type_id: f.doc_type_id || defaultDocTypeId,
    form_name: f.form_name || f.label || 'Document Attachment',
    label: f.form_name || f.label || 'Document Attachment',
    is_required: isReq,
    required: isReq,
    source_office: f.source_office || f.source || 'Not specified',
    source: f.source_office || f.source || 'Not specified',
    template_url: f.template_url || f.templateUrl || null,
    templateUrl: f.template_url || f.templateUrl || null,
    form_file_name: formFileName,
    formName: formFileName,
  };
}

function normalizeDocType(raw) {
  if (!raw) return null;
  const docTypeId = raw.doc_type_id;
  const key = String(docTypeId);
  const customAudience = TYPE_AUDIENCES[key] || TYPE_AUDIENCES[docTypeId];
  const audience = raw.audience || customAudience || getAudienceForType(raw.type_name);
  const summary = raw.summary || raw.description || TYPE_DESCRIPTIONS[key] || TYPE_DESCRIPTIONS[docTypeId] || `${raw.type_name} document processing.`;

  const dbForms = Array.isArray(raw.required_form) && raw.required_form.length > 0 ? raw.required_form : [];
  const requirements = dbForms.map((f, idx) => normalizeRequirement(f, docTypeId, idx));

  const hasExplicitTemplate = Boolean(TYPE_EXPLICIT_TEMPLATE[key] || TYPE_EXPLICIT_TEMPLATE[docTypeId]);
  const customTemplate = TYPE_TEMPLATES[key] !== undefined ? TYPE_TEMPLATES[key] : TYPE_TEMPLATES[docTypeId];
  const primaryTemplate = hasExplicitTemplate
    ? (customTemplate || null)
    : (customTemplate || raw.template_url || (requirements.find((r) => r.template_url)?.template_url) || null);
  const templateName = raw.template_name || TYPE_TEMPLATE_NAMES[key] || TYPE_TEMPLATE_NAMES[docTypeId] || null;

  return {
    id: docTypeId,
    doc_type_id: docTypeId,
    name: raw.type_name,
    type_name: raw.type_name,
    origin: raw.origin,
    audience,
    standard_processing_days: raw.standard_processing_days,
    standardProcessingDays: raw.standard_processing_days,
    summary,
    description: summary,
    template_url: primaryTemplate,
    templateUrl: primaryTemplate,
    template_name: templateName,
    templateName,
    is_active: raw.is_active ?? true,
    requirements,
    required_forms: requirements,
    created_at: raw.created_at,
  };
}

const DocumentTypeModel = {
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
   * PB-10 & PB-44: Returns document types eligible for the caller's role and origin
   */
  async findEligibleForRole(role, origin = 'CESS', options = {}) {
    const all = await this.findAll(options);

    if (role === ROLES.SECRETARY) {
      return all;
    }

    let filtered = all.filter((t) => t.is_active);

    if (role === ROLES.STUDENT) {
      filtered = filtered.filter((t) => t.audience === 'student');
    } else if (role === ROLES.FACULTY) {
      filtered = filtered.filter((t) => t.audience === 'faculty');
    }

    if (origin && origin !== 'ALL') {
      filtered = filtered.filter((t) => !t.origin || t.origin === 'ALL' || t.origin === origin);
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
      const { data } = await supabase
        .from('document_type')
        .select('*, required_form (*)')
        .ilike('type_name', `%${docTypeIdOrSlug}%`)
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
   * PB-10 & PB-44 Acceptance Criterion: Server-side eligibility validation before submission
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

    if (role === ROLES.STUDENT) {
      if (docType.audience !== 'student') {
        return {
          eligible: false,
          docType,
          reason: `Document type '${docType.name}' is reserved for faculty and cannot be submitted by a Student.`,
        };
      }
    } else if (role === ROLES.FACULTY) {
      if (docType.audience !== 'faculty') {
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

    const forms = data ?? [];
    return forms.map((f, idx) => normalizeRequirement(f, numericId, idx));
  },

  /**
   * PB-11 / REQ-REQT-1: Secretary / Admin adds a required form/attachment
   */
  async createRequirement(docTypeIdOrSlug, payload) {
    const numericId = await this.resolveNumericId(docTypeIdOrSlug);
    if (!numericId) {
      throw new Error('Document type not found.');
    }

    const formName = (payload.form_name || payload.label || '').trim();
    if (!formName) {
      throw new Error('Form name is required.');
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
    const formFileName = payload.form_file_name || payload.formName || null;
    if (formFileName && data?.form_id) {
      persistFormFileName(data.form_id, formFileName);
    }
    return normalizeRequirement(data, numericId);
  },

  /**
   * PB-11 / REQ-REQT-1: Secretary / Admin updates a required form/attachment
   */
  async updateRequirement(formId, payload) {
    const numericFormId = Number(formId);
    if (isNaN(numericFormId)) {
      throw new Error('Invalid form ID.');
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
    if (payload.form_file_name !== undefined || payload.formName !== undefined) {
      persistFormFileName(numericFormId, payload.form_file_name || payload.formName || null);
    }
    return normalizeRequirement(data, data.doc_type_id);
  },

  /**
   * PB-11 / REQ-REQT-1: Secretary / Admin deletes a requirement
   */
  async deleteRequirement(formId) {
    const numericFormId = Number(formId);
    if (isNaN(numericFormId)) {
      throw new Error('Invalid form ID.');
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
   * PB-44 / REQ-REQT-1: Secretary / Admin creates a new document type
   */
  async createDocumentType(payload) {
    const typeName = (payload.type_name || payload.name || '').trim();
    if (!typeName) {
      throw new Error('Document type name is required.');
    }

    const origin = (payload.origin || 'CESS').toUpperCase();
    const processingDays = Number(payload.standard_processing_days || payload.standardProcessingDays || 3);
    const isActive = payload.is_active !== undefined ? Boolean(payload.is_active) : true;

    const { data, error } = await supabase
      .from('document_type')
      .insert({
        type_name: typeName,
        origin,
        standard_processing_days: processingDays,
        is_active: isActive,
      })
      .select()
      .single();

    if (error) throw error;
    const newId = data.doc_type_id;
    const metaPatch = {};

    if (payload.audience) {
      TYPE_AUDIENCES[String(newId)] = payload.audience;
      metaPatch.audience = payload.audience;
    }
    if (payload.description || payload.summary) {
      const desc = payload.description || payload.summary;
      TYPE_DESCRIPTIONS[String(newId)] = desc;
      metaPatch.summary = desc;
    }
    if ('template_url' in payload || 'templateUrl' in payload) {
      const tUrl = payload.template_url || payload.templateUrl || null;
      TYPE_TEMPLATES[String(newId)] = tUrl;
      TYPE_EXPLICIT_TEMPLATE[String(newId)] = true;
      metaPatch.template_url = tUrl;
    }
    if (payload.template_name || payload.templateName) {
      const tName = payload.template_name || payload.templateName;
      TYPE_TEMPLATE_NAMES[String(newId)] = tName;
      metaPatch.template_name = tName;
    }
    if (Object.keys(metaPatch).length > 0) {
      persistTypeMeta(newId, metaPatch);
    }

    const rawReqs = payload.requirements || payload.required_forms || [];
    if (Array.isArray(rawReqs) && rawReqs.length > 0) {
      for (const r of rawReqs) {
        if (r && (r.form_name || r.label)) {
          await this.createRequirement(newId, {
            form_name: r.form_name || r.label,
            is_required: r.is_required !== undefined ? Boolean(r.is_required) : Boolean(r.required ?? true),
            source_office: r.source_office || r.source || 'Not specified',
            template_url: r.template_url || r.templateUrl || r.formUrl || null,
            form_file_name: r.form_file_name || r.formName || null,
          });
        }
      }
    }

    return await this.findById(newId);
  },

  /**
   * PB-44 / REQ-REQT-1: Secretary / Admin updates an existing document type
   */
  async updateDocumentType(docTypeIdOrSlug, payload) {
    const numericId = await this.resolveNumericId(docTypeIdOrSlug);
    if (!numericId) {
      throw new Error('Document type not found.');
    }

    const updates = {};
    if (payload.type_name !== undefined || payload.name !== undefined) {
      updates.type_name = (payload.type_name || payload.name).trim();
    }
    if (payload.origin !== undefined) {
      updates.origin = payload.origin.toUpperCase();
    }
    if (payload.standard_processing_days !== undefined || payload.standardProcessingDays !== undefined) {
      updates.standard_processing_days = Number(payload.standard_processing_days || payload.standardProcessingDays);
    }
    if (payload.is_active !== undefined) {
      updates.is_active = Boolean(payload.is_active);
    }

    if (Object.keys(updates).length > 0) {
      const { error } = await supabase
        .from('document_type')
        .update(updates)
        .eq('doc_type_id', numericId);

      if (error) throw error;
    }

    const metaPatch = {};
    if (payload.audience !== undefined) {
      TYPE_AUDIENCES[String(numericId)] = payload.audience;
      metaPatch.audience = payload.audience;
    }
    if (payload.description !== undefined || payload.summary !== undefined) {
      const desc = payload.description || payload.summary;
      TYPE_DESCRIPTIONS[String(numericId)] = desc;
      metaPatch.summary = desc;
    }
    if (payload.template_url !== undefined || payload.templateUrl !== undefined) {
      const tUrl = payload.template_url || payload.templateUrl || null;
      TYPE_TEMPLATES[String(numericId)] = tUrl;
      TYPE_EXPLICIT_TEMPLATE[String(numericId)] = true;
      metaPatch.template_url = tUrl;
    }
    if (payload.template_name !== undefined || payload.templateName !== undefined) {
      const tName = payload.template_name || payload.templateName || null;
      TYPE_TEMPLATE_NAMES[String(numericId)] = tName;
      metaPatch.template_name = tName;
    }
    if (Object.keys(metaPatch).length > 0) {
      persistTypeMeta(numericId, metaPatch);
    }

    return await this.findById(numericId);
  },

  /**
   * PB-44 / REQ-REQT-1: Secretary / Admin toggles active status of document type
   */
  async setDocumentTypeActive(docTypeIdOrSlug, isActive) {
    const numericId = await this.resolveNumericId(docTypeIdOrSlug);
    if (!numericId) {
      throw new Error('Document type not found.');
    }

    const { error } = await supabase
      .from('document_type')
      .update({ is_active: Boolean(isActive) })
      .eq('doc_type_id', numericId);

    if (error) throw error;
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
   * PB-44 / REQ-REQT-9,10: Secretary / Admin replaces document blank template
   */
  async replaceTemplate(docTypeIdOrSlug, templateUrl, formId = null, templateName = null) {
    const numericId = await this.resolveNumericId(docTypeIdOrSlug);
    if (!numericId) {
      throw new Error('Document type not found.');
    }

    TYPE_TEMPLATES[String(numericId)] = templateUrl;
    TYPE_EXPLICIT_TEMPLATE[String(numericId)] = true;
    const patch = { template_url: templateUrl };
    if (templateName) {
      TYPE_TEMPLATE_NAMES[String(numericId)] = templateName;
      patch.template_name = templateName;
    }
    persistTypeMeta(numericId, patch);

    if (formId) {
      await this.updateRequirement(formId, { template_url: templateUrl, form_file_name: templateName || undefined });
    } else {
      const forms = await this.getRequirementsByDocTypeId(numericId);
      if (forms && forms.length > 0) {
        await this.updateRequirement(forms[0].id, { template_url: templateUrl });
      }
    }

    return await this.findById(numericId);
  },
};

module.exports = DocumentTypeModel;
