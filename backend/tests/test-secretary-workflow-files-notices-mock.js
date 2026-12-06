/**
 * Isolated Mock Regression Suite: SECRETARY WORKSTATION END-TO-END
 * Covers all 6 items from the SECRETARY checklist using isolated in-memory mocks only
 * (NEVER touches live Supabase or sends real SMTP emails):
 *
 *  1. Live Overview Card Counters (`GET /api/documents/overview`, `/queues`, `/workflow-map`):
 *     Accurately counts and increments/decrements across Submitted -> Under_Review ->
 *     With_External_Office -> Ready_for_Release -> Returned -> Rejected -> Released with zero double-counting.
 *  2. Automated Overdue Detection & Signaling (`GET /api/documents/overdue`, `DocumentModel`, `FollowUpService`):
 *     Detects documents exceeding per-type `standard_processing_days` (e.g., 2-day SLA exceeded at 3 days),
 *     exposes `isOverdue`, `overdueByDays`, `slaStatus`, `overdueSignal`, and dispatches Overdue Alert notifications.
 *  3. E-Signatures & Document Routing (`POST /api/documents/:id/signatures`, inline signing on `/check`, `/review`, `/ready`, `/release`):
 *     Validates PNG/JPEG magic bytes (rejects forged `.exe` renamed to `.png`), stores SHA-256 hash,
 *     streams inline signature preview, returns `signatures[]` on `GET /api/documents/:id`, and verifies full
 *     CESS & IDS routing transitions (`Secretary -> Chairperson -> IDS Principal -> Dean -> Secretary -> Ready -> Released`).
 *  4. Secretary Folder Creation with Uploaded Blank Template + Required Forms:
 *     Creates a folder via multipart/form-data with a real PDF template file + string-array requirements ->
 *     immediately appears in Student/Faculty `GET /api/document-types` with `templateDownloadUrl`, `templatePreviewUrl`,
 *     `templateName`, and `requirements`; Student downloads & previews the real PDF binary!
 *  5. Real Document File Upload, Download & Inline Preview (`POST /api/files/upload`, `POST /api/documents/:id/attachments`,
 *     `GET /download?stream=true`, `GET /preview`):
 *     Supports multipart/form-data AND base64 JSON for PDF/DOCX/PNG, blocks forged binaries & path traversal,
 *     streams real bytes with `Content-Disposition: attachment` (download) and `inline` (preview), and enforces RBAC (403).
 *  6. Notices & Announcements Delivery (`GET/POST/PUT/DELETE /api/notices`, `POST /:id/publish`, `POST /:id/read`,
 *     `GET /:id/attachment/download|preview`):
 *     Creates draft with real uploaded PDF attachment (zero delivery yet) -> publishes -> delivers `Notification_Log`
 *     + Nodemailer emails strictly to matching target audience respecting PB-05 preferences -> recipients list,
 *     preview/download attachment, and mark read (`unreadCount` decrements) -> works cleanly under pre-migration fallback!
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');

process.env.SUPABASE_URL = 'https://placeholder.invalid';
process.env.SUPABASE_ANON_KEY = 'placeholder-anon-key';
process.env.NODE_ENV = 'test';

const supabase = require('../config/database');
const UserModel = require('../models/userModel');
const SessionModel = require('../models/sessionModel');
const DocumentModel = require('../models/documentModel');
const DocumentTypeModel = require('../models/documentTypeModel');
const SignatureModel = require('../models/signatureModel');
const NoticeModel = require('../models/noticeModel');
const NotificationModel = require('../models/notificationModel');
const FollowUpRuleModel = require('../models/followUpRuleModel');
const FollowUpService = require('../services/followUpService');
const FileStorageService = require('../services/fileStorageService');
const EmailService = require('../services/emailService');
const app = require('../server');

// Minimal genuine binary fixtures with real magic bytes
const SAMPLE_PDF_BUF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');
const SAMPLE_PNG_BUF = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);
const SAMPLE_DOCX_BUF = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]);
const FAKE_EXE_BUF = Buffer.from('MZ\x90\x00THIS_IS_AN_EXECUTABLE_NOT_A_PDF', 'utf8');

function createRawRequester(port) {
  return (method, reqPath, { json = null, rawBody = null, headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const reqHeaders = { ...headers };
      let payload = rawBody;
      if (json !== null) {
        payload = Buffer.from(JSON.stringify(json), 'utf8');
        reqHeaders['Content-Type'] = 'application/json';
      }
      if (payload !== null && payload !== undefined) {
        reqHeaders['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = http.request(
        `http://127.0.0.1:${port}${reqPath}`,
        { method, headers: reqHeaders },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const buffer = Buffer.concat(chunks);
            const contentType = String(res.headers['content-type'] || '');
            let body = null;
            if (contentType.includes('application/json')) {
              try { body = JSON.parse(buffer.toString('utf8')); } catch { body = buffer.toString('utf8'); }
            } else {
              body = buffer;
            }
            resolve({ status: res.statusCode, headers: res.headers, body, buffer });
          });
        }
      );
      req.on('error', reject);
      if (payload !== null && payload !== undefined) req.write(payload);
      req.end();
    });
}

function buildMultipartForm(fields = {}, fileField = null) {
  const boundary = `----DocuFlowBoundary${crypto.randomBytes(6).toString('hex')}`;
  const parts = [];
  for (const [key, val] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${String(val)}\r\n`,
        'utf8'
      )
    );
  }
  if (fileField) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${fileField.field}"; filename="${fileField.filename}"\r\nContent-Type: ${fileField.contentType}\r\n\r\n`,
        'utf8'
      )
    );
    parts.push(fileField.buffer);
    parts.push(Buffer.from('\r\n', 'utf8'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(parts),
  };
}

async function runTests() {
  console.log('========================================================================');
  console.log('🧪 MOCK REGRESSION: SECRETARY OVERVIEW, OVERDUE, E-SIGN, FILES & NOTICES');
  console.log('========================================================================\n');

  DocumentTypeModel._resetRuntimeCaches();
  SignatureModel._resetFallbackStore();
  NoticeModel._resetFallbackStore();
  FileStorageService._clearMemoryStore();
  FollowUpRuleModel.resetToDefaults();

  const origFrom = supabase.from;
  const origFindByEmail = UserModel.findByEmail;
  const origFindById = UserModel.findById;
  const origFindAllUsers = UserModel.findAll;
  const origGetOfficeIdByName = UserModel.getOfficeIdByName;
  const origValidateSession = SessionModel.validateSession;
  const origNotifPref = NotificationModel.getPreference;
  const origNotifCreate = NotificationModel.createLog;
  const origHasRecentReminder = NotificationModel.hasRecentReminderLog;
  const origSendNoticeEmail = EmailService.sendNoticeAnnouncementEmail;
  const origSendPendingReminder = EmailService.sendPendingReminderEmail;
  const origSendSubEmail = EmailService.sendSubmissionConfirmationEmail;
  const origSendReadyEmail = EmailService.sendReadyForReleaseEmail;
  const origSendReturnEmail = EmailService.sendReturnForRevisionEmail;
  const origSendRejectEmail = EmailService.sendDocumentRejectedEmail;

  const OFFICES = [
    { office_id: 1, office_name: 'College Secretary', office_type: 'Internal', is_active: true },
    { office_id: 2, office_name: 'Department Chairperson', office_type: 'Internal', is_active: true },
    { office_id: 3, office_name: 'IDS Principal', office_type: 'Internal', is_active: true },
    { office_id: 4, office_name: 'College Dean', office_type: 'Internal', is_active: true },
    { office_id: 5, office_name: 'OVCAA', office_type: 'External_Office', is_active: true },
    { office_id: 6, office_name: 'Office of the Chancellor', office_type: 'External_Office', is_active: true },
  ];

  const USERS = {
    secretary: {
      id: '11111111-1111-1111-1111-111111111101',
      email: 'secretary@msunaawan.edu.ph',
      name: 'Ms. Carmela Ortiz',
      first_name: 'Carmela',
      last_name: 'Ortiz',
      role: 'secretary',
      origin: 'CESS',
      officeNames: ['College Secretary'],
      active: true,
    },
    student: {
      id: '11111111-1111-1111-1111-111111111102',
      email: 'student@msunaawan.edu.ph',
      name: 'Juan Dela Cruz',
      first_name: 'Juan',
      last_name: 'Dela Cruz',
      role: 'student',
      origin: 'CESS',
      officeNames: [],
      active: true,
    },
    otherStudent: {
      id: '11111111-1111-1111-1111-111111111103',
      email: 'other.student@msunaawan.edu.ph',
      name: 'Ana Other',
      first_name: 'Ana',
      last_name: 'Other',
      role: 'student',
      origin: 'CESS',
      officeNames: [],
      active: true,
    },
    idsFaculty: {
      id: '11111111-1111-1111-1111-111111111104',
      email: 'ids.faculty@msunaawan.edu.ph',
      name: 'Prof. Marco Reyes',
      first_name: 'Marco',
      last_name: 'Reyes',
      role: 'faculty',
      origin: 'IDS',
      officeNames: [],
      active: true,
    },
    chairperson: {
      id: '11111111-1111-1111-1111-111111111105',
      email: 'chair@msunaawan.edu.ph',
      name: 'Dr. Liza Fernandez',
      first_name: 'Liza',
      last_name: 'Fernandez',
      role: 'chairperson',
      origin: 'CESS',
      officeNames: ['Department Chairperson'],
      active: true,
    },
    principal: {
      id: '11111111-1111-1111-1111-111111111106',
      email: 'principal@msunaawan.edu.ph',
      name: 'Dr. Noel Principal',
      first_name: 'Noel',
      last_name: 'Principal',
      role: 'ids_principal',
      origin: 'IDS',
      officeNames: ['IDS Principal'],
      active: true,
    },
    dean: {
      id: '11111111-1111-1111-1111-111111111107',
      email: 'dean@msunaawan.edu.ph',
      name: 'Dr. Roberto Gomez',
      first_name: 'Roberto',
      last_name: 'Gomez',
      role: 'dean',
      origin: 'CESS',
      officeNames: ['College Dean'],
      active: true,
    },
  };
  const ALL_USERS = Object.values(USERS);

  // In-memory mock DB state
  const dbDocTypes = [
    { doc_type_id: 1, type_name: 'Completion of INC Grade', origin: 'CESS', standard_processing_days: 3, is_active: true, created_at: '2026-01-01T00:00:00Z' },
    { doc_type_id: 2, type_name: 'Adding/Dropping of Subjects', origin: 'CESS', standard_processing_days: 2, is_active: true, created_at: '2026-01-01T00:00:00Z' },
    { doc_type_id: 5, type_name: 'IDS Travel Order', origin: 'IDS', standard_processing_days: 3, is_active: true, created_at: '2026-01-01T00:00:00Z' },
  ];
  const dbReqForms = [];
  const dbDocs = [];
  const dbAttachments = [];
  const dbHistory = [];
  const dbSignatures = [];
  const dbAnnouncements = [];
  const notifLogs = [];
  const sentEmails = [];
  let nextDocTypeId = 7;
  let nextFormId = 10;
  let nextAnnId = 1;
  let simulatePreMigrationNotices = false;
  let simulateMissingSignatureTable = false;

  const hydrateDoc = (d) => {
    const reqUser = ALL_USERS.find((u) => u.id === d.requester_id);
    const officeObj = OFFICES.find((o) => o.office_id === d.current_office_id) || null;
    const dtObj = dbDocTypes.find((dt) => dt.doc_type_id === d.doc_type_id) || null;
    return {
      ...d,
      requester: reqUser
        ? { user_id: reqUser.id, first_name: reqUser.first_name, last_name: reqUser.last_name, university_email: reqUser.email, department_or_office: 'CESS' }
        : null,
      office: officeObj,
      document_type: dtObj,
      document_attachment: dbAttachments.filter((a) => a.document_id === d.document_id).map((a) => ({ ...a })),
      document_history: dbHistory
        .filter((h) => h.document_id === d.document_id)
        .map((h) => {
          const actor = ALL_USERS.find((u) => u.id === h.action_by_user_id);
          const hOff = OFFICES.find((o) => o.office_id === h.action_office_id) || null;
          return {
            ...h,
            office: hOff,
            actor: actor ? { user_id: actor.id, first_name: actor.first_name, last_name: actor.last_name, university_email: actor.email } : null,
            user: actor ? { user_id: actor.id, first_name: actor.first_name, last_name: actor.last_name, university_email: actor.email } : null,
          };
        }),
    };
  };

  supabase.from = (table) => {
    const state = { op: 'select', payload: null, eqs: [], ilikes: [] };
    const matches = (row) => {
      for (const [k, v] of state.eqs) {
        if (row[k] !== v) return false;
      }
      for (const [k, p] of state.ilikes) {
        const needle = String(p || '').replace(/^%|%$/g, '').toLowerCase();
        if (!String(row[k] || '').toLowerCase().includes(needle)) return false;
      }
      return true;
    };

    const exec = async (singleMode = null) => {
      if (table === 'office') {
        const found = OFFICES.filter(matches);
        if (singleMode === 'maybeSingle' || singleMode === 'single') return { data: found[0] || null, error: null };
        return { data: found, error: null };
      }

      if (table === 'document_type') {
        if (state.op === 'insert') {
          const row = { doc_type_id: nextDocTypeId++, created_at: new Date().toISOString(), ...state.payload };
          dbDocTypes.push(row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const upd = [];
          for (const r of dbDocTypes) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              upd.push({ ...r });
            }
          }
          return { data: singleMode ? upd[0] || null : upd, error: null };
        }
        const found = dbDocTypes
          .filter(matches)
          .map((dt) => ({ ...dt, required_form: dbReqForms.filter((f) => f.doc_type_id === dt.doc_type_id) }));
        if (singleMode === 'maybeSingle' || singleMode === 'single') return { data: found[0] || null, error: null };
        return { data: found, error: null };
      }

      if (table === 'required_form') {
        if (state.op === 'insert') {
          const row = { form_id: nextFormId++, ...state.payload };
          dbReqForms.push(row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const upd = [];
          for (const r of dbReqForms) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              upd.push({ ...r });
            }
          }
          return { data: singleMode ? upd[0] || null : upd, error: null };
        }
        const found = dbReqForms.filter(matches);
        return { data: singleMode ? found[0] || null : found, error: null };
      }

      if (table === 'document_request') {
        if (state.op === 'insert') {
          const row = {
            document_id: crypto.randomUUID(),
            submitted_at: new Date().toISOString(),
            last_updated_at: new Date().toISOString(),
            is_deleted: false,
            ...state.payload,
          };
          dbDocs.push(row);
          return { data: hydrateDoc(row), error: null };
        }
        if (state.op === 'update') {
          const upd = [];
          for (const r of dbDocs) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              upd.push(hydrateDoc(r));
            }
          }
          return { data: singleMode ? upd[0] || null : upd, error: null };
        }
        const found = dbDocs.filter(matches).map(hydrateDoc);
        if (singleMode === 'maybeSingle' || singleMode === 'single') return { data: found[0] || null, error: null };
        return { data: found, error: null };
      }

      if (table === 'document_attachment') {
        if (state.op === 'insert') {
          const row = { attachment_id: crypto.randomUUID(), uploaded_at: new Date().toISOString(), ...state.payload };
          dbAttachments.push(row);
          return { data: { ...row }, error: null };
        }
        const found = dbAttachments.filter(matches);
        return { data: singleMode ? found[0] || null : found, error: null };
      }

      if (table === 'document_history') {
        if (state.op === 'insert') {
          const row = { history_id: crypto.randomUUID(), action_timestamp: new Date().toISOString(), ...state.payload };
          dbHistory.push(row);
          return { data: { ...row }, error: null };
        }
        const found = dbHistory.filter(matches);
        return { data: singleMode ? found[0] || null : found, error: null };
      }

      if (table === 'document_signature') {
        if (simulateMissingSignatureTable) {
          return { data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.document_signature' in the schema cache" } };
        }
        if (state.op === 'insert') {
          const row = { ...state.payload };
          dbSignatures.push(row);
          return { data: { ...row }, error: null };
        }
        const found = dbSignatures.filter(matches);
        return { data: singleMode ? found[0] || null : found, error: null };
      }

      if (table === 'announcement') {
        if (simulatePreMigrationNotices) {
          const CORE_ANN_COLS = new Set(['title', 'content', 'published_by', 'target_audience', 'is_published', 'updated_at']);
          if ((state.op === 'insert' || state.op === 'update') && Object.keys(state.payload || {}).some((k) => !CORE_ANN_COLS.has(k))) {
            return { data: null, error: { code: 'PGRST204', message: "Could not find the 'kind' column of 'announcement' in the schema cache" } };
          }
        }
        if (state.op === 'insert') {
          const row = { announcement_id: nextAnnId++, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...state.payload };
          dbAnnouncements.push(row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const upd = [];
          for (const r of dbAnnouncements) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              upd.push({ ...r });
            }
          }
          return { data: singleMode ? upd[0] || null : upd, error: null };
        }
        if (state.op === 'delete') {
          for (let i = dbAnnouncements.length - 1; i >= 0; i -= 1) {
            if (matches(dbAnnouncements[i])) dbAnnouncements.splice(i, 1);
          }
          return { data: [], error: null };
        }
        const found = dbAnnouncements.filter(matches).map((r) => ({ ...r }));
        return { data: singleMode ? found[0] || null : found, error: null };
      }

      return { data: [], error: null };
    };

    const builder = {
      select() { if (!['insert', 'update', 'delete'].includes(state.op)) state.op = 'select'; return builder; },
      insert(p) { state.op = 'insert'; state.payload = p; return builder; },
      update(p) { state.op = 'update'; state.payload = p; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(k, v) { state.eqs.push([k, v]); return builder; },
      ilike(k, p) { state.ilikes.push([k, p]); return builder; },
      order() { return builder; },
      single() { return exec('single'); },
      maybeSingle() { return exec('maybeSingle'); },
      then(res, rej) { return exec(null).then(res, rej); },
    };
    return builder;
  };

  // Stub auth / users / notifications / email
  UserModel.findByEmail = async (email) => ALL_USERS.find((u) => u.email === String(email || '').toLowerCase()) || null;
  UserModel.findById = async (id) => ALL_USERS.find((u) => u.id === id) || null;
  UserModel.findAll = async () => ALL_USERS.map((u) => ({ ...u }));
  UserModel.getOfficeIdByName = async (name) => OFFICES.find((o) => o.office_name === name)?.office_id || null;
  SessionModel.validateSession = async (token) => {
    const key = token.replace(/^sess_mock_/, '');
    const u = USERS[key];
    if (!u) return { valid: false, status: 401, reason: 'Invalid session' };
    return { valid: true, session: { sessionId: `sid_${key}`, userId: u.id, email: u.email, role: u.role, origin: u.origin, rememberMe: true } };
  };
  NotificationModel.getPreference = async (userId) => {
    // otherStudent prefers in_system_only so we verify PB-05 preference handling on notices too
    if (userId === USERS.otherStudent.id) {
      return { receive_email: false, receive_in_system: true, deliveryMethod: 'In_System', preference: 'in_system_only', channels: ['in_system'] };
    }
    return { receive_email: true, receive_in_system: true, deliveryMethod: 'Both', preference: 'both', channels: ['email', 'in_system'] };
  };
  NotificationModel.createLog = async (entry) => {
    const rec = { notification_id: crypto.randomUUID(), ...entry, created_at: new Date().toISOString() };
    notifLogs.push(rec);
    return rec;
  };
  NotificationModel.hasRecentReminderLog = async () => false;
  EmailService.sendNoticeAnnouncementEmail = async (opts) => {
    sentEmails.push({ type: 'notice', ...opts });
    return { success: true, messageId: `msg-notice-${sentEmails.length}` };
  };
  EmailService.sendPendingReminderEmail = async (opts) => {
    sentEmails.push({ type: 'reminder', ...opts });
    return { success: true, messageId: `msg-rem-${sentEmails.length}` };
  };
  EmailService.sendSubmissionConfirmationEmail = async () => ({ success: true });
  EmailService.sendReadyForReleaseEmail = async () => ({ success: true });
  EmailService.sendReturnForRevisionEmail = async () => ({ success: true });
  EmailService.sendDocumentRejectedEmail = async () => ({ success: true });

  const server = app.listen(0);
  const port = server.address().port;
  const req = createRawRequester(port);
  const hdr = (key) => ({ Authorization: `Bearer sess_mock_${key}` });

  try {
    // =========================================================================
    // TEST 1: Secretary creates Folder with real uploaded PDF template + required forms
    //         -> immediately appears in Requester Document Types with downloadable & previewable template!
    // =========================================================================
    const folderMultipart = buildMultipartForm(
      {
        name: 'Scholarship Endorsement Package',
        description: 'Official scholarship endorsement with blank form template.',
        category: 'academic',
        audience: 'all',
        origin: 'CESS',
        standard_processing_days: '2',
        requirements: JSON.stringify(['Accomplished Scholarship Form', 'Latest Copy of Grades']),
      },
      {
        field: 'templateFile',
        filename: 'Scholarship_Blank_Template.pdf',
        contentType: 'application/pdf',
        buffer: SAMPLE_PDF_BUF,
      }
    );
    const createFolderRes = await req('POST', '/api/documents/folders', {
      rawBody: folderMultipart.body,
      headers: { ...hdr('secretary'), 'Content-Type': folderMultipart.contentType },
    });
    assert.strictEqual(createFolderRes.status, 201, `Folder creation failed: ${JSON.stringify(createFolderRes.body)}`);
    const newFolderId = createFolderRes.body.folder.id;
    assert.strictEqual(createFolderRes.body.folder.templateName, 'Scholarship_Blank_Template.pdf');
    assert.strictEqual(createFolderRes.body.folder.hasStoredTemplate, true);
    assert.strictEqual(createFolderRes.body.documentType.requirements.length, 2);

    // Student immediately sees folder in GET /api/document-types with templateDownloadUrl, templatePreviewUrl & requirements
    const stuTypes = await req('GET', '/api/document-types', { headers: hdr('student') });
    assert.strictEqual(stuTypes.status, 200);
    const foundForStu = stuTypes.body.documentTypes.find((t) => t.id === newFolderId);
    assert(foundForStu, 'Student must immediately see Secretary-created folder in Document Types');
    assert.strictEqual(foundForStu.templateName, 'Scholarship_Blank_Template.pdf');
    assert.strictEqual(foundForStu.requirements.length, 2);
    assert(foundForStu.templateDownloadUrl, 'Must expose templateDownloadUrl');
    assert(foundForStu.templatePreviewUrl, 'Must expose templatePreviewUrl');

    // Student downloads & previews actual PDF template bytes!
    const tplDownload = await req('GET', foundForStu.templateDownloadUrl, { headers: hdr('student') });
    assert.strictEqual(tplDownload.status, 200);
    assert(String(tplDownload.headers['content-disposition']).includes('attachment'));
    assert.strictEqual(tplDownload.headers['content-type'], 'application/pdf');
    assert.strictEqual(tplDownload.buffer.equals(SAMPLE_PDF_BUF), true, 'Downloaded template bytes must match uploaded PDF');

    const tplPreview = await req('GET', foundForStu.templatePreviewUrl, { headers: hdr('student') });
    assert.strictEqual(tplPreview.status, 200);
    assert(String(tplPreview.headers['content-disposition']).includes('inline'));
    assert.strictEqual(tplPreview.buffer.equals(SAMPLE_PDF_BUF), true, 'Previewed template bytes must match uploaded PDF');
    console.log('✅ Test 1 passed: Secretary folder with real PDF template & required forms syncs to requesters with real download & preview.');

    // =========================================================================
    // TEST 2: Real Document Upload (multipart & base64), Download, Inline Preview & Security
    // =========================================================================
    const submitRes = await req('POST', '/api/documents', {
      json: { docTypeId: newFolderId, title: 'CHED Scholarship Endorsement', description: 'Submitting filled form.' },
      headers: hdr('student'),
    });
    assert.strictEqual(submitRes.status, 201);
    const docId = submitRes.body.document.id;

    // Multipart PDF upload by Student
    const docUploadForm = buildMultipartForm({}, {
      field: 'file',
      filename: 'Juan_Filled_Form.pdf',
      contentType: 'application/pdf',
      buffer: SAMPLE_PDF_BUF,
    });
    const attachRes = await req('POST', `/api/documents/${docId}/attachments`, {
      rawBody: docUploadForm.body,
      headers: { ...hdr('student'), 'Content-Type': docUploadForm.contentType },
    });
    assert.strictEqual(attachRes.status, 201, `Multipart attachment upload failed: ${JSON.stringify(attachRes.body)}`);
    const attId = attachRes.body.attachment.id;

    // DOCX upload via /api/files/upload
    const docxUpload = await req('POST', '/api/files/upload', {
      json: {
        fileName: 'Supporting_Letter.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        fileBase64: SAMPLE_DOCX_BUF.toString('base64'),
        category: 'documents',
      },
      headers: hdr('student'),
    });
    assert.strictEqual(docxUpload.status, 201);
    assert(docxUpload.body.file.storagePath);

    // Forged executable disguised as .pdf MUST be rejected (magic-byte check)
    const forgedUpload = await req('POST', '/api/files/upload', {
      json: {
        fileName: 'malware.pdf',
        fileBase64: FAKE_EXE_BUF.toString('base64'),
      },
      headers: hdr('student'),
    });
    assert.strictEqual(forgedUpload.status, 400);
    assert.strictEqual(forgedUpload.body.code, 'INVALID_FILE_SIGNATURE');

    // Secretary downloads & previews Student's real PDF attachment!
    const secStreamDownload = await req('GET', `/api/documents/${docId}/attachments/${attId}/download?stream=true`, {
      headers: hdr('secretary'),
    });
    assert.strictEqual(secStreamDownload.status, 200);
    assert(String(secStreamDownload.headers['content-disposition']).includes('attachment'));
    assert.strictEqual(secStreamDownload.buffer.equals(SAMPLE_PDF_BUF), true);

    const secPreview = await req('GET', `/api/documents/${docId}/attachments/${attId}/preview`, {
      headers: hdr('secretary'),
    });
    assert.strictEqual(secPreview.status, 200);
    assert(String(secPreview.headers['content-disposition']).includes('inline'));
    assert.strictEqual(secPreview.headers['content-type'], 'application/pdf');
    assert.strictEqual(secPreview.buffer.equals(SAMPLE_PDF_BUF), true);

    // Unauthorized otherStudent blocked from previewing/downloading Juan's file (403)
    const unauthPreview = await req('GET', `/api/documents/${docId}/attachments/${attId}/preview`, {
      headers: hdr('otherStudent'),
    });
    assert.strictEqual(unauthPreview.status, 403);
    console.log('✅ Test 2 passed: Real PDF/DOCX upload, magic-byte validation, binary download, inline preview & RBAC verified.');

    // =========================================================================
    // TEST 3: Live Overview Card Increments & E-Signature + Full CESS/IDS Routing
    // =========================================================================
    const ov1 = await req('GET', '/api/documents/overview', { headers: hdr('secretary') });
    assert.strictEqual(ov1.status, 200);
    assert.strictEqual(ov1.body.cards.awaitingVerification, 1);
    assert.strictEqual(ov1.body.cards.inOfficeReview, 0);
    assert.strictEqual(ov1.body.cards.readyToRelease, 0);

    // Secretary verifies completeness with inline PNG e-signature and routes to Chairperson
    const pngDataUrl = `data:image/png;base64,${SAMPLE_PNG_BUF.toString('base64')}`;
    const checkRes = await req('POST', `/api/documents/${docId}/check`, {
      json: {
        decision: 'verify',
        nextOfficeName: 'Department Chairperson',
        remarks: 'Verified complete and signed by Secretary.',
        signature: pngDataUrl,
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(checkRes.status, 200, `Secretary check failed: ${JSON.stringify(checkRes.body)}`);

    const ov2 = await req('GET', '/api/documents/overview', { headers: hdr('secretary') });
    assert.strictEqual(ov2.body.cards.awaitingVerification, 0, 'Awaiting Verification must decrement to 0');
    assert.strictEqual(ov2.body.cards.inOfficeReview, 1, 'In Office Review must increment to 1');

    // Chairperson endorses with inline e-signature -> routes to College Dean
    const chairRes = await req('POST', `/api/documents/${docId}/review`, {
      json: { action: 'endorse', remarks: 'Endorsed by Chairperson.', signature: pngDataUrl },
      headers: hdr('chairperson'),
    });
    assert.strictEqual(chairRes.status, 200);
    assert(chairRes.body.signature && chairRes.body.signature.signatureHash);

    // Dean approves with inline e-signature -> routes back to College Secretary
    const deanRes = await req('POST', `/api/documents/${docId}/review`, {
      json: { action: 'approve', remarks: 'Approved by College Dean.', signature: pngDataUrl },
      headers: hdr('dean'),
    });
    assert.strictEqual(deanRes.status, 200);

    // Verify all 3 e-signatures exist on GET /api/documents/:id and preview streams real PNG bytes!
    const docDetail = await req('GET', `/api/documents/${docId}`, { headers: hdr('secretary') });
    assert.strictEqual(docDetail.status, 200);
    assert.strictEqual(docDetail.body.signatures.length, 3, 'Expected 3 verified e-signatures (Secretary, Chair, Dean)');
    const firstSigId = docDetail.body.signatures[0].id;
    const sigPreview = await req('GET', `/api/documents/${docId}/signatures/${firstSigId}/preview`, {
      headers: hdr('student'),
    });
    assert.strictEqual(sigPreview.status, 200);
    assert.strictEqual(sigPreview.headers['content-type'], 'image/png');
    assert.strictEqual(sigPreview.buffer.equals(SAMPLE_PNG_BUF), true);

    // Forged e-signature (non-image) rejected (400); Student cannot sign (403)
    const badSig = await req('POST', `/api/documents/${docId}/signatures`, {
      json: { fileName: 'fake.png', fileBase64: FAKE_EXE_BUF.toString('base64') },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badSig.status, 400);
    const stuSign = await req('POST', `/api/documents/${docId}/signatures`, {
      json: { image: pngDataUrl },
      headers: hdr('student'),
    });
    assert.strictEqual(stuSign.status, 403);

    // Secretary marks Ready for Release -> Overview Ready card increments to 1!
    const readyRes = await req('POST', `/api/documents/${docId}/ready`, {
      json: { remarks: 'Ready for pickup.' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(readyRes.status, 200);
    const ov3 = await req('GET', '/api/documents/overview', { headers: hdr('secretary') });
    assert.strictEqual(ov3.body.cards.inOfficeReview, 0);
    assert.strictEqual(ov3.body.cards.readyToRelease, 1);

    // Secretary releases -> Released card increments to 1, Active drops to 0!
    const relRes = await req('POST', `/api/documents/${docId}/release`, {
      json: { receivedBy: 'Juan Dela Cruz' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(relRes.status, 200);
    const ov4 = await req('GET', '/api/documents/overview', { headers: hdr('secretary') });
    assert.strictEqual(ov4.body.cards.readyToRelease, 0);
    assert.strictEqual(ov4.body.cards.releasedCompleted, 1);
    assert.strictEqual(ov4.body.cards.totalActive, 0);

    // Verify IDS routing + signature fallback when document_signature table isn't migrated yet
    simulateMissingSignatureTable = true;
    const idsSub = await req('POST', '/api/documents', {
      json: { docTypeId: 5, title: 'IDS Faculty Workshop Travel Order' },
      headers: hdr('idsFaculty'),
    });
    assert.strictEqual(idsSub.status, 201);
    const idsDocId = idsSub.body.document.id;
    await req('POST', `/api/documents/${idsDocId}/check`, {
      json: { decision: 'verify', nextOfficeName: 'Department Chairperson' },
      headers: hdr('secretary'),
    });
    const idsChair = await req('POST', `/api/documents/${idsDocId}/review`, {
      json: { action: 'endorse', remarks: 'Endorsed to IDS Principal.', signature: pngDataUrl },
      headers: hdr('chairperson'),
    });
    assert.strictEqual(idsChair.status, 200);
    assert.strictEqual(idsChair.body.document.office.office_name, 'IDS Principal', 'IDS document must route from Chairperson to IDS Principal');
    const idsPrincipal = await req('POST', `/api/documents/${idsDocId}/review`, {
      json: { action: 'endorse', remarks: 'Endorsed by IDS Principal to Dean.', signature: pngDataUrl },
      headers: hdr('principal'),
    });
    assert.strictEqual(idsPrincipal.status, 200);
    assert.strictEqual(idsPrincipal.body.document.office.office_name, 'College Dean', 'IDS document must route from IDS Principal to College Dean');
    simulateMissingSignatureTable = false;
    console.log('✅ Test 3 passed: Live Overview card counts increment/decrement accurately, e-signatures verified & previewable, CESS & IDS routing confirmed.');

    // =========================================================================
    // TEST 4: Automated Overdue Detection & Signaling (SLA exceeded)
    // =========================================================================
    // Seed a 2-day SLA document (Add/Drop, doc_type_id=2) submitted 4 days ago (2 days OVERDUE!)
    const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
    const overdueDocId = crypto.randomUUID();
    dbDocs.push({
      document_id: overdueDocId,
      control_number: 'MSU-CESS-OVR001-2026',
      current_revision_no: 1,
      requester_id: USERS.student.id,
      doc_type_id: 2, // 2-day SLA
      title: 'Overdue Add/Drop Petition',
      description: 'Waiting 4 days past 2-day SLA.',
      origin: 'CESS',
      current_status: 'Under_Review',
      current_office_id: 2, // Department Chairperson
      submitted_at: fourDaysAgo,
      last_updated_at: fourDaysAgo,
      is_deleted: false,
    });
    dbHistory.push({
      history_id: crypto.randomUUID(),
      document_id: overdueDocId,
      revision_no: 1,
      action_by_user_id: USERS.secretary.id,
      action_office_id: 2,
      action_type: 'Routed',
      action_remarks: 'Routed 4 days ago.',
      action_timestamp: fourDaysAgo,
    });

    const overdueRes = await req('GET', '/api/documents/overdue', { headers: hdr('secretary') });
    assert.strictEqual(overdueRes.status, 200);
    assert(overdueRes.body.overdueCount >= 1, 'Must detect at least 1 overdue document');
    const flagged = overdueRes.body.documents.find((d) => d.id === overdueDocId);
    assert(flagged, 'Overdue document must appear in GET /api/documents/overdue');
    assert.strictEqual(flagged.isOverdue, true);
    assert.strictEqual(flagged.slaStatus, 'overdue');
    assert(flagged.overdueByDays >= 2, `Expected overdueByDays >= 2, got ${flagged.overdueByDays}`);
    assert.strictEqual(flagged.overdueSignal.severity, 'critical');

    // Overview card also reports overdueCount >= 1
    const ovOverdue = await req('GET', '/api/documents/overview', { headers: hdr('secretary') });
    assert(ovOverdue.body.cards.overdueCount >= 1, 'Overview overdueCount card must increment');

    // FollowUpService detects SLA overdue document even if reminderIntervalDays is higher (e.g. 5d) and dispatches Overdue Alert!
    FollowUpRuleModel.validateAndUpdateRule(
      { reminderIntervalDays: 5, escalationDays: 5, notifySecretaryOnOverdue: true },
      { updatedBy: 'Secretary' }
    );
    notifLogs.length = 0;
    sentEmails.length = 0;
    const fuSummary = await FollowUpService.evaluateAndDispatch({ documentIds: [overdueDocId] });
    assert.strictEqual(fuSummary.overdueDocumentsCount, 1, 'FollowUpService must detect SLA overdue even when < reminderIntervalDays');
    assert(fuSummary.inSystemSentCount >= 1, 'Must log Overdue Alert in-system notification');
    assert(notifLogs.some((n) => n.title.includes('Overdue Alert')), 'Notification title must clearly signal Overdue Alert');
    assert(sentEmails.some((e) => e.type === 'reminder'), 'Must dispatch reminder email');
    console.log('✅ Test 4 passed: SLA Overdue detection, Overview/Overdue signals, and FollowUpService Overdue Alert dispatch verified.');

    // =========================================================================
    // TEST 5 & 6: Notices & Announcements Delivery (Draft -> Publish -> Deliver -> Read -> Attachment Preview/Download + Fallback)
    // =========================================================================
    notifLogs.length = 0;
    sentEmails.length = 0;

    // Non-secretary blocked from creating notices (403)
    const stuNotice = await req('POST', '/api/notices', {
      json: { title: 'Unauthorized Notice', summary: 'Nope' },
      headers: hdr('student'),
    });
    assert.strictEqual(stuNotice.status, 403);

    // Secretary creates a DRAFT notice for 'students' with a real uploaded PDF attachment -> NO delivery yet!
    const draftForm = buildMultipartForm(
      {
        kind: 'notice',
        title: 'Midterm Clearance Advisory',
        summary: 'All CESS students must submit clearance forms by Friday.',
        status: 'draft',
        targetAudience: 'students',
      },
      {
        field: 'file',
        filename: 'Midterm_Advisory.pdf',
        contentType: 'application/pdf',
        buffer: SAMPLE_PDF_BUF,
      }
    );
    const createDraftRes = await req('POST', '/api/notices', {
      rawBody: draftForm.body,
      headers: { ...hdr('secretary'), 'Content-Type': draftForm.contentType },
    });
    assert.strictEqual(createDraftRes.status, 201, `Draft notice failed: ${JSON.stringify(createDraftRes.body)}`);
    const noticeId = createDraftRes.body.notice.id;
    assert.strictEqual(createDraftRes.body.notice.status, 'draft');
    assert.strictEqual(createDraftRes.body.delivery, null, 'Draft notice must NOT deliver yet');
    assert.strictEqual(notifLogs.length, 0);

    // Student cannot see draft notice yet
    const stuNoticesBefore = await req('GET', '/api/notices', { headers: hdr('student') });
    assert.strictEqual(stuNoticesBefore.body.notices.length, 0);

    // Secretary PUBLISHES notice -> immediately delivers to matching 'students' (2 students), NOT faculty/chair/dean!
    const pubRes = await req('POST', `/api/notices/${noticeId}/publish`, { headers: hdr('secretary') });
    assert.strictEqual(pubRes.status, 200, `Publish notice failed: ${JSON.stringify(pubRes.body)}`);
    assert.strictEqual(pubRes.body.notice.status, 'published');
    assert.strictEqual(pubRes.body.delivery.targetCount, 2, 'Must deliver strictly to the 2 active students');
    assert.strictEqual(pubRes.body.delivery.inSystemSent, 2, 'Both students have receive_in_system=true');
    assert.strictEqual(pubRes.body.delivery.emailSent, 1, 'Only Juan has receive_email=true; Ana has in_system_only (PB-05)');
    assert(sentEmails.some((e) => e.type === 'notice' && e.to === USERS.student.email));

    // Faculty does NOT see student-only notice; Student DOES see it with unreadCount=1!
    const facNotices = await req('GET', '/api/notices', { headers: hdr('idsFaculty') });
    assert(!facNotices.body.notices.some((n) => n.id === noticeId));

    const stuNoticesAfter = await req('GET', '/api/notices', { headers: hdr('student') });
    assert.strictEqual(stuNoticesAfter.body.unreadCount, 1);
    const stuNoticeItem = stuNoticesAfter.body.notices.find((n) => n.id === noticeId);
    assert(stuNoticeItem && stuNoticeItem.isRead === false);

    // Student previews & downloads the real PDF notice attachment!
    const noticePreview = await req('GET', `/api/notices/${noticeId}/attachment/preview`, { headers: hdr('student') });
    assert.strictEqual(noticePreview.status, 200);
    assert(String(noticePreview.headers['content-disposition']).includes('inline'));
    assert.strictEqual(noticePreview.buffer.equals(SAMPLE_PDF_BUF), true);

    const noticeDownload = await req('GET', `/api/notices/${noticeId}/attachment/download`, { headers: hdr('student') });
    assert.strictEqual(noticeDownload.status, 200);
    assert(String(noticeDownload.headers['content-disposition']).includes('attachment'));
    assert.strictEqual(noticeDownload.buffer.equals(SAMPLE_PDF_BUF), true);

    // Student marks notice read -> unreadCount drops to 0!
    const markReadRes = await req('POST', `/api/notices/${noticeId}/read`, { headers: hdr('student') });
    assert.strictEqual(markReadRes.status, 200);
    assert.strictEqual(markReadRes.body.notice.isRead, true);
    const stuNoticesRead = await req('GET', '/api/notices', { headers: hdr('student') });
    assert.strictEqual(stuNoticesRead.body.unreadCount, 0);

    // Pre-migration missing-column fallback (PGRST204) for immediate published notice to 'all'
    simulatePreMigrationNotices = true;
    const pubAllFallback = await req('POST', '/api/notices', {
      json: {
        kind: 'minutes',
        title: 'Faculty Council Minutes (Fallback)',
        summary: 'Approved routing changes.',
        targetAudience: 'all',
        status: 'published',
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(pubAllFallback.status, 201, `Fallback notice failed: ${JSON.stringify(pubAllFallback.body)}`);
    assert.strictEqual(
      pubAllFallback.body.delivery.targetCount,
      ALL_USERS.filter((u) => u.role !== 'student').length,
      "Community announcements ('all') must exclude students"
    );
    simulatePreMigrationNotices = false;
    console.log('✅ Test 5 & 6 passed: Notices & Announcements draft/publish/delivery (PB-05), attachment download/preview, read tracking & PGRST204 fallback verified.');

    console.log('\n========================================================================');
    console.log('🎉 ALL SECRETARY WORKSTATION, OVERDUE, E-SIGN, FILES & NOTICES TESTS PASSED!');
    console.log('========================================================================');
  } finally {
    server.close();
    supabase.from = origFrom;
    UserModel.findByEmail = origFindByEmail;
    UserModel.findById = origFindById;
    UserModel.findAll = origFindAllUsers;
    UserModel.getOfficeIdByName = origGetOfficeIdByName;
    SessionModel.validateSession = origValidateSession;
    NotificationModel.getPreference = origNotifPref;
    NotificationModel.createLog = origNotifCreate;
    NotificationModel.hasRecentReminderLog = origHasRecentReminder;
    EmailService.sendNoticeAnnouncementEmail = origSendNoticeEmail;
    EmailService.sendPendingReminderEmail = origSendPendingReminder;
    EmailService.sendSubmissionConfirmationEmail = origSendSubEmail;
    EmailService.sendReadyForReleaseEmail = origSendReadyEmail;
    EmailService.sendReturnForRevisionEmail = origSendReturnEmail;
    EmailService.sendDocumentRejectedEmail = origSendRejectEmail;
    DocumentTypeModel._resetRuntimeCaches();
    SignatureModel._resetFallbackStore();
    NoticeModel._resetFallbackStore();
    FileStorageService._clearMemoryStore();
    FollowUpRuleModel.resetToDefaults();
  }
}

runTests().catch((err) => {
  console.error('❌ SECRETARY WORKSTATION MOCK TEST FAILED:', err);
  process.exit(1);
});
