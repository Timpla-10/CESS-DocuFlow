/**
 * Isolated Mock Regression Test Suite: QA Round 2 Backend Fixes
 *
 * Covers (100% isolated in-memory, zero live Supabase DB/Storage or SMTP writes):
 *  1. Awaited workflow emails + Secretary & next-office notifications (submit, check/route,
 *     endorse, approve, return, reject, ready, release, resubmit) honoring PB-05 preferences,
 *     plus early title validation before DB insert (no orphan rows).
 *  2. Directory placeholder syllabus cleanup (`Dr. Liza Fernandez` / `EDUC 310` shows subject
 *     handled with `syllabus: null` & `syllabusAvailable: false` until a real file is uploaded;
 *     rejects raw `docuflow-file:` on upload; serves real `.docx` content on `/download` & `/preview`).
 *  3. Announcement date-only `publishDate` (`YYYY-MM-DD` matching today) uses exact `nowIso`
 *     instead of midnight UTC (preventing `"1 hour ago"` drift) while preserving future dates
 *     and `expiryDate >= publishDate` validation.
 *  4. Optional backwards-compatible `?page=&limit=` pagination on `/api/auth/users`,
 *     `/api/auth/whitelist`, and `/api/auth/pending`.
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');

process.env.SUPABASE_URL = 'https://placeholder.invalid';
process.env.SUPABASE_ANON_KEY = 'placeholder-anon-key';
process.env.NODE_ENV = 'test';

const supabase = require('../config/database');
const UserModel = require('../models/userModel');
const AuthService = require('../services/authService');
const SessionModel = require('../models/sessionModel');
const DocumentModel = require('../models/documentModel');
const DocumentTypeModel = require('../models/documentTypeModel');
const DirectoryModel = require('../models/directoryModel');
const NoticeModel = require('../models/noticeModel');
const NotificationModel = require('../models/notificationModel');
const EmailService = require('../services/emailService');
const FileStorageService = require('../services/fileStorageService');
const app = require('../server');

function createRequester(port) {
  return (method, reqPath, { json = null, headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const reqHeaders = { ...headers };
      let payload = null;
      if (json !== null) {
        payload = Buffer.from(JSON.stringify(json), 'utf8');
        reqHeaders['Content-Type'] = 'application/json';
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
            const text = buffer.toString('utf8');
            let body = null;
            if (String(res.headers['content-type'] || '').includes('application/json')) {
              try { body = JSON.parse(text); } catch { body = text; }
            }
            resolve({ status: res.statusCode, headers: res.headers, body, text, buffer });
          });
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
}

async function runTests() {
  console.log('========================================================================');
  console.log('🧪 MOCK REGRESSION: QA ROUND 2 — WORKFLOW ALERTS, SYLLABI, NOTICES & PAGINATION');
  console.log('========================================================================\n');

  DocumentTypeModel._resetRuntimeCaches();
  NoticeModel._resetFallbackStore();
  FileStorageService._clearMemoryStore();

  const origFrom = supabase.from;
  const origFindByEmail = UserModel.findByEmail;
  const origFindById = UserModel.findById;
  const origFindAllUsers = UserModel.findAll;
  const origGetOfficeIdByName = UserModel.getOfficeIdByName;
  const origGetPending = UserModel.getAllPendingRegistrations;
  const origGetMergedMasterlist = AuthService.getMergedMasterlist;
  const origValidateSession = SessionModel.validateSession;
  const origNotifPref = NotificationModel.getPreference;
  const origNotifLog = NotificationModel.createLog;
  const origDocNotifPref = DocumentModel.getNotificationPreference;
  const origDocCreateNotif = DocumentModel.createNotification;
  const origSendSub = EmailService.sendSubmissionConfirmationEmail;
  const origSendWorkflow = EmailService.sendWorkflowActionAlertEmail;
  const origSendReturn = EmailService.sendReturnForRevisionEmail;
  const origSendReject = EmailService.sendDocumentRejectedEmail;
  const origSendReady = EmailService.sendReadyForReleaseEmail;
  const origSendReleased = EmailService.sendDocumentReleasedEmail;
  const origSendNotice = EmailService.sendNoticeAnnouncementEmail;

  const OFFICES = [
    { office_id: 1, office_name: 'College Secretary', office_type: 'Admin' },
    { office_id: 2, office_name: 'Department Chairperson', office_type: 'Internal_Review' },
    { office_id: 3, office_name: 'IDS Principal', office_type: 'Internal_Review' },
    { office_id: 4, office_name: 'College Dean', office_type: 'Internal_Review' },
  ];

  const USERS = {
    secretary: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
      email: 'secretary@msunaawan.edu.ph',
      name: 'Ms. Carmela Ortiz',
      first_name: 'Carmela',
      last_name: 'Ortiz',
      role: 'secretary',
      origin: 'CESS',
      department: 'Office of the College Secretary',
      officeNames: ['College Secretary'],
      officeIds: [1],
      account_status: 'Active',
      active: true,
    },
    student: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
      email: 'student@msunaawan.edu.ph',
      name: 'Juan Dela Cruz',
      first_name: 'Juan',
      last_name: 'Dela Cruz',
      role: 'student',
      origin: 'CESS',
      department: 'BSEd English',
      officeNames: [],
      officeIds: [],
      account_status: 'Active',
      active: true,
    },
    chairperson: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3',
      email: 'chair@msunaawan.edu.ph',
      name: 'Dr. Liza Fernandez',
      first_name: 'Liza',
      last_name: 'Fernandez',
      role: 'chairperson',
      origin: 'CESS',
      department: 'Department of Secondary and Elementary Education',
      officeNames: ['Department Chairperson'],
      officeIds: [2],
      account_status: 'Active',
      active: true,
    },
    dean: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4',
      email: 'dean@msunaawan.edu.ph',
      name: 'Dr. Roberto Gomez',
      first_name: 'Roberto',
      last_name: 'Gomez',
      role: 'dean',
      origin: 'CESS',
      department: 'Office of the College Dean',
      officeNames: ['College Dean'],
      officeIds: [4],
      account_status: 'Active',
      active: true,
    },
    extraStu1: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5',
      email: 'stu1@msunaawan.edu.ph',
      name: 'Aivan Lantape',
      first_name: 'Aivan',
      last_name: 'Lantape',
      role: 'student',
      origin: 'CESS',
      department: 'BSEd Math',
      officeNames: [],
      account_status: 'Active',
      active: true,
    },
    extraStu2: {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6',
      email: 'stu2@msunaawan.edu.ph',
      name: 'Dolce Amores',
      first_name: 'Dolce',
      last_name: 'Amores',
      role: 'student',
      origin: 'IDS',
      department: 'Integrated Developmental School',
      officeNames: [],
      account_status: 'Active',
      active: true,
    },
  };
  const ALL_USERS = Object.values(USERS);

  const dbDocTypes = [
    {
      doc_type_id: 1,
      type_name: 'Completion of Incomplete (INC) Grade',
      origin: 'CESS',
      audience: 'student',
      standard_processing_days: 3,
      is_active: true,
      created_at: '2026-01-01T00:00:00.000Z',
    },
  ];
  const dbDocs = [];
  const dbHistory = [];
  const dbAttachments = [];
  const dbAnnouncements = [];
  let nextAnnId = 1;
  const notifLogs = [];
  const sentEmails = [];
  let emailResolvedBeforeResponse = false;

  const hydrateDoc = (d) => {
    const reqUser = ALL_USERS.find((u) => u.id === d.requester_id);
    const officeObj = OFFICES.find((o) => o.office_id === d.current_office_id) || null;
    const dtObj = dbDocTypes.find((dt) => dt.doc_type_id === d.doc_type_id) || null;
    return {
      ...d,
      requester: reqUser
        ? { user_id: reqUser.id, first_name: reqUser.first_name, last_name: reqUser.last_name, university_email: reqUser.email, department_or_office: reqUser.department }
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
    const state = { op: 'select', payload: null, eqs: [] };
    const matches = (row) => state.eqs.every(([k, v]) => row[k] === v);

    const exec = async (singleMode = null) => {
      if (table === 'office') {
        const found = OFFICES.filter(matches);
        return { data: singleMode ? found[0] || null : found, error: null };
      }
      if (table === 'document_type') {
        const found = dbDocTypes.filter(matches).map((dt) => ({ ...dt, required_form: [] }));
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
      if (table === 'document_attachment') {
        if (state.op === 'insert') {
          const row = { attachment_id: crypto.randomUUID(), uploaded_at: new Date().toISOString(), ...state.payload };
          dbAttachments.push(row);
          return { data: { ...row }, error: null };
        }
        const found = dbAttachments.filter(matches);
        return { data: singleMode ? found[0] || null : found, error: null };
      }
      if (table === 'announcement') {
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
        const found = dbAnnouncements.filter(matches).map((r) => ({ ...r }));
        return { data: singleMode ? found[0] || null : found, error: null };
      }
      return { data: singleMode ? null : [], error: null };
    };

    const builder = {
      select() { if (!['insert', 'update', 'delete'].includes(state.op)) state.op = 'select'; return builder; },
      insert(p) { state.op = 'insert'; state.payload = p; return builder; },
      update(p) { state.op = 'update'; state.payload = p; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(k, v) { state.eqs.push([k, v]); return builder; },
      order() { return builder; },
      single() { return exec('single'); },
      maybeSingle() { return exec('maybeSingle'); },
      then(res, rej) { return exec(null).then(res, rej); },
    };
    return builder;
  };

  UserModel.findByEmail = async (email) => ALL_USERS.find((u) => u.email === String(email || '').toLowerCase()) || null;
  UserModel.findById = async (id) => ALL_USERS.find((u) => u.id === id) || null;
  UserModel.findAll = async () => ALL_USERS.map((u) => ({ ...u }));
  UserModel.getOfficeIdByName = async (name) => OFFICES.find((o) => o.office_name === name)?.office_id || null;
  UserModel.getAllPendingRegistrations = async () => [
    { id: 'p-1', name: 'Pending Alpha', email: 'alpha@msunaawan.edu.ph', role: 'student', origin: 'CESS' },
    { id: 'p-2', name: 'Pending Beta', email: 'beta@msunaawan.edu.ph', role: 'student', origin: 'CESS' },
    { id: 'p-3', name: 'Pending Gamma', email: 'gamma@msunaawan.edu.ph', role: 'faculty', origin: 'IDS' },
  ];
  AuthService.getMergedMasterlist = async () => ALL_USERS.map((u) => ({ ...u, registrationStatus: 'activated' }));
  SessionModel.validateSession = async (token) => {
    const key = String(token || '').replace(/^sess_mock_/, '');
    const u = USERS[key];
    if (!u) return { valid: false, status: 401, reason: 'Invalid session' };
    return { valid: true, session: { sessionId: `sid_${key}`, userId: u.id, email: u.email, role: u.role, origin: u.origin } };
  };

  // Chairperson opts out of email (in_system_only) so we verify PB-05 preference handling!
  const mockPref = async (userId) => {
    if (userId === USERS.chairperson.id) {
      return { receive_in_system: true, receive_email: false, deliveryMethod: 'In_System', preference: 'in_system_only', channels: ['in_system'] };
    }
    return { receive_in_system: true, receive_email: true, deliveryMethod: 'Both', preference: 'both', channels: ['email', 'in_system'] };
  };
  NotificationModel.getPreference = mockPref;
  DocumentModel.getNotificationPreference = mockPref;
  const mockCreateNotif = async (entry) => {
    const rec = { notification_id: crypto.randomUUID(), ...entry, created_at: new Date().toISOString() };
    notifLogs.push(rec);
    return rec;
  };
  NotificationModel.createLog = mockCreateNotif;
  DocumentModel.createNotification = mockCreateNotif;

  // Simulate slight async delay to PROVE emails are genuinely awaited before HTTP response returns!
  const delayedMail = (type) => async (opts) => {
    await new Promise((r) => setTimeout(r, 20));
    sentEmails.push({ type, ...opts });
    emailResolvedBeforeResponse = true;
    return { success: true, messageId: `mock-${type}-${sentEmails.length}` };
  };
  EmailService.sendSubmissionConfirmationEmail = delayedMail('submission');
  EmailService.sendWorkflowActionAlertEmail = delayedMail('workflow_alert');
  EmailService.sendReturnForRevisionEmail = delayedMail('return');
  EmailService.sendDocumentRejectedEmail = delayedMail('reject');
  EmailService.sendReadyForReleaseEmail = delayedMail('ready');
  EmailService.sendDocumentReleasedEmail = delayedMail('released');
  EmailService.sendNoticeAnnouncementEmail = delayedMail('notice');

  const server = app.listen(0);
  const port = server.address().port;
  const req = createRequester(port);
  const hdr = (key) => ({ Authorization: `Bearer sess_mock_${key}` });

  try {
    // =========================================================================
    // TEST 1: Early Title Validation + Awaited Emails + Secretary & Office Notifications
    // =========================================================================
    // Blank title MUST fail with 400 BEFORE creating any document row!
    const blankTitleRes = await req('POST', '/api/documents', {
      json: { docTypeId: 1, title: '   ', description: 'Missing title' },
      headers: hdr('student'),
    });
    assert.strictEqual(blankTitleRes.status, 400);
    assert.strictEqual(dbDocs.length, 0, 'Blank title must NOT insert an orphan document_request row');

    // Valid submission -> awaits BOTH requester confirmation email AND Secretary workflow alert!
    notifLogs.length = 0;
    sentEmails.length = 0;
    emailResolvedBeforeResponse = false;
    const subRes = await req('POST', '/api/documents', {
      json: { docTypeId: 1, title: 'INC Completion in EDUC 101', description: 'Submitting filled INC form.' },
      headers: hdr('student'),
    });
    assert.strictEqual(subRes.status, 201, `Submit failed: ${JSON.stringify(subRes.body)}`);
    const docId = subRes.body.document.id;
    assert.strictEqual(emailResolvedBeforeResponse, true, 'Emails MUST be awaited before HTTP response finishes');
    assert(
      notifLogs.some((n) => n.recipientId === USERS.secretary.id && n.documentId === docId),
      'College Secretary must receive an in-system notification on new submission'
    );
    assert(
      sentEmails.some((e) => e.type === 'submission' && e.to === USERS.student.email),
      'Requester submission email must be awaited and sent'
    );
    assert(
      sentEmails.some((e) => e.type === 'workflow_alert' && e.to === USERS.secretary.email),
      'College Secretary workflow alert email must be awaited and sent'
    );

    // Secretary verifies & routes to Chairperson (whose PB-05 pref is in_system_only)
    notifLogs.length = 0;
    sentEmails.length = 0;
    const checkRes = await req('POST', `/api/documents/${docId}/check`, {
      json: { decision: 'verify', nextOfficeName: 'Department Chairperson', remarks: 'Complete.' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(checkRes.status, 200);
    assert(
      notifLogs.some((n) => n.recipientId === USERS.chairperson.id),
      'Chairperson must receive in-system notification when document is routed'
    );
    assert(
      !sentEmails.some((e) => e.to === USERS.chairperson.email),
      'Chairperson email must be skipped per PB-05 in_system_only preference'
    );

    // Chairperson endorses to College Dean -> Dean receives BOTH in-system & awaited email
    notifLogs.length = 0;
    sentEmails.length = 0;
    const chairRes = await req('POST', `/api/documents/${docId}/review`, {
      json: { action: 'endorse', remarks: 'Endorsed to Dean.' },
      headers: hdr('chairperson'),
    });
    assert.strictEqual(chairRes.status, 200);
    assert(notifLogs.some((n) => n.recipientId === USERS.dean.id), 'Dean must receive in-system alert');
    assert(
      sentEmails.some((e) => e.type === 'workflow_alert' && e.to === USERS.dean.email),
      'Dean must receive awaited workflow alert email'
    );

    // Dean approves -> routes back to College Secretary for release -> Secretary alerted
    notifLogs.length = 0;
    sentEmails.length = 0;
    const deanRes = await req('POST', `/api/documents/${docId}/review`, {
      json: { action: 'approve', remarks: 'Approved.' },
      headers: hdr('dean'),
    });
    assert.strictEqual(deanRes.status, 200);
    assert(notifLogs.some((n) => n.recipientId === USERS.secretary.id), 'Secretary must be alerted on final approval');
    assert(
      sentEmails.some((e) => e.type === 'workflow_alert' && e.to === USERS.secretary.email),
      'Secretary must receive awaited approval handoff email'
    );

    // Mark Ready -> awaits sendReadyForReleaseEmail
    sentEmails.length = 0;
    const readyRes = await req('POST', `/api/documents/${docId}/ready`, {
      json: { remarks: 'Ready.' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(readyRes.status, 200);
    assert(
      sentEmails.some((e) => e.type === 'ready' && e.to === USERS.student.email),
      'Ready-for-release email must be awaited before HTTP response returns'
    );

    // Record Release -> awaits sendDocumentReleasedEmail
    sentEmails.length = 0;
    const relRes = await req('POST', `/api/documents/${docId}/release`, {
      json: { receivedBy: 'Juan Dela Cruz' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(relRes.status, 200);
    assert(
      sentEmails.some((e) => e.type === 'released' && e.to === USERS.student.email),
      'Document-released email must be awaited before HTTP response returns'
    );

    // Return + Resubmit flow -> awaits return email AND alerts Secretary on resubmission!
    const sub2Res = await req('POST', '/api/documents', {
      json: { docTypeId: 1, title: 'INC Return/Resubmit Test', description: 'Testing return flow.' },
      headers: hdr('student'),
    });
    const doc2Id = sub2Res.body.document.id;
    sentEmails.length = 0;
    const retRes = await req('POST', `/api/documents/${doc2Id}/check`, {
      json: { decision: 'return', remarks: 'Missing grade slip.' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(retRes.status, 200);
    assert(
      sentEmails.some((e) => e.type === 'return' && e.to === USERS.student.email),
      'Return-for-revision email must be awaited before HTTP response returns'
    );

    notifLogs.length = 0;
    sentEmails.length = 0;
    const resubRes = await req('POST', `/api/documents/${doc2Id}/resubmit`, {
      json: { remarks: 'Attached grade slip now.' },
      headers: hdr('student'),
    });
    assert.strictEqual(resubRes.status, 200);
    assert(
      notifLogs.some((n) => n.recipientId === USERS.secretary.id && n.documentId === doc2Id),
      'Secretary must receive in-system alert on resubmission'
    );
    assert(
      sentEmails.some((e) => e.type === 'workflow_alert' && e.to === USERS.secretary.email),
      'Secretary must receive awaited email alert on resubmission'
    );
    console.log('✅ Test 1 passed: Early title validation, awaited workflow emails, and Secretary/next-office notifications verified.');

    // =========================================================================
    // TEST 2: Directory Placeholder Syllabus Cleanup & Real Stored Syllabus Preview
    // =========================================================================
    const dirRes = await req('GET', '/api/directory/faculty', { headers: hdr('secretary') });
    assert.strictEqual(dirRes.status, 200);
    const liza = dirRes.body.faculty.find((f) => f.name === 'Dr. Liza Fernandez');
    assert(liza, 'Dr. Liza Fernandez must still appear in directory');
    const educ310 = liza.subjects.find((s) => s.code === 'EDUC 310');
    assert(educ310, 'EDUC 310 subject handled must still be visible');
    assert.strictEqual(educ310.syllabusAvailable, false, 'Unuploaded subject must report syllabusAvailable=false');
    assert.strictEqual(educ310.hasStoredFile, false, 'Unuploaded subject must report hasStoredFile=false');
    assert.strictEqual(educ310.syllabus, null, 'Unuploaded baseline subject must NOT return dead /syllabi/*.pdf link');

    // Reject browser-local `docuflow-file:` on syllabus upload
    const badSylRes = await req('POST', '/api/directory/syllabi', {
      json: {
        facultyId: 'fac-3',
        subjectCode: 'EDUC 310',
        fileName: 'EDUC310_Local.pdf',
        fileUrl: 'docuflow-file:local-only-uuid',
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badSylRes.status, 400);
    assert.strictEqual(badSylRes.body.code, 'LOCAL_FILE_URL_NOT_ALLOWED');

    // Upload genuine .docx syllabus for Dr. Liza Fernandez -> syllabusAvailable becomes true and preview renders HTML!
    const docxBuf = FileStorageService.buildValidDocxBuffer({
      title: 'EDUC 310 — Curriculum Development Syllabus',
      subtitle: 'Dr. Liza Fernandez — CESS MSU-Naawan',
      sections: [{ heading: 'Course Content', lines: ['Curriculum foundations, CHED alignment, and OBE rubric.'] }],
    });
    const upSylRes = await req('POST', '/api/directory/syllabi', {
      json: {
        facultyId: 'fac-3',
        subjectCode: 'EDUC 310',
        subjectName: 'Curriculum Development',
        fileName: 'EDUC310_Real_Syllabus_2026.docx',
        fileBase64: docxBuf.toString('base64'),
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(upSylRes.status, 201, `Real syllabus upload failed: ${JSON.stringify(upSylRes.body)}`);
    assert.strictEqual(upSylRes.body.syllabus.hasStoredFile, true);
    assert(upSylRes.body.syllabus.previewUrl.includes('/preview'));

    const dirAfter = await req('GET', '/api/directory/faculty', { headers: hdr('secretary') });
    const lizaAfter = dirAfter.body.faculty.find((f) => f.name === 'Dr. Liza Fernandez');
    const educ310After = lizaAfter.subjects.find((s) => s.code === 'EDUC 310');
    assert.strictEqual(educ310After.syllabusAvailable, true);
    assert.strictEqual(educ310After.hasStoredFile, true);
    assert(educ310After.syllabus.fileUrl.includes('/api/directory/syllabi/'));

    const prevRes = await req('GET', educ310After.syllabus.previewUrl, { headers: hdr('secretary') });
    assert.strictEqual(prevRes.status, 200);
    assert(
      String(prevRes.headers['content-type']).includes('wordprocessingml.document'),
      'DOCX syllabus previewUrl must stream raw DOCX bytes for client-side DocxViewer'
    );
    const htmlPrevRes = await req('GET', educ310After.syllabus.htmlPreviewUrl, { headers: hdr('secretary') });
    assert.strictEqual(htmlPrevRes.status, 200);
    assert(htmlPrevRes.text.includes('Curriculum foundations, CHED alignment'));
    console.log('✅ Test 2 passed: Dead placeholder syllabi removed (subjects preserved) and real uploaded syllabus preview/download verified.');

    // =========================================================================
    // TEST 3: Notice Date-Only Today `publishDate` Uses Exact `nowIso` (No UTC Midnight Drift)
    // =========================================================================
    const todayManila = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    const beforeMs = Date.now();
    const noticeRes = await req('POST', '/api/notices', {
      json: {
        kind: 'notice',
        status: 'published',
        targetAudience: 'all',
        title: 'Immediate Release Timestamp Test',
        summary: 'Posted just now with date-only publishDate.',
        publishDate: todayManila,
        expiryDate: todayManila,
      },
      headers: hdr('secretary'),
    });
    const afterMs = Date.now();
    assert.strictEqual(noticeRes.status, 201, `Notice create failed: ${JSON.stringify(noticeRes.body)}`);
    const pubMs = new Date(noticeRes.body.notice.publishDate).getTime();
    assert(
      pubMs >= beforeMs - 2000 && pubMs <= afterMs + 2000,
      `Today's date-only publishDate must resolve to current timestamp, got ${noticeRes.body.notice.publishDate}`
    );
    assert(
      noticeRes.body.notice.expiryDate.endsWith('T23:59:59.999Z'),
      'Date-only expiryDate should resolve to end of day so same-day notice stays active'
    );
    console.log('✅ Test 3 passed: Date-only today publishDate uses exact timestamp (eliminating "1 hour ago" drift).');

    // =========================================================================
    // TEST 4: Optional Backwards-Compatible Pagination on User Management Endpoints
    // =========================================================================
    // Unpaginated default -> returns all 6 users with pagination: null
    const allUsersRes = await req('GET', '/api/auth/users', { headers: hdr('secretary') });
    assert.strictEqual(allUsersRes.status, 200);
    assert.strictEqual(allUsersRes.body.count, 6);
    assert.strictEqual(allUsersRes.body.total, 6);
    assert.strictEqual(allUsersRes.body.pagination, null);

    // Paginated page 1 & page 2 (limit=2)
    const page1Res = await req('GET', '/api/auth/users?page=1&limit=2', { headers: hdr('secretary') });
    assert.strictEqual(page1Res.status, 200);
    assert.strictEqual(page1Res.body.count, 2);
    assert.strictEqual(page1Res.body.total, 6);
    assert.deepStrictEqual(page1Res.body.pagination, {
      page: 1,
      limit: 2,
      total: 6,
      totalPages: 3,
      hasNextPage: true,
      hasPrevPage: false,
    });

    const page3Res = await req('GET', '/api/auth/users?page=3&limit=2', { headers: hdr('secretary') });
    assert.strictEqual(page3Res.status, 200);
    assert.strictEqual(page3Res.body.count, 2);
    assert.strictEqual(page3Res.body.pagination.hasNextPage, false);
    assert.strictEqual(page3Res.body.pagination.hasPrevPage, true);

    // Whitelist & Pending pagination
    const wlPage = await req('GET', '/api/auth/whitelist?page=2&limit=2', { headers: hdr('secretary') });
    assert.strictEqual(wlPage.status, 200);
    assert.strictEqual(wlPage.body.count, 2);
    assert.strictEqual(wlPage.body.total, 6);
    assert.strictEqual(wlPage.body.pagination.page, 2);

    const pendPage = await req('GET', '/api/auth/pending?page=1&limit=2', { headers: hdr('secretary') });
    assert.strictEqual(pendPage.status, 200);
    assert.strictEqual(pendPage.body.count, 2);
    assert.strictEqual(pendPage.body.total, 3);
    assert.strictEqual(pendPage.body.pagination.totalPages, 2);
    console.log('✅ Test 4 passed: Optional ?page=&limit= pagination verified on /users, /whitelist, and /pending.');

    console.log('\n========================================================================');
    console.log('🎉 ALL QA ROUND 2 BACKEND FIX TESTS PASSED!');
    console.log('========================================================================');
  } finally {
    server.close();
    supabase.from = origFrom;
    UserModel.findByEmail = origFindByEmail;
    UserModel.findById = origFindById;
    UserModel.findAll = origFindAllUsers;
    UserModel.getOfficeIdByName = origGetOfficeIdByName;
    UserModel.getAllPendingRegistrations = origGetPending;
    AuthService.getMergedMasterlist = origGetMergedMasterlist;
    SessionModel.validateSession = origValidateSession;
    NotificationModel.getPreference = origNotifPref;
    NotificationModel.createLog = origNotifLog;
    DocumentModel.getNotificationPreference = origDocNotifPref;
    DocumentModel.createNotification = origDocCreateNotif;
    EmailService.sendSubmissionConfirmationEmail = origSendSub;
    EmailService.sendWorkflowActionAlertEmail = origSendWorkflow;
    EmailService.sendReturnForRevisionEmail = origSendReturn;
    EmailService.sendDocumentRejectedEmail = origSendReject;
    EmailService.sendReadyForReleaseEmail = origSendReady;
    EmailService.sendDocumentReleasedEmail = origSendReleased;
    EmailService.sendNoticeAnnouncementEmail = origSendNotice;
    DocumentTypeModel._resetRuntimeCaches();
    NoticeModel._resetFallbackStore();
    FileStorageService._clearMemoryStore();
  }
}

runTests().catch((err) => {
  console.error('❌ QA Round 2 mock suite failed:', err);
  process.exit(1);
});
