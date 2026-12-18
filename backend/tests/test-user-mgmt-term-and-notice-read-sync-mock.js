/**
 * Isolated Mock Regression Test: User Management (`requestedRole`, Newest-First Sort),
 * Masterlist `term` Alias/Filtering, and Notice-to-Bell Read Sync.
 *
 * Uses strictly isolated in-memory mocks (NEVER touches live Supabase or sends SMTP emails):
 *  1. Pending self-registration claiming `dean`: DB role stays capped to `student`,
 *     while `user_metadata.requestedRole = 'dean'` persists across cold starts and is exposed
 *     on `GET /api/auth/pending` (`requestedRole`, `requestedRoleLabel`, `roleClaimedRequiresVerification`),
 *     searchable by `College Dean`, and cleared on Secretary approval.
 *  2. `GET /api/auth/users` and `GET /api/auth/pending` default to newest-first (`created_at DESC`)
 *     so newly created accounts appear immediately on Page 1, and honor `?sort=oldest`.
 *  3. `POST /api/auth/whitelist/import` and `GET /api/auth/whitelist` expose `term` alongside
 *     `academicTerm`/`academic_term` and filter accurately via `?term=` and `?search=`.
 *  4. `POST /api/notices/:id/read` marks the notice read AND marks the matching unread
 *     `Notice_Minutes_Alert` entry in `notification_log` read (`syncedNotificationsReadCount: 1`),
 *     leaving unrelated notifications untouched.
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
const MasterlistModel = require('../models/masterlistModel');
const SessionModel = require('../models/sessionModel');
const AuthService = require('../services/authService');
const NoticeModel = require('../models/noticeModel');
const NotificationModel = require('../models/notificationModel');
const EmailService = require('../services/emailService');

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
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed, text });
      });
    });
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

async function runTests() {
  console.log('🧪 MOCK REGRESSION: PENDING ROLE HYDRATION, USER SORT, MASTERLIST TERM & NOTICE-BELL SYNC');
  console.log('=========================================================================================\n');

  const origFrom = supabase.from;
  const origAuthAdmin = supabase.auth.admin;
  const origFindAll = UserModel.findAll;
  const origFindById = UserModel.findById;
  const origFindByEmail = UserModel.findByEmail;
  const origFindByIdNumber = UserModel.findByIdNumber;
  const origGetRoleIdByName = UserModel.getRoleIdByName;
  const origGetOfficeIdByName = UserModel.getOfficeIdByName;
  const origRevokeOffices = UserModel.revokeUserOffices;
  const origValidateSession = SessionModel.validateSession;
  const origRevokeSessions = SessionModel.revokeAllUserSessions;
  const origNotifPref = NotificationModel.getPreference;
  const origSendNoticeEmail = EmailService.sendNoticeAnnouncementEmail;
  const origSendQueuedEmail = EmailService.sendRegistrationQueuedEmail;
  const origSendActivatedEmail = EmailService.sendAccountActivatedEmail;

  const ROLES_TABLE = [
    { role_id: 1, role_name: 'Student' },
    { role_id: 2, role_name: 'CESS_Faculty' },
    { role_id: 3, role_name: 'IDS_Faculty' },
    { role_id: 4, role_name: 'College_Secretary_Admin' },
    { role_id: 5, role_name: 'College_Dean' },
  ];

  const authUsers = new Map(); // id -> { id, email, user_metadata }
  const dbUsers = new Map(); // user_id -> raw User row
  const dbUserRoles = new Map(); // user_id -> role_id
  const dbMasterlist = [];
  const dbAnnouncements = [];
  const dbNotifications = [];

  const secId = '11111111-1111-4111-8111-111111111111';
  const facId = '22222222-2222-4222-8222-222222222222';
  const oldStuId = '33333333-3333-4333-8333-333333333333';

  function seedUser({ id, email, first, last, roleId, dept, status = 'Active', whitelisted = true, createdAt, idNumber = '' }) {
    authUsers.set(id, { id, email, user_metadata: { name: `${first} ${last}`, idNumber } });
    dbUsers.set(id, {
      user_id: id,
      university_email: email,
      first_name: first,
      last_name: last,
      department_or_office: dept,
      account_status: status,
      is_whitelisted: whitelisted,
      id_number: idNumber || null,
      created_at: createdAt,
    });
    dbUserRoles.set(id, roleId);
  }

  seedUser({
    id: secId,
    email: 'cess.secretary@msunaawan.edu.ph',
    first: 'Carmela',
    last: 'Ortiz',
    roleId: 4,
    dept: 'Office of the College Secretary',
    createdAt: '2026-01-01T08:00:00.000Z',
    idNumber: '1000001',
  });
  seedUser({
    id: facId,
    email: 'ana.lim@msunaawan.edu.ph',
    first: 'Ana',
    last: 'Lim',
    roleId: 2,
    dept: 'Department of Secondary and Elementary Education',
    createdAt: '2026-02-01T08:00:00.000Z',
    idNumber: '1000002',
  });
  seedUser({
    id: oldStuId,
    email: 'old.student@msunaawan.edu.ph',
    first: 'Old',
    last: 'Student',
    roleId: 1,
    dept: 'BSEd English',
    createdAt: '2026-03-01T08:00:00.000Z',
    idNumber: '2026001',
  });

  function hydrateUser(id) {
    const raw = dbUsers.get(id);
    if (!raw) return null;
    const roleObj = ROLES_TABLE.find((r) => r.role_id === dbUserRoles.get(id)) || ROLES_TABLE[0];
    return UserModel._normalizeUserRow({
      ...raw,
      user_role: [{ role_id: roleObj.role_id, role: roleObj }],
      user_office: [],
    });
  }

  UserModel._resetIdNumberCache();
  MasterlistModel._resetFallbackStore();
  NoticeModel._resetFallbackStore();
  AuthService._resetPendingRequestedRolesCache();

  UserModel.findAll = async () => Array.from(dbUsers.keys()).map(hydrateUser);
  UserModel.findById = async (id) => hydrateUser(id);
  UserModel.findByEmail = async (email) => {
    const target = String(email || '').trim().toLowerCase();
    for (const raw of dbUsers.values()) {
      if (raw.university_email.toLowerCase() === target) return hydrateUser(raw.user_id);
    }
    return null;
  };
  UserModel.findByIdNumber = async (idNumber) => {
    const target = String(idNumber || '').trim().toLowerCase();
    for (const raw of dbUsers.values()) {
      if (String(raw.id_number || '').trim().toLowerCase() === target) return hydrateUser(raw.user_id);
    }
    return null;
  };
  UserModel.getRoleIdByName = async (dbRoleName) => ROLES_TABLE.find((r) => r.role_name === dbRoleName)?.role_id || null;
  UserModel.getOfficeIdByName = async () => 1;
  UserModel.revokeUserOffices = async () => true;
  SessionModel.validateSession = async () => null;
  SessionModel.revokeAllUserSessions = async () => true;
  NotificationModel.getPreference = async () => ({ receive_in_system: true, receive_email: false });
  EmailService.sendNoticeAnnouncementEmail = async () => ({ success: true });
  EmailService.sendRegistrationQueuedEmail = async () => ({ success: true });
  EmailService.sendAccountActivatedEmail = async () => ({ success: true });

  supabase.auth.admin = {
    async listUsers() {
      return { data: { users: Array.from(authUsers.values()), nextPage: null }, error: null };
    },
    async getUserById(id) {
      const found = authUsers.get(id) || null;
      return { data: { user: found }, error: found ? null : { message: 'Not found' } };
    },
    async createUser({ email, user_metadata }) {
      const id = crypto.randomUUID();
      const rec = { id, email, user_metadata: { ...(user_metadata || {}) } };
      authUsers.set(id, rec);
      return { data: { user: rec }, error: null };
    },
    async updateUserById(id, { email, user_metadata }) {
      const existing = authUsers.get(id);
      if (!existing) return { data: null, error: { message: 'Not found' } };
      if (email) existing.email = email;
      if (user_metadata) existing.user_metadata = { ...user_metadata };
      return { data: { user: existing }, error: null };
    },
  };

  supabase.from = (table) => {
    const t = String(table || '').toLowerCase();
    const state = { op: 'select', payload: null, filters: [] };

    const applyFilters = (rows) =>
      rows.filter((row) =>
        state.filters.every((f) => {
          if (f.kind === 'eq') return String(row[f.col]) === String(f.val);
          if (f.kind === 'ilike') return String(row[f.col] || '').toLowerCase() === String(f.val || '').toLowerCase();
          if (f.kind === 'in') return Array.isArray(f.val) && f.val.map(String).includes(String(row[f.col]));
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
      insert(payload) { state.op = 'insert'; state.payload = payload; return builder; },
      update(payload) { state.op = 'update'; state.payload = payload; return builder; },
      upsert(payload) { state.op = 'upsert'; state.payload = payload; return builder; },
      delete() { state.op = 'delete'; return builder; },
      single() { state.single = true; return exec(); },
      maybeSingle() { state.maybeSingle = true; return exec(); },
      then(resolve, reject) { return exec().then(resolve, reject); },
    };

    async function exec() {
      if (t === 'user') {
        if (state.op === 'upsert') {
          const prev = dbUsers.get(state.payload.user_id) || {};
          const merged = {
            created_at: prev.created_at || new Date().toISOString(),
            ...prev,
            ...state.payload,
          };
          dbUsers.set(merged.user_id, merged);
          return { data: merged, error: null };
        }
        return { data: [], error: null };
      }

      if (t === 'user_role') {
        if (state.op === 'delete') {
          const uid = state.filters.find((f) => f.col === 'user_id')?.val;
          if (uid) dbUserRoles.delete(uid);
          return { data: null, error: null };
        }
        if (state.op === 'insert') {
          dbUserRoles.set(state.payload.user_id, state.payload.role_id);
          return { data: state.payload, error: null };
        }
        return { data: [], error: null };
      }

      if (t === 'user_office') {
        return { data: [], error: null };
      }

      if (t === 'masterlist_entry') {
        if (state.op === 'upsert' || state.op === 'insert') {
          const idx = dbMasterlist.findIndex(
            (m) => m.university_email.toLowerCase() === String(state.payload.university_email || '').toLowerCase()
          );
          const nowIso = new Date().toISOString();
          const rec = {
            entry_id: idx >= 0 ? dbMasterlist[idx].entry_id : crypto.randomUUID(),
            created_at: idx >= 0 ? dbMasterlist[idx].created_at : nowIso,
            updated_at: nowIso,
            ...state.payload,
          };
          if (idx >= 0) dbMasterlist[idx] = rec;
          else dbMasterlist.push(rec);
          return { data: rec, error: null };
        }
        const rows = applyFilters(dbMasterlist);
        return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
      }

      if (t === 'announcement') {
        if (state.op === 'insert') {
          const rec = { announcement_id: dbAnnouncements.length + 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...state.payload };
          dbAnnouncements.push(rec);
          return { data: rec, error: null };
        }
        if (state.op === 'update') {
          const rows = applyFilters(dbAnnouncements);
          for (const r of rows) Object.assign(r, state.payload);
          return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
        }
        const rows = applyFilters(dbAnnouncements);
        return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
      }

      if (t === 'notification_log') {
        if (state.op === 'insert') {
          const rec = { notification_id: crypto.randomUUID(), is_read: false, created_at: new Date().toISOString(), ...state.payload };
          dbNotifications.push(rec);
          return { data: rec, error: null };
        }
        if (state.op === 'update') {
          const rows = applyFilters(dbNotifications);
          for (const r of rows) Object.assign(r, state.payload);
          return { data: rows, error: null };
        }
        const rows = applyFilters(dbNotifications);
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
  const secHdr = { 'x-user-email': 'cess.secretary@msunaawan.edu.ph' };
  const facHdr = { 'x-user-email': 'ana.lim@msunaawan.edu.ph' };

  try {
    // =========================================================================
    // TEST 1: Pending Self-Registration Claiming `dean` Persists `requestedRole` Across Cold Starts
    // =========================================================================
    const regDean = await req('POST', '/api/auth/register', {
      json: {
        name: 'Dr. Maria Santos',
        email: 'dean.applicant@msunaawan.edu.ph',
        idNumber: '1009999',
        password: 'DeanPassword2026',
        confirmPassword: 'DeanPassword2026',
        requestedRole: 'dean',
        origin: 'CESS',
        department: 'Office of the College Dean',
      },
    });
    assert.strictEqual(regDean.status, 202, `Register dean failed: ${JSON.stringify(regDean.body)}`);

    // Verify DB role stays capped to 'student' (security invariant!)
    const dbDeanRow = await UserModel.findByEmail('dean.applicant@msunaawan.edu.ph');
    assert(dbDeanRow, 'Pending dean user row must exist');
    assert.strictEqual(dbDeanRow.role, 'student', 'Unapproved self-registered dean must remain capped to student in DB');
    assert.strictEqual(authUsers.get(dbDeanRow.id).user_metadata.requestedRole, 'dean');

    // Simulate Vercel Serverless cold start (wipe in-memory pendingRequestedRoles map!)
    AuthService._resetPendingRequestedRolesCache();

    // GET /api/auth/pending hydrates requestedRole='dean' & requestedRoleLabel='College Dean' from Auth metadata!
    const pendingRes = await req('GET', '/api/auth/pending', { headers: secHdr });
    assert.strictEqual(pendingRes.status, 200);
    const deanPending = pendingRes.body.pendingRegistrations.find((p) => p.email === 'dean.applicant@msunaawan.edu.ph');
    assert(deanPending, 'Pending dean applicant must appear in GET /api/auth/pending');
    assert.strictEqual(deanPending.assignedRole, 'student', 'Effective unverified DB role remains student');
    assert.strictEqual(deanPending.role, 'dean', 'Pending display DTO role reflects requestedRole for Frontend compatibility');
    assert.strictEqual(deanPending.roleLabel, 'College Dean');
    assert.strictEqual(deanPending.requestedRole, 'dean', 'requestedRole must hydrate across cold start');
    assert.strictEqual(deanPending.requestedRoleLabel, 'College Dean');
    assert.strictEqual(deanPending.roleClaimedRequiresVerification, true);

    // Also verify Department Chairperson self-registration shows up as chairperson (NOT student) in Pending Verifications
    const regChair = await req('POST', '/api/auth/register', {
      json: {
        name: 'Rene Bautista',
        email: 'rene.bautista@msunaawan.edu.ph',
        idNumber: '1092345',
        password: 'ChairPassword2026',
        confirmPassword: 'ChairPassword2026',
        requestedRole: 'chairperson',
        origin: 'CESS',
        department: 'Department of Social Sciences and Humanities',
      },
    });
    assert.strictEqual(regChair.status, 202);
    const dbChairRow = await UserModel.findByEmail('rene.bautista@msunaawan.edu.ph');
    assert.strictEqual(dbChairRow.role, 'student', 'Unapproved chairperson must stay capped to student in DB');
    AuthService._resetPendingRequestedRolesCache();
    const pendingAfterChair = await req('GET', '/api/auth/pending', { headers: secHdr });
    const chairPending = pendingAfterChair.body.pendingRegistrations.find((p) => p.email === 'rene.bautista@msunaawan.edu.ph');
    assert(chairPending, 'Pending chairperson applicant must appear in GET /api/auth/pending');
    assert.strictEqual(chairPending.assignedRole, 'student');
    assert.strictEqual(chairPending.role, 'chairperson');
    assert.strictEqual(chairPending.requestedRole, 'chairperson');
    assert.strictEqual(chairPending.requestedRoleLabel, 'Department Chairperson');

    // Searchable by requestedRoleLabel ("College Dean")
    const pendingSearch = await req('GET', '/api/auth/pending?search=College%20Dean', { headers: secHdr });
    assert.strictEqual(pendingSearch.status, 200);
    assert.strictEqual(pendingSearch.body.pendingRegistrations.length, 1);

    // Secretary approves pending applicant as `dean` -> clears user_metadata.requestedRole and activates account!
    const approveRes = await req('POST', `/api/auth/pending/${deanPending.id}/approve`, {
      headers: secHdr,
      json: { role: 'dean', origin: 'CESS', department: 'Office of the College Dean' },
    });
    assert.strictEqual(approveRes.status, 200, `Approve failed: ${JSON.stringify(approveRes.body)}`);
    assert.strictEqual(approveRes.body.user.role, 'dean');
    assert.strictEqual(authUsers.get(deanPending.id).user_metadata.requestedRole, null);
    console.log('✅ Test 1 passed: Pending College Dean registration preserves requestedRole across cold starts without weakening DB role cap.');

    // =========================================================================
    // TEST 2: Newest-First Default Sort (Page 1!) & `?sort=oldest` on `/api/auth/users`
    // =========================================================================
    const usersNewest = await req('GET', '/api/auth/users', { headers: secHdr });
    assert.strictEqual(usersNewest.status, 200);
    assert.strictEqual(
      usersNewest.body.users[0].email,
      'dean.applicant@msunaawan.edu.ph',
      'Newly created/approved College Dean must appear FIRST (top of Page 1) by default'
    );

    const usersOldest = await req('GET', '/api/auth/users?sort=oldest', { headers: secHdr });
    assert.strictEqual(usersOldest.status, 200);
    assert.strictEqual(
      usersOldest.body.users[0].email,
      'cess.secretary@msunaawan.edu.ph',
      '?sort=oldest must order oldest first'
    );
    console.log('✅ Test 2 passed: GET /api/auth/users sorts newest-first by default and supports ?sort=oldest.');

    // =========================================================================
    // TEST 3: Masterlist/Whitelist `term` Alias + `?term=` & `?search=` Filtering
    // =========================================================================
    const imp2027 = await req('POST', '/api/auth/whitelist/import', {
      headers: secHdr,
      json: {
        term: '2027',
        entries: [
          {
            idNumber: '2027001',
            name: 'Future Faculty',
            email: 'future.faculty@msunaawan.edu.ph',
            role: 'faculty',
            origin: 'CESS',
            department: 'DSEE',
          },
          {
            idNumber: '1000002',
            name: 'Ana Lim',
            email: 'ana.lim@msunaawan.edu.ph',
            role: 'faculty',
            origin: 'CESS',
            department: 'Department of Secondary and Elementary Education',
          },
        ],
      },
    });
    assert.strictEqual(imp2027.status, 201, `Import 2027 failed: ${JSON.stringify(imp2027.body)}`);
    assert.strictEqual(imp2027.body.term, '2027');
    assert.strictEqual(imp2027.body.entries[0].term, '2027');
    assert.strictEqual(imp2027.body.entries[0].academicTerm, '2027');

    const imp2026 = await req('POST', '/api/auth/whitelist/import', {
      headers: secHdr,
      json: {
        academicTerm: '1st Sem AY 2025-2026',
        entries: [
          {
            idNumber: '2026099',
            name: 'Current Student',
            email: 'current.student@msunaawan.edu.ph',
            role: 'student',
            origin: 'CESS',
            department: 'BSEd Math',
          },
        ],
      },
    });
    assert.strictEqual(imp2026.status, 201);
    assert.strictEqual(imp2026.body.term, '1st Sem AY 2025-2026');

    // Filter via ?term=2027 -> returns ONLY the 2 entries tagged 2027 (both unclaimed and merged active user!)
    const wlTerm = await req('GET', '/api/auth/whitelist?term=2027', { headers: secHdr });
    assert.strictEqual(wlTerm.status, 200);
    assert.strictEqual(wlTerm.body.count, 2, `Expected 2 entries for term=2027, got ${wlTerm.body.count}`);
    assert(wlTerm.body.whitelist.every((w) => w.term === '2027' && w.academicTerm === '2027'));

    // Search via ?search=2027 also matches term!
    const wlSearch = await req('GET', '/api/auth/whitelist?search=2027', { headers: secHdr });
    assert.strictEqual(wlSearch.status, 200);
    assert(wlSearch.body.whitelist.some((w) => w.email === 'future.faculty@msunaawan.edu.ph'));
    console.log('✅ Test 3 passed: Masterlist/whitelist returns term + academicTerm and supports ?term= and ?search= filtering.');

    // =========================================================================
    // TEST 4: `POST /api/notices/:id/read` Syncs Matching Unread Bell Notification in `notification_log`
    // =========================================================================
    // Seed an unrelated unread document notification for Ana Lim (must stay unread!)
    dbNotifications.push({
      notification_id: 'notif-doc-unrelated',
      recipient_id: facId,
      document_id: 'doc-123',
      notification_type: 'Status_Update',
      delivery_method: 'In_System',
      title: 'Document Approved',
      message: 'Your Travel Order was approved.',
      status: 'Sent',
      is_read: false,
      created_at: new Date().toISOString(),
    });

    const pubNotice = await req('POST', '/api/notices', {
      headers: secHdr,
      json: {
        kind: 'notice',
        status: 'published',
        targetAudience: 'all',
        title: 'Final Examination Schedule',
        summary: 'Monday at DIT Building',
      },
    });
    assert.strictEqual(pubNotice.status, 201);
    const noticeId = pubNotice.body.notice.id;

    const facNoticeAlert = dbNotifications.find(
      (n) => n.recipient_id === facId && n.notification_type === 'Notice_Minutes_Alert' && n.title.includes('Final Examination Schedule')
    );
    assert(facNoticeAlert && facNoticeAlert.is_read === false, 'Publishing notice must create unread bell alert for faculty');

    // Faculty marks the notice read -> matching bell alert becomes is_read = true, unrelated doc alert stays false!
    const readRes = await req('POST', `/api/notices/${noticeId}/read`, { headers: facHdr });
    assert.strictEqual(readRes.status, 200, `Mark notice read failed: ${JSON.stringify(readRes.body)}`);
    assert.strictEqual(readRes.body.notice.isRead, true);
    assert.strictEqual(readRes.body.notice.syncedNotificationsReadCount, 1);
    assert.strictEqual(facNoticeAlert.is_read, true, 'Matching bell alert must be synced to is_read = true');
    assert.strictEqual(
      dbNotifications.find((n) => n.notification_id === 'notif-doc-unrelated').is_read,
      false,
      'Unrelated document notification must remain unread'
    );
    console.log('✅ Test 4 passed: POST /api/notices/:id/read syncs matching unread Notification_Log bell alert cleanly.');

    console.log('\n=========================================================================================');
    console.log('🎉 ALL USER MGMT, PENDING ROLE, MASTERLIST TERM & NOTICE-BELL SYNC TESTS PASSED!');
    console.log('=========================================================================================');
  } finally {
    server.close();
    supabase.from = origFrom;
    supabase.auth.admin = origAuthAdmin;
    UserModel.findAll = origFindAll;
    UserModel.findById = origFindById;
    UserModel.findByEmail = origFindByEmail;
    UserModel.findByIdNumber = origFindByIdNumber;
    UserModel.getRoleIdByName = origGetRoleIdByName;
    UserModel.getOfficeIdByName = origGetOfficeIdByName;
    UserModel.revokeUserOffices = origRevokeOffices;
    SessionModel.validateSession = origValidateSession;
    SessionModel.revokeAllUserSessions = origRevokeSessions;
    NotificationModel.getPreference = origNotifPref;
    EmailService.sendNoticeAnnouncementEmail = origSendNoticeEmail;
    EmailService.sendRegistrationQueuedEmail = origSendQueuedEmail;
    EmailService.sendAccountActivatedEmail = origSendActivatedEmail;
    UserModel._resetIdNumberCache();
    MasterlistModel._resetFallbackStore();
    NoticeModel._resetFallbackStore();
    AuthService._resetPendingRequestedRolesCache();
  }
}

runTests().catch((err) => {
  console.error('❌ USER MGMT / TERM / NOTICE SYNC TEST FAILED:', err);
  process.exit(1);
});
