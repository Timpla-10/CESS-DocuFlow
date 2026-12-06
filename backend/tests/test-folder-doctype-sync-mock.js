/**
 * Isolated Mock Regression Suite: PB WANMILYON
 * "Secretary-created folders immediately appear as selectable Document Type choices"
 *
 * Uses isolated in-memory mocks only — NEVER connects to live Supabase.
 * Verifies:
 *  1. Secretary creates Student-only folder via POST /api/documents/folders -> immediately in GET /api/document-types for Student, hidden from Faculty.
 *  2. Secretary creates Faculty-only folder via POST /api/folders alias -> immediately in GET /api/document-types for Faculty, hidden from Student.
 *  3. Secretary creates Shared folders (default audience -> 'all', and 'both' -> 'all') -> immediately in GET /api/document-types for BOTH Student and Faculty.
 *  4. Requesters can submit POST /api/documents using newly created folder IDs (via docTypeId, folderId, and typeId), while cross-audience submission is blocked (403).
 *  5. RBAC enforcement: Student, Faculty, Chairperson, Dean blocked from POST/PUT/DELETE folder endpoints (403); unauthenticated blocked (401).
 *  6. Input validation (400 on blank name, invalid origin 'ALL', invalid audience, non-positive SLA) & duplicate active name protection (409 within same origin; allowed across different origins).
 *  7. Update/rename sync: PUT /api/documents/folders/:id renames folder & switches audience -> immediately reflected in GET /api/document-types.
 *  8. Soft-deactivation sync: DELETE /api/documents/folders/:id hides folder from active request choices & blocks new submissions (403) while keeping record intact & allowing reuse of the name.
 *  9. Pre-migration schema fallback: simulates PostgREST PGRST204 and PostgreSQL 42703 missing-column errors -> folder CRUD & catalog sync still succeed (201/200).
 * 10. Cold-start persistence: clearing DocumentTypeModel runtime caches after creation still serves persisted audience, description, category, purpose, and template_url from document_type rows.
 */
const assert = require('assert');
const http = require('http');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://placeholder.invalid';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'placeholder-anon-key';
process.env.NODE_ENV = 'test';

const supabase = require('../config/database');
const UserModel = require('../models/userModel');
const SessionModel = require('../models/sessionModel');
const DocumentModel = require('../models/documentModel');
const DocumentTypeModel = require('../models/documentTypeModel');
const NotificationModel = require('../models/notificationModel');
const EmailService = require('../services/emailService');
const app = require('../server');

const CORE_DOC_TYPE_COLUMNS = new Set([
  'doc_type_id',
  'type_name',
  'origin',
  'standard_processing_days',
  'is_active',
  'created_at',
]);

function createJsonRequester(port) {
  return (method, path, body = null, headers = {}) =>
    new Promise((resolve, reject) => {
      const payload = body !== null ? JSON.stringify(body) : null;
      const reqHeaders = { ...headers };
      if (payload !== null) {
        reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['Content-Length'] = Buffer.byteLength(payload);
      }
      const req = http.request(
        `http://127.0.0.1:${port}${path}`,
        { method, headers: reqHeaders },
        (res) => {
          let raw = '';
          res.on('data', (chunk) => {
            raw += chunk;
          });
          res.on('end', () => {
            let parsed = null;
            try {
              parsed = raw ? JSON.parse(raw) : null;
            } catch {
              parsed = raw;
            }
            resolve({ status: res.statusCode, body: parsed });
          });
        }
      );
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
}

function createMockDbState() {
  const docTypes = [
    { doc_type_id: 1, type_name: 'Completion of Incomplete (INC) Grade', origin: 'CESS', standard_processing_days: 3, is_active: true, created_at: '2026-01-01T00:00:00.000Z' },
    { doc_type_id: 2, type_name: 'Adding/Dropping/Changing of Subjects', origin: 'CESS', standard_processing_days: 2, is_active: true, created_at: '2026-01-01T00:00:00.000Z' },
    { doc_type_id: 3, type_name: 'Application for Graduation', origin: 'CESS', standard_processing_days: 5, is_active: true, created_at: '2026-01-01T00:00:00.000Z' },
    { doc_type_id: 4, type_name: 'Faculty Leave Recommendation', origin: 'CESS', standard_processing_days: 3, is_active: true, created_at: '2026-01-01T00:00:00.000Z' },
    { doc_type_id: 5, type_name: 'IDS Travel Order', origin: 'IDS', standard_processing_days: 3, is_active: true, created_at: '2026-01-01T00:00:00.000Z' },
    { doc_type_id: 6, type_name: 'IDS Student Clearance', origin: 'IDS', standard_processing_days: 3, is_active: true, created_at: '2026-01-01T00:00:00.000Z' },
  ];
  const requiredForms = [];
  let nextDocTypeId = 7;
  let nextFormId = 100;

  return {
    docTypes,
    requiredForms,
    simulateMissingExtendedColumns: null, // null | 'PGRST204' | '42703'
    nextId() {
      return nextDocTypeId++;
    },
    nextForm() {
      return nextFormId++;
    },
  };
}

function installMockSupabase(dbState) {
  const origFrom = supabase.from.bind(supabase);

  supabase.from = (table) => {
    const state = {
      op: 'select',
      payload: null,
      eqFilters: [],
      ilikeFilters: [],
      orderBy: [],
    };

    const matches = (row) => {
      for (const [k, v] of state.eqFilters) {
        if (row[k] !== v) return false;
      }
      for (const [k, pattern] of state.ilikeFilters) {
        const val = String(row[k] || '').toLowerCase();
        const needle = String(pattern || '').replace(/^%|%$/g, '').replace(/\\([%_\\])/g, '$1').toLowerCase();
        if (!val.includes(needle)) return false;
      }
      return true;
    };

    const attachForms = (row) => ({
      ...row,
      required_form: dbState.requiredForms
        .filter((f) => Number(f.doc_type_id) === Number(row.doc_type_id))
        .map((f) => ({ ...f })),
    });

    const checkExtendedColumns = (payload) => {
      if (!dbState.simulateMissingExtendedColumns || table !== 'document_type') return null;
      const extraCol = Object.keys(payload || {}).find((k) => !CORE_DOC_TYPE_COLUMNS.has(k));
      if (!extraCol) return null;
      if (dbState.simulateMissingExtendedColumns === 'PGRST204') {
        return {
          code: 'PGRST204',
          message: `Could not find the '${extraCol}' column of 'document_type' in the schema cache`,
        };
      }
      return {
        code: '42703',
        message: `column "${extraCol}" of relation "document_type" does not exist`,
      };
    };

    const execute = async (singleMode = null) => {
      if (table === 'document_type') {
        if (state.op === 'insert') {
          const colErr = checkExtendedColumns(state.payload);
          if (colErr) return { data: null, error: colErr };
          const row = {
            doc_type_id: dbState.nextId(),
            created_at: new Date().toISOString(),
            ...state.payload,
          };
          dbState.docTypes.push(row);
          return { data: singleMode ? { ...row } : [{ ...row }], error: null };
        }
        if (state.op === 'update') {
          const colErr = checkExtendedColumns(state.payload);
          if (colErr) return { data: null, error: colErr };
          const updated = [];
          for (const row of dbState.docTypes) {
            if (matches(row)) {
              Object.assign(row, state.payload);
              updated.push({ ...row });
            }
          }
          if (singleMode === 'maybeSingle') return { data: updated[0] || null, error: null };
          if (singleMode === 'single') return { data: updated[0] || null, error: null };
          return { data: updated, error: null };
        }
        let found = dbState.docTypes.filter(matches).map(attachForms);
        if (state.orderBy.length > 0) {
          found.sort((a, b) => Number(a.doc_type_id) - Number(b.doc_type_id));
        }
        if (singleMode === 'maybeSingle') return { data: found[0] || null, error: null };
        if (singleMode === 'single') return { data: found[0] || null, error: null };
        return { data: found, error: null };
      }

      if (table === 'required_form') {
        if (state.op === 'insert') {
          const row = {
            form_id: dbState.nextForm(),
            ...state.payload,
          };
          dbState.requiredForms.push(row);
          return { data: singleMode ? { ...row } : [{ ...row }], error: null };
        }
        if (state.op === 'update') {
          const updated = [];
          for (const row of dbState.requiredForms) {
            if (matches(row)) {
              Object.assign(row, state.payload);
              updated.push({ ...row });
            }
          }
          if (singleMode === 'maybeSingle') return { data: updated[0] || null, error: null };
          return { data: updated, error: null };
        }
        if (state.op === 'delete') {
          const removed = [];
          for (let i = dbState.requiredForms.length - 1; i >= 0; i -= 1) {
            if (matches(dbState.requiredForms[i])) {
              removed.push(dbState.requiredForms.splice(i, 1)[0]);
            }
          }
          if (singleMode === 'maybeSingle') return { data: removed[0] || null, error: null };
          return { data: removed, error: null };
        }
        const found = dbState.requiredForms.filter(matches).map((f) => ({ ...f }));
        if (singleMode === 'maybeSingle') return { data: found[0] || null, error: null };
        return { data: found, error: null };
      }

      return origFrom(table);
    };

    const builder = {
      select() { if (state.op !== 'insert' && state.op !== 'update' && state.op !== 'delete') state.op = 'select'; return builder; },
      insert(p) { state.op = 'insert'; state.payload = p; return builder; },
      update(p) { state.op = 'update'; state.payload = p; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(k, v) { state.eqFilters.push([k, v]); return builder; },
      ilike(k, v) { state.ilikeFilters.push([k, v]); return builder; },
      order(k, opts) { state.orderBy.push([k, opts]); return builder; },
      single() { return execute('single'); },
      maybeSingle() { return execute('maybeSingle'); },
      then(res, rej) { return execute(null).then(res, rej); },
    };
    return builder;
  };

  return () => {
    supabase.from = origFrom;
  };
}

async function run() {
  console.log('======================================================================');
  console.log('🧪 MOCK REGRESSION: PB WANMILYON — FOLDER TO DOCUMENT TYPE CATALOG SYNC');
  console.log('======================================================================\n');

  DocumentTypeModel._resetRuntimeCaches();
  const dbState = createMockDbState();
  const restoreSupabase = installMockSupabase(dbState);

  const MOCK_USERS = {
    'secretary@msunaawan.edu.ph': {
      id: 'user-sec-1',
      email: 'secretary@msunaawan.edu.ph',
      name: 'Ms. Carmela Ortiz',
      role: 'secretary',
      origin: 'CESS',
      active: true,
      accountStatus: 'Active',
      isWhitelisted: true,
    },
    'student@msunaawan.edu.ph': {
      id: 'user-stu-1',
      email: 'student@msunaawan.edu.ph',
      name: 'Juan Dela Cruz',
      role: 'student',
      origin: 'CESS',
      active: true,
      accountStatus: 'Active',
      isWhitelisted: true,
    },
    'faculty@msunaawan.edu.ph': {
      id: 'user-fac-1',
      email: 'faculty@msunaawan.edu.ph',
      name: 'Prof. Ana Lim',
      role: 'faculty',
      origin: 'CESS',
      active: true,
      accountStatus: 'Active',
      isWhitelisted: true,
    },
    'ids.faculty@msunaawan.edu.ph': {
      id: 'user-ids-fac-1',
      email: 'ids.faculty@msunaawan.edu.ph',
      name: 'Prof. Marco Reyes',
      role: 'faculty',
      origin: 'IDS',
      active: true,
      accountStatus: 'Active',
      isWhitelisted: true,
    },
    'chair@msunaawan.edu.ph': {
      id: 'user-chr-1',
      email: 'chair@msunaawan.edu.ph',
      name: 'Dr. Liza Fernandez',
      role: 'chairperson',
      origin: 'CESS',
      active: true,
      accountStatus: 'Active',
      isWhitelisted: true,
    },
    'dean@msunaawan.edu.ph': {
      id: 'user-den-1',
      email: 'dean@msunaawan.edu.ph',
      name: 'Dr. Roberto Gomez',
      role: 'dean',
      origin: 'CESS',
      active: true,
      accountStatus: 'Active',
      isWhitelisted: true,
    },
  };

  // Stub auth/user/document persistence dependencies cleanly
  const origFindByEmail = UserModel.findByEmail;
  const origFindById = UserModel.findById;
  const origGetOfficeIdByName = UserModel.getOfficeIdByName;
  const origSessionValidate = SessionModel.validateSession;
  const origDocCreate = DocumentModel.create;
  const origDocFindById = DocumentModel.findById;
  const origDocAddHistory = DocumentModel.addHistory;
  const origDocAddAttachment = DocumentModel.addAttachment;
  const origNotifPref = NotificationModel.getPreference;
  const origNotifLog = NotificationModel.createLog;
  const origSendSubEmail = EmailService.sendSubmissionConfirmationEmail;

  const submittedDocs = [];
  let docSeq = 1;

  UserModel.findByEmail = async (email) => MOCK_USERS[String(email || '').toLowerCase()] || null;
  UserModel.findById = async (id) => Object.values(MOCK_USERS).find((u) => u.id === id) || null;
  UserModel.getOfficeIdByName = async () => 1;
  SessionModel.validateSession = async (token) => {
    const email = token.replace(/^sess_mock_/, '');
    const u = MOCK_USERS[email];
    if (!u) return { valid: false, status: 401, reason: 'Invalid session' };
    return {
      valid: true,
      session: {
        sessionId: `sid_${u.id}`,
        userId: u.id,
        email: u.email,
        role: u.role,
        origin: u.origin,
      },
    };
  };
  DocumentModel.create = async (payload) => {
    const id = `doc-mock-${docSeq++}`;
    const rec = {
      id,
      document_id: id,
      ...payload,
      status: payload.current_status,
      submitted_at: new Date().toISOString(),
    };
    submittedDocs.push(rec);
    return rec;
  };
  DocumentModel.findById = async (id) => submittedDocs.find((d) => d.document_id === id || d.id === id) || null;
  DocumentModel.addHistory = async () => ({ history_id: 1 });
  DocumentModel.addAttachment = async (att) => ({ attachment_id: 1, ...att });
  NotificationModel.getPreference = async () => ({ receive_in_system: false, receive_email: false, deliveryMethod: 'In_System' });
  NotificationModel.createLog = async () => null;
  EmailService.sendSubmissionConfirmationEmail = async () => ({ skipped: true });

  const server = app.listen(0);
  const port = server.address().port;
  const request = createJsonRequester(port);

  const authHeader = (email) => ({ Authorization: `Bearer sess_mock_${email}` });
  const secHdr = authHeader('secretary@msunaawan.edu.ph');
  const stuHdr = authHeader('student@msunaawan.edu.ph');
  const facHdr = authHeader('faculty@msunaawan.edu.ph');
  const idsFacHdr = authHeader('ids.faculty@msunaawan.edu.ph');
  const chrHdr = authHeader('chair@msunaawan.edu.ph');
  const denHdr = authHeader('dean@msunaawan.edu.ph');

  try {
    // -----------------------------------------------------------------------
    // 1. Secretary creates Student-only folder -> visible to Student, hidden from Faculty
    // -----------------------------------------------------------------------
    const stuFolderRes = await request(
      'POST',
      '/api/documents/folders',
      {
        name: 'Scholarship Endorsement Folder',
        description: 'Endorsement letters for external scholarship applications.',
        category: 'academic',
        purpose: 'Collect student scholarship endorsement requests.',
        origin: 'CESS',
        audience: 'student',
        standard_processing_days: 4,
        template_url: 'https://storage.msunaawan.edu.ph/templates/Scholarship_Endorsement.pdf',
        requirements: [
          { form_name: 'Scholarship Endorsement Form', is_required: true, source_office: 'College Secretary' },
        ],
      },
      secHdr
    );
    assert.strictEqual(stuFolderRes.status, 201, `Expected 201, got ${stuFolderRes.status}: ${JSON.stringify(stuFolderRes.body)}`);
    assert(stuFolderRes.body.folder && stuFolderRes.body.documentType, 'Expected folder and documentType in response');
    const stuFolderId = stuFolderRes.body.folder.id;
    assert.strictEqual(stuFolderRes.body.folder.audience, 'student');
    assert.strictEqual(stuFolderRes.body.folder.category, 'academic');
    assert.strictEqual(stuFolderRes.body.folder.purpose, 'Collect student scholarship endorsement requests.');
    assert.strictEqual(stuFolderRes.body.documentType.requirements.length, 1);

    const stuCatalog = await request('GET', '/api/document-types', null, stuHdr);
    assert.strictEqual(stuCatalog.status, 200);
    assert(
      stuCatalog.body.documentTypes.some((t) => t.id === stuFolderId && t.name === 'Scholarship Endorsement Folder'),
      'Student must immediately see newly created student folder in GET /api/document-types'
    );
    const stuCatalogAlias = await request('GET', '/api/documents/types', null, stuHdr);
    assert.strictEqual(stuCatalogAlias.status, 200);
    assert(
      stuCatalogAlias.body.documentTypes.some((t) => t.id === stuFolderId),
      'Student must immediately see newly created student folder in GET /api/documents/types'
    );

    const facCatalog1 = await request('GET', '/api/document-types', null, facHdr);
    assert.strictEqual(facCatalog1.status, 200);
    assert(
      !facCatalog1.body.documentTypes.some((t) => t.id === stuFolderId),
      'Faculty must NOT see student-only folder in GET /api/document-types'
    );
    console.log('✅ Test 1 passed: Student-only folder immediately syncs to Student Document Types (hidden from Faculty).');

    // -----------------------------------------------------------------------
    // 2. Secretary creates Faculty-only folder via /api/folders alias -> visible to Faculty, hidden from Student
    // -----------------------------------------------------------------------
    const facFolderRes = await request(
      'POST',
      '/api/folders',
      {
        name: 'Research Load Certification',
        description: 'Certification of faculty research units.',
        category: 'administrative',
        origin: 'CESS',
        audience: 'faculty',
      },
      secHdr
    );
    assert.strictEqual(facFolderRes.status, 201);
    const facFolderId = facFolderRes.body.folder.id;

    const facCatalog2 = await request('GET', '/api/document-types', null, facHdr);
    assert(
      facCatalog2.body.documentTypes.some((t) => t.id === facFolderId && t.audience === 'faculty'),
      'Faculty must immediately see newly created faculty folder'
    );
    const stuCatalog2 = await request('GET', '/api/document-types', null, stuHdr);
    assert(
      !stuCatalog2.body.documentTypes.some((t) => t.id === facFolderId),
      'Student must NOT see faculty-only folder'
    );
    console.log('✅ Test 2 passed: Faculty-only folder via /api/folders syncs to Faculty Document Types.');

    // -----------------------------------------------------------------------
    // 3. Shared folders (default audience omitted -> 'all', and 'both' -> 'all') -> visible to BOTH Student & Faculty
    // -----------------------------------------------------------------------
    const defaultSharedRes = await request(
      'POST',
      '/api/documents/folders',
      {
        name: 'General Dean Endorsement',
        description: 'General endorsement folder open to both students and faculty.',
        category: 'general',
        purpose: 'Shared request folder',
      },
      secHdr
    );
    assert.strictEqual(defaultSharedRes.status, 201);
    assert.strictEqual(defaultSharedRes.body.folder.audience, 'all', 'Omitting audience on folder creation must default to "all"');
    const sharedFolderId = defaultSharedRes.body.folder.id;

    const bothSharedRes = await request(
      'POST',
      '/api/documents/folders',
      {
        name: 'Certification of Good Standing',
        audience: 'both',
        origin: 'CESS',
      },
      secHdr
    );
    assert.strictEqual(bothSharedRes.status, 201);
    assert.strictEqual(bothSharedRes.body.folder.audience, 'all', '"both" audience must normalize to "all"');
    const bothFolderId = bothSharedRes.body.folder.id;

    const stuSharedCatalog = await request('GET', '/api/document-types', null, stuHdr);
    const facSharedCatalog = await request('GET', '/api/document-types', null, facHdr);
    const secFoldersList = await request('GET', '/api/documents/folders', null, secHdr);

    const stuEntry = stuSharedCatalog.body.documentTypes.find((t) => t.id === sharedFolderId);
    const facEntry = facSharedCatalog.body.documentTypes.find((t) => t.id === sharedFolderId);
    assert(stuEntry, 'Student must see shared folder in GET /api/document-types');
    assert.strictEqual(stuEntry.audience, 'student', 'Student catalog projects shared audience for dropdown compatibility');
    assert.strictEqual(stuEntry.target_audience, 'all');
    assert.strictEqual(stuEntry.is_shared_audience, true);
    assert(stuSharedCatalog.body.documentTypes.some((t) => t.id === bothFolderId));

    assert(facEntry, 'Faculty must see shared folder in GET /api/document-types');
    assert.strictEqual(facEntry.audience, 'faculty', 'Faculty catalog projects shared audience for dropdown compatibility');
    assert.strictEqual(facEntry.target_audience, 'all');
    assert.strictEqual(facEntry.is_shared_audience, true);
    assert(facSharedCatalog.body.documentTypes.some((t) => t.id === bothFolderId));

    const secFolderEntry = secFoldersList.body.folders.find((f) => f.id === sharedFolderId);
    assert(secFolderEntry, 'Secretary GET /api/documents/folders must include the created folder');
    assert.strictEqual(secFolderEntry.audience, 'all', 'Folder listing preserves canonical "all" audience');
    console.log('✅ Test 3 passed: Shared folders (default and "both") immediately appear for both Student & Faculty.');

    // -----------------------------------------------------------------------
    // 4. Document submission under newly created folders + cross-audience rejection
    // -----------------------------------------------------------------------
    const stuSubmitNew = await request(
      'POST',
      '/api/documents',
      { docTypeId: stuFolderId, title: 'CHED Scholarship Endorsement Request' },
      stuHdr
    );
    assert.strictEqual(stuSubmitNew.status, 201, `Student submit failed: ${JSON.stringify(stuSubmitNew.body)}`);
    assert.strictEqual(stuSubmitNew.body.document.doc_type_id, stuFolderId);

    const stuSubmitSharedViaTypeId = await request(
      'POST',
      '/api/documents',
      { typeId: sharedFolderId, title: 'Student General Endorsement via typeId' },
      stuHdr
    );
    assert.strictEqual(stuSubmitSharedViaTypeId.status, 201);
    assert.strictEqual(stuSubmitSharedViaTypeId.body.document.doc_type_id, sharedFolderId);

    const facSubmitSharedViaFolderId = await request(
      'POST',
      '/api/documents',
      { folderId: sharedFolderId, title: 'Faculty General Endorsement via folderId' },
      facHdr
    );
    assert.strictEqual(facSubmitSharedViaFolderId.status, 201);
    assert.strictEqual(facSubmitSharedViaFolderId.body.document.doc_type_id, sharedFolderId);

    // Cross-audience blocked
    const stuBlockedFac = await request(
      'POST',
      '/api/documents',
      { docTypeId: facFolderId, title: 'Unauthorized Student Attempt on Faculty Folder' },
      stuHdr
    );
    assert.strictEqual(stuBlockedFac.status, 403, 'Student submitting Faculty-only folder must be blocked with 403');

    const facBlockedStu = await request(
      'POST',
      '/api/documents',
      { docTypeId: stuFolderId, title: 'Unauthorized Faculty Attempt on Student Folder' },
      facHdr
    );
    assert.strictEqual(facBlockedStu.status, 403, 'Faculty submitting Student-only folder must be blocked with 403');
    console.log('✅ Test 4 passed: Requesters submit under new folders (docTypeId/folderId/typeId) and cross-audience is blocked (403).');

    // -----------------------------------------------------------------------
    // 5. RBAC Enforcement (Student, Faculty, Chairperson, Dean -> 403; Unauthenticated -> 401)
    // -----------------------------------------------------------------------
    for (const [label, hdr] of [['Student', stuHdr], ['Faculty', facHdr], ['Chairperson', chrHdr], ['Dean', denHdr]]) {
      const postRes = await request('POST', '/api/documents/folders', { name: `Blocked ${label} Folder` }, hdr);
      assert.strictEqual(postRes.status, 403, `${label} must get 403 on POST /api/documents/folders`);
      const putRes = await request('PUT', `/api/folders/${sharedFolderId}`, { name: 'Hacked Name' }, hdr);
      assert.strictEqual(putRes.status, 403, `${label} must get 403 on PUT /api/folders/:id`);
      const delRes = await request('DELETE', `/api/documents/folders/${sharedFolderId}`, null, hdr);
      assert.strictEqual(delRes.status, 403, `${label} must get 403 on DELETE /api/documents/folders/:id`);
    }
    const unauthPost = await request('POST', '/api/documents/folders', { name: 'No Auth Folder' });
    assert.strictEqual(unauthPost.status, 401, 'Unauthenticated request must return 401');
    console.log('✅ Test 5 passed: RBAC strictly enforces Secretary-only folder mutations (403/401).');

    // -----------------------------------------------------------------------
    // 6. Validation (400) & Duplicate Active Name Guard (409)
    // -----------------------------------------------------------------------
    const blankNameRes = await request('POST', '/api/documents/folders', { name: '   ' }, secHdr);
    assert.strictEqual(blankNameRes.status, 400);

    const badOriginRes = await request('POST', '/api/documents/folders', { name: 'Bad Origin', origin: 'ALL' }, secHdr);
    assert.strictEqual(badOriginRes.status, 400);

    const badAudienceRes = await request('POST', '/api/documents/folders', { name: 'Bad Audience', audience: 'dean' }, secHdr);
    assert.strictEqual(badAudienceRes.status, 400);

    const badSlaRes = await request('POST', '/api/documents/folders', { name: 'Bad SLA', standard_processing_days: 0 }, secHdr);
    assert.strictEqual(badSlaRes.status, 400);

    // Duplicate active name (case-insensitive) in same origin -> 409
    const dupRes = await request(
      'POST',
      '/api/documents/folders',
      { name: 'scholarship endorsement folder', origin: 'CESS' },
      secHdr
    );
    assert.strictEqual(dupRes.status, 409, `Expected 409 Conflict on duplicate active name, got ${dupRes.status}`);

    // Same name in different origin (IDS) -> allowed (201)
    const idsSameNameRes = await request(
      'POST',
      '/api/documents/folders',
      { name: 'Scholarship Endorsement Folder', origin: 'IDS', audience: 'faculty' },
      secHdr
    );
    assert.strictEqual(idsSameNameRes.status, 201);
    const idsFacCatalog = await request('GET', '/api/document-types', null, idsFacHdr);
    assert(
      idsFacCatalog.body.documentTypes.some((t) => t.id === idsSameNameRes.body.folder.id),
      'IDS Faculty must immediately see newly created IDS folder'
    );
    console.log('✅ Test 6 passed: Input validation (400) & active duplicate guard (409 per origin) verified.');

    // -----------------------------------------------------------------------
    // 7. Update / Rename Folder -> Immediately Reflected in GET /api/document-types
    // -----------------------------------------------------------------------
    const updateRes = await request(
      'PUT',
      `/api/documents/folders/${stuFolderId}`,
      {
        name: 'Faculty Grant Endorsement Folder',
        audience: 'faculty',
        category: 'financial',
        purpose: 'Updated for faculty grant filings.',
        standard_processing_days: 6,
      },
      secHdr
    );
    assert.strictEqual(updateRes.status, 200);
    assert.strictEqual(updateRes.body.folder.name, 'Faculty Grant Endorsement Folder');
    assert.strictEqual(updateRes.body.folder.audience, 'faculty');
    assert.strictEqual(updateRes.body.folder.category, 'financial');
    assert.strictEqual(updateRes.body.documentType.standard_processing_days, 6);

    const stuAfterRename = await request('GET', '/api/document-types', null, stuHdr);
    const facAfterRename = await request('GET', '/api/document-types', null, facHdr);
    assert(!stuAfterRename.body.documentTypes.some((t) => t.id === stuFolderId), 'Student should no longer see folder switched to faculty');
    assert(
      facAfterRename.body.documentTypes.some((t) => t.id === stuFolderId && t.name === 'Faculty Grant Endorsement Folder'),
      'Faculty should immediately see renamed folder switched to faculty'
    );
    console.log('✅ Test 7 passed: Folder rename & audience change immediately sync to Document Types.');

    // -----------------------------------------------------------------------
    // 8. Soft-Deactivation -> Hidden from Active Choices, New Submissions Blocked, Record Intact
    // -----------------------------------------------------------------------
    const delRes = await request('DELETE', `/api/documents/folders/${bothFolderId}`, null, secHdr);
    assert.strictEqual(delRes.status, 200);
    assert.strictEqual(delRes.body.deleted, true);
    assert.strictEqual(delRes.body.folder.is_active, false);

    const stuAfterDel = await request('GET', '/api/document-types', null, stuHdr);
    const facAfterDel = await request('GET', '/api/document-types', null, facHdr);
    assert(!stuAfterDel.body.documentTypes.some((t) => t.id === bothFolderId));
    assert(!facAfterDel.body.documentTypes.some((t) => t.id === bothFolderId));

    const blockedSubmitAfterDel = await request(
      'POST',
      '/api/documents',
      { docTypeId: bothFolderId, title: 'Submit on deactivated folder' },
      stuHdr
    );
    assert.strictEqual(blockedSubmitAfterDel.status, 403);

    const intactGet = await request('GET', `/api/documents/folders/${bothFolderId}`, null, secHdr);
    assert.strictEqual(intactGet.status, 200);
    assert.strictEqual(intactGet.body.folder.is_active, false);

    // Re-creating a new active folder with the deactivated folder's name is allowed
    const reuseNameRes = await request(
      'POST',
      '/api/documents/folders',
      { name: 'Certification of Good Standing', origin: 'CESS', audience: 'student' },
      secHdr
    );
    assert.strictEqual(reuseNameRes.status, 201);
    console.log('✅ Test 8 passed: Soft-deactivation removes folder from active choices while keeping historical records intact.');

    // -----------------------------------------------------------------------
    // 9. Cold-Start Persistence (Post-Migration DB Columns Survive Cache Wipe)
    // -----------------------------------------------------------------------
    DocumentTypeModel._resetRuntimeCaches();
    const afterColdStart = await request('GET', `/api/documents/folders/${stuFolderId}`, null, secHdr);
    assert.strictEqual(afterColdStart.status, 200);
    assert.strictEqual(afterColdStart.body.folder.audience, 'faculty', 'Audience must survive runtime cache wipe');
    assert.strictEqual(afterColdStart.body.folder.category, 'financial', 'Category must survive runtime cache wipe');
    assert.strictEqual(afterColdStart.body.folder.purpose, 'Updated for faculty grant filings.', 'Purpose must survive runtime cache wipe');
    assert.strictEqual(afterColdStart.body.folder.template_url, 'https://storage.msunaawan.edu.ph/templates/Scholarship_Endorsement.pdf', 'Template URL must survive runtime cache wipe');
    console.log('✅ Test 9 passed: Persisted document_type metadata survives serverless cold-start cache wipe.');

    // -----------------------------------------------------------------------
    // 10. Pre-Migration Schema Fallback (PostgREST PGRST204 & PostgreSQL 42703)
    // -----------------------------------------------------------------------
    for (const errCode of ['PGRST204', '42703']) {
      dbState.simulateMissingExtendedColumns = errCode;
      const fallbackCreate = await request(
        'POST',
        '/api/documents/folders',
        {
          name: `Pre-Migration Folder (${errCode})`,
          description: `Fallback description ${errCode}`,
          category: 'accreditation',
          purpose: `Fallback purpose ${errCode}`,
          audience: 'all',
          origin: 'CESS',
        },
        secHdr
      );
      assert.strictEqual(fallbackCreate.status, 201, `Expected 201 under ${errCode} fallback, got ${fallbackCreate.status}: ${JSON.stringify(fallbackCreate.body)}`);
      const fbId = fallbackCreate.body.folder.id;
      assert.strictEqual(fallbackCreate.body.folder.audience, 'all');
      assert.strictEqual(fallbackCreate.body.folder.category, 'accreditation');

      const stuFb = await request('GET', '/api/document-types', null, stuHdr);
      const facFb = await request('GET', '/api/document-types', null, facHdr);
      assert(stuFb.body.documentTypes.some((t) => t.id === fbId), `Student must see fallback folder (${errCode})`);
      assert(facFb.body.documentTypes.some((t) => t.id === fbId), `Faculty must see fallback folder (${errCode})`);

      const fbUpdate = await request(
        'PUT',
        `/api/documents/folders/${fbId}`,
        { description: `Updated fallback ${errCode}`, audience: 'student' },
        secHdr
      );
      assert.strictEqual(fbUpdate.status, 200);
      assert.strictEqual(fbUpdate.body.folder.audience, 'student');

      const fbDelete = await request('DELETE', `/api/documents/folders/${fbId}`, null, secHdr);
      assert.strictEqual(fbDelete.status, 200);
      assert.strictEqual(fbDelete.body.folder.is_active, false);
    }
    dbState.simulateMissingExtendedColumns = null;
    console.log('✅ Test 10 passed: Graceful fallback under PGRST204 & 42703 keeps folder CRUD & catalog sync working pre-migration.');

    console.log('\n======================================================================');
    console.log('🎉 ALL 10 PB WANMILYON MOCK REGRESSION TESTS PASSED!');
    console.log('======================================================================');
  } finally {
    server.close();
    restoreSupabase();
    UserModel.findByEmail = origFindByEmail;
    UserModel.findById = origFindById;
    UserModel.getOfficeIdByName = origGetOfficeIdByName;
    SessionModel.validateSession = origSessionValidate;
    DocumentModel.create = origDocCreate;
    DocumentModel.findById = origDocFindById;
    DocumentModel.addHistory = origDocAddHistory;
    DocumentModel.addAttachment = origDocAddAttachment;
    NotificationModel.getPreference = origNotifPref;
    NotificationModel.createLog = origNotifLog;
    EmailService.sendSubmissionConfirmationEmail = origSendSubEmail;
    DocumentTypeModel._resetRuntimeCaches();
  }
}

run().catch((err) => {
  console.error('❌ PB WANMILYON mock regression failed:', err);
  process.exit(1);
});
