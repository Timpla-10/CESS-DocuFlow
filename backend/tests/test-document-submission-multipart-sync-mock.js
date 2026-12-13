/**
 * Isolated Mock Regression Test: Frontend (`8f65eac` + `3b5aed3`) Document Submission & Multipart Attachment Sync
 *
 * Uses strictly isolated in-memory mocks (NEVER touches live Supabase or sends SMTP emails):
 *  1. Two-step live submission (`POST /api/documents` with `files: []` followed by `multipart/form-data`
 *     uploads to `POST /api/documents/:id/attachments` with `file`, `file_name`, `form_id`).
 *  2. Attachment `downloadUrl` includes `?stream=true` so frontend `downloadStoredFile()` streams real
 *     file bytes (PDF/DOCX), while bare `GET .../download` preserves JSON metadata for PB-49 callers.
 *  3. `.docx` attachment `previewUrl` appends `?raw=true` (streams genuine OOXML ZIP bytes for client-side
 *     `DocxViewer`) while preserving `htmlPreviewUrl` (Mammoth HTML) and keeping PDF `previewUrl` without `?raw=true`.
 *  4. `DocumentModel.addAttachment()` gracefully handles stale/invalid `form_id` FK violations (`23503`)
 *     and missing `storage_path` columns (`42703`) by retrying cleanly instead of returning HTTP 500, and
 *     populates `uploaded_by` with the requester's real name.
 *  5. `document_history` preserves structured relation objects (`office: { office_name }`,
 *     `actor` / `user: { first_name, last_name }`, `remarks`) so frontend `mapSupabaseToDocRecord()` and
 *     backend `getDocumentRoute()` resolve real offices/actors, while `history` / `timeline` keep flat
 *     string `office` / `actor` summaries for PB-26 backward compatibility.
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
const DocumentTypeModel = require('../models/documentTypeModel');
const NotificationModel = require('../models/notificationModel');
const FileStorageService = require('../services/fileStorageService');
const EmailService = require('../services/emailService');

const USERS = {
  student: {
    id: '55555555-5555-4555-8555-555555555501',
    user_id: '55555555-5555-4555-8555-555555555501',
    first_name: 'Maria',
    last_name: 'Clara',
    name: 'Maria Clara',
    email: 'maria.clara@msunaawan.edu.ph',
    university_email: 'maria.clara@msunaawan.edu.ph',
    role: 'student',
    origin: 'CESS',
    roleLabel: 'Student',
    department: 'BS Psychology',
    department_or_office: 'BS Psychology',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [],
    officeNames: [],
  },
  secretary: {
    id: '11111111-1111-4111-8111-111111111101',
    user_id: '11111111-1111-4111-8111-111111111101',
    first_name: 'Carmela',
    last_name: 'Ortiz',
    name: 'Carmela Ortiz',
    email: 'cess.secretary@msunaawan.edu.ph',
    university_email: 'cess.secretary@msunaawan.edu.ph',
    role: 'secretary',
    origin: 'CESS',
    roleLabel: 'College Secretary',
    department: 'Office of the College Secretary',
    department_or_office: 'Office of the College Secretary',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [1],
    officeNames: ['College Secretary'],
  },
  chairperson: {
    id: '22222222-2222-4222-8222-222222222201',
    user_id: '22222222-2222-4222-8222-222222222201',
    first_name: 'Ana',
    last_name: 'Reyes',
    name: 'Ana Reyes',
    email: 'chair.dssh@msunaawan.edu.ph',
    university_email: 'chair.dssh@msunaawan.edu.ph',
    role: 'chairperson',
    origin: 'CESS',
    roleLabel: 'Department Chairperson',
    department: 'Department of Social Sciences and Humanities',
    department_or_office: 'Department of Social Sciences and Humanities',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [2],
    officeNames: ['Department Chairperson'],
  },
  dean: {
    id: '33333333-3333-4333-8333-333333333301',
    user_id: '33333333-3333-4333-8333-333333333301',
    first_name: 'Roberto',
    last_name: 'Santos',
    name: 'Roberto Santos',
    email: 'cess.dean@msunaawan.edu.ph',
    university_email: 'cess.dean@msunaawan.edu.ph',
    role: 'dean',
    origin: 'CESS',
    roleLabel: 'College Dean',
    department: 'Office of the College Dean',
    department_or_office: 'Office of the College Dean',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [3],
    officeNames: ['College Dean'],
  },
  ovcaa: {
    id: '44444444-4444-4444-8444-444444444401',
    user_id: '44444444-4444-4444-8444-444444444401',
    first_name: 'Elena',
    last_name: 'Mendoza',
    name: 'Elena Mendoza',
    email: 'ovcaa@msunaawan.edu.ph',
    university_email: 'ovcaa@msunaawan.edu.ph',
    role: 'ovcaa',
    origin: 'CESS',
    roleLabel: 'OVCAA',
    department: 'Office of the Vice Chancellor for Academic Affairs',
    department_or_office: 'Office of the Vice Chancellor for Academic Affairs',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [5],
    officeNames: ['OVCAA'],
  },
};

const OFFICES = [
  { office_id: 1, office_name: 'College Secretary', office_type: 'Admin', is_active: true },
  { office_id: 2, office_name: 'Department Chairperson', office_type: 'Reviewing', is_active: true },
  { office_id: 3, office_name: 'College Dean', office_type: 'Reviewing', is_active: true },
  { office_id: 4, office_name: 'IDS Principal', office_type: 'Reviewing', is_active: true },
  { office_id: 5, office_name: 'OVCAA', office_type: 'External', is_active: true },
  { office_id: 6, office_name: 'VCAF', office_type: 'External', is_active: true },
  { office_id: 7, office_name: 'Office of the Chancellor', office_type: 'External', is_active: true },
];

const VALID_FORM_IDS = new Set([1, 2]);
const SAMPLE_PDF_BUF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');

let dbDocs = [];
let dbAttachments = [];
let dbHistory = [];
let nextAttId = 100;
let nextHistId = 1;
let simulateMissingStoragePathCol = false;

function findUserById(uid) {
  return Object.values(USERS).find((u) => u.id === uid) || null;
}

function hydrateDoc(doc) {
  const reqUser = findUserById(doc.requester_id);
  const office = OFFICES.find((o) => o.office_id === doc.current_office_id) || null;
  const docHist = dbHistory
    .filter((h) => h.document_id === doc.document_id)
    .map((h) => {
      const actor = findUserById(h.action_by_user_id);
      const hOffice = OFFICES.find((o) => o.office_id === h.action_office_id) || null;
      return {
        ...h,
        office: hOffice,
        actor: actor
          ? {
              user_id: actor.id,
              first_name: actor.first_name,
              last_name: actor.last_name,
              university_email: actor.email,
            }
          : null,
      };
    });

  return {
    ...doc,
    requester: reqUser
      ? {
          user_id: reqUser.id,
          first_name: reqUser.first_name,
          last_name: reqUser.last_name,
          university_email: reqUser.email,
          department_or_office: reqUser.department_or_office,
        }
      : null,
    office,
    document_type: {
      doc_type_id: doc.doc_type_id,
      type_name: 'Completion of Incomplete Grade (INC)',
      origin: 'CESS',
      standard_processing_days: 3,
    },
    document_attachment: dbAttachments
      .filter((a) => a.document_id === doc.document_id)
      .map((a) => ({ ...a })),
    document_history: docHist,
  };
}

function installMocks() {
  UserModel.findByEmail = async (email) =>
    Object.values(USERS).find((u) => u.email.toLowerCase() === String(email || '').toLowerCase()) || null;
  UserModel.findById = async (id) => findUserById(id);
  UserModel.getOfficeIdByName = async (name) =>
    OFFICES.find((o) => o.office_name === name)?.office_id || 1;
  UserModel.findUsersByOfficeName = async (name) =>
    Object.values(USERS).filter((u) => (u.officeNames || []).includes(name));

  DocumentTypeModel.findById = async (id) => {
    if (String(id) === '1' || String(id).toLowerCase() === 'inc') {
      return {
        doc_type_id: 1,
        id: 1,
        type_name: 'Completion of Incomplete Grade (INC)',
        name: 'Completion of Incomplete Grade (INC)',
        origin: 'CESS',
        audience: 'student',
        is_active: true,
        standard_processing_days: 3,
      };
    }
    return null;
  };
  DocumentTypeModel.findEligibleForRole = async () => [
    {
      doc_type_id: 1,
      id: 1,
      type_name: 'Completion of Incomplete Grade (INC)',
      name: 'Completion of Incomplete Grade (INC)',
      origin: 'CESS',
      audience: 'student',
      is_active: true,
      standard_processing_days: 3,
    },
  ];
  DocumentTypeModel.isRoleEligible = async () => ({ eligible: true });

  NotificationModel.getPreference = async () => ({
    receive_email: false,
    receive_in_system: true,
    deliveryMethod: 'In_System',
    preference: 'in_system_only',
  });
  NotificationModel.createLog = async (payload) => ({ notification_id: Date.now(), ...payload });
  NotificationModel.getNotificationsForUser = async () => [];

  EmailService.sendSubmissionConfirmationEmail = async () => ({ sent: false, mocked: true });
  EmailService.sendStatusUpdateEmail = async () => ({ sent: false, mocked: true });
  EmailService.sendActionAlertEmail = async () => ({ sent: false, mocked: true });

  supabase.from = (table) => {
    const state = {
      table,
      op: 'select',
      payload: null,
      filters: [],
      orderBy: null,
    };

    const execute = async () => {
      if (state.table === 'office') {
        return { data: OFFICES, error: null };
      }

      if (state.table === 'document_request') {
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
          const match = dbDocs.find((d) =>
            state.filters.every((f) => String(d[f.col]) === String(f.val))
          );
          if (!match) return { data: null, error: null };
          Object.assign(match, state.payload);
          return { data: hydrateDoc(match), error: null };
        }
        let rows = dbDocs.filter((d) =>
          state.filters.every((f) => String(d[f.col]) === String(f.val))
        );
        if (state.orderBy) {
          rows = [...rows].sort((a, b) => {
            const cmp = String(a[state.orderBy.col] || '').localeCompare(String(b[state.orderBy.col] || ''));
            return state.orderBy.asc ? cmp : -cmp;
          });
        }
        return { data: rows.map(hydrateDoc), error: null };
      }

      if (state.table === 'document_attachment') {
        if (state.op === 'insert') {
          if (simulateMissingStoragePathCol && Object.prototype.hasOwnProperty.call(state.payload, 'storage_path')) {
            return {
              data: null,
              error: {
                code: '42703',
                message: 'column "storage_path" of relation "document_attachment" does not exist',
              },
            };
          }
          if (state.payload.form_id != null && !VALID_FORM_IDS.has(Number(state.payload.form_id))) {
            return {
              data: null,
              error: {
                code: '23503',
                message:
                  'insert or update on table "document_attachment" violates foreign key constraint "document_attachment_form_id_fkey"',
                details: `Key (form_id)=(${state.payload.form_id}) is not present in table "required_form".`,
              },
            };
          }
          const row = {
            attachment_id: nextAttId++,
            uploaded_at: new Date().toISOString(),
            ...state.payload,
          };
          dbAttachments.push(row);
          return { data: { ...row }, error: null };
        }
        const rows = dbAttachments.filter((a) =>
          state.filters.every((f) => String(a[f.col]) === String(f.val))
        );
        return { data: rows.map((r) => ({ ...r })), error: null };
      }

      if (state.table === 'document_history') {
        if (state.op === 'insert') {
          const row = {
            history_id: nextHistId++,
            action_timestamp: new Date(Date.now() + nextHistId * 1000).toISOString(),
            ...state.payload,
          };
          dbHistory.push(row);
          return { data: { ...row }, error: null };
        }
        const rows = dbHistory.filter((h) =>
          state.filters.every((f) => String(h[f.col]) === String(f.val))
        );
        return { data: rows.map((r) => ({ ...r })), error: null };
      }

      return { data: [], error: null };
    };

    const builder = {
      select() { return builder; },
      insert(payload) { state.op = 'insert'; state.payload = payload; return builder; },
      update(payload) { state.op = 'update'; state.payload = payload; return builder; },
      eq(col, val) { state.filters.push({ col, val }); return builder; },
      order(col, opts = {}) { state.orderBy = { col, asc: opts.ascending !== false }; return builder; },
      limit() { return builder; },
      single: async () => {
        const res = await execute();
        if (res.error) return res;
        return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: null };
      },
      maybeSingle: async () => {
        const res = await execute();
        if (res.error) return res;
        return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: null };
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };
    return builder;
  };
}

function buildMultipartBody({ fields = {}, fileField = 'file', fileName, mimeType, buffer }) {
  const boundary = `----DocuFlowTestBoundary${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];

  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`
      )
    );
  }

  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${fileName}"\r\nContent-Type: ${mimeType}\r\n\r\n`
    )
  );
  chunks.push(buffer);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));

  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

function httpRequest(port, method, urlPath, { headers = {}, json, rawBody, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    let payload = null;
    if (json !== undefined) {
      payload = Buffer.from(JSON.stringify(json));
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = payload.length;
    } else if (rawBody !== undefined) {
      payload = rawBody;
      if (contentType) reqHeaders['Content-Type'] = contentType;
      reqHeaders['Content-Length'] = payload.length;
    }

    const req = http.request(
      { hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders },
      (res) => {
        const parts = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => {
          const buffer = Buffer.concat(parts);
          const text = buffer.toString('utf8');
          let body = null;
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
          resolve({ status: res.statusCode, headers: res.headers, body, buffer, text });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function authHeaders(userKey) {
  const u = USERS[userKey];
  return {
    'x-user-email': u.email,
    'x-user-role': u.role,
    'x-user-origin': u.origin,
  };
}

async function run() {
  installMocks();
  FileStorageService._clearMemoryStore();

  const server = app.listen(0);
  const { port } = server.address();

  try {
    console.log('\n🧪 Running Frontend 3b5aed3 Document Submission & Multipart Sync Mock Suite...\n');

    // 1. Step 1 of Frontend submitRequest(): POST /api/documents with files: []
    const createRes = await httpRequest(port, 'POST', '/api/documents', {
      headers: authHeaders('student'),
      json: {
        typeId: '1',
        title: 'INC Grade Completion - PSYCH 101',
        description: 'Completed final research paper requirement.',
        origin: 'CESS',
        files: [],
      },
    });
    assert.strictEqual(createRes.status, 201, `Expected 201 on create, got ${createRes.status}: ${createRes.text}`);
    const createdDoc = createRes.body.document;
    assert(createdDoc?.document_id, 'Response must include document.document_id');
    assert.strictEqual(createdDoc.current_status, 'Submitted');
    assert.strictEqual(createdDoc.document_history.length, 1);
    assert.strictEqual(createdDoc.document_history[0].office?.office_name, 'College Secretary');
    assert.strictEqual(createdDoc.document_history[0].actor?.first_name, 'Maria');
    assert.strictEqual(createdDoc.document_history[0].actor?.last_name, 'Clara');
    assert.strictEqual(createdDoc.document_history[0].user?.first_name, 'Maria');
    assert.strictEqual(createdDoc.document_history[0].remarks, 'Submitted document request.');
    console.log('✅ Test 1 passed: POST /api/documents with files: [] creates document with structured relation history.');

    // 2. Step 2a: Multipart PDF upload with valid form_id
    const pdfMultipart = buildMultipartBody({
      fields: { file_name: 'Grade_Slip.pdf', form_id: '1' },
      fileName: 'Grade_Slip.pdf',
      mimeType: 'application/pdf',
      buffer: SAMPLE_PDF_BUF,
    });
    const pdfUploadRes = await httpRequest(
      port,
      'POST',
      `/api/documents/${createdDoc.document_id}/attachments`,
      {
        headers: authHeaders('student'),
        rawBody: pdfMultipart.body,
        contentType: pdfMultipart.contentType,
      }
    );
    assert.strictEqual(pdfUploadRes.status, 201, `Expected 201 for PDF upload, got ${pdfUploadRes.status}: ${pdfUploadRes.text}`);
    const pdfAtt = pdfUploadRes.body.attachment;
    assert.strictEqual(pdfAtt.form_id, 1);
    assert.strictEqual(pdfAtt.uploaded_by, 'Maria Clara');
    assert(
      pdfAtt.downloadUrl.endsWith(`/api/documents/${createdDoc.document_id}/attachments/${pdfAtt.attachment_id}/download?stream=true`),
      `PDF downloadUrl must include ?stream=true, got: ${pdfAtt.downloadUrl}`
    );
    assert(
      pdfAtt.previewUrl.endsWith(`/api/documents/${createdDoc.document_id}/attachments/${pdfAtt.attachment_id}/preview`),
      `PDF previewUrl should NOT include ?raw=true, got: ${pdfAtt.previewUrl}`
    );

    // Frontend downloadStoredFile(attachment.downloadUrl) must stream binary PDF bytes (NOT JSON!)
    const pdfDownloadRes = await httpRequest(port, 'GET', pdfAtt.downloadUrl, {
      headers: authHeaders('student'),
    });
    assert.strictEqual(pdfDownloadRes.status, 200);
    assert(String(pdfDownloadRes.headers['content-type']).includes('application/pdf'));
    assert(String(pdfDownloadRes.headers['content-disposition']).includes('attachment'));
    assert.strictEqual(pdfDownloadRes.buffer.slice(0, 5).toString('utf8'), '%PDF-');

    // Bare /download without ?stream=true must preserve PB-49 JSON metadata contract
    const pdfMetaDownloadRes = await httpRequest(port, 'GET', pdfAtt.metadataDownloadUrl, {
      headers: authHeaders('student'),
    });
    assert.strictEqual(pdfMetaDownloadRes.status, 200);
    assert(String(pdfMetaDownloadRes.headers['content-type']).includes('application/json'));
    assert(pdfMetaDownloadRes.body.downloadUrl, 'Bare /download must still return JSON metadata');
    assert.strictEqual(pdfMetaDownloadRes.body.streamDownloadUrl, pdfAtt.downloadUrl);

    // Inline PDF preview
    const pdfPreviewRes = await httpRequest(port, 'GET', pdfAtt.previewUrl, {
      headers: authHeaders('student'),
    });
    assert.strictEqual(pdfPreviewRes.status, 200);
    assert(String(pdfPreviewRes.headers['content-type']).includes('application/pdf'));
    assert.strictEqual(pdfPreviewRes.buffer.slice(0, 5).toString('utf8'), '%PDF-');
    console.log('✅ Test 2 passed: Multipart PDF upload streams binary via downloadUrl and preserves bare JSON /download.');

    // 3. Step 2b: Multipart DOCX upload with BOTH missing storage_path column (42703) AND stale form_id (23503)
    simulateMissingStoragePathCol = true;
    const realDocxBuf = FileStorageService.buildValidDocxBuffer({
      title: 'Completion Form',
      subtitle: 'PSYCH 101 - Maria Clara',
      sections: [{ heading: 'Reason', lines: ['Submitted final paper.'] }],
    });
    const docxMultipart = buildMultipartBody({
      fields: { file_name: 'INC_Completion_Form.docx', form_id: '9999' },
      fileName: 'INC_Completion_Form.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: realDocxBuf,
    });
    const docxUploadRes = await httpRequest(
      port,
      'POST',
      `/api/documents/${createdDoc.document_id}/attachments`,
      {
        headers: authHeaders('student'),
        rawBody: docxMultipart.body,
        contentType: docxMultipart.contentType,
      }
    );
    simulateMissingStoragePathCol = false;
    assert.strictEqual(docxUploadRes.status, 201, `Expected 201 on resilient DOCX upload, got ${docxUploadRes.status}: ${docxUploadRes.text}`);
    const docxAtt = docxUploadRes.body.attachment;
    assert.strictEqual(docxAtt.form_id, null, 'Stale invalid form_id should fall back to null on 23503');
    assert.strictEqual(docxAtt.uploaded_by, 'Maria Clara');
    assert(
      docxAtt.downloadUrl.endsWith('/download?stream=true'),
      `DOCX downloadUrl must end with /download?stream=true, got: ${docxAtt.downloadUrl}`
    );
    assert(
      docxAtt.previewUrl.endsWith('/preview?raw=true'),
      `DOCX previewUrl must end with /preview?raw=true for DocxViewer, got: ${docxAtt.previewUrl}`
    );
    assert(
      docxAtt.htmlPreviewUrl.endsWith('/preview'),
      `DOCX htmlPreviewUrl must preserve /preview, got: ${docxAtt.htmlPreviewUrl}`
    );

    // Frontend DocxViewer fetches attachment.previewUrl -> must receive genuine OOXML ZIP bytes (PK\x03\x04)
    const docxRawPreviewRes = await httpRequest(port, 'GET', docxAtt.previewUrl, {
      headers: authHeaders('secretary'),
    });
    assert.strictEqual(docxRawPreviewRes.status, 200);
    assert.strictEqual(
      docxRawPreviewRes.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    assert.strictEqual(docxRawPreviewRes.buffer[0], 0x50);
    assert.strictEqual(docxRawPreviewRes.buffer[1], 0x4b);

    // DOCX downloadUrl streams raw OOXML bytes as attachment
    const docxDownloadRes = await httpRequest(port, 'GET', docxAtt.downloadUrl, {
      headers: authHeaders('secretary'),
    });
    assert.strictEqual(docxDownloadRes.status, 200);
    assert(String(docxDownloadRes.headers['content-disposition']).includes('attachment'));
    assert.strictEqual(docxDownloadRes.buffer[0], 0x50);
    assert.strictEqual(docxDownloadRes.buffer[1], 0x4b);

    // htmlPreviewUrl still returns Mammoth HTML preview
    const docxHtmlPreviewRes = await httpRequest(port, 'GET', docxAtt.htmlPreviewUrl, {
      headers: authHeaders('secretary'),
    });
    assert.strictEqual(docxHtmlPreviewRes.status, 200);
    assert(String(docxHtmlPreviewRes.headers['content-type']).includes('text/html'));
    console.log('✅ Test 3 passed: DOCX multipart upload survives 42703+23503, streams raw OOXML on previewUrl & downloadUrl, and keeps HTML preview.');

    // 4. Multi-office routing: Secretary checks -> Chairperson endorses -> Dean endorses to OVCAA
    const checkRes = await httpRequest(port, 'POST', `/api/documents/${createdDoc.document_id}/check`, {
      headers: authHeaders('secretary'),
      json: { action: 'complete', remarks: 'Requirements verified complete.' },
    });
    assert.strictEqual(checkRes.status, 200, `Secretary check failed: ${checkRes.text}`);

    const chairRes = await httpRequest(port, 'POST', `/api/documents/${createdDoc.document_id}/review`, {
      headers: authHeaders('chairperson'),
      json: { action: 'endorse', remarks: 'Endorsed by Department Chairperson.' },
    });
    assert.strictEqual(chairRes.status, 200, `Chairperson endorse failed: ${chairRes.text}`);

    const deanRes = await httpRequest(port, 'POST', `/api/documents/${createdDoc.document_id}/review`, {
      headers: authHeaders('dean'),
      json: { action: 'endorse_higher', remarks: 'Forwarded to OVCAA for higher approval.' },
    });
    assert.strictEqual(deanRes.status, 200, `Dean endorse_higher failed: ${deanRes.text}`);

    // 5. GET /api/documents as requester & secretary -> verify exact Frontend mapSupabaseToDocRecord() reads
    const listRes = await httpRequest(port, 'GET', '/api/documents', {
      headers: authHeaders('student'),
    });
    assert.strictEqual(listRes.status, 200);
    const listedDoc = listRes.body.documents.find((d) => d.document_id === createdDoc.document_id);
    assert(listedDoc, 'Requester must see submitted document on GET /api/documents');

    // Verify attachments on GET /api/documents
    const listedPdf = listedDoc.document_attachment.find((a) => a.file_name === 'Grade_Slip.pdf');
    const listedDocx = listedDoc.document_attachment.find((a) => a.file_name === 'INC_Completion_Form.docx');
    assert(listedPdf && listedDocx, 'Both attachments must appear on GET /api/documents');
    assert(listedPdf.downloadUrl.endsWith('/download?stream=true'));
    assert(listedPdf.previewUrl.endsWith('/preview') && !listedPdf.previewUrl.includes('?raw=true'));
    assert.strictEqual(listedPdf.uploaded_by, 'Maria Clara');
    assert(listedDocx.downloadUrl.endsWith('/download?stream=true'));
    assert(listedDocx.previewUrl.endsWith('/preview?raw=true'));
    assert.strictEqual(listedDocx.uploaded_by, 'Maria Clara');

    // Simulate Frontend supabase.ts lines 244-254 mapping on listedDoc.document_history
    const mappedHistory = listedDoc.document_history.map((entry) => {
      const actor = entry.actor ?? entry.user;
      return {
        office: entry.office?.office_name ?? 'College Secretary',
        actorName: [actor?.first_name, actor?.last_name].filter(Boolean).join(' ') || 'System',
        remarks: entry.remarks,
      };
    });
    assert(mappedHistory.length >= 4, `Expected >=4 history entries, got ${mappedHistory.length}`);
    assert(mappedHistory.every((h) => h.actorName !== 'System'), `No history entry should fall back to System: ${JSON.stringify(mappedHistory)}`);
    assert(
      mappedHistory.some((h) => h.actorName === 'Maria Clara' && h.office === 'College Secretary'),
      `Missing requester submission entry: ${JSON.stringify(mappedHistory)}`
    );
    assert(
      mappedHistory.some((h) => h.actorName === 'Carmela Ortiz' && h.office === 'Department Chairperson'),
      `Missing secretary verification/routing entry: ${JSON.stringify(mappedHistory)}`
    );
    assert(
      mappedHistory.some((h) => h.actorName === 'Ana Reyes' && h.office === 'Department Chairperson'),
      `Missing chairperson endorsement entry: ${JSON.stringify(mappedHistory)}`
    );
    assert(
      mappedHistory.some((h) => h.actorName === 'Roberto Santos' && h.office === 'College Dean'),
      `Missing dean endorsement entry: ${JSON.stringify(mappedHistory)}`
    );
    console.log('✅ Test 4 passed: GET /api/documents returns Frontend-ready attachments and structured relation history (zero System/Secretary fallbacks).');

    // 6. Legacy PB-26 GET /api/documents/:id/history keeps flat string office/actor on `history`/`timeline`
    const histRes = await httpRequest(port, 'GET', `/api/documents/${createdDoc.document_id}/history`, {
      headers: authHeaders('secretary'),
    });
    assert.strictEqual(histRes.status, 200);
    assert(Array.isArray(histRes.body.history) && histRes.body.history.length >= 4);
    assert.strictEqual(typeof histRes.body.history[0].office, 'string');
    assert.strictEqual(typeof histRes.body.history[0].actor, 'string');
    assert.strictEqual(histRes.body.history[0].actor, 'Maria Clara');
    assert.strictEqual(typeof histRes.body.document_history[0].office, 'object');
    assert.strictEqual(histRes.body.document_history[0].office.office_name, 'College Secretary');

    // 7. GET /api/documents/:id/route detects OVCAA higher-approval step cleanly from structured document_history
    const routeRes = await httpRequest(port, 'GET', `/api/documents/${createdDoc.document_id}/route`, {
      headers: authHeaders('secretary'),
    });
    assert.strictEqual(routeRes.status, 200);
    assert(routeRes.body.route.includes('OVCAA'), `Expected OVCAA in route: ${JSON.stringify(routeRes.body.route)}`);
    console.log('✅ Test 5 passed: Legacy /history flat strings and /route higher-approval detection both work cleanly.');

    console.log('\n🎉 ALL 5 DOCUMENT SUBMISSION & MULTIPART SYNC MOCK TESTS PASSED!\n');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
