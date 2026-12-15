/**
 * Isolated Mock Regression Test: QA Round 5 Backend Fixes
 *
 * Strictly in-memory (NEVER touches live Supabase or sends SMTP emails):
 *  1. `mailer.resolveDefaultFrom()` normalizes legacy/typo "Office of the Docuflow"/"Office of the Docufloe",
 *     bare emails, and unset SMTP_FROM to `"CESS DocuFlow" <...>`.
 *  2. `DocumentModel.normalizeDoc()` returns `form_id` / `requirementId` as strings (`"1"`, etc.)
 *     matching Frontend `req.id` (`String`) so College Secretary never sees false "Missing required attachment",
 *     and preserves custom non-integer `requirementId` values (e.g. `"1-req-2"`).
 *  3. `UserModel.getOfficeIdByName()` resolves `Department Chairperson` aliases (`Dept_Chairperson`) &
 *     case-insensitive rows, and `checkRequirements()` routes documents visibly into Chairperson's inbox
 *     (and throws 500 `OFFICE_NOT_FOUND` rather than silently saving null if target office is missing).
 *  4. `AuthController.updateMyAvatar` & `updateMySignature` reject cross-account/stale-tab writes with
 *     HTTP 409 (`ACCOUNT_SESSION_MISMATCH`) when `expectedUserId` !== `req.user.id`, while remaining
 *     backward-compatible when `expectedUserId` is omitted or matches.
 *  5. `DirectoryModel.resolveOfficialTemplate()` refreshes from Supabase Storage when a newer template
 *     is uploaded on another serverless instance even if `storagePath` was already cached in memory.
 */
const assert = require('assert');
const crypto = require('crypto');

process.env.SUPABASE_URL = 'https://placeholder.invalid';
process.env.SUPABASE_ANON_KEY = 'placeholder-anon-key';
process.env.ALLOW_HEADER_AUTH = 'true';
process.env.NODE_ENV = 'test';

const mailer = require('../config/mailer');
const supabase = require('../config/database');
const UserModel = require('../models/userModel');
const DocumentModel = require('../models/documentModel');
const DirectoryModel = require('../models/directoryModel');
const NotificationModel = require('../models/notificationModel');
const FileStorageService = require('../services/fileStorageService');
const EmailService = require('../services/emailService');
const AccessControlService = require('../services/accessControlService');
const AuthService = require('../services/authService');
const AuthController = require('../controllers/authController');

const USERS = {
  student: {
    id: 'bbbb1111-1111-4111-8111-111111111101',
    user_id: 'bbbb1111-1111-4111-8111-111111111101',
    first_name: 'Liza',
    last_name: 'Cruz',
    name: 'Liza Cruz',
    email: 'liza.cruz@msunaawan.edu.ph',
    university_email: 'liza.cruz@msunaawan.edu.ph',
    role: 'student',
    origin: 'CESS',
    roleLabel: 'Student',
    active: true,
    officeIds: [],
    officeNames: [],
  },
  faculty: {
    id: 'bbbb1111-1111-4111-8111-111111111102',
    user_id: 'bbbb1111-1111-4111-8111-111111111102',
    first_name: 'Prof',
    last_name: 'Reyes',
    name: 'Prof Reyes',
    email: 'prof.reyes@msunaawan.edu.ph',
    university_email: 'prof.reyes@msunaawan.edu.ph',
    role: 'faculty',
    origin: 'CESS',
    roleLabel: 'Faculty Member',
    active: true,
    officeIds: [],
    officeNames: [],
  },
  secretary: {
    id: 'bbbb1111-1111-4111-8111-111111111103',
    user_id: 'bbbb1111-1111-4111-8111-111111111103',
    first_name: 'Carmela',
    last_name: 'Ortiz',
    name: 'Carmela Ortiz',
    email: 'cess.secretary@msunaawan.edu.ph',
    university_email: 'cess.secretary@msunaawan.edu.ph',
    role: 'secretary',
    origin: 'CESS',
    roleLabel: 'College Secretary',
    active: true,
    officeIds: [1],
    officeNames: ['College Secretary'],
  },
  chairperson: {
    id: 'bbbb1111-1111-4111-8111-111111111104',
    user_id: 'bbbb1111-1111-4111-8111-111111111104',
    first_name: 'Ana',
    last_name: 'Santos',
    name: 'Ana Santos',
    email: 'chair@msunaawan.edu.ph',
    university_email: 'chair@msunaawan.edu.ph',
    role: 'chairperson',
    origin: 'CESS',
    roleLabel: 'Department Chairperson',
    active: true,
    officeIds: [2],
    officeNames: ['Dept_Chairperson'],
  },
};

let OFFICES = [
  { office_id: 1, office_name: 'College Secretary', office_type: 'Admin', is_active: true },
  // Intentionally use alias name 'Dept_Chairperson' to verify alias resolution
  { office_id: 2, office_name: 'Dept_Chairperson', office_type: 'Internal_Review', is_active: true },
  { office_id: 4, office_name: 'College Dean', office_type: 'Internal_Review', is_active: true },
];

const documentsStore = new Map();
const attachmentsStore = new Map();
const historyStore = new Map();
let attSeq = 1;
let histSeq = 1;

function hydrateDoc(doc) {
  if (!doc) return null;
  const requester = Object.values(USERS).find((u) => u.id === doc.requester_id) || null;
  const office = OFFICES.find((o) => o.office_id === doc.current_office_id) || null;
  const atts = attachmentsStore.get(doc.document_id) || [];
  const hist = (historyStore.get(doc.document_id) || []).map((h) => ({
    ...h,
    office: OFFICES.find((o) => o.office_id === h.action_office_id) || null,
    actor: Object.values(USERS).find((u) => u.id === h.action_by_user_id) || null,
  }));
  return {
    ...doc,
    requester,
    office,
    document_type: { doc_type_id: 1, type_name: 'Completion of INC Grade', origin: 'CESS', standard_processing_days: 3 },
    document_attachment: atts,
    document_history: hist,
  };
}

function makeQueryBuilder(table) {
  const state = { op: 'select', filters: [], payload: null, single: false, maybeSingle: false };
  const qb = {
    select() { return qb; },
    eq(col, val) { state.filters.push({ col, val }); return qb; },
    order() { return qb; },
    limit() { return qb; },
    insert(payload) { state.op = 'insert'; state.payload = payload; return qb; },
    update(payload) { state.op = 'update'; state.payload = payload; return qb; },
    single() { state.single = true; return qb; },
    maybeSingle() { state.maybeSingle = true; return qb; },
    then(resolve, reject) {
      try {
        const tbl = String(table || '').toLowerCase();
        const findEq = (col) => state.filters.find((f) => f.col === col)?.val;

        if (tbl === 'office') {
          let rows = [...OFFICES];
          for (const f of state.filters) rows = rows.filter((r) => r[f.col] === f.val);
          return resolve({ data: state.single || state.maybeSingle ? (rows[0] || null) : rows, error: null });
        }
        if (tbl === 'document_request') {
          if (state.op === 'update') {
            const id = findEq('document_id');
            const existing = documentsStore.get(id);
            const updated = { ...existing, ...state.payload };
            documentsStore.set(id, updated);
            return resolve({ data: hydrateDoc(updated), error: null });
          }
          let rows = [...documentsStore.values()];
          for (const f of state.filters) rows = rows.filter((r) => r[f.col] === f.val);
          const hydrated = rows.map(hydrateDoc);
          return resolve({ data: state.single || state.maybeSingle ? (hydrated[0] || null) : hydrated, error: null });
        }
        if (tbl === 'document_attachment') {
          if (state.op === 'insert') {
            const row = {
              attachment_id: attSeq++,
              uploaded_at: new Date().toISOString(),
              ...state.payload,
            };
            const list = attachmentsStore.get(row.document_id) || [];
            list.push(row);
            attachmentsStore.set(row.document_id, list);
            return resolve({ data: row, error: null });
          }
          const docId = findEq('document_id');
          return resolve({ data: attachmentsStore.get(docId) || [], error: null });
        }
        if (tbl === 'document_history') {
          if (state.op === 'insert') {
            const row = {
              history_id: histSeq++,
              action_timestamp: new Date(Date.now() + histSeq * 1000).toISOString(),
              ...state.payload,
            };
            const list = historyStore.get(row.document_id) || [];
            list.push(row);
            historyStore.set(row.document_id, list);
            return resolve({ data: row, error: null });
          }
          const docId = findEq('document_id');
          return resolve({ data: historyStore.get(docId) || [], error: null });
        }
        return resolve({ data: state.single || state.maybeSingle ? null : [], error: null });
      } catch (e) {
        reject(e);
      }
    },
  };
  return qb;
}

function makeMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  return res;
}

async function runTests() {
  // =========================================================================
  // TEST 1: Email sender display name ("CESS DocuFlow")
  // =========================================================================
  assert.strictEqual(
    mailer.resolveDefaultFrom('', 'cessdocuflow@gmail.com'),
    '"CESS DocuFlow" <cessdocuflow@gmail.com>'
  );
  assert.strictEqual(
    mailer.resolveDefaultFrom('"Office of the Docuflow" <cessdocuflow@gmail.com>', ''),
    '"CESS DocuFlow" <cessdocuflow@gmail.com>'
  );
  assert.strictEqual(
    mailer.resolveDefaultFrom('"Office of the Docufloe" <cessdocuflow@gmail.com>', ''),
    '"CESS DocuFlow" <cessdocuflow@gmail.com>'
  );
  assert.strictEqual(
    mailer.resolveDefaultFrom('cessdocuflow@gmail.com', ''),
    '"CESS DocuFlow" <cessdocuflow@gmail.com>'
  );
  assert.strictEqual(
    mailer.resolveDefaultFrom('"CESS DocuFlow" <cessdocuflow@gmail.com>', ''),
    '"CESS DocuFlow" <cessdocuflow@gmail.com>'
  );
  assert.ok(
    !/office of the docuflo/i.test(mailer.defaultFrom),
    `defaultFrom must not contain legacy Office of the Docuflow, got: ${mailer.defaultFrom}`
  );
  console.log('PASS Test 1: Email sender display name resolves cleanly to "CESS DocuFlow".');

  // Wire mocks for DB tests
  supabase.from = makeQueryBuilder;
  UserModel.findAll = async () => Object.values(USERS);
  UserModel.findById = async (id) => Object.values(USERS).find((u) => u.id === id) || null;
  NotificationModel.getPreference = async () => ({
    receive_in_system: true,
    receive_email: false,
    deliveryMethod: 'In_System',
  });
  NotificationModel.createLog = async (entry) => ({ notification_id: 1, ...entry });
  EmailService.sendWorkflowActionAlertEmail = async () => ({ sent: false });

  // =========================================================================
  // TEST 2: String form_id & custom requirementId preservation on attachments
  // =========================================================================
  const docId = crypto.randomUUID();
  documentsStore.set(docId, {
    document_id: docId,
    control_number: 'CESS-2026-8801',
    doc_type_id: 1,
    requester_id: USERS.student.id,
    origin: 'CESS',
    title: 'INC Completion Request',
    description: 'All required forms attached',
    current_status: 'Submitted',
    current_office_id: 1,
    current_revision_no: 1,
    submitted_at: new Date().toISOString(),
    last_updated_at: new Date().toISOString(),
    is_deleted: false,
  });
  historyStore.set(docId, [
    {
      history_id: histSeq++,
      document_id: docId,
      revision_no: 1,
      action_by_user_id: USERS.student.id,
      action_office_id: 1,
      action_type: 'Submitted',
      action_remarks: 'Submitted by student',
      action_timestamp: new Date(Date.now() - 5000).toISOString(),
    },
  ]);

  await DocumentModel.addAttachment({
    document_id: docId,
    form_id: 1,
    revision_no: 1,
    file_name: 'INC_Form.pdf',
    file_url: 'documents/inc.pdf',
    file_type: 'application/pdf',
    file_size_kb: 120,
  });
  await DocumentModel.addAttachment({
    document_id: docId,
    form_id: null,
    requirementId: '1-req-custom',
    revision_no: 1,
    file_name: 'Grade_Slip.pdf',
    file_url: 'documents/grade.pdf',
    file_type: 'application/pdf',
    file_size_kb: 80,
  });

  const hydratedForSec = await DocumentModel.findById(docId);
  const incAtt = hydratedForSec.document_attachment.find((a) => a.file_name === 'INC_Form.pdf');
  const gradeAtt = hydratedForSec.document_attachment.find((a) => a.file_name === 'Grade_Slip.pdf');

  assert.strictEqual(incAtt.form_id, '1', 'Normalized form_id MUST be string "1" to match Frontend req.id === "1"');
  assert.strictEqual(incAtt.requirementId, '1');
  assert.strictEqual(gradeAtt.form_id, '1-req-custom', 'Custom non-integer requirementId must be preserved');
  assert.strictEqual(gradeAtt.requirementId, '1-req-custom');
  console.log('PASS Test 2: Attachment form_id serialized as string & custom requirementId preserved.');

  // =========================================================================
  // TEST 3: Office alias resolution ('Dept_Chairperson') & Chairperson inbox visibility
  // =========================================================================
  const resolvedChairId = await UserModel.getOfficeIdByName('Department Chairperson');
  assert.strictEqual(resolvedChairId, 2, 'getOfficeIdByName must resolve Dept_Chairperson alias to office_id = 2');

  const routed = await AccessControlService.checkRequirements(USERS.secretary, docId, {
    decision: 'complete',
    remarks: 'Verified complete and routed.',
  });
  assert.strictEqual(routed.current_status, 'Under_Review');
  assert.strictEqual(routed.current_office_id, 2, 'Routed doc must hold Chairperson office_id = 2');

  const chairInbox = await AccessControlService.getVisibleDocumentsForUser(USERS.chairperson, {});
  assert.ok(
    chairInbox.some((d) => d.document_id === docId),
    'Department Chairperson MUST see routed document in dashboard/inbox'
  );

  // Verify OFFICE_NOT_FOUND guard when DB has offices but target office is missing
  const savedOffices = OFFICES;
  OFFICES = [{ office_id: 1, office_name: 'College Secretary', office_type: 'Admin', is_active: true }];
  const docId2 = crypto.randomUUID();
  documentsStore.set(docId2, {
    document_id: docId2,
    control_number: 'CESS-2026-8802',
    doc_type_id: 1,
    requester_id: USERS.student.id,
    origin: 'CESS',
    title: 'Missing Office Guard Doc',
    description: '',
    current_status: 'Submitted',
    current_office_id: 1,
    current_revision_no: 1,
    submitted_at: new Date().toISOString(),
    last_updated_at: new Date().toISOString(),
    is_deleted: false,
  });
  let missingOfficeErr = null;
  try {
    await AccessControlService.checkRequirements(USERS.secretary, docId2, { decision: 'complete' });
  } catch (e) {
    missingOfficeErr = e;
  }
  OFFICES = savedOffices;
  assert.ok(missingOfficeErr && missingOfficeErr.code === 'OFFICE_NOT_FOUND', 'Must fail loudly if routing office is missing in DB');
  console.log('PASS Test 3: Chairperson alias lookup, routing visibility, and OFFICE_NOT_FOUND guard verified.');

  // =========================================================================
  // TEST 4: Avatar / Signature stale-tab expectedUserId guard (409 Conflict)
  // =========================================================================
  let mediaUpdatedFor = null;
  const origUpdateOwnMedia = AuthService.updateOwnProfileMedia;
  AuthService.updateOwnProfileMedia = async (actor, media) => {
    mediaUpdatedFor = { userId: actor.id, media };
    return { ...actor, avatarUrl: media.avatarUrl ?? null, avatar_url: media.avatarUrl ?? null, signatureUrl: media.signatureUrl ?? null, signature_url: media.signatureUrl ?? null };
  };

  // Mismatched tab: Bearer token is Secretary, but tab thought it was Faculty
  const resMismatchAvatar = makeMockRes();
  await AuthController.updateMyAvatar(
    {
      user: USERS.secretary,
      headers: {},
      body: { avatar_url: 'data:image/jpeg;base64,/9j/4AAQ', expectedUserId: USERS.faculty.id },
    },
    resMismatchAvatar,
    (err) => { throw err; }
  );
  assert.strictEqual(resMismatchAvatar.statusCode, 409, 'Mismatched expectedUserId must return 409');
  assert.strictEqual(resMismatchAvatar.body.code, 'ACCOUNT_SESSION_MISMATCH');
  assert.strictEqual(mediaUpdatedFor, null, 'Must NOT write Faculty photo onto Secretary account');

  const resMismatchSig = makeMockRes();
  await AuthController.updateMySignature(
    {
      user: USERS.secretary,
      headers: { 'x-expected-user-id': USERS.faculty.id },
      body: { signature_url: 'data:image/png;base64,iVBORw0KGgo=' },
    },
    resMismatchSig,
    (err) => { throw err; }
  );
  assert.strictEqual(resMismatchSig.statusCode, 409);
  assert.strictEqual(mediaUpdatedFor, null);

  // Matching user succeeds
  const resMatchingAvatar = makeMockRes();
  await AuthController.updateMyAvatar(
    {
      user: USERS.faculty,
      headers: {},
      body: { avatar_url: 'data:image/jpeg;base64,/9j/4AAQ', expectedUserId: USERS.faculty.id },
    },
    resMatchingAvatar,
    (err) => { throw err; }
  );
  assert.strictEqual(resMatchingAvatar.statusCode, 200);
  assert.strictEqual(mediaUpdatedFor.userId, USERS.faculty.id);
  AuthService.updateOwnProfileMedia = origUpdateOwnMedia;
  console.log('PASS Test 4: Stale-tab avatar/signature expectedUserId guard blocks cross-account writes with 409.');

  // =========================================================================
  // TEST 5: Serverless Syllabus Template freshness across warm instances
  // =========================================================================
  DirectoryModel._resetOfficialTemplateMemory();
  DirectoryModel.updateOfficialTemplate({
    fileName: 'Old_Syllabus_v1.docx',
    storagePath: 'official-syllabus-template/current/Old_Syllabus_v1.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    uploadedBy: 'College Secretary',
  });

  const origListFiles = FileStorageService.listFilesInFolder;
  FileStorageService.listFilesInFolder = async () => [
    {
      storagePath: 'official-syllabus-template/current/New_Syllabus_v2.docx',
      fileName: 'New_Syllabus_v2.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 24576,
      updatedAt: new Date(Date.now() + 120000).toISOString(),
    },
  ];
  const refreshedTemplate = await DirectoryModel.resolveOfficialTemplate({ force: true });
  FileStorageService.listFilesInFolder = origListFiles;

  assert.strictEqual(refreshedTemplate.fileName, 'New_Syllabus_v2.docx', 'Warm instance must pick up newly uploaded template from Storage');
  assert.strictEqual(refreshedTemplate.storagePath, 'official-syllabus-template/current/New_Syllabus_v2.docx');
  assert.strictEqual(refreshedTemplate.previewUrl, '/api/directory/template/preview?raw=true');
  console.log('PASS Test 5: Serverless Syllabus Template cache refreshes when a newer file exists in Storage.');

  // =========================================================================
  // TEST 6: CORS preflight allows x-expected-user-id on /api/auth/me/signature & /me/avatar
  // =========================================================================
  const http = require('http');
  const app = require('../server');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const { port } = server.address();
    for (const targetPath of ['/api/auth/me/signature', '/api/auth/me/avatar']) {
      const preflight = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: targetPath,
            method: 'OPTIONS',
            headers: {
              Origin: 'https://cess-docu-flow-git-frontend-timpla-10.vercel.app',
              'Access-Control-Request-Method': 'PATCH',
              'Access-Control-Request-Headers': 'authorization, content-type, x-expected-user-id',
            },
          },
          (res) => {
            res.resume();
            resolve({ statusCode: res.statusCode, headers: res.headers });
          }
        );
        req.on('error', reject);
        req.end();
      });
      assert.strictEqual(preflight.statusCode, 204, `CORS preflight ${targetPath} must return 204`);
      const allowOrigin = String(preflight.headers['access-control-allow-origin'] || '');
      const allowHeaders = String(preflight.headers['access-control-allow-headers'] || '').toLowerCase();
      assert.strictEqual(
        allowOrigin,
        'https://cess-docu-flow-git-frontend-timpla-10.vercel.app',
        `CORS must allow Vercel preview origin on ${targetPath}`
      );
      assert(
        allowHeaders.includes('x-expected-user-id') && allowHeaders.includes('authorization'),
        `CORS Access-Control-Allow-Headers must include x-expected-user-id and authorization (got: ${allowHeaders})`
      );
    }
    console.log('PASS Test 6: CORS preflight permits PATCH /api/auth/me/signature and /me/avatar with x-expected-user-id.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  console.log('\nALL 6 QA ROUND 5 BACKEND FIX TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
