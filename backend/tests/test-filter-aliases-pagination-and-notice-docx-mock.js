/**
 * Isolated Mock Regression Test: Remaining QA Sync Backend Fixes
 *
 * Strictly isolated in-memory mocks (NEVER touches live Supabase or sends SMTP emails):
 *  1. `GET /api/documents` maps Frontend status slugs (`with_office`, `in_review`, `with_external`,
 *     `external`, `ready`) to DB statuses (`Under_Review`, `With_External_Office`, `Ready_for_Release`)
 *     and searches by `requester.name` / `requesterName`.
 *  2. `.docx` notice attachments append `?raw=true` to `previewUrl` (and top-level `attachmentPreviewUrl`
 *     when primary is `.docx`) so `<DocxViewer />` receives raw OOXML ZIP bytes, while preserving
 *     `htmlPreviewUrl` (Mammoth HTML) and leaving PDF notice attachments without `?raw=true`.
 *  3. Opt-in `?page=` / `?limit=` pagination and `?search=`/`?q=` filtering on `GET /api/document-types`
 *     and `GET /api/folders` while keeping unpaginated calls 100% backward compatible (`pagination: null`).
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
const NoticeModel = require('../models/noticeModel');
const NotificationModel = require('../models/notificationModel');
const FileStorageService = require('../services/fileStorageService');
const EmailService = require('../services/emailService');

const USERS = {
  secretary: {
    id: '11111111-1111-4111-8111-111111111111',
    user_id: '11111111-1111-4111-8111-111111111111',
    first_name: 'Carmela',
    last_name: 'Ortiz',
    name: 'Carmela Ortiz',
    email: 'cess.secretary@msunaawan.edu.ph',
    role: 'secretary',
    origin: 'CESS',
    roleLabel: 'College Secretary',
    department: 'Office of the College Secretary',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [1],
    officeNames: ['College Secretary'],
  },
  dean: {
    id: '22222222-2222-4222-8222-222222222222',
    user_id: '22222222-2222-4222-8222-222222222222',
    first_name: 'Sunshine',
    last_name: 'Reyes',
    name: 'Sunshine Reyes',
    email: 'cess.dean@msunaawan.edu.ph',
    role: 'dean',
    origin: 'CESS',
    roleLabel: 'College Dean',
    department: 'Office of the College Dean',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [3],
    officeNames: ['College Dean'],
  },
  faculty: {
    id: '33333333-3333-4333-8333-333333333333',
    user_id: '33333333-3333-4333-8333-333333333333',
    first_name: 'Kaye',
    last_name: 'Barrientos',
    name: 'Kaye Barrientos',
    email: 'kaye.barrientos@msunaawan.edu.ph',
    role: 'faculty',
    origin: 'CESS',
    roleLabel: 'CESS Faculty',
    department: 'Department of Social Sciences and Humanities',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [],
    officeNames: [],
  },
  student: {
    id: '44444444-4444-4444-8444-444444444444',
    user_id: '44444444-4444-4444-8444-444444444444',
    first_name: 'Maria',
    last_name: 'Clara',
    name: 'Maria Clara',
    email: 'maria.clara@msunaawan.edu.ph',
    role: 'student',
    origin: 'CESS',
    roleLabel: 'Student',
    department: 'BS Psychology',
    account_status: 'Active',
    is_whitelisted: true,
    active: true,
    officeIds: [],
    officeNames: [],
  },
};

const OFFICES = [
  { office_id: 1, office_name: 'College Secretary', office_type: 'Admin', is_active: true },
  { office_id: 2, office_name: 'Department Chairperson', office_type: 'Reviewing', is_active: true },
  { office_id: 3, office_name: 'College Dean', office_type: 'Reviewing', is_active: true },
  { office_id: 5, office_name: 'OVCAA', office_type: 'External', is_active: true },
];

const SAMPLE_DOCS = [
  {
    document_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
    control_number: 'MSU-CESS-0001-2026',
    current_revision_no: 1,
    requester_id: USERS.student.id,
    doc_type_id: 1,
    title: 'INC Completion Request',
    description: 'Submitted grade slip.',
    origin: 'CESS',
    current_status: 'Under_Review',
    current_office_id: 2,
    submitted_at: '2026-12-10T08:00:00.000Z',
    last_updated_at: '2026-12-10T09:00:00.000Z',
    is_deleted: false,
    requester: {
      user_id: USERS.student.id,
      first_name: 'Maria',
      last_name: 'Clara',
      university_email: USERS.student.email,
      department_or_office: 'BS Psychology',
    },
    office: OFFICES[1],
    document_type: { doc_type_id: 1, type_name: 'INC Completion', origin: 'CESS', standard_processing_days: 3 },
    document_attachment: [],
    document_history: [],
  },
  {
    document_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
    control_number: 'MSU-CESS-0002-2026',
    current_revision_no: 1,
    requester_id: USERS.faculty.id,
    doc_type_id: 5,
    title: 'Travel Order to Manila Conference',
    description: 'National educators convention.',
    origin: 'CESS',
    current_status: 'With_External_Office',
    current_office_id: 5,
    submitted_at: '2026-12-11T08:00:00.000Z',
    last_updated_at: '2026-12-11T09:00:00.000Z',
    is_deleted: false,
    requester: {
      user_id: USERS.faculty.id,
      first_name: 'Kaye',
      last_name: 'Barrientos',
      university_email: USERS.faculty.email,
      department_or_office: 'Department of Social Sciences and Humanities',
    },
    office: OFFICES[3],
    document_type: { doc_type_id: 5, type_name: 'Travel Order Request', origin: 'CESS', standard_processing_days: 5 },
    document_attachment: [],
    document_history: [],
  },
  {
    document_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',
    control_number: 'MSU-CESS-0003-2026',
    current_revision_no: 1,
    requester_id: USERS.student.id,
    doc_type_id: 2,
    title: 'Adding/Dropping Subject Form',
    description: 'Ready for pickup.',
    origin: 'CESS',
    current_status: 'Ready_for_Release',
    current_office_id: 1,
    submitted_at: '2026-12-12T08:00:00.000Z',
    last_updated_at: '2026-12-12T09:00:00.000Z',
    is_deleted: false,
    requester: {
      user_id: USERS.student.id,
      first_name: 'Maria',
      last_name: 'Clara',
      university_email: USERS.student.email,
      department_or_office: 'BS Psychology',
    },
    office: OFFICES[0],
    document_type: { doc_type_id: 2, type_name: 'Adding/Dropping Form', origin: 'CESS', standard_processing_days: 3 },
    document_attachment: [],
    document_history: [],
  },
];

const SAMPLE_TYPES = [
  { doc_type_id: 1, id: 1, name: 'INC Grade Completion', type_name: 'INC Grade Completion', origin: 'CESS', audience: 'student', category: 'Academic', is_active: true },
  { doc_type_id: 2, id: 2, name: 'Adding / Dropping Form', type_name: 'Adding / Dropping Form', origin: 'CESS', audience: 'student', category: 'Enrollment', is_active: true },
  { doc_type_id: 3, id: 3, name: 'Application for Graduation', type_name: 'Application for Graduation', origin: 'CESS', audience: 'student', category: 'Graduation', is_active: true },
  { doc_type_id: 4, id: 4, name: 'Faculty Leave Request', type_name: 'Faculty Leave Request', origin: 'CESS', audience: 'faculty', category: 'HR', is_active: true },
  { doc_type_id: 5, id: 5, name: 'Travel Order Request', type_name: 'Travel Order Request', origin: 'CESS', audience: 'faculty', category: 'Travel', is_active: true },
];

const SAMPLE_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
let dbAnnouncements = [];
let nextAnnouncementId = 501;

function installMocks() {
  UserModel.findByEmail = async (email) =>
    Object.values(USERS).find((u) => u.email.toLowerCase() === String(email || '').toLowerCase()) || null;
  UserModel.findById = async (id) =>
    Object.values(USERS).find((u) => u.id === id) || null;
  UserModel.findAll = async () => Object.values(USERS);

  DocumentTypeModel.findEligibleForRole = async () => SAMPLE_TYPES;
  DocumentTypeModel.listFolders = async () =>
    SAMPLE_TYPES.map((t) => ({
      id: String(t.doc_type_id),
      doc_type_id: t.doc_type_id,
      name: t.name,
      origin: t.origin,
      audience: t.audience,
      category: t.category,
      is_active: true,
    }));

  NotificationModel.getPreference = async () => ({
    receive_email: false,
    receive_in_system: true,
    deliveryMethod: 'In_System',
    preference: 'in_system_only',
  });
  NotificationModel.createLog = async (payload) => ({ notification_id: crypto.randomUUID(), ...payload });
  EmailService.sendNoticeAnnouncementEmail = async () => ({ success: true, mocked: true });

  supabase.from = (table) => {
    const state = { table, op: 'select', payload: null, filters: [] };

    const execute = async () => {
      if (state.table === 'office') return { data: OFFICES, error: null };
      if (state.table === 'document_request') {
        const rows = SAMPLE_DOCS.filter((d) =>
          state.filters.every((f) => String(d[f.col]) === String(f.val))
        );
        return { data: rows, error: null };
      }
      if (state.table === 'announcement') {
        if (state.op === 'insert') {
          const row = {
            announcement_id: nextAnnouncementId++,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...state.payload,
          };
          dbAnnouncements.push(row);
          return { data: { ...row }, error: null };
        }
        const rows = dbAnnouncements.filter((a) =>
          state.filters.every((f) => String(a[f.col]) === String(f.val))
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
      order() { return builder; },
      limit() { return builder; },
      single: async () => {
        const res = await execute();
        return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: res.error };
      },
      maybeSingle: async () => {
        const res = await execute();
        return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: res.error };
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };
    return builder;
  };
}

function buildMultiFileMultipart({ fields = {}, files = [] }) {
  const boundary = `----DocuFlowNoticeBoundary${crypto.randomBytes(8).toString('hex')}`;
  const chunks = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  for (const f of files) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.field || 'files'}"; filename="${f.fileName}"\r\nContent-Type: ${f.mimeType}\r\n\r\n`
      )
    );
    chunks.push(f.buffer);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

function req(port, method, urlPath, { headers = {}, rawBody, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    if (rawBody !== undefined) {
      if (contentType) reqHeaders['Content-Type'] = contentType;
      reqHeaders['Content-Length'] = rawBody.length;
    }
    const r = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders }, (res) => {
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
    });
    r.on('error', reject);
    if (rawBody) r.write(rawBody);
    r.end();
  });
}

function hdr(userKey) {
  const u = USERS[userKey];
  return {
    'x-user-email': u.email,
    'x-user-role': u.role,
    'x-user-origin': u.origin,
  };
}

async function run() {
  installMocks();
  NoticeModel._resetFallbackStore();
  FileStorageService._clearMemoryStore();

  const server = app.listen(0);
  const { port } = server.address();

  try {
    console.log('\n🧪 Running Filter Aliases, Opt-In Pagination & Notice DOCX Preview Mock Suite...\n');

    // 1. GET /api/documents Frontend status aliases + requester name search
    const withOffice = await req(port, 'GET', '/api/documents?status=with_office', { headers: hdr('secretary') });
    assert.strictEqual(withOffice.status, 200);
    assert.strictEqual(withOffice.body.documents.length, 1);
    assert.strictEqual(withOffice.body.documents[0].current_status, 'Under_Review');

    const withExternal = await req(port, 'GET', '/api/documents?status=with_external', { headers: hdr('secretary') });
    assert.strictEqual(withExternal.status, 200);
    assert.strictEqual(withExternal.body.documents.length, 1);
    assert.strictEqual(withExternal.body.documents[0].current_status, 'With_External_Office');

    const ready = await req(port, 'GET', '/api/documents?status=ready', { headers: hdr('secretary') });
    assert.strictEqual(ready.status, 200);
    assert.strictEqual(ready.body.documents.length, 1);
    assert.strictEqual(ready.body.documents[0].current_status, 'Ready_for_Release');

    const multiAlias = await req(port, 'GET', '/api/documents?status=with_office,ready', { headers: hdr('secretary') });
    assert.strictEqual(multiAlias.status, 200);
    assert.strictEqual(multiAlias.body.documents.length, 2);

    const byRequesterName = await req(port, 'GET', '/api/documents?q=Kaye%20Barrientos', { headers: hdr('secretary') });
    assert.strictEqual(byRequesterName.status, 200);
    assert.strictEqual(byRequesterName.body.documents.length, 1);
    assert.strictEqual(byRequesterName.body.documents[0].control_number, 'MSU-CESS-0002-2026');
    console.log('✅ Test 1 passed: GET /api/documents resolves Frontend status slugs (with_office/with_external/ready) and searches requester.name.');

    // 2. Notice DOCX attachment previewUrl appends ?raw=true (raw OOXML bytes) while preserving htmlPreviewUrl & PDF /preview
    const docxBuf = FileStorageService.buildValidDocxBuffer({
      title: 'Dean Advisory',
      subtitle: 'Faculty Meeting Memo',
      sections: [{ heading: 'Agenda', lines: ['Midterm grading deadlines.'] }],
    });
    const noticeMultipart = buildMultiFileMultipart({
      fields: {
        kind: 'notice',
        title: 'Faculty Grading Guidelines',
        summary: 'Attached Word memo and PDF reference.',
        status: 'published',
        targetAudience: 'faculty',
      },
      files: [
        {
          field: 'files',
          fileName: 'Grading_Guidelines.docx',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          buffer: docxBuf,
        },
        {
          field: 'files',
          fileName: 'Reference_Calendar.pdf',
          mimeType: 'application/pdf',
          buffer: SAMPLE_PDF,
        },
      ],
    });
    const noticeRes = await req(port, 'POST', '/api/notices', {
      headers: hdr('dean'),
      rawBody: noticeMultipart.body,
      contentType: noticeMultipart.contentType,
    });
    assert.strictEqual(noticeRes.status, 201, `Expected 201 on notice create, got ${noticeRes.status}: ${noticeRes.text}`);
    const notice = noticeRes.body.notice;
    assert.strictEqual(notice.attachments.length, 2);
    const docxAtt = notice.attachments.find((a) => a.fileName.endsWith('.docx'));
    const pdfAtt = notice.attachments.find((a) => a.fileName.endsWith('.pdf'));
    assert(docxAtt.previewUrl.endsWith('/preview?raw=true'), `DOCX notice previewUrl must include ?raw=true: ${docxAtt.previewUrl}`);
    assert(docxAtt.htmlPreviewUrl.endsWith('/preview') && !docxAtt.htmlPreviewUrl.includes('?raw=true'));
    assert(notice.attachmentPreviewUrl.endsWith('/attachment/preview?raw=true'));
    assert(notice.attachmentHtmlPreviewUrl.endsWith('/attachment/preview'));
    assert(pdfAtt.previewUrl.endsWith('/preview') && !pdfAtt.previewUrl.includes('?raw=true'));

    const rawDocxPrev = await req(port, 'GET', docxAtt.previewUrl, { headers: hdr('faculty') });
    assert.strictEqual(rawDocxPrev.status, 200);
    assert.strictEqual(rawDocxPrev.headers['content-type'], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    assert.strictEqual(rawDocxPrev.buffer[0], 0x50);
    assert.strictEqual(rawDocxPrev.buffer[1], 0x4b);

    const htmlDocxPrev = await req(port, 'GET', docxAtt.htmlPreviewUrl, { headers: hdr('faculty') });
    assert.strictEqual(htmlDocxPrev.status, 200);
    assert(String(htmlDocxPrev.headers['content-type']).includes('text/html'));

    const pdfPrev = await req(port, 'GET', pdfAtt.previewUrl, { headers: hdr('faculty') });
    assert.strictEqual(pdfPrev.status, 200);
    assert(String(pdfPrev.headers['content-type']).includes('application/pdf'));
    assert.strictEqual(pdfPrev.buffer.slice(0, 5).toString('utf8'), '%PDF-');
    console.log('✅ Test 2 passed: .docx notice attachments stream raw OOXML on previewUrl (?raw=true) while preserving htmlPreviewUrl & PDF previews.');

    // 3. Opt-in pagination & search on GET /api/document-types & GET /api/folders
    const allTypes = await req(port, 'GET', '/api/document-types', { headers: hdr('secretary') });
    assert.strictEqual(allTypes.status, 200);
    assert.strictEqual(allTypes.body.count, 5);
    assert.strictEqual(allTypes.body.total, 5);
    assert.strictEqual(allTypes.body.pagination, null);
    assert.strictEqual(allTypes.body.documentTypes.length, 5);

    const page2Types = await req(port, 'GET', '/api/document-types?page=2&limit=2', { headers: hdr('secretary') });
    assert.strictEqual(page2Types.status, 200);
    assert.strictEqual(page2Types.body.count, 2);
    assert.strictEqual(page2Types.body.total, 5);
    assert.deepStrictEqual(page2Types.body.pagination, {
      page: 2,
      limit: 2,
      total: 5,
      totalPages: 3,
      hasNextPage: true,
      hasPrevPage: true,
    });
    assert.strictEqual(page2Types.body.documentTypes[0].doc_type_id, 3);

    const searchTypes = await req(port, 'GET', '/api/document-types?search=travel', { headers: hdr('secretary') });
    assert.strictEqual(searchTypes.status, 200);
    assert.strictEqual(searchTypes.body.count, 1);
    assert.strictEqual(searchTypes.body.documentTypes[0].doc_type_id, 5);

    const allFolders = await req(port, 'GET', '/api/folders', { headers: hdr('secretary') });
    assert.strictEqual(allFolders.status, 200);
    assert.strictEqual(allFolders.body.count, 5);
    assert.strictEqual(allFolders.body.pagination, null);

    const page3Folders = await req(port, 'GET', '/api/folders?page=3&limit=2', { headers: hdr('secretary') });
    assert.strictEqual(page3Folders.status, 200);
    assert.strictEqual(page3Folders.body.count, 1);
    assert.strictEqual(page3Folders.body.total, 5);
    assert.deepStrictEqual(page3Folders.body.pagination, {
      page: 3,
      limit: 2,
      total: 5,
      totalPages: 3,
      hasNextPage: false,
      hasPrevPage: true,
    });
    console.log('✅ Test 3 passed: GET /api/document-types & GET /api/folders support opt-in pagination & search with backward compatibility.');

    console.log('\n🎉 ALL 3 REMAINING BACKEND SYNC TESTS PASSED!\n');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
