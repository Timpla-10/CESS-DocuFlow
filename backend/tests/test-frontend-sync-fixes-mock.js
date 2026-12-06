/**
 * Isolated Mock Regression Test: Frontend (`f5e3bd3`) Sync Fixes (Items 1–6)
 *
 * Uses strictly isolated in-memory mocks (NEVER touches live Supabase or sends SMTP emails):
 *  1. `.docx` official template & faculty syllabus `previewUrl` appends `?raw=true` (streams genuine
 *     OOXML DOCX bytes for client-side `DocxViewer`), while `htmlPreviewUrl` keeps rendered HTML and
 *     PDF syllabi keep `/preview` without `?raw=true`.
 *  2. Persistent `/api/faculty-profiles` (`GET`, `GET /:ownerId`, `PUT /:ownerId`) with RBAC,
 *     unit scoping, credential-metadata privacy, `docuflow-file:` stripping & PGRST204 fallback.
 *  3. Self-service `PATCH /api/auth/me/avatar` & `PATCH /api/auth/me/signature` for all active roles,
 *     XSS/malicious URL rejection, clearing with `null`, and missing-column (`42703`) fallback.
 *  4. `PATCH /api/folders/:id` & `POST /api/documents/archive-folder` (Secretary + Dean bulk archiving,
 *     origin/type filtering, immutable history, and RBAC guards).
 *  5. `GET /api/auth/directory` hides `idNumber` from non-secretaries and exposes it to Secretary.
 *  6. Community announcements (`targetAudience: 'all'`) exclude students, and Service Feedback
 *     `otherService` accepts 1..150 chars + echoes `otherService` in the response payload.
 */
const assert = require('assert');
const http = require('http');
const crypto = require('crypto');

process.env.SUPABASE_URL = 'https://placeholder.invalid';
process.env.SUPABASE_ANON_KEY = 'placeholder-anon-key';
process.env.ALLOW_HEADER_AUTH = 'true';
process.env.NODE_ENV = 'test';

const app = require('../server');
const supabase = require('../config/database');
const UserModel = require('../models/userModel');
const SessionModel = require('../models/sessionModel');
const DirectoryModel = require('../models/directoryModel');
const DocumentTypeModel = require('../models/documentTypeModel');
const FacultyProfileModel = require('../models/facultyProfileModel');
const NoticeModel = require('../models/noticeModel');
const NotificationModel = require('../models/notificationModel');
const ServiceFeedbackModel = require('../models/serviceFeedbackModel');
const FileStorageService = require('../services/fileStorageService');
const EmailService = require('../services/emailService');

const USERS = {
  secretary: {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: '11111111-1111-4111-8111-111111111111',
    idNumber: '1000001',
    name: 'Ms. Carmela Ortiz',
    email: 'cess.secretary@msunaawan.edu.ph',
    role: 'secretary',
    origin: 'CESS',
    roleLabel: 'College Secretary',
    department: 'Office of the College Secretary',
    position: 'College Secretary',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [1],
    officeNames: ['College Secretary'],
    avatarUrl: null,
    avatar_url: null,
    signatureUrl: null,
    signature_url: null,
  },
  dean: {
    id: '22222222-2222-4222-8222-222222222222',
    user_id: '22222222-2222-4222-8222-222222222222',
    idNumber: '1000002',
    name: 'Dr. Roberto Reyes',
    email: 'cess.dean@msunaawan.edu.ph',
    role: 'dean',
    origin: 'CESS',
    roleLabel: 'College Dean',
    department: 'Office of the College Dean',
    position: 'College Dean',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [3],
    officeNames: ['College Dean'],
    avatarUrl: null,
    avatar_url: null,
    signatureUrl: null,
    signature_url: null,
  },
  cessFaculty: {
    id: '33333333-3333-4333-8333-333333333333',
    user_id: '33333333-3333-4333-8333-333333333333',
    idNumber: '1000003',
    name: 'Prof. Ana Lim',
    email: 'ana.lim@msunaawan.edu.ph',
    role: 'faculty',
    origin: 'CESS',
    roleLabel: 'CESS Faculty',
    department: 'Department of Secondary and Elementary Education',
    position: 'Assistant Professor',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [],
    officeNames: [],
    avatarUrl: null,
    avatar_url: null,
    signatureUrl: null,
    signature_url: null,
  },
  idsFaculty: {
    id: '44444444-4444-4444-8444-444444444444',
    user_id: '44444444-4444-4444-8444-444444444444',
    idNumber: '1000004',
    name: 'Mr. Jose Dela Cruz',
    email: 'jose.delacruz@msunaawan.edu.ph',
    role: 'faculty',
    origin: 'IDS',
    roleLabel: 'IDS Faculty',
    department: 'Integrated Developmental School',
    position: 'Teacher III',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [],
    officeNames: [],
    avatarUrl: null,
    avatar_url: null,
    signatureUrl: null,
    signature_url: null,
  },
  cessStudent: {
    id: '55555555-5555-4555-8555-555555555555',
    user_id: '55555555-5555-4555-8555-555555555555',
    idNumber: '2026001',
    name: 'Juan Dela Cruz',
    email: 'juan.delacruz@msunaawan.edu.ph',
    role: 'student',
    origin: 'CESS',
    roleLabel: 'Student',
    department: 'BSED Mathematics',
    position: 'Student',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [],
    officeNames: [],
    avatarUrl: null,
    avatar_url: null,
    signatureUrl: null,
    signature_url: null,
  },
};

const ALL_USERS = Object.values(USERS);

const SAMPLE_PDF_BUF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
  'utf8'
);

const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeRequest(port, method, urlPath, { json, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    let bodyBuf = null;
    if (json !== undefined) {
      bodyBuf = Buffer.from(JSON.stringify(json), 'utf8');
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = bodyBuf.length;
    }

    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString('utf8');
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed, text, buffer });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function runTests() {
  console.log('🧪 MOCK REGRESSION: FRONTEND (f5e3bd3) SYNC FIXES (ITEMS 1–6)');
  console.log('==============================================================\n');

  const origFrom = supabase.from;
  const origFindAll = UserModel.findAll;
  const origFindById = UserModel.findById;
  const origFindByEmail = UserModel.findByEmail;
  const origGetOfficeIdByName = UserModel.getOfficeIdByName;
  const origValidateSession = SessionModel.validateSession;
  const origNotifPref = NotificationModel.getPreference;
  const origNotifCreate = NotificationModel.createLog;
  const origSendNoticeEmail = EmailService.sendNoticeAnnouncementEmail;

  // In-memory mock DB tables
  const dbFacultyProfiles = new Map();
  const dbUserMedia = new Map(); // user_id -> { avatar_url, signature_url }
  const dbDocTypes = [
    {
      doc_type_id: 5,
      type_name: 'Travel Order',
      description: 'Official travel order',
      standard_processing_days: 5,
      audience: 'faculty',
      origin: 'ALL',
      is_active: true,
      category: 'faculty_requests',
      purpose: 'Faculty official travel approvals',
      template_url: null,
      template_name: null,
    },
    {
      doc_type_id: 9,
      type_name: 'Leave Application',
      description: 'Official leave application',
      standard_processing_days: 3,
      audience: 'faculty',
      origin: 'ALL',
      is_active: true,
      category: 'faculty_requests',
      purpose: 'Faculty leave approvals',
      template_url: null,
      template_name: null,
    },
  ];
  const dbDocs = [
    {
      document_id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      control_number: 'MSU-CESS-TO01-2026',
      current_revision_no: 1,
      requester_id: USERS.cessFaculty.id,
      doc_type_id: 5,
      title: 'CESS Seminar Travel Order',
      description: 'CESS Travel Order',
      origin: 'CESS',
      current_status: 'Released',
      current_office_id: null,
      submitted_at: '2026-08-15T08:00:00.000Z',
      last_updated_at: '2026-08-20T08:00:00.000Z',
      is_deleted: false,
    },
    {
      document_id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
      control_number: 'MSU-IDS-TO02-2026',
      current_revision_no: 1,
      requester_id: USERS.idsFaculty.id,
      doc_type_id: 5,
      title: 'IDS Workshop Travel Order',
      description: 'IDS Travel Order',
      origin: 'IDS',
      current_status: 'Under_Review',
      current_office_id: 3,
      submitted_at: '2026-09-01T08:00:00.000Z',
      last_updated_at: '2026-09-02T08:00:00.000Z',
      is_deleted: false,
    },
    {
      document_id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3',
      control_number: 'MSU-CESS-LV01-2026',
      current_revision_no: 1,
      requester_id: USERS.cessFaculty.id,
      doc_type_id: 9,
      title: 'CESS Leave Application',
      description: 'Should remain untouched when archiving doc_type 5',
      origin: 'CESS',
      current_status: 'Released',
      current_office_id: null,
      submitted_at: '2026-09-10T08:00:00.000Z',
      last_updated_at: '2026-09-11T08:00:00.000Z',
      is_deleted: false,
    },
  ];
  const dbHistory = [];
  const dbOffices = [
    { office_id: 1, office_name: 'College Secretary', office_type: 'Administrative', is_active: true },
    { office_id: 2, office_name: 'Department Chairperson', office_type: 'Academic', is_active: true },
    { office_id: 3, office_name: 'College Dean', office_type: 'Executive', is_active: true },
  ];
  const dbAnnouncements = [];
  const dbFeedback = [];
  const dbSubjects = [];
  const dbSyllabi = [];
  const notifLogs = [];
  const sentEmails = [];

  let simulateMissingProfileColumns = false;
  let simulateMissingUserMediaColumn = false;

  // Reset runtime caches/stores
  DirectoryModel._resetOfficialTemplateMemory();
  DocumentTypeModel._resetRuntimeCaches();
  FacultyProfileModel._resetFallbackStore();
  NoticeModel._resetFallbackStore();
  ServiceFeedbackModel._resetFallbackStore();
  FileStorageService._clearMemoryStore();
  UserModel._resetIdNumberCache();

  function buildUserWithMedia(u) {
    if (!u) return null;
    const saved = dbUserMedia.get(u.id);
    return {
      ...u,
      avatarUrl: saved && 'avatar_url' in saved ? saved.avatar_url : u.avatarUrl,
      avatar_url: saved && 'avatar_url' in saved ? saved.avatar_url : u.avatar_url,
      signatureUrl: saved && 'signature_url' in saved ? saved.signature_url : u.signatureUrl,
      signature_url: saved && 'signature_url' in saved ? saved.signature_url : u.signature_url,
    };
  }

  UserModel.findAll = async () => ALL_USERS.map(buildUserWithMedia);
  UserModel.findById = async (id) => {
    const found = ALL_USERS.find((u) => u.id === id);
    if (!found) return null;
    // Simulate UserModel.normalizeUserRow merging USER_MEDIA_FALLBACK when column is missing
    const row = {
      user_id: found.id,
      university_email: found.email,
      first_name: found.name.split(' ')[0],
      last_name: found.name.split(' ').slice(1).join(' '),
      department_or_office: found.department,
      account_status: found.account_status,
      is_whitelisted: found.is_whitelisted,
      id_number: found.idNumber,
      avatar_url: dbUserMedia.get(found.id)?.avatar_url ?? found.avatar_url,
      signature_url: dbUserMedia.get(found.id)?.signature_url ?? found.signature_url,
      user_role: [{ role: { role_name: found.role === 'secretary' ? 'CESS_Secretary' : found.role === 'dean' ? 'College_Dean' : found.role === 'faculty' ? (found.origin === 'IDS' ? 'IDS_Faculty' : 'CESS_Faculty') : 'Student' } }],
      user_office: [],
    };
    const normalized = UserModel._normalizeUserRow(row);
    return {
      ...buildUserWithMedia(found),
      avatarUrl: normalized.avatarUrl,
      avatar_url: normalized.avatar_url,
      signatureUrl: normalized.signatureUrl,
      signature_url: normalized.signature_url,
    };
  };
  UserModel.findByEmail = async (email) => {
    const found = ALL_USERS.find((u) => u.email.toLowerCase() === String(email || '').toLowerCase());
    return found ? UserModel.findById(found.id) : null;
  };
  UserModel.getOfficeIdByName = async (name) => {
    const o = dbOffices.find((x) => x.office_name === name);
    return o ? o.office_id : null;
  };
  SessionModel.validateSession = async () => null;
  NotificationModel.getPreference = async () => ({ receive_in_system: true, receive_email: true });
  NotificationModel.createLog = async (entry) => {
    notifLogs.push(entry);
    return entry;
  };
  EmailService.sendNoticeAnnouncementEmail = async (payload) => {
    sentEmails.push(payload);
    return { sent: true };
  };

  // Mock Supabase query builder
  supabase.from = (table) => {
    const t = String(table || '').toLowerCase();
    const state = { filters: [], op: 'select', payload: null };

    const applyFilters = (rows) =>
      rows.filter((r) =>
        state.filters.every((f) => {
          if (f.kind === 'eq') return String(r[f.col]) === String(f.val);
          if (f.kind === 'ilike') return String(r[f.col] || '').toLowerCase() === String(f.val || '').toLowerCase();
          if (f.kind === 'in') return Array.isArray(f.val) && f.val.map(String).includes(String(r[f.col]));
          return true;
        })
      );

    const builder = {
      select() { return builder; },
      order() { return builder; },
      limit() { return builder; },
      eq(col, val) { state.filters.push({ kind: 'eq', col, val }); return builder; },
      ilike(col, val) { state.filters.push({ kind: 'ilike', col, val }); return builder; },
      in(col, val) { state.filters.push({ kind: 'in', col, val }); return builder; },
      neq() { return builder; },
      gte() { return builder; },
      lte() { return builder; },
      insert(payload) { state.op = 'insert'; state.payload = payload; return builder; },
      update(payload) { state.op = 'update'; state.payload = payload; return builder; },
      upsert(payload) { state.op = 'upsert'; state.payload = payload; return builder; },
      delete() { state.op = 'delete'; return builder; },
      single() { state.single = true; return exec(); },
      maybeSingle() { state.maybeSingle = true; return exec(); },
      then(resolve, reject) { return exec().then(resolve, reject); },
    };

    async function exec() {
      if (t === 'faculty_profile') {
        if (state.op === 'upsert' || state.op === 'insert') {
          if (simulateMissingProfileColumns && 'specialties' in state.payload) {
            return { data: null, error: { code: 'PGRST204', message: "Could not find the 'specialties' column of 'faculty_profile' in the schema cache" } };
          }
          const existing = dbFacultyProfiles.get(state.payload.user_id) || { profile_id: dbFacultyProfiles.size + 1 };
          const merged = { ...existing, ...state.payload };
          dbFacultyProfiles.set(state.payload.user_id, merged);
          return { data: merged, error: null };
        }
        const rows = applyFilters(Array.from(dbFacultyProfiles.values()));
        if (state.maybeSingle || state.single) return { data: rows[0] || null, error: null };
        return { data: rows, error: null };
      }

      if (t === 'user') {
        if (state.op === 'update') {
          if (simulateMissingUserMediaColumn && ('avatar_url' in state.payload || 'signature_url' in state.payload)) {
            return { data: null, error: { code: '42703', message: 'column "avatar_url" of relation "User" does not exist' } };
          }
          const eqId = state.filters.find((f) => f.col === 'user_id')?.val;
          if (eqId) {
            const cur = dbUserMedia.get(eqId) || {};
            if ('avatar_url' in state.payload) cur.avatar_url = state.payload.avatar_url;
            if ('signature_url' in state.payload) cur.signature_url = state.payload.signature_url;
            dbUserMedia.set(eqId, cur);
          }
          return { data: [state.payload], error: null };
        }
        return { data: [], error: null };
      }

      if (t === 'document_type') {
        if (state.op === 'update') {
          const rows = applyFilters(dbDocTypes);
          for (const row of rows) Object.assign(row, state.payload);
          return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
        }
        const rows = applyFilters(dbDocTypes);
        return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
      }

      if (t === 'required_form') {
        return { data: [], error: null };
      }

      if (t === 'office') {
        const rows = applyFilters(dbOffices);
        return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
      }

      if (t === 'document_request') {
        if (state.op === 'update') {
          const rows = applyFilters(dbDocs);
          for (const row of rows) Object.assign(row, state.payload);
          return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
        }
        const rows = applyFilters(dbDocs).map((d) => ({
          ...d,
          document_type: dbDocTypes.find((dt) => dt.doc_type_id === d.doc_type_id) || null,
          office: dbOffices.find((o) => o.office_id === d.current_office_id) || null,
          document_history: dbHistory.filter((h) => h.document_id === d.document_id),
        }));
        return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
      }

      if (t === 'document_history') {
        if (state.op === 'insert') {
          const rec = { history_id: crypto.randomUUID(), action_timestamp: new Date().toISOString(), ...state.payload };
          dbHistory.push(rec);
          return { data: rec, error: null };
        }
        const rows = applyFilters(dbHistory);
        return { data: rows, error: null };
      }

      if (t === 'announcement') {
        if (state.op === 'insert') {
          const rec = { announcement_id: dbAnnouncements.length + 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...state.payload };
          dbAnnouncements.push(rec);
          return { data: rec, error: null };
        }
        const rows = applyFilters(dbAnnouncements);
        return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
      }

      if (t === 'service_feedback') {
        if (state.op === 'insert') {
          const rec = { feedback_id: crypto.randomUUID(), submitted_at: new Date().toISOString(), ...state.payload };
          dbFeedback.push(rec);
          return { data: rec, error: null };
        }
        const rows = applyFilters(dbFeedback);
        return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
      }

      if (t === 'subject') {
        if (state.op === 'insert') {
          const rec = { subject_id: dbSubjects.length + 1, ...state.payload };
          dbSubjects.push(rec);
          return { data: rec, error: null };
        }
        const rows = applyFilters(dbSubjects);
        return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
      }

      if (t === 'syllabus') {
        if (state.op === 'insert' || state.op === 'upsert') {
          const rec = { syllabus_id: dbSyllabi.length + 1, uploaded_at: new Date().toISOString(), ...state.payload };
          dbSyllabi.push(rec);
          return { data: rec, error: null };
        }
        const rows = applyFilters(dbSyllabi);
        return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
      }

      return { data: state.single || state.maybeSingle ? null : [], error: null };
    }

    return builder;
  };

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  const req = (method, p, opts) => makeRequest(port, method, p, opts);
  const hdr = (key) => ({ 'x-user-email': USERS[key].email });

  try {
    // =========================================================================
    // TEST 1: `.docx` Preview URLs (`?raw=true`) + HTML Fallback + PDF Unchanged
    // =========================================================================
    const tplRes = await req('GET', '/api/directory/template', { headers: hdr('cessFaculty') });
    assert.strictEqual(tplRes.status, 200);
    assert.strictEqual(tplRes.body.template.previewUrl, '/api/directory/template/preview?raw=true');
    assert.strictEqual(tplRes.body.template.htmlPreviewUrl, '/api/directory/template/preview');

    const tplRawPrev = await req('GET', tplRes.body.template.previewUrl, { headers: hdr('cessFaculty') });
    assert.strictEqual(tplRawPrev.status, 200);
    assert.strictEqual(
      tplRawPrev.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    assert.strictEqual(tplRawPrev.buffer[0], 0x50);
    assert.strictEqual(tplRawPrev.buffer[1], 0x4b);

    const tplHtmlPrev = await req('GET', tplRes.body.template.htmlPreviewUrl, { headers: hdr('cessFaculty') });
    assert.strictEqual(tplHtmlPrev.status, 200);
    assert(tplHtmlPrev.headers['content-type'].includes('text/html'));

    // Upload a .docx syllabus -> previewUrl has ?raw=true (DOCX bytes); upload a .pdf syllabus -> previewUrl has NO ?raw=true
    const realDocx = FileStorageService.buildValidDocxBuffer({
      title: 'EDUC 101 Syllabus',
      subtitle: 'Prof. Ana Lim',
      sections: [{ heading: 'Objectives', lines: ['Master developmental pedagogy.'] }],
    });
    const upDocxSyl = await req('POST', '/api/directory/syllabi', {
      headers: hdr('secretary'),
      json: {
        facultyId: 'fac-1',
        subjectCode: 'EDUC 101',
        subjectName: 'The Child and Adolescent Learner',
        fileName: 'EDUC101_2026.docx',
        fileBase64: realDocx.toString('base64'),
      },
    });
    assert.strictEqual(upDocxSyl.status, 201);
    assert(upDocxSyl.body.syllabus.previewUrl.endsWith('/preview?raw=true'));
    const docxSylRaw = await req('GET', upDocxSyl.body.syllabus.previewUrl, { headers: hdr('cessStudent') });
    assert.strictEqual(docxSylRaw.status, 200);
    assert.strictEqual(docxSylRaw.buffer[0], 0x50);
    assert.strictEqual(docxSylRaw.buffer[1], 0x4b);

    const upPdfSyl = await req('POST', '/api/directory/syllabi', {
      headers: hdr('secretary'),
      json: {
        facultyId: USERS.cessFaculty.id,
        subjectCode: 'EDUC 205',
        subjectName: 'Assessment in Learning 1',
        fileName: 'EDUC205_2026.pdf',
        fileBase64: SAMPLE_PDF_BUF.toString('base64'),
      },
    });
    assert.strictEqual(upPdfSyl.status, 201);
    assert(upPdfSyl.body.syllabus.previewUrl.endsWith('/preview'), 'PDF previewUrl should not append ?raw=true');
    assert(!upPdfSyl.body.syllabus.previewUrl.includes('?raw=true'));
    console.log('✅ Test 1 passed: .docx template/syllabus previewUrls stream raw OOXML for DocxViewer while preserving HTML preview & PDF preview.');

    // =========================================================================
    // TEST 2: Persistent `/api/faculty-profiles` (RBAC, Unit Scoping, Credentials Privacy, PGRST204 Fallback)
    // =========================================================================
    // Student blocked from saving faculty profile (403)
    const stuSaveProf = await req('PUT', `/api/faculty-profiles/${USERS.cessFaculty.id}`, {
      headers: hdr('cessStudent'),
      json: { name: 'Hacker', title: 'Student' },
    });
    assert.strictEqual(stuSaveProf.status, 403);

    // Cross-faculty edit blocked (403)
    const crossFacSave = await req('PUT', `/api/faculty-profiles/${USERS.cessFaculty.id}`, {
      headers: hdr('idsFaculty'),
      json: { name: 'Prof. Ana Lim', title: 'Assistant Professor' },
    });
    assert.strictEqual(crossFacSave.status, 403);

    // CESS Faculty saves own profile (with dead docuflow-file: subject link stripped cleanly!)
    const cessSave = await req('PUT', `/api/faculty-profiles/${USERS.cessFaculty.id}`, {
      headers: hdr('cessFaculty'),
      json: {
        name: 'Prof. Ana Lim',
        title: 'Assistant Professor III',
        email: 'ana.lim@msunaawan.edu.ph',
        specialties: 'Child Development, OBE Assessment',
        biography: 'Dedicated educator at MSU-Naawan CESS.',
        education: [{ id: 'ed-1', title: 'MA Education', institution: 'MSU-IIT', year: '2020' }],
        accomplishments: [{ id: 'ac-1', title: 'Best Faculty Researcher', institution: 'MSU-Naawan', year: '2025' }],
        subjects: [
          {
            id: 'sub-1',
            code: 'educ 101',
            title: 'The Child and Adolescent Learner',
            syllabusFile: 'EDUC101_2026.docx',
            syllabusUrl: 'docuflow-file:dead-local-id',
          },
        ],
        credentials: [
          {
            id: 'cred-1',
            title: 'PRC License',
            category: 'License',
            fileName: 'prc.pdf',
            format: 'application/pdf',
            uploadedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        version: 1,
      },
    });
    assert.strictEqual(cessSave.status, 200, `Faculty profile save failed: ${JSON.stringify(cessSave.body)}`);
    assert.strictEqual(cessSave.body.profile.ownerId, USERS.cessFaculty.id);
    assert.strictEqual(cessSave.body.profile.subjects[0].code, 'EDUC 101');
    assert.strictEqual(cessSave.body.profile.subjects[0].syllabusUrl, undefined, 'docuflow-file: URL must be stripped');
    assert.strictEqual(cessSave.body.profile.credentials.length, 1, 'Owner sees own credential metadata');

    // IDS Faculty saves own profile under simulated PGRST204 pre-migration missing columns!
    simulateMissingProfileColumns = true;
    const idsSave = await req('PUT', `/api/faculty-profiles/${USERS.idsFaculty.id}`, {
      headers: hdr('idsFaculty'),
      json: {
        name: 'Mr. Jose Dela Cruz',
        title: 'Teacher III',
        email: 'jose.delacruz@msunaawan.edu.ph',
        specialties: 'STEM, Environmental Science',
        biography: 'IDS STEM faculty member.',
        education: [],
        accomplishments: [],
        subjects: [],
        credentials: [
          { id: 'cred-ids', title: 'LET License', category: 'License', fileName: 'let.pdf', format: 'application/pdf' },
        ],
        version: 1,
      },
    });
    assert.strictEqual(idsSave.status, 200, `PGRST204 fallback profile save failed: ${JSON.stringify(idsSave.body)}`);
    simulateMissingProfileColumns = false;

    // CESS Student lists profiles -> sees CESS faculty (WITHOUT credentials), does NOT see IDS faculty!
    const stuListProf = await req('GET', '/api/faculty-profiles', { headers: hdr('cessStudent') });
    assert.strictEqual(stuListProf.status, 200);
    assert.strictEqual(stuListProf.body.count, 1);
    assert.strictEqual(stuListProf.body.profiles[0].ownerId, USERS.cessFaculty.id);
    assert.deepStrictEqual(stuListProf.body.profiles[0].credentials, [], 'Student must not see faculty credential metadata');

    // Secretary lists profiles -> sees BOTH CESS & IDS profiles WITH credential metadata!
    const secListProf = await req('GET', '/api/faculty-profiles', { headers: hdr('secretary') });
    assert.strictEqual(secListProf.status, 200);
    assert.strictEqual(secListProf.body.count, 2);
    const secCessProf = secListProf.body.profiles.find((p) => p.ownerId === USERS.cessFaculty.id);
    assert.strictEqual(secCessProf.credentials.length, 1);

    // CESS Student blocked from GET /:ownerId of IDS faculty (403)
    const crossUnitProf = await req('GET', `/api/faculty-profiles/${USERS.idsFaculty.id}`, { headers: hdr('cessStudent') });
    assert.strictEqual(crossUnitProf.status, 403);
    console.log('✅ Test 2 passed: /api/faculty-profiles CRUD, RBAC, unit scoping, credential privacy, docuflow-file stripping & PGRST204 fallback verified.');

    // =========================================================================
    // TEST 3: Self-Service `PATCH /api/auth/me/avatar` & `PATCH /api/auth/me/signature`
    // =========================================================================
    // Student updates own avatar -> 200 & reflected in GET /api/auth/me
    const stuAv = await req('PATCH', '/api/auth/me/avatar', {
      headers: hdr('cessStudent'),
      json: { avatar_url: SAMPLE_PNG_DATA_URL },
    });
    assert.strictEqual(stuAv.status, 200, `Avatar update failed: ${JSON.stringify(stuAv.body)}`);
    assert.strictEqual(stuAv.body.avatarUrl, SAMPLE_PNG_DATA_URL);

    const stuMeAfterAv = await req('GET', '/api/auth/me', { headers: hdr('cessStudent') });
    assert.strictEqual(stuMeAfterAv.body.user.avatarUrl, SAMPLE_PNG_DATA_URL);

    // Faculty updates own signature under missing-column (42703) pre-migration fallback!
    simulateMissingUserMediaColumn = true;
    const facSig = await req('PATCH', '/api/auth/me/signature', {
      headers: hdr('cessFaculty'),
      json: { signature_url: SAMPLE_PNG_DATA_URL },
    });
    assert.strictEqual(facSig.status, 200, `Signature 42703 fallback failed: ${JSON.stringify(facSig.body)}`);
    assert.strictEqual(facSig.body.signatureUrl, SAMPLE_PNG_DATA_URL);

    const facMeAfterSig = await req('GET', '/api/auth/me', { headers: hdr('cessFaculty') });
    assert.strictEqual(facMeAfterSig.body.user.signatureUrl, SAMPLE_PNG_DATA_URL);
    simulateMissingUserMediaColumn = false;

    // Clearing avatar with null -> 200
    const clearAv = await req('PATCH', '/api/auth/me/avatar', {
      headers: hdr('cessStudent'),
      json: { avatar_url: null },
    });
    assert.strictEqual(clearAv.status, 200);
    assert.strictEqual(clearAv.body.avatarUrl, null);

    // Unsafe URLs (javascript:, SVG XSS, docuflow-file:) rejected -> 400
    for (const badUrl of [
      'javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zy8+',
      'docuflow-file:local-blob',
    ]) {
      const badRes = await req('PATCH', '/api/auth/me/avatar', {
        headers: hdr('cessStudent'),
        json: { avatar_url: badUrl },
      });
      assert.strictEqual(badRes.status, 400, `Unsafe URL '${badUrl}' must be rejected with 400`);
    }
    console.log('✅ Test 3 passed: PATCH /api/auth/me/avatar & /signature work for non-secretaries, reject unsafe URLs & support 42703 fallback.');

    // =========================================================================
    // TEST 4: `PATCH /api/folders/:id` & `POST /api/documents/archive-folder`
    // =========================================================================
    // Non-secretary blocked on PATCH /api/folders/5 (403)
    const facPatchFolder = await req('PATCH', '/api/folders/5', {
      headers: hdr('cessFaculty'),
      json: { name: 'Unauthorized Rename' },
    });
    assert.strictEqual(facPatchFolder.status, 403);

    // Secretary updates folder via PATCH /api/folders/5 -> 200
    const secPatchFolder = await req('PATCH', '/api/folders/5', {
      headers: hdr('secretary'),
      json: { name: 'Travel Order (Official)', description: 'Updated via PATCH' },
    });
    assert.strictEqual(secPatchFolder.status, 200, `PATCH /api/folders/5 failed: ${JSON.stringify(secPatchFolder.body)}`);
    assert.strictEqual(secPatchFolder.body.folder.name, 'Travel Order (Official)');

    // Faculty blocked on POST /api/documents/archive-folder (403)
    const facArchiveBlocked = await req('POST', '/api/documents/archive-folder', {
      headers: hdr('cessFaculty'),
      json: { typeIds: ['dt-5'] },
    });
    assert.strictEqual(facArchiveBlocked.status, 403);

    // Empty targets blocked (400)
    const emptyArchive = await req('POST', '/api/documents/archive-folder', {
      headers: hdr('secretary'),
      json: { typeIds: [], folderIds: [] },
    });
    assert.strictEqual(emptyArchive.status, 400);

    // Dean archives Travel Order ('dt-5') for origin 'CESS' only -> archives doc 1 ONLY (not IDS doc 2, not Leave doc 3!)
    const deanArchive = await req('POST', '/api/documents/archive-folder', {
      headers: hdr('dean'),
      json: {
        typeIds: ['dt-5'],
        origin: 'CESS',
        fiscalYears: ['2026-2027'],
        fiscalYearMode: 'auto',
        archivedAt: '2026-12-06T12:00:00.000Z',
      },
    });
    assert.strictEqual(deanArchive.status, 200, `Archive folder failed: ${JSON.stringify(deanArchive.body)}`);
    assert.strictEqual(deanArchive.body.archivedCount, 1);
    assert.deepStrictEqual(deanArchive.body.archivedIds, ['dddddddd-dddd-4ddd-8ddd-ddddddddddd1']);
    assert.strictEqual(dbDocs[0].current_status, 'Archived');
    assert.strictEqual(dbDocs[1].current_status, 'Under_Review', 'IDS doc must remain untouched when origin=CESS');
    assert.strictEqual(dbDocs[2].current_status, 'Released', 'Leave Application doc must remain untouched');
    assert(
      dbHistory.some(
        (h) =>
          h.document_id === 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1' &&
          h.action_type === 'Archived' &&
          h.action_remarks.includes('2026-2027')
      ),
      'Immutable Archived history record must capture fiscal year'
    );
    console.log('✅ Test 4 passed: PATCH /api/folders/:id and POST /api/documents/archive-folder verified.');

    // =========================================================================
    // TEST 5: `GET /api/auth/directory` Hides `idNumber` from Non-Secretaries
    // =========================================================================
    const stuDir = await req('GET', '/api/auth/directory', { headers: hdr('cessStudent') });
    assert.strictEqual(stuDir.status, 200);
    assert(stuDir.body.users.length > 0);
    assert(
      stuDir.body.users.every((u) => !Object.prototype.hasOwnProperty.call(u, 'idNumber')),
      'Student must NEVER receive idNumber from GET /api/auth/directory'
    );

    const facDir = await req('GET', '/api/auth/directory', { headers: hdr('cessFaculty') });
    assert.strictEqual(facDir.status, 200);
    assert(
      facDir.body.users.every((u) => !Object.prototype.hasOwnProperty.call(u, 'idNumber')),
      'Faculty must NEVER receive idNumber from GET /api/auth/directory'
    );

    const secDir = await req('GET', '/api/auth/directory', { headers: hdr('secretary') });
    assert.strictEqual(secDir.status, 200);
    const secEntry = secDir.body.users.find((u) => u.id === USERS.cessStudent.id);
    assert(secEntry && secEntry.idNumber === '2026001', 'Secretary must still receive idNumber in directory');
    console.log('✅ Test 5 passed: GET /api/auth/directory omits idNumber for non-secretaries and retains it for Secretary.');

    // =========================================================================
    // TEST 6: Community Announcements (`all`) Exclude Students + Feedback `otherService` 1..150 Chars
    // =========================================================================
    notifLogs.length = 0;
    sentEmails.length = 0;

    const noticeRes = await req('POST', '/api/notices', {
      headers: hdr('secretary'),
      json: {
        kind: 'notice',
        status: 'published',
        targetAudience: 'all',
        title: 'College Faculty & Staff General Assembly',
        summary: 'All non-student college personnel are invited.',
      },
    });
    assert.strictEqual(noticeRes.status, 201);
    const noticeId = noticeRes.body.notice.id;
    const expectedNonStudents = ALL_USERS.filter((u) => u.role !== 'student').length;
    assert.strictEqual(noticeRes.body.delivery.targetCount, expectedNonStudents);
    assert(
      !notifLogs.some((n) => n.recipientId === USERS.cessStudent.id),
      'Student must NOT receive in-system notification for targetAudience="all"'
    );
    assert(
      !sentEmails.some((e) => e.to === USERS.cessStudent.email),
      'Student must NOT receive email for targetAudience="all"'
    );

    // Student listing & direct fetch blocked from 'all' community announcement
    const stuNotices = await req('GET', '/api/notices', { headers: hdr('cessStudent') });
    assert.strictEqual(stuNotices.status, 200);
    assert(!stuNotices.body.notices.some((n) => n.id === noticeId));

    const stuNoticeDetail = await req('GET', `/api/notices/${noticeId}`, { headers: hdr('cessStudent') });
    assert.strictEqual(stuNoticeDetail.status, 403);

    // Faculty DOES see the 'all' announcement
    const facNotices = await req('GET', '/api/notices', { headers: hdr('cessFaculty') });
    assert(facNotices.body.notices.some((n) => n.id === noticeId));

    // Service feedback with short 2-char `otherService: "ID"` succeeds (1..150) & returns `otherService` alias
    const shortValidFb = await req('POST', '/api/service-feedback', {
      headers: hdr('cessStudent'),
      json: {
        service: 'Other college services',
        otherService: 'ID',
        rating: 5,
        comments: 'Quick ID validation desk.',
      },
    });
    assert.strictEqual(shortValidFb.status, 201, `Short otherService failed: ${JSON.stringify(shortValidFb.body)}`);
    assert.strictEqual(shortValidFb.body.feedback.otherService, 'ID');
    assert.strictEqual(shortValidFb.body.feedback.otherServiceSpecification, 'ID');
    assert.strictEqual(shortValidFb.body.feedback.serviceDisplay, 'Other college services — ID');

    // Whitespace-only otherService still blocked -> 400
    const blankFb = await req('POST', '/api/service-feedback', {
      headers: hdr('cessStudent'),
      json: {
        service: 'Other college services',
        otherService: '   ',
        rating: 4,
      },
    });
    assert.strictEqual(blankFb.status, 400);
    assert.strictEqual(blankFb.body.code, 'OTHER_SERVICE_SPECIFICATION_REQUIRED');
    console.log('✅ Test 6 passed: Community announcements exclude students and service feedback otherService (1..150 + alias) verified.');

    console.log('\n==============================================================');
    console.log('🎉 ALL 6 FRONTEND SYNC REGRESSION TESTS PASSED!');
    console.log('==============================================================');
  } finally {
    server.close();
    supabase.from = origFrom;
    UserModel.findAll = origFindAll;
    UserModel.findById = origFindById;
    UserModel.findByEmail = origFindByEmail;
    UserModel.getOfficeIdByName = origGetOfficeIdByName;
    SessionModel.validateSession = origValidateSession;
    NotificationModel.getPreference = origNotifPref;
    NotificationModel.createLog = origNotifCreate;
    EmailService.sendNoticeAnnouncementEmail = origSendNoticeEmail;
    DirectoryModel._resetOfficialTemplateMemory();
    DocumentTypeModel._resetRuntimeCaches();
    FacultyProfileModel._resetFallbackStore();
    NoticeModel._resetFallbackStore();
    ServiceFeedbackModel._resetFallbackStore();
    FileStorageService._clearMemoryStore();
    UserModel._resetIdNumberCache();
  }
}

runTests().catch((err) => {
  console.error('❌ FRONTEND SYNC MOCK TEST FAILED:', err);
  process.exit(1);
});
