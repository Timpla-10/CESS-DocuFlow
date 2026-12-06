/**
 * Isolated Mock Regression Test Suite:
 * Consultations API, Service Feedback API ("Other college services" specification),
 * and Dead `docuflow-file:` Template URL Sanitization + Starter OOXML `.docx` Fallback
 *
 * 100% isolated in-memory — NEVER connects to live Supabase or sends real SMTP emails.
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
const ConsultationModel = require('../models/consultationModel');
const ServiceFeedbackModel = require('../models/serviceFeedbackModel');
const NotificationModel = require('../models/notificationModel');
const EmailService = require('../services/emailService');
const FileStorageService = require('../services/fileStorageService');
const app = require('../server');

const SAMPLE_PDF_BUF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');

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
              try {
                body = JSON.parse(text);
              } catch {
                body = text;
              }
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
  console.log('🧪 MOCK REGRESSION: CONSULTATIONS, SERVICE FEEDBACK & TEMPLATE URL FIX');
  console.log('========================================================================\n');

  DocumentTypeModel._resetRuntimeCaches();
  ConsultationModel._resetFallbackStore();
  ServiceFeedbackModel._resetFallbackStore();
  FileStorageService._clearMemoryStore();

  const origFrom = supabase.from;
  const origFindByEmail = UserModel.findByEmail;
  const origFindById = UserModel.findById;
  const origFindAllUsers = UserModel.findAll;
  const origValidateSession = SessionModel.validateSession;
  const origDocFindById = DocumentModel.findById;
  const origNotifPref = NotificationModel.getPreference;
  const origNotifLog = NotificationModel.createLog;
  const origSendConsultationEmail = EmailService.sendConsultationNotificationEmail;

  const USERS = {
    secretary: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      email: 'secretary@msunaawan.edu.ph',
      name: 'Ms. Carmela Ortiz',
      role: 'secretary',
      origin: 'CESS',
      department: 'Office of the College Secretary',
      active: true,
    },
    student: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      email: 'juan.student@msunaawan.edu.ph',
      name: 'Juan Dela Cruz',
      role: 'student',
      origin: 'CESS',
      department: 'BSEd English',
      active: true,
    },
    otherStudent: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
      email: 'ana.student@msunaawan.edu.ph',
      name: 'Ana Santos',
      role: 'student',
      origin: 'CESS',
      department: 'BSEd Mathematics',
      active: true,
    },
    faculty: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',
      email: 'prof.reyes@msunaawan.edu.ph',
      name: 'Prof. Marco Reyes',
      role: 'faculty',
      origin: 'CESS',
      department: 'Department of Secondary and Elementary Education',
      active: true,
    },
    idsFaculty: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5',
      email: 'ids.faculty@msunaawan.edu.ph',
      name: 'Prof. Elena Cruz',
      role: 'faculty',
      origin: 'IDS',
      department: 'Integrated Developmental School',
      active: true,
    },
    dean: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6',
      email: 'dean@msunaawan.edu.ph',
      name: 'Dr. Roberto Gomez',
      role: 'dean',
      origin: 'CESS',
      department: 'Office of the College Dean',
      active: true,
    },
    idsPrincipal: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7',
      email: 'principal@msunaawan.edu.ph',
      name: 'Dr. Noel Principal',
      role: 'ids_principal',
      origin: 'IDS',
      department: 'Integrated Developmental School',
      active: true,
    },
    inactiveFaculty: {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa8',
      email: 'inactive.fac@msunaawan.edu.ph',
      name: 'Inactive Instructor',
      role: 'faculty',
      origin: 'CESS',
      department: 'DSSH',
      active: false,
    },
  };
  const ALL_USERS = Object.values(USERS);

  // In-memory mock tables
  const dbConsultations = [];
  const dbServiceFeedback = [];
  const dbDocTypes = [
    {
      doc_type_id: 5,
      type_name: 'Travel Order',
      origin: 'CESS',
      audience: 'faculty',
      standard_processing_days: 3,
      is_active: true,
      description: 'Official request for institutional travel, workshop attendance, or field visit endorsement.',
      template_url: 'docuflow-file:10f05d7c-e3bb-4384-ba38-ef92cb8c3bc4', // Exact legacy IndexedDB bug from QA PDF 1 Page 2!
      template_name: 'docuflow-file:10f05d7c-e3bb-4384-ba38-ef92cb8c3bc4',
      template_storage_path: null,
      created_at: '2026-01-01T00:00:00.000Z',
    },
  ];
  const dbReqForms = [
    {
      form_id: 501,
      doc_type_id: 5,
      form_name: 'Travel Order Request Form',
      is_required: true,
      source_office: 'HRMO / College Secretary',
      template_url: 'docuflow-file:dead-requirement-id',
    },
    {
      form_id: 502,
      doc_type_id: 5,
      form_name: 'Official Invitation Letter or Training Memo',
      is_required: true,
      source_office: 'Organizing Agency / Host',
      template_url: null,
    },
  ];
  const mockDocs = new Map([
    [
      'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      {
        id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
        document_id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
        requester_id: USERS.student.id,
        origin: 'CESS',
        current_status: 'Released',
      },
    ],
    [
      'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
      {
        id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
        document_id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
        requester_id: USERS.student.id,
        origin: 'CESS',
        current_status: 'Under_Review',
      },
    ],
    [
      'dddddddd-dddd-4ddd-8ddd-ddddddddddd3',
      {
        id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3',
        document_id: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3',
        requester_id: USERS.otherStudent.id,
        origin: 'CESS',
        current_status: 'Released',
      },
    ],
  ]);

  let nextDocTypeId = 10;
  let nextFormId = 600;
  let simulateMissingConsultationTable = false;
  let simulateMissingFeedbackTable = false;
  const notifLogs = [];
  const sentEmails = [];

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
      if (table === 'consultation') {
        if (simulateMissingConsultationTable) {
          return {
            data: null,
            error: {
              code: 'PGRST205',
              message: "Could not find the table 'public.consultation' in the schema cache",
            },
          };
        }
        if (state.op === 'insert') {
          const row = { ...state.payload };
          dbConsultations.push(row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const updated = [];
          for (const r of dbConsultations) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              updated.push({ ...r });
            }
          }
          return { data: singleMode ? updated[0] || null : updated, error: null };
        }
        const found = dbConsultations.filter(matches).map((r) => ({ ...r }));
        return { data: singleMode ? found[0] || null : found, error: null };
      }

      if (table === 'service_feedback') {
        if (simulateMissingFeedbackTable) {
          return {
            data: null,
            error: {
              code: 'PGRST205',
              message: "Could not find the table 'public.service_feedback' in the schema cache",
            },
          };
        }
        if (state.op === 'insert') {
          const dup =
            state.payload.document_id &&
            dbServiceFeedback.find(
              (r) =>
                r.requester_id === state.payload.requester_id &&
                r.document_id === state.payload.document_id
            );
          if (dup) {
            return {
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' },
            };
          }
          const row = { ...state.payload };
          dbServiceFeedback.push(row);
          return { data: { ...row }, error: null };
        }
        const found = dbServiceFeedback.filter(matches).map((r) => ({ ...r }));
        return { data: singleMode ? found[0] || null : found, error: null };
      }

      if (table === 'document_type') {
        if (state.op === 'insert') {
          const row = {
            doc_type_id: nextDocTypeId++,
            created_at: new Date().toISOString(),
            ...state.payload,
          };
          dbDocTypes.push(row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const updated = [];
          for (const r of dbDocTypes) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              updated.push({ ...r });
            }
          }
          return { data: singleMode ? updated[0] || null : updated, error: null };
        }
        const found = dbDocTypes
          .filter(matches)
          .map((dt) => ({
            ...dt,
            required_form: dbReqForms
              .filter((f) => f.doc_type_id === dt.doc_type_id)
              .map((f) => ({ ...f })),
          }));
        return { data: singleMode ? found[0] || null : found, error: null };
      }

      if (table === 'required_form') {
        if (state.op === 'insert') {
          const row = { form_id: nextFormId++, ...state.payload };
          dbReqForms.push(row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const updated = [];
          for (const r of dbReqForms) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              updated.push({ ...r });
            }
          }
          return { data: singleMode ? updated[0] || null : updated, error: null };
        }
        const found = dbReqForms.filter(matches).map((r) => ({ ...r }));
        return { data: singleMode ? found[0] || null : found, error: null };
      }

      return { data: singleMode ? null : [], error: null };
    };

    const builder = {
      select() {
        if (!['insert', 'update', 'delete'].includes(state.op)) state.op = 'select';
        return builder;
      },
      insert(p) {
        state.op = 'insert';
        state.payload = p;
        return builder;
      },
      update(p) {
        state.op = 'update';
        state.payload = p;
        return builder;
      },
      delete() {
        state.op = 'delete';
        return builder;
      },
      eq(k, v) {
        state.eqs.push([k, v]);
        return builder;
      },
      ilike(k, p) {
        state.ilikes.push([k, p]);
        return builder;
      },
      order() {
        return builder;
      },
      single() {
        return exec('single');
      },
      maybeSingle() {
        return exec('maybeSingle');
      },
      then(res, rej) {
        return exec(null).then(res, rej);
      },
    };
    return builder;
  };

  // Stub auth, users, docs, notifications, and email
  UserModel.findByEmail = async (email) =>
    ALL_USERS.find((u) => u.email === String(email || '').toLowerCase()) || null;
  UserModel.findById = async (id) => ALL_USERS.find((u) => u.id === id) || null;
  UserModel.findAll = async () => ALL_USERS.map((u) => ({ ...u }));
  DocumentModel.findById = async (id) => mockDocs.get(id) || null;
  SessionModel.validateSession = async (token) => {
    const key = String(token || '').replace(/^sess_mock_/, '');
    const u = USERS[key];
    if (!u) return { valid: false, status: 401, reason: 'Invalid session' };
    return {
      valid: true,
      session: {
        sessionId: `sid_${key}`,
        userId: u.id,
        email: u.email,
        role: u.role,
        origin: u.origin,
      },
    };
  };
  NotificationModel.getPreference = async (userId) => {
    // Secretary prefers in_system_only so we verify PB-05 preference enforcement!
    if (userId === USERS.secretary.id) {
      return { receive_in_system: true, receive_email: false, deliveryMethod: 'In_System' };
    }
    return { receive_in_system: true, receive_email: true, deliveryMethod: 'Both' };
  };
  NotificationModel.createLog = async (entry) => {
    const rec = { notification_id: crypto.randomUUID(), ...entry, created_at: new Date().toISOString() };
    notifLogs.push(rec);
    return rec;
  };
  EmailService.sendConsultationNotificationEmail = async (opts) => {
    sentEmails.push(opts);
    return { success: true, messageId: `mock-consult-${sentEmails.length}` };
  };

  const server = app.listen(0);
  const port = server.address().port;
  const req = createRequester(port);
  const hdr = (key) => ({ Authorization: `Bearer sess_mock_${key}` });

  try {
    // =========================================================================
    // PART 1: CONSULTATIONS API (/api/consultations)
    // =========================================================================
    const recipientsRes = await req('GET', '/api/consultations/recipients', { headers: hdr('student') });
    assert.strictEqual(recipientsRes.status, 200);
    assert(recipientsRes.body.recipients.every((r) => r.role !== 'student'), 'Recipients must exclude students');
    assert(
      !recipientsRes.body.recipients.some((r) => r.id === USERS.inactiveFaculty.id),
      'Recipients must exclude inactive accounts'
    );
    assert(
      recipientsRes.body.recipients.some((r) => r.id === USERS.faculty.id) &&
        recipientsRes.body.recipients.some((r) => r.id === USERS.secretary.id),
      'Active faculty and secretary must appear as recipients'
    );

    // Non-student blocked from submitting consultation (403)
    const facSubmit = await req('POST', '/api/consultations', {
      json: { assigneeId: USERS.secretary.id, purpose: 'Faculty cannot submit student consultations.' },
      headers: hdr('faculty'),
    });
    assert.strictEqual(facSubmit.status, 403);

    // Invalid recipients (student or inactive staff) rejected (400)
    const badRecip1 = await req('POST', '/api/consultations', {
      json: { assigneeId: USERS.otherStudent.id, purpose: 'Consulting another student.' },
      headers: hdr('student'),
    });
    assert.strictEqual(badRecip1.status, 400);
    assert.strictEqual(badRecip1.body.code, 'INVALID_CONSULTATION_RECIPIENT');

    const badRecip2 = await req('POST', '/api/consultations', {
      json: { assigneeId: USERS.inactiveFaculty.id, purpose: 'Consulting inactive faculty.' },
      headers: hdr('student'),
    });
    assert.strictEqual(badRecip2.status, 400);

    // Student submits consultation to Faculty -> persists + notifies Faculty via in-system & email
    notifLogs.length = 0;
    sentEmails.length = 0;
    const subFacRes = await req('POST', '/api/consultations', {
      json: {
        assigneeId: USERS.faculty.id,
        purpose: 'Requesting thesis advising consultation for Chapter 3 methodology.',
      },
      headers: hdr('student'),
    });
    assert.strictEqual(subFacRes.status, 201, `Submit consultation failed: ${JSON.stringify(subFacRes.body)}`);
    const facConsultId = subFacRes.body.consultation.id;
    assert.strictEqual(subFacRes.body.consultation.status, 'pending');
    assert.strictEqual(subFacRes.body.consultation.assigneeName, USERS.faculty.name);
    assert.strictEqual(notifLogs.length, 1, 'Faculty must receive in-system Notification_Log');
    assert.strictEqual(notifLogs[0].recipientId, USERS.faculty.id);
    assert.strictEqual(sentEmails.length, 1, 'Faculty must receive consultation email alert');
    assert.strictEqual(sentEmails[0].to, USERS.faculty.email);

    // Student submits consultation to Secretary (whose PB-05 pref is in_system_only)
    notifLogs.length = 0;
    sentEmails.length = 0;
    const subSecRes = await req('POST', '/api/consultations', {
      json: {
        assigneeId: USERS.secretary.id,
        purpose: 'Clarifying INC completion form deadlines for 2nd semester.',
      },
      headers: hdr('student'),
    });
    assert.strictEqual(subSecRes.status, 201);
    const secConsultId = subSecRes.body.consultation.id;
    assert.strictEqual(notifLogs.length, 1, 'Secretary must receive in-system Notification_Log');
    assert.strictEqual(sentEmails.length, 0, 'Secretary email must be skipped per PB-05 in_system_only preference');

    // Visibility scoping
    const stuList = await req('GET', '/api/consultations', { headers: hdr('student') });
    assert.strictEqual(stuList.status, 200);
    assert.strictEqual(stuList.body.count, 2);

    const otherStuList = await req('GET', '/api/consultations', { headers: hdr('otherStudent') });
    assert.strictEqual(otherStuList.status, 200);
    assert.strictEqual(otherStuList.body.count, 0);

    const otherStuGet = await req('GET', `/api/consultations/${facConsultId}`, { headers: hdr('otherStudent') });
    assert.strictEqual(otherStuGet.status, 403);

    const facList = await req('GET', '/api/consultations', { headers: hdr('faculty') });
    assert.strictEqual(facList.status, 200);
    assert.strictEqual(facList.body.count, 1, 'Faculty sees only consultations assigned to them');
    assert.strictEqual(facList.body.consultations[0].id, facConsultId);

    // Secretary sees ALL college consultations by default, and ?scope=assigned filters to assigned-only
    const secAllList = await req('GET', '/api/consultations', { headers: hdr('secretary') });
    assert.strictEqual(secAllList.status, 200);
    assert.strictEqual(secAllList.body.count, 2, 'Secretary sees all college consultations by default');
    assert.strictEqual(secAllList.body.summary.assignedToMeCount, 1);

    const secAssignedList = await req('GET', '/api/consultations?scope=assigned', { headers: hdr('secretary') });
    assert.strictEqual(secAssignedList.status, 200);
    assert.strictEqual(secAssignedList.body.count, 1);
    assert.strictEqual(secAssignedList.body.consultations[0].id, secConsultId);

    // Unassigned faculty blocked from replying to Secretary's consultation (403)
    const unauthReply = await req('POST', `/api/consultations/${secConsultId}/respond`, {
      json: { status: 'responded', message: 'Unauthorized reply attempt.' },
      headers: hdr('faculty'),
    });
    assert.strictEqual(unauthReply.status, 403);

    // Assigned faculty replies (`responded`) -> notifies student via in-system & email
    notifLogs.length = 0;
    sentEmails.length = 0;
    const reply1 = await req('POST', `/api/consultations/${facConsultId}/respond`, {
      json: {
        status: 'responded',
        message: 'Let us meet tomorrow at 2:00 PM in CESS Room 204 to review your methodology.',
      },
      headers: hdr('faculty'),
    });
    assert.strictEqual(reply1.status, 200, `Reply failed: ${JSON.stringify(reply1.body)}`);
    assert.strictEqual(reply1.body.consultation.status, 'responded');
    assert.strictEqual(reply1.body.consultation.updates.length, 1);
    assert.strictEqual(notifLogs.length, 1);
    assert.strictEqual(notifLogs[0].recipientId, USERS.student.id);
    assert.strictEqual(sentEmails.length, 1);
    assert.strictEqual(sentEmails[0].to, USERS.student.email);

    // Assigned faculty completes consultation via PATCH alias (`completed`)
    const reply2 = await req('PATCH', `/api/consultations/${facConsultId}`, {
      json: { status: 'completed', message: 'Methodology reviewed and finalized during session.' },
      headers: hdr('faculty'),
    });
    assert.strictEqual(reply2.status, 200);
    assert.strictEqual(reply2.body.consultation.status, 'completed');
    assert.strictEqual(reply2.body.consultation.updates.length, 2);

    // Further updates after completion rejected (400 CONSULTATION_ALREADY_COMPLETED)
    const replyAfterComplete = await req('POST', `/api/consultations/${facConsultId}/respond`, {
      json: { status: 'responded', message: 'Late follow-up after closing.' },
      headers: hdr('faculty'),
    });
    assert.strictEqual(replyAfterComplete.status, 400);
    assert.strictEqual(replyAfterComplete.body.code, 'CONSULTATION_ALREADY_COMPLETED');

    // Pre-migration fallback (`PGRST205`) for consultations
    simulateMissingConsultationTable = true;
    const fbConsult = await req('POST', '/api/consultations', {
      json: { assigneeId: USERS.secretary.id, purpose: 'Pre-migration fallback consultation.' },
      headers: hdr('student'),
    });
    assert.strictEqual(fbConsult.status, 201, 'Pre-migration fallback consultation must succeed');
    const fbConsultId = fbConsult.body.consultation.id;
    const fbReply = await req('POST', `/api/consultations/${fbConsultId}/respond`, {
      json: { status: 'completed', message: 'Handled seamlessly under PGRST205 fallback.' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(fbReply.status, 200);
    assert.strictEqual(fbReply.body.consultation.status, 'completed');
    simulateMissingConsultationTable = false;
    console.log('✅ Test 1 passed: Consultations API persistence, Secretary oversight, PB-05 alerts, RBAC & PGRST205 fallback verified.');

    // =========================================================================
    // PART 2: SERVICE FEEDBACK API (/api/service-feedback & /api/feedback)
    // =========================================================================
    // Non-requester blocked (403)
    const secFeedbackBlocked = await req('POST', '/api/service-feedback', {
      json: { service: 'Document requests', rating: 5, comments: 'Staff cannot self-evaluate.' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(secFeedbackBlocked.status, 403);

    // "Other college services" WITHOUT specification -> 400 OTHER_SERVICE_SPECIFICATION_REQUIRED
    const missingSpec = await req('POST', '/api/service-feedback', {
      json: { service: 'Other college services', rating: 4, comments: 'Good support.' },
      headers: hdr('student'),
    });
    assert.strictEqual(missingSpec.status, 400);
    assert.strictEqual(missingSpec.body.code, 'OTHER_SERVICE_SPECIFICATION_REQUIRED');

    // "Other college services" with too-short specification (< 3 chars) -> 400 OTHER_SERVICE_SPECIFICATION_REQUIRED
    const shortSpec = await req('POST', '/api/service-feedback', {
      json: {
        service: 'Other college services',
        otherServiceSpecification: 'ab',
        rating: 4,
      },
      headers: hdr('student'),
    });
    assert.strictEqual(shortSpec.status, 400);
    assert.strictEqual(shortSpec.body.code, 'OTHER_SERVICE_SPECIFICATION_REQUIRED');

    // "Other college services" WITH valid specification (via alias `specifiedService`) -> 201
    const validOther = await req('POST', '/api/service-feedback', {
      json: {
        service: 'Other college services',
        specifiedService: '  Registrar Certification Desk  ',
        rating: 5,
        comments: 'Fast and courteous assistance at the counter.',
      },
      headers: hdr('student'),
    });
    assert.strictEqual(validOther.status, 201, `Valid Other feedback failed: ${JSON.stringify(validOther.body)}`);
    assert.strictEqual(validOther.body.feedback.otherServiceSpecification, 'Registrar Certification Desk');
    assert.strictEqual(
      validOther.body.feedback.serviceDisplay,
      'Other college services — Registrar Certification Desk'
    );
    assert.strictEqual(validOther.body.feedback.ratingLabel, 'Very satisfied');

    // Student evaluates own Released document via /api/feedback alias -> 201
    const docEvalRes = await req('POST', '/api/feedback', {
      json: {
        service: 'Document requests',
        rating: 4,
        comments: 'Smooth INC form release.',
        documentId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      },
      headers: hdr('student'),
    });
    assert.strictEqual(docEvalRes.status, 201);

    // Duplicate evaluation of same Released document -> 409 DUPLICATE_DOCUMENT_FEEDBACK
    const dupDocEval = await req('POST', '/api/service-feedback', {
      json: {
        service: 'Document requests',
        rating: 5,
        documentId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      },
      headers: hdr('student'),
    });
    assert.strictEqual(dupDocEval.status, 409);
    assert.strictEqual(dupDocEval.body.code, 'DUPLICATE_DOCUMENT_FEEDBACK');

    // Unreleased document -> 400; another student's released document -> 403
    const unreleasedEval = await req('POST', '/api/service-feedback', {
      json: {
        service: 'Document requests',
        rating: 3,
        documentId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
      },
      headers: hdr('student'),
    });
    assert.strictEqual(unreleasedEval.status, 400);

    const otherDocEval = await req('POST', '/api/service-feedback', {
      json: {
        service: 'Document requests',
        rating: 5,
        documentId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3',
      },
      headers: hdr('student'),
    });
    assert.strictEqual(otherDocEval.status, 403);

    // IDS Faculty submits evaluation (origin auto-set to IDS)
    const idsEval = await req('POST', '/api/service-feedback', {
      json: {
        service: 'Student consultations',
        rating: 3,
        comments: 'Clear scheduling workflow for IDS consultations.',
      },
      headers: hdr('idsFaculty'),
    });
    assert.strictEqual(idsEval.status, 201);
    assert.strictEqual(idsEval.body.feedback.origin, 'IDS');

    // Unit-scoped analytics & visibility
    const secResults = await req('GET', '/api/service-feedback', { headers: hdr('secretary') });
    assert.strictEqual(secResults.status, 200);
    assert.strictEqual(secResults.body.count, 3, 'Secretary sees both CESS and IDS feedback (3 total)');
    assert.strictEqual(secResults.body.averageRating, 4);
    assert.strictEqual(secResults.body.breakdownByService['Other college services'].count, 1);
    assert.strictEqual(secResults.body.otherServiceSpecifications.length, 1);
    assert.strictEqual(
      secResults.body.otherServiceSpecifications[0].specification,
      'Registrar Certification Desk'
    );

    const deanResults = await req('GET', '/api/service-feedback/summary', { headers: hdr('dean') });
    assert.strictEqual(deanResults.status, 200);
    assert.strictEqual(deanResults.body.count, 2, 'Dean sees CESS evaluations only');
    assert(deanResults.body.feedback.every((f) => f.origin === 'CESS'));

    const idsPrinResults = await req('GET', '/api/service-feedback', { headers: hdr('idsPrincipal') });
    assert.strictEqual(idsPrinResults.status, 200);
    assert.strictEqual(idsPrinResults.body.count, 1, 'IDS Principal sees IDS evaluations only');
    assert(idsPrinResults.body.feedback.every((f) => f.origin === 'IDS'));

    const stuMine = await req('GET', '/api/service-feedback/mine', { headers: hdr('student') });
    assert.strictEqual(stuMine.status, 200);
    assert.strictEqual(stuMine.body.count, 2);
    assert.strictEqual(stuMine.body.scope, 'mine');

    const otherStuMine = await req('GET', '/api/service-feedback', { headers: hdr('otherStudent') });
    assert.strictEqual(otherStuMine.status, 200);
    assert.strictEqual(otherStuMine.body.count, 0);

    // Pre-migration fallback (`PGRST205`) for service_feedback
    simulateMissingFeedbackTable = true;
    const fbFeedback = await req('POST', '/api/service-feedback', {
      json: {
        service: 'Other college services',
        otherServiceSpecification: 'Guidance Counseling Office',
        rating: 5,
      },
      headers: hdr('otherStudent'),
    });
    assert.strictEqual(fbFeedback.status, 201, 'Pre-migration fallback feedback must succeed');
    const fbList = await req('GET', '/api/service-feedback', { headers: hdr('secretary') });
    assert.strictEqual(fbList.status, 200);
    assert(
      fbList.body.feedback.some((f) => f.otherServiceSpecification === 'Guidance Counseling Office'),
      'Fallback feedback must be readable by Secretary'
    );
    simulateMissingFeedbackTable = false;
    console.log('✅ Test 2 passed: Service Feedback API, mandatory Other specification, duplicate doc guard, unit scoping & PGRST205 fallback verified.');

    // =========================================================================
    // PART 3: SANITIZE & FIX DEAD `docuflow-file:` TEMPLATE URLS + STARTER DOCX
    // =========================================================================
    // 3A. Read sanitization on legacy `Travel Order` row containing `docuflow-file:...`
    const facCatalog = await req('GET', '/api/document-types', { headers: hdr('faculty') });
    assert.strictEqual(facCatalog.status, 200);
    const travelOrder = facCatalog.body.documentTypes.find((t) => t.id === 5);
    assert(travelOrder, 'Faculty must see Travel Order document type');
    assert(
      !String(travelOrder.template_url || '').startsWith('docuflow-file:'),
      `Legacy docuflow-file: URL leaked in template_url: ${travelOrder.template_url}`
    );
    assert(
      !String(travelOrder.templateName || '').startsWith('docuflow-file:'),
      `Legacy docuflow-file: string leaked in templateName: ${travelOrder.templateName}`
    );
    assert.strictEqual(travelOrder.template_url, '/api/document-types/5/template/download');
    assert.strictEqual(travelOrder.templateDownloadUrl, '/api/document-types/5/template/download');
    assert.strictEqual(travelOrder.templatePreviewUrl, '/api/document-types/5/template/preview');
    assert.strictEqual(travelOrder.templateName, 'Travel_Order_Template.docx');
    assert(
      travelOrder.requirements.every((r) => !String(r.template_url || '').startsWith('docuflow-file:')),
      'Legacy docuflow-file: URL must also be sanitized on requirements[]'
    );

    // 3B. Starter OOXML `.docx` binary download & `mammoth` HTML inline preview
    const starterDl = await req('GET', '/api/document-types/5/template/download', { headers: hdr('faculty') });
    assert.strictEqual(starterDl.status, 200, `Starter template download failed: ${starterDl.status}`);
    assert.strictEqual(
      starterDl.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    assert(String(starterDl.headers['content-disposition']).includes('attachment'));
    assert(String(starterDl.headers['content-disposition']).includes('Travel_Order_Template.docx'));
    assert.strictEqual(starterDl.buffer[0], 0x50, 'Starter .docx must start with ZIP signature PK');
    assert.strictEqual(starterDl.buffer[1], 0x4b);

    const starterPreview = await req('GET', '/api/document-types/5/template/preview', { headers: hdr('faculty') });
    assert.strictEqual(starterPreview.status, 200, `Starter template preview failed: ${starterPreview.status}`);
    assert(String(starterPreview.headers['content-type']).includes('text/html'));
    assert(starterPreview.text.includes('Travel Order'), 'Preview HTML must render document type title');
    assert(
      starterPreview.text.includes('Travel Order Request Form'),
      'Preview HTML must include required forms checklist'
    );

    // 3C. Block raw `docuflow-file:` URLs on write across all mutation endpoints
    const badCreate = await req('POST', '/api/document-types', {
      json: {
        name: 'Broken Local Form',
        origin: 'CESS',
        audience: 'faculty',
        template_url: 'docuflow-file:11111111-2222-3333-4444-555555555555',
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badCreate.status, 400);
    assert.strictEqual(badCreate.body.code, 'LOCAL_FILE_URL_NOT_ALLOWED');

    const badUpdate = await req('PUT', '/api/document-types/5', {
      json: { template_url: 'docuflow-file:deadbeef-0000-0000-0000-000000000000' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badUpdate.status, 400);
    assert.strictEqual(badUpdate.body.code, 'LOCAL_FILE_URL_NOT_ALLOWED');

    const badReplace = await req('PUT', '/api/document-types/5/template', {
      json: { template_url: 'docuflow-file:deadbeef-1111-2222-3333-444444444444' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badReplace.status, 400);
    assert.strictEqual(badReplace.body.code, 'LOCAL_FILE_URL_NOT_ALLOWED');

    const badReqCreate = await req('POST', '/api/document-types/5/requirements', {
      json: {
        form_name: 'Broken Attachment',
        template_url: 'docuflow-file:deadbeef-9999',
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badReqCreate.status, 400);
    assert.strictEqual(badReqCreate.body.code, 'LOCAL_FILE_URL_NOT_ALLOWED');

    // 3D. When a real file binary IS uploaded alongside a stray `docuflow-file:` URL,
    //     ignore the dead string, persist the real binary, and stream exact bytes!
    const realReplace = await req('PUT', '/api/document-types/5/template', {
      json: {
        template_url: 'docuflow-file:stale-client-placeholder',
        templateName: 'Travel_Order_Official_2026.pdf',
        templateBase64: SAMPLE_PDF_BUF.toString('base64'),
        templateMimeType: 'application/pdf',
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(realReplace.status, 200, `Real template replace failed: ${JSON.stringify(realReplace.body)}`);
    assert.strictEqual(realReplace.body.documentType.template_url, '/api/document-types/5/template/download');
    assert.strictEqual(realReplace.body.documentType.templateName, 'Travel_Order_Official_2026.pdf');

    const realPdfDl = await req('GET', '/api/document-types/5/template/download', { headers: hdr('faculty') });
    assert.strictEqual(realPdfDl.status, 200);
    assert.strictEqual(realPdfDl.headers['content-type'], 'application/pdf');
    assert.strictEqual(realPdfDl.buffer.equals(SAMPLE_PDF_BUF), true, 'Uploaded PDF bytes must stream back verbatim');

    console.log('✅ Test 3 passed: Dead docuflow-file: URLs blocked on write, sanitized on read, and valid OOXML .docx starter template + real binary download/preview verified.');

    console.log('\n========================================================================');
    console.log('🎉 ALL CONSULTATIONS, SERVICE FEEDBACK & TEMPLATE URL FIX TESTS PASSED!');
    console.log('========================================================================');
  } finally {
    server.close();
    supabase.from = origFrom;
    UserModel.findByEmail = origFindByEmail;
    UserModel.findById = origFindById;
    UserModel.findAll = origFindAllUsers;
    SessionModel.validateSession = origValidateSession;
    DocumentModel.findById = origDocFindById;
    NotificationModel.getPreference = origNotifPref;
    NotificationModel.createLog = origNotifLog;
    EmailService.sendConsultationNotificationEmail = origSendConsultationEmail;
    DocumentTypeModel._resetRuntimeCaches();
    ConsultationModel._resetFallbackStore();
    ServiceFeedbackModel._resetFallbackStore();
    FileStorageService._clearMemoryStore();
  }
}

runTests().catch((err) => {
  console.error('❌ Mock test suite failed:', err);
  process.exit(1);
});
