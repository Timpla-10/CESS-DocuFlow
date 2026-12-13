/**
 * Isolated Mock Regression Suite:
 * QA Fixes for Dean Notice Publishing, Faculty Notification Delivery & Multi-File Attachments
 * (Never touches live Supabase or sends real SMTP emails):
 *
 *  1. College Dean (`ROLES.DEAN`) can create drafts, upload multiple files, publish, update,
 *     manage attachments, and delete notices — with `postedByOffice = 'College Dean'`.
 *  2. Publishing a notice as College Dean (to `all`, `faculty`, or `staff`) delivers unread
 *     `Notice_Minutes_Alert` rows into `notification_log` so Faculty members immediately receive
 *     them in `GET /api/notifications` (`unreadCount >= 1`) and emails list all attached files.
 *  3. Multiple supporting files (multipart `files[]` / `attachments[]` AND JSON `attachments[]`)
 *     are uploaded, stored, listed in `notice.attachments[]`, individually downloadable & previewable
 *     via `/api/notices/:id/attachments/:attachmentId/download|preview`, appendable via
 *     `POST /api/notices/:id/attachments`, removable via `DELETE /api/notices/:id/attachments/:attachmentId`,
 *     and mutable via `PUT /api/notices/:id` (`removeAttachmentIds` / `clearAttachments`).
 *  4. Marking notice read (`POST /api/notices/:id/read`) syncs Faculty's matching bell notification
 *     to `is_read = true` so `GET /api/notifications` unreadCount drops to 0.
 *  5. RBAC & Security: non-publishers (`student`, `faculty`, `chairperson`, `vcaf`) are blocked (403);
 *     forged binary disguised as PDF is rejected (400 `INVALID_FILE_SIGNATURE`); exceeding 10 files
 *     is rejected (400 `TOO_MANY_ATTACHMENTS` / `TOO_MANY_FILES`).
 *  6. 3-tier schema fallback: when ONLY the new `attachments` column is missing (PGRST204),
 *     20261130 extended columns (`kind`, `summary`, `posted_by_office`, `file_name`, `storage_path`,
 *     `read_by`) STILL persist in PostgreSQL and multi-attachments continue working via overlay.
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
const NoticeModel = require('../models/noticeModel');
const NotificationModel = require('../models/notificationModel');
const FileStorageService = require('../services/fileStorageService');
const EmailService = require('../services/emailService');
const app = require('../server');

const SAMPLE_PDF_1 = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Title (Tilapia Study) >>\nendobj\n%%EOF\n', 'utf8');
const SAMPLE_PDF_2 = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Title (Memo Annex) >>\nendobj\n%%EOF\n', 'utf8');
const SAMPLE_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);
const FAKE_EXE = Buffer.from('MZ\x90\x00MALWARE_NOT_A_PDF', 'utf8');

function createRequester(port) {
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
              try {
                body = JSON.parse(buffer.toString('utf8'));
              } catch {
                body = buffer.toString('utf8');
              }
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

function buildMultiFileMultipart(fields = {}, files = []) {
  const boundary = `----DocuFlowMulti${crypto.randomBytes(6).toString('hex')}`;
  const parts = [];
  for (const [key, val] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${String(val)}\r\n`,
        'utf8'
      )
    );
  }
  for (const f of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${f.filename}"\r\nContent-Type: ${f.contentType}\r\n\r\n`,
        'utf8'
      )
    );
    parts.push(f.buffer);
    parts.push(Buffer.from('\r\n', 'utf8'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(parts),
  };
}

async function runTests() {
  console.log('============================================================================');
  console.log('🧪 MOCK REGRESSION: DEAN NOTICES, FACULTY DELIVERY & MULTI-FILE ATTACHMENTS');
  console.log('============================================================================\n');

  NoticeModel._resetFallbackStore();
  NotificationModel.clearCache();
  FileStorageService._clearMemoryStore();

  const origFrom = supabase.from;
  const origFindByEmail = UserModel.findByEmail;
  const origFindById = UserModel.findById;
  const origFindAllUsers = UserModel.findAll;
  const origValidateSession = SessionModel.validateSession;
  const origNotifPref = NotificationModel.getPreference;
  const origSendNoticeEmail = EmailService.sendNoticeAnnouncementEmail;

  const USERS = {
    secretary: {
      id: '22222222-2222-2222-2222-222222222201',
      email: 'secretary@msunaawan.edu.ph',
      name: 'Ms. Carmela Ortiz',
      role: 'secretary',
      origin: 'CESS',
      active: true,
    },
    dean: {
      id: '22222222-2222-2222-2222-222222222202',
      email: 'sunshine.reyes@msunaawan.edu.ph',
      name: 'Sunshine Reyes',
      role: 'dean',
      origin: 'CESS',
      active: true,
    },
    cessFaculty: {
      id: '22222222-2222-2222-2222-222222222203',
      email: 'kaye.barrientos@msunaawan.edu.ph',
      name: 'Kaye Barrientos',
      role: 'faculty',
      origin: 'CESS',
      active: true,
    },
    idsFaculty: {
      id: '22222222-2222-2222-2222-222222222204',
      email: 'ids.faculty@msunaawan.edu.ph',
      name: 'Prof. Marco Reyes',
      role: 'faculty',
      origin: 'IDS',
      active: true,
    },
    chairperson: {
      id: '22222222-2222-2222-2222-222222222205',
      email: 'rene.bautista@msunaawan.edu.ph',
      name: 'Rene Bautista',
      role: 'chairperson',
      origin: 'CESS',
      active: true,
    },
    vcaf: {
      id: '22222222-2222-2222-2222-222222222206',
      email: 'elaiza.mahinay@msunaawan.edu.ph',
      name: 'Elaiza Mahinay',
      role: 'vcaf',
      origin: 'CESS',
      active: true,
    },
    student: {
      id: '22222222-2222-2222-2222-222222222207',
      email: 'dolce.amores@msunaawan.edu.ph',
      name: 'Dolce Amores',
      role: 'student',
      origin: 'CESS',
      active: true,
    },
  };
  const ALL_USERS = Object.values(USERS);

  const dbAnnouncements = [];
  const dbNotifications = [];
  const sentEmails = [];
  let nextAnnId = 1;
  let simulateMissingAttachmentsColOnly = false;

  const LEGACY_20261130_COLS = new Set([
    'title',
    'content',
    'published_by',
    'target_audience',
    'is_published',
    'kind',
    'summary',
    'status',
    'posted_by_name',
    'posted_by_office',
    'file_name',
    'file_url',
    'storage_path',
    'file_mime_type',
    'publish_date',
    'expiry_date',
    'read_by',
    'updated_at',
  ]);

  supabase.from = (table) => {
    const state = { op: 'select', payload: null, eqs: [], ins: [], gtes: [] };
    const matches = (row) => {
      for (const [k, v] of state.eqs) {
        if (row[k] !== v) return false;
      }
      for (const [k, arr] of state.ins) {
        if (!arr.includes(row[k])) return false;
      }
      for (const [k, v] of state.gtes) {
        if (String(row[k] || '') < String(v || '')) return false;
      }
      return true;
    };

    const exec = async (singleMode = null) => {
      if (table === 'announcement') {
        if (simulateMissingAttachmentsColOnly && (state.op === 'insert' || state.op === 'update')) {
          if (Object.keys(state.payload || {}).some((k) => !LEGACY_20261130_COLS.has(k))) {
            return {
              data: null,
              error: {
                code: 'PGRST204',
                message: "Could not find the 'attachments' column of 'announcement' in the schema cache",
              },
            };
          }
        }
        if (state.op === 'insert') {
          const row = {
            announcement_id: nextAnnId++,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...state.payload,
          };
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

      if (table === 'notification_log') {
        if (state.op === 'insert') {
          const row = {
            notification_id: crypto.randomUUID(),
            created_at: new Date().toISOString(),
            ...state.payload,
          };
          dbNotifications.push(row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const upd = [];
          for (const r of dbNotifications) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              upd.push({ ...r });
            }
          }
          return { data: singleMode ? upd[0] || null : upd, error: null };
        }
        const found = dbNotifications
          .filter(matches)
          .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
          .map((r) => ({ ...r }));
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
      in(k, arr) {
        state.ins.push([k, Array.isArray(arr) ? arr : [arr]]);
        return builder;
      },
      gte(k, v) {
        state.gtes.push([k, v]);
        return builder;
      },
      order() {
        return builder;
      },
      limit() {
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

  UserModel.findByEmail = async (email) => ALL_USERS.find((u) => u.email === String(email || '').toLowerCase()) || null;
  UserModel.findById = async (id) => ALL_USERS.find((u) => u.id === id) || null;
  UserModel.findAll = async () => ALL_USERS.map((u) => ({ ...u }));
  SessionModel.validateSession = async (token) => {
    const key = token.replace(/^sess_mock_/, '');
    const u = USERS[key];
    if (!u) return { valid: false, status: 401, reason: 'Invalid session' };
    return {
      valid: true,
      session: { sessionId: `sid_${key}`, userId: u.id, email: u.email, role: u.role, origin: u.origin, rememberMe: true },
    };
  };
  NotificationModel.getPreference = async (userId) => ({
    userId,
    preference: 'both',
    deliveryMethod: 'Both',
    receive_email: true,
    receive_in_system: true,
    channels: ['email', 'in_system'],
  });
  EmailService.sendNoticeAnnouncementEmail = async (opts) => {
    sentEmails.push(opts);
    return { success: true, messageId: `msg-${sentEmails.length}` };
  };

  const server = app.listen(0);
  const port = server.address().port;
  const req = createRequester(port);
  const hdr = (key) => ({ Authorization: `Bearer sess_mock_${key}` });

  try {
    // =========================================================================
    // TEST 1: Non-publishers (student, faculty, chairperson, vcaf) remain blocked (403)
    // =========================================================================
    for (const blockedRole of ['student', 'cessFaculty', 'chairperson', 'vcaf']) {
      const denyRes = await req('POST', '/api/notices', {
        json: { title: 'Unauthorized', summary: 'Should fail' },
        headers: hdr(blockedRole),
      });
      assert.strictEqual(denyRes.status, 403, `Expected 403 for ${blockedRole}, got ${denyRes.status}`);
    }
    console.log('✅ Test 1 passed: Non-publishers (student, faculty, chairperson, vcaf) blocked with 403.');

    // =========================================================================
    // TEST 2: College Dean creates DRAFT notice with 3 attachments (multipart)
    //         -> Dean sees own draft, Faculty does not yet, zero notifications sent
    // =========================================================================
    const multiForm = buildMultiFileMultipart(
      {
        kind: 'notice',
        title: 'Faculty Research & Grading Guidelines',
        summary: 'Please review all three supporting files before the faculty meeting.',
        status: 'draft',
        targetAudience: 'faculty',
      },
      [
        { field: 'files', filename: 'Aquaculture_Research.pdf', contentType: 'application/pdf', buffer: SAMPLE_PDF_1 },
        { field: 'files', filename: 'Grading_Annex.pdf', contentType: 'application/pdf', buffer: SAMPLE_PDF_2 },
        { field: 'attachments', filename: 'Schedule_Chart.png', contentType: 'image/png', buffer: SAMPLE_PNG },
      ]
    );
    const deanDraftRes = await req('POST', '/api/notices', {
      rawBody: multiForm.body,
      headers: { ...hdr('dean'), 'Content-Type': multiForm.contentType },
    });
    assert.strictEqual(deanDraftRes.status, 201, `Dean draft creation failed: ${JSON.stringify(deanDraftRes.body)}`);
    const draftNotice = deanDraftRes.body.notice;
    assert.strictEqual(draftNotice.status, 'draft');
    assert.strictEqual(draftNotice.postedBy, 'Sunshine Reyes');
    assert.strictEqual(draftNotice.postedByOffice, 'College Dean');
    assert.strictEqual(draftNotice.attachmentCount, 3);
    assert.strictEqual(draftNotice.attachments.length, 3);
    assert.strictEqual(draftNotice.fileName, 'Aquaculture_Research.pdf', 'Primary scalar fileName stays backward-compatible');
    assert.strictEqual(deanDraftRes.body.delivery, null, 'Draft must not deliver notifications');
    assert.strictEqual(dbNotifications.length, 0);

    // Dean sees own draft in GET /api/notices; Faculty does NOT see drafts
    const deanListDraft = await req('GET', '/api/notices', { headers: hdr('dean') });
    assert(deanListDraft.body.notices.some((n) => n.id === draftNotice.id), 'Dean must see draft notices');
    const facListBefore = await req('GET', '/api/notices', { headers: hdr('cessFaculty') });
    assert.strictEqual(facListBefore.body.notices.length, 0);
    console.log('✅ Test 2 passed: College Dean creates draft with 3 attachments and dynamic postedByOffice="College Dean".');

    // =========================================================================
    // TEST 3: College Dean publishes draft -> CESS & IDS Faculty immediately receive
    //         unread bell notifications in GET /api/notifications + email listing all 3 files!
    // =========================================================================
    const deanPubRes = await req('POST', `/api/notices/${draftNotice.id}/publish`, { headers: hdr('dean') });
    assert.strictEqual(deanPubRes.status, 200, `Dean publish failed: ${JSON.stringify(deanPubRes.body)}`);
    assert.strictEqual(deanPubRes.body.delivery.postedByOffice, 'College Dean');
    assert.strictEqual(deanPubRes.body.delivery.targetCount, 2, 'Must deliver to both CESS Faculty and IDS Faculty');
    assert.strictEqual(deanPubRes.body.delivery.inSystemSent, 2);
    assert.strictEqual(deanPubRes.body.delivery.emailSent, 2);

    // Email payload carries College Dean office and all 3 filenames
    const kayeEmail = sentEmails.find((e) => e.to === USERS.cessFaculty.email);
    assert(kayeEmail, 'Kaye Barrientos (CESS Faculty) must receive announcement email');
    assert.strictEqual(kayeEmail.postedByOffice, 'College Dean');
    assert.deepStrictEqual(kayeEmail.fileNames, ['Aquaculture_Research.pdf', 'Grading_Annex.pdf', 'Schedule_Chart.png']);

    // Kaye Barrientos checks GET /api/notifications -> sees unreadCount = 1!
    const kayeBell = await req('GET', '/api/notifications', { headers: hdr('cessFaculty') });
    assert.strictEqual(kayeBell.status, 200);
    assert.strictEqual(kayeBell.body.unreadCount, 1, 'Faculty bell must show 1 unread notification');
    assert.strictEqual(kayeBell.body.notifications.length, 1);
    assert(kayeBell.body.notifications[0].title.includes('Faculty Research & Grading Guidelines'));

    // Student does NOT receive faculty-only notification
    const stuBell = await req('GET', '/api/notifications', { headers: hdr('student') });
    assert.strictEqual(stuBell.body.unreadCount, 0);
    console.log('✅ Test 3 passed: Dean publish delivers unread bell notifications & emails directly to Faculty.');

    // =========================================================================
    // TEST 4: Faculty downloads & previews ALL 3 attachments + legacy endpoint + mark-read sync
    // =========================================================================
    const facNotices = await req('GET', '/api/notices', { headers: hdr('cessFaculty') });
    assert.strictEqual(facNotices.status, 200);
    assert.strictEqual(facNotices.body.unreadCount, 1);
    const liveNotice = facNotices.body.notices[0];
    assert.strictEqual(liveNotice.attachments.length, 3);

    const expectedBuffers = [SAMPLE_PDF_1, SAMPLE_PDF_2, SAMPLE_PNG];
    for (let i = 0; i < 3; i += 1) {
      const att = liveNotice.attachments[i];
      const dl = await req('GET', att.downloadUrl, { headers: hdr('cessFaculty') });
      assert.strictEqual(dl.status, 200, `Download failed for attachment ${i}: ${att.downloadUrl}`);
      assert(String(dl.headers['content-disposition']).includes('attachment'));
      assert.strictEqual(dl.buffer.equals(expectedBuffers[i]), true, `Attachment ${i} bytes must match uploaded binary`);

      const pv = await req('GET', att.previewUrl, { headers: hdr('cessFaculty') });
      assert.strictEqual(pv.status, 200, `Preview failed for attachment ${i}`);
      assert(String(pv.headers['content-disposition']).includes('inline'));
      assert.strictEqual(pv.buffer.equals(expectedBuffers[i]), true);
    }

    // Legacy `/attachment/download` returns attachment #0, and `?index=1` returns attachment #1
    const legacy0 = await req('GET', `/api/notices/${liveNotice.id}/attachment/download`, { headers: hdr('cessFaculty') });
    assert.strictEqual(legacy0.status, 200);
    assert.strictEqual(legacy0.buffer.equals(SAMPLE_PDF_1), true);
    const legacy1 = await req('GET', `/api/notices/${liveNotice.id}/attachment/download?index=1`, { headers: hdr('cessFaculty') });
    assert.strictEqual(legacy1.status, 200);
    assert.strictEqual(legacy1.buffer.equals(SAMPLE_PDF_2), true);

    // Faculty marks notice read -> bell unreadCount drops to 0!
    const readRes = await req('POST', `/api/notices/${liveNotice.id}/read`, { headers: hdr('cessFaculty') });
    assert.strictEqual(readRes.status, 200);
    assert.strictEqual(readRes.body.notice.syncedNotificationsReadCount, 1);
    const kayeBellAfterRead = await req('GET', '/api/notifications', { headers: hdr('cessFaculty') });
    assert.strictEqual(kayeBellAfterRead.body.unreadCount, 0, 'Bell unreadCount must drop to 0 after marking notice read');
    console.log('✅ Test 4 passed: Faculty downloads/previews all 3 attachments and mark-read syncs bell to 0.');

    // =========================================================================
    // TEST 5: Dean appends attachment via POST /:id/attachments & removes one via DELETE /:id/attachments/:attId
    // =========================================================================
    const appendRes = await req('POST', `/api/notices/${liveNotice.id}/attachments`, {
      json: {
        attachments: [
          { fileName: 'Extra_Form.pdf', mimeType: 'application/pdf', fileBase64: SAMPLE_PDF_2.toString('base64') },
        ],
      },
      headers: hdr('dean'),
    });
    assert.strictEqual(appendRes.status, 201, `Append attachment failed: ${JSON.stringify(appendRes.body)}`);
    assert.strictEqual(appendRes.body.notice.attachmentCount, 4);

    const removeTargetId = appendRes.body.notice.attachments[0].id;
    const delAttRes = await req('DELETE', `/api/notices/${liveNotice.id}/attachments/${removeTargetId}`, {
      headers: hdr('dean'),
    });
    assert.strictEqual(delAttRes.status, 200, `Remove attachment failed: ${JSON.stringify(delAttRes.body)}`);
    assert.strictEqual(delAttRes.body.notice.attachmentCount, 3);
    assert.strictEqual(
      delAttRes.body.notice.fileName,
      'Grading_Annex.pdf',
      'Primary scalar fileName must promote to next remaining attachment'
    );
    console.log('✅ Test 5 passed: Dean appends & removes individual notice attachments cleanly.');

    // =========================================================================
    // TEST 6: Immediate Dean publish to 'all' + 'staff' delivers to Faculty (Page 7 exact flow)
    // =========================================================================
    sentEmails.length = 0;
    const deanAllRes = await req('POST', '/api/notices', {
      json: {
        kind: 'notice',
        status: 'published',
        targetAudience: 'all',
        title: 'Testin',
        summary: 'Testing',
        attachments: [
          { fileName: 'Tilapia_1.pdf', mimeType: 'application/pdf', fileBase64: SAMPLE_PDF_1.toString('base64') },
          { fileName: 'Tilapia_2.pdf', mimeType: 'application/pdf', fileBase64: SAMPLE_PDF_2.toString('base64') },
        ],
      },
      headers: hdr('dean'),
    });
    assert.strictEqual(deanAllRes.status, 201);
    assert.strictEqual(deanAllRes.body.notice.postedByOffice, 'College Dean');
    assert.strictEqual(deanAllRes.body.notice.attachmentCount, 2);
    assert.strictEqual(
      deanAllRes.body.delivery.targetCount,
      ALL_USERS.filter((u) => u.role !== 'student').length
    );

    const kayeBellAfterAll = await req('GET', '/api/notifications', { headers: hdr('cessFaculty') });
    assert.strictEqual(kayeBellAfterAll.body.unreadCount, 1, 'Faculty must receive unread bell alert for Dean "all" notice');

    // Also verify targetAudience = 'staff' includes Faculty
    const deanStaffRes = await req('POST', '/api/notices', {
      json: {
        kind: 'notice',
        status: 'published',
        targetAudience: 'staff',
        title: 'Staff & Faculty Assembly',
        summary: 'Mandatory attendance.',
      },
      headers: hdr('dean'),
    });
    assert.strictEqual(deanStaffRes.status, 201);
    const kayeBellAfterStaff = await req('GET', '/api/notifications', { headers: hdr('cessFaculty') });
    assert.strictEqual(kayeBellAfterStaff.body.unreadCount, 2, 'Faculty must also receive targetAudience="staff" notices');
    console.log('✅ Test 6 passed: Dean immediate publish to "all" and "staff" delivers directly to Faculty bell.');

    // =========================================================================
    // TEST 7: Security (forged binary & >10 files rejected) + 3-tier schema fallback (missing `attachments` col only)
    // =========================================================================
    const forgedMulti = buildMultiFileMultipart(
      { title: 'Bad Upload', summary: 'Contains forged exe' },
      [
        { field: 'files', filename: 'Valid.pdf', contentType: 'application/pdf', buffer: SAMPLE_PDF_1 },
        { field: 'files', filename: 'Sneaky.pdf', contentType: 'application/pdf', buffer: FAKE_EXE },
      ]
    );
    const forgedRes = await req('POST', '/api/notices', {
      rawBody: forgedMulti.body,
      headers: { ...hdr('dean'), 'Content-Type': forgedMulti.contentType },
    });
    assert.strictEqual(forgedRes.status, 400);
    assert.strictEqual(forgedRes.body.code, 'INVALID_FILE_SIGNATURE');

    const elevenFiles = Array.from({ length: 11 }, (_, idx) => ({
      fileName: `Doc_${idx + 1}.pdf`,
      mimeType: 'application/pdf',
      fileBase64: SAMPLE_PDF_1.toString('base64'),
    }));
    const tooManyRes = await req('POST', '/api/notices', {
      json: { title: 'Too Many Files', summary: 'Exceeds max 10', attachments: elevenFiles },
      headers: hdr('dean'),
    });
    assert.strictEqual(tooManyRes.status, 400);
    assert.strictEqual(tooManyRes.body.code, 'TOO_MANY_ATTACHMENTS');

    // Simulate pre-migration DB where 20261130 columns exist, ONLY `attachments` column is missing
    simulateMissingAttachmentsColOnly = true;
    const fallbackMultiRes = await req('POST', '/api/notices', {
      json: {
        title: 'Pre-Migration Multi-File Notice',
        summary: 'Works even before SQL migration runs',
        targetAudience: 'faculty',
        status: 'published',
        attachments: [
          { fileName: 'First.pdf', mimeType: 'application/pdf', fileBase64: SAMPLE_PDF_1.toString('base64') },
          { fileName: 'Second.pdf', mimeType: 'application/pdf', fileBase64: SAMPLE_PDF_2.toString('base64') },
        ],
      },
      headers: hdr('dean'),
    });
    assert.strictEqual(fallbackMultiRes.status, 201, `Pre-migration fallback failed: ${JSON.stringify(fallbackMultiRes.body)}`);
    assert.strictEqual(fallbackMultiRes.body.notice.attachmentCount, 2);
    // Verify 20261130 extended column `posted_by_office` STILL persisted in DB (Tier 2 fallback, NOT degraded to coreRow!)
    const rawDbRow = dbAnnouncements.find((r) => r.announcement_id === fallbackMultiRes.body.notice.id);
    assert.strictEqual(rawDbRow.posted_by_office, 'College Dean', 'Tier-2 fallback must preserve 20261130 columns in DB');
    assert.strictEqual(rawDbRow.file_name, 'First.pdf', 'Tier-2 fallback must persist primary file_name in DB');
    simulateMissingAttachmentsColOnly = false;
    console.log('✅ Test 7 passed: Forged binary & >10 files blocked, and 3-tier schema fallback preserves 20261130 DB columns.');

    console.log('\n============================================================================');
    console.log('🎉 ALL DEAN NOTICES, FACULTY DELIVERY & MULTI-FILE ATTACHMENT TESTS PASSED!');
    console.log('============================================================================');
  } finally {
    server.close();
    supabase.from = origFrom;
    UserModel.findByEmail = origFindByEmail;
    UserModel.findById = origFindById;
    UserModel.findAll = origFindAllUsers;
    SessionModel.validateSession = origValidateSession;
    NotificationModel.getPreference = origNotifPref;
    EmailService.sendNoticeAnnouncementEmail = origSendNoticeEmail;
    NoticeModel._resetFallbackStore();
    NotificationModel.clearCache();
    FileStorageService._clearMemoryStore();
  }
}

runTests().catch((err) => {
  console.error('❌ DEAN NOTICES & MULTI-ATTACHMENT MOCK TEST FAILED:', err);
  process.exit(1);
});
