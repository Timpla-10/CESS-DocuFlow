/**
 * Isolated Mock Regression Suite for Tester-Reported Backend Bugs #1, #2, and #3:
 *
 *  Bug #1: Registered idNumber disappears across serverless cold starts when "User".id_number
 *          has not yet been migrated -> UserModel.findAll/findById/findByEmail must fall back
 *          to Supabase Auth user_metadata.idNumber without requiring "Save Account Changes".
 *
 *  Bug #2: Pending_Verification accounts must NOT appear in GET /api/auth/users (Active User
 *          Directory) as Deactivated by default, and editing a pending account with active:false
 *          must preserve Pending_Verification status (not overwrite to Inactive).
 *
 *  Bug #3: Account enumeration leak on POST /api/auth/register and POST /api/auth/forgot-password
 *          must be eliminated (uniform status codes & messages across new/active/pending/inactive).
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://placeholder.invalid';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'placeholder-anon-key';

const supabase = require('../config/database');
const UserModel = require('../models/userModel');
const SessionModel = require('../models/sessionModel');
const MasterlistModel = require('../models/masterlistModel');
const EmailService = require('../services/emailService');
const app = require('../server');

const ROLES_TABLE = [
  { role_id: 1, role_name: 'Student' },
  { role_id: 2, role_name: 'CESS_Faculty' },
  { role_id: 3, role_name: 'IDS_Faculty' },
  { role_id: 4, role_name: 'IDS_Principal' },
  { role_id: 5, role_name: 'Dept_Chairperson' },
  { role_id: 6, role_name: 'College_Dean' },
  { role_id: 10, role_name: 'College_Secretary_Admin' },
];
const OFFICES_TABLE = [
  { office_id: 1, office_name: 'College Secretary', office_type: 'Admin' },
];

function createJsonRequester(port) {
  return function request(method, path, body = null, headers = {}) {
    return new Promise((resolve, reject) => {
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
            try {
              resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null });
            } catch {
              resolve({ status: res.statusCode, body: raw });
            }
          });
        }
      );
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
  };
}

async function runTests() {
  const origEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ALLOW_DEMO_AUTH: process.env.ALLOW_DEMO_AUTH,
    ALLOW_HEADER_AUTH: process.env.ALLOW_HEADER_AUTH,
  };

  const origFrom = supabase.from;
  const origAdmin = { ...supabase.auth.admin };
  const origCreateAuthClient = supabase.createAuthClient;
  const origSendQueued = EmailService.sendRegistrationQueuedEmail;
  const origSendActivated = EmailService.sendAccountActivatedEmail;
  const origSendReset = EmailService.sendPasswordResetEmail;
  const origSendChanged = EmailService.sendPasswordChangedAlert;

  // In-memory mock DB WITHOUT "User".id_number column (simulates unmigrated Supabase schema!)
  const authUsers = new Map();
  const dbUsers = new Map();
  const dbUserRoles = new Map();
  const dbUserOffices = new Map();
  const sessionRows = [];
  const sentResetEmails = [];

  const secId = crypto.randomUUID();
  const secEmail = 'secretary.bugs@msunaawan.edu.ph';
  const secPass = 'SecretaryStrong2026';
  authUsers.set(secId, {
    id: secId,
    email: secEmail,
    password: secPass,
    user_metadata: { name: 'Ms. Carmela Ortiz', role: 'secretary', idNumber: 'SEC-2026-01' },
  });
  dbUsers.set(secId, {
    user_id: secId,
    university_email: secEmail,
    first_name: 'Ms. Carmela',
    last_name: 'Ortiz',
    department_or_office: 'College of Education and Social Sciences',
    account_status: 'Active',
    is_whitelisted: true,
    created_at: new Date().toISOString(),
  });
  dbUserRoles.set(secId, [10]);
  dbUserOffices.set(secId, [1]);

  function hydrateDbUser(row) {
    if (!row) return null;
    const roleIds = dbUserRoles.get(row.user_id) || [1];
    const officeIds = dbUserOffices.get(row.user_id) || [];
    return {
      ...row,
      user_role: roleIds.map((rid) => ({
        role_id: rid,
        role: ROLES_TABLE.find((r) => r.role_id === rid) || null,
      })),
      user_office: officeIds.map((oid) => ({
        office_id: oid,
        office: OFFICES_TABLE.find((o) => o.office_id === oid) || null,
      })),
    };
  }

  supabase.auth.admin.getUserById = async (id) => {
    const u = authUsers.get(id);
    if (!u) return { data: { user: null }, error: { message: 'User not found' } };
    return { data: { user: { ...u, user_metadata: { ...(u.user_metadata || {}) } } }, error: null };
  };
  supabase.auth.admin.listUsers = async ({ page = 1, perPage = 200 } = {}) => {
    const all = Array.from(authUsers.values()).map((u) => ({
      ...u,
      user_metadata: { ...(u.user_metadata || {}) },
    }));
    const start = (page - 1) * perPage;
    const batch = all.slice(start, start + perPage);
    return {
      data: { users: batch, nextPage: start + perPage < all.length ? page + 1 : null },
      error: null,
    };
  };
  supabase.auth.admin.createUser = async ({ email, password, user_metadata = {} }) => {
    const clean = String(email).trim().toLowerCase();
    for (const existing of authUsers.values()) {
      if (existing.email === clean) {
        return { data: { user: null }, error: { message: 'A user with this email address has already been registered' } };
      }
    }
    const id = crypto.randomUUID();
    const record = { id, email: clean, password, user_metadata: { ...user_metadata } };
    authUsers.set(id, record);
    return { data: { user: { ...record } }, error: null };
  };
  supabase.auth.admin.updateUserById = async (id, payload) => {
    const existing = authUsers.get(id);
    if (!existing) return { data: { user: null }, error: { message: 'User not found' } };
    if (payload.email) existing.email = String(payload.email).trim().toLowerCase();
    if (payload.password) existing.password = payload.password;
    if (payload.user_metadata) existing.user_metadata = { ...payload.user_metadata };
    return { data: { user: { ...existing } }, error: null };
  };

  supabase.createAuthClient = () => ({
    auth: {
      signInWithPassword: async ({ email, password }) => {
        const clean = String(email).trim().toLowerCase();
        const found = Array.from(authUsers.values()).find((u) => u.email === clean);
        if (!found || found.password !== password) {
          return { data: { user: null }, error: { message: 'Invalid login credentials' } };
        }
        return { data: { user: { ...found } }, error: null };
      },
      getUser: async () => ({ data: { user: null }, error: { message: 'Invalid token' } }),
    },
  });

  supabase.from = (table) => {
    const st = { op: 'select', payload: null, eqs: [], ilikes: [], gts: [] };
    const matches = (row) => {
      for (const [k, v] of st.eqs) {
        if (row[k] !== v) return false;
      }
      for (const [k, v] of st.ilikes) {
        const unescaped = String(v).replace(/\\([%_\\])/g, '$1').toLowerCase();
        if (String(row[k] || '').toLowerCase() !== unescaped) return false;
      }
      for (const [k, v] of st.gts) {
        if (!(new Date(row[k]).getTime() > new Date(v).getTime())) return false;
      }
      return true;
    };
    const exec = async (mode) => {
      if (table === 'masterlist_entry') {
        return { data: null, error: { code: 'PGRST205', message: 'table masterlist_entry not found' } };
      }
      if (table === 'user_session') {
        if (st.op === 'insert') {
          const items = Array.isArray(st.payload) ? st.payload : [st.payload];
          const inserted = items.map((p) => {
            const copy = { ...p };
            sessionRows.push(copy);
            return copy;
          });
          return { data: mode === 'single' ? inserted[0] : inserted, error: null };
        }
        if (st.op === 'update') {
          const updated = [];
          for (const r of sessionRows) {
            if (matches(r)) {
              Object.assign(r, st.payload);
              updated.push({ ...r });
            }
          }
          return { data: mode === 'maybeSingle' ? updated[0] || null : updated, error: null };
        }
        const found = sessionRows.filter(matches).map((r) => ({ ...r }));
        return { data: mode === 'maybeSingle' ? found[0] || null : found, error: null };
      }
      if (table === 'User') {
        if (st.op === 'upsert') {
          // Simulate unmigrated "User".id_number column!
          if (Object.prototype.hasOwnProperty.call(st.payload, 'id_number')) {
            return {
              data: null,
              error: { code: 'PGRST204', message: "Could not find the 'id_number' column of 'User' in the schema cache" },
            };
          }
          const prev = dbUsers.get(st.payload.user_id) || { created_at: new Date().toISOString() };
          dbUsers.set(st.payload.user_id, { ...prev, ...st.payload });
          return { data: dbUsers.get(st.payload.user_id), error: null };
        }
        if (st.op === 'update') {
          for (const row of dbUsers.values()) {
            if (matches(row)) Object.assign(row, st.payload);
          }
          return { data: null, error: null };
        }
        const rows = Array.from(dbUsers.values()).filter(matches).map(hydrateDbUser);
        return { data: mode === 'maybeSingle' ? rows[0] || null : rows, error: null };
      }
      if (table === 'role') {
        const rows = ROLES_TABLE.filter(matches);
        return { data: mode === 'maybeSingle' ? rows[0] || null : rows, error: null };
      }
      if (table === 'office') {
        const rows = OFFICES_TABLE.filter(matches);
        return { data: mode === 'maybeSingle' ? rows[0] || null : rows, error: null };
      }
      if (table === 'user_role') {
        if (st.op === 'delete') {
          const uid = st.eqs.find(([k]) => k === 'user_id')?.[1];
          if (uid) dbUserRoles.delete(uid);
          return { data: null, error: null };
        }
        if (st.op === 'insert') {
          dbUserRoles.set(st.payload.user_id, [st.payload.role_id]);
          return { data: st.payload, error: null };
        }
      }
      if (table === 'user_office') {
        if (st.op === 'delete') {
          const uid = st.eqs.find(([k]) => k === 'user_id')?.[1];
          if (uid) dbUserOffices.delete(uid);
          return { data: null, error: null };
        }
        if (st.op === 'insert') {
          dbUserOffices.set(st.payload.user_id, [st.payload.office_id]);
          return { data: st.payload, error: null };
        }
      }
      return { data: [], error: null };
    };
    const builder = {
      select() { return builder; },
      insert(p) { st.op = 'insert'; st.payload = p; return builder; },
      upsert(p) { st.op = 'upsert'; st.payload = p; return builder; },
      update(p) { st.op = 'update'; st.payload = p; return builder; },
      delete() { st.op = 'delete'; return builder; },
      eq(k, v) { st.eqs.push([k, v]); return builder; },
      ilike(k, v) { st.ilikes.push([k, v]); return builder; },
      gt(k, v) { st.gts.push([k, v]); return builder; },
      order() { return builder; },
      single() { return exec('single'); },
      maybeSingle() { return exec('maybeSingle'); },
      then(res, rej) { return exec(null).then(res, rej); },
    };
    return builder;
  };

  SessionModel._setClient(supabase);
  MasterlistModel._resetFallbackStore();
  UserModel._resetIdNumberCache();

  EmailService.sendRegistrationQueuedEmail = async () => ({ success: true, skipped: true });
  EmailService.sendAccountActivatedEmail = async () => ({ success: true, skipped: true });
  EmailService.sendPasswordChangedAlert = async () => ({ success: true, skipped: true });
  EmailService.sendPasswordResetEmail = async ({ to, code }) => {
    sentResetEmails.push({ to, code });
    return { success: true, messageId: `mock-reset-${sentResetEmails.length}` };
  };

  let server;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_DEMO_AUTH;
    delete process.env.ALLOW_HEADER_AUTH;

    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    const request = createJsonRequester(server.address().port);

    const secLogin = await request('POST', '/api/auth/login', {
      email: secEmail,
      password: secPass,
    });
    assert.strictEqual(secLogin.status, 200);
    const secHdr = { Authorization: `Bearer ${secLogin.body.token}` };

    // =========================================================================
    // BUG #1: idNumber persists across Vercel serverless cold starts when "User".id_number is missing
    // =========================================================================
    const newFacultyEmail = 'ana.tester@msunaawan.edu.ph';
    const newFacultyPass = 'AnaFaculty2026';
    const newFacultyIdNum = 'EMP-2026-10';

    const regPending = await request('POST', '/api/auth/register', {
      name: 'Prof. Ana Tester',
      email: newFacultyEmail,
      idNumber: newFacultyIdNum,
      password: newFacultyPass,
      requestedRole: 'faculty',
      origin: 'CESS',
      department: 'DSEE',
    });
    assert.strictEqual(regPending.status, 202);

    // Simulate Vercel Serverless cold start (wipes USER_ID_NUMBERS in-memory cache!)
    UserModel._resetIdNumberCache();

    // Pending tab (GET /api/auth/pending) MUST immediately return EMP-2026-10 from Auth user_metadata!
    const pendingAfterColdStart = await request('GET', '/api/auth/pending', null, secHdr);
    assert.strictEqual(pendingAfterColdStart.status, 200);
    const pendingAna = pendingAfterColdStart.body.pendingRegistrations.find((u) => u.email === newFacultyEmail);
    assert(pendingAna, 'Ana must appear in GET /api/auth/pending');
    assert.strictEqual(
      pendingAna.idNumber,
      newFacultyIdNum,
      `BUG #1: idNumber disappeared after cold start in GET /api/auth/pending (got '${pendingAna.idNumber}')`
    );

    // Clear cache again and check GET /api/auth/users/:id (Edit modal fetch)
    UserModel._resetIdNumberCache();
    const singleAfterColdStart = await request('GET', `/api/auth/users/${pendingAna.id}`, null, secHdr);
    assert.strictEqual(singleAfterColdStart.status, 200);
    assert.strictEqual(
      singleAfterColdStart.body.user.idNumber,
      newFacultyIdNum,
      'BUG #1: GET /api/auth/users/:id must hydrate idNumber from Auth user_metadata after cold start'
    );
    console.log('PASS Bug #1: idNumber survives serverless cold starts via Supabase Auth user_metadata fallback.');

    // =========================================================================
    // BUG #2: Pending_Verification must NOT leak into GET /api/auth/users as Deactivated,
    //         and editing a pending user with active: false must preserve Pending_Verification!
    // =========================================================================
    const defaultUsersDir = await request('GET', '/api/auth/users', null, secHdr);
    assert.strictEqual(defaultUsersDir.status, 200);
    assert(
      !defaultUsersDir.body.users.some((u) => u.email === newFacultyEmail),
      'BUG #2A: Pending_Verification account must NOT appear in default GET /api/auth/users'
    );

    const inactiveUsersDir = await request('GET', '/api/auth/users?status=inactive', null, secHdr);
    assert.strictEqual(inactiveUsersDir.status, 200);
    assert(
      !inactiveUsersDir.body.users.some((u) => u.email === newFacultyEmail),
      'BUG #2A: Pending_Verification account must NOT appear under status=inactive'
    );

    // Explicitly requesting status=pending or includePending=true still works
    const explicitPendingDir = await request('GET', '/api/auth/users?status=pending', null, secHdr);
    assert.strictEqual(explicitPendingDir.status, 200);
    assert(explicitPendingDir.body.users.some((u) => u.email === newFacultyEmail));

    // Editing a pending user from the modal (sending active: false without accountStatus)
    // via POST /api/auth/users (saveUserAccount) AND PUT /api/auth/users/:id (updateUserAccount)
    const editPendingPost = await request(
      'POST',
      '/api/auth/users',
      {
        id: pendingAna.id,
        name: 'Prof. Ana M. Tester',
        email: newFacultyEmail,
        role: 'faculty',
        origin: 'CESS',
        department: 'DSEE',
        active: false,
      },
      secHdr
    );
    assert.strictEqual(editPendingPost.status, 201);
    assert.strictEqual(
      editPendingPost.body.user.account_status,
      'Pending_Verification',
      'BUG #2B: saveUserAccount with active:false must NOT overwrite Pending_Verification to Inactive'
    );

    const editPendingPut = await request(
      'PUT',
      `/api/auth/users/${pendingAna.id}`,
      {
        department: 'DSSH',
        active: false,
      },
      secHdr
    );
    assert.strictEqual(editPendingPut.status, 200);
    assert.strictEqual(
      editPendingPut.body.user.account_status,
      'Pending_Verification',
      'BUG #2B: updateUserAccount with active:false must NOT overwrite Pending_Verification to Inactive'
    );

    // Ana must STILL be in GET /api/auth/pending and approve cleanly!
    const stillPending = await request('GET', '/api/auth/pending', null, secHdr);
    assert(stillPending.body.pendingRegistrations.some((u) => u.id === pendingAna.id));

    const approveAna = await request(
      'POST',
      `/api/auth/pending/${pendingAna.id}/approve`,
      { role: 'faculty', department: 'DSSH', origin: 'CESS' },
      secHdr
    );
    assert.strictEqual(approveAna.status, 200);

    // Now after approval, wipe cache again and verify GET /api/auth/users shows Ana Active WITH idNumber!
    UserModel._resetIdNumberCache();
    const usersAfterApprove = await request('GET', '/api/auth/users', null, secHdr);
    const activeAna = usersAfterApprove.body.users.find((u) => u.id === pendingAna.id);
    assert(activeAna && activeAna.active === true && activeAna.idNumber === newFacultyIdNum);
    console.log('PASS Bug #2: Pending accounts stay out of Active User Directory and preserve Pending_Verification on edit.');

    // =========================================================================
    // BUG #3: Account Enumeration Protection on Registration & Forgot Password
    // =========================================================================
    // Create one Pending and one Inactive account to compare all 4 states
    const pending2Email = 'pending2.enum@msunaawan.edu.ph';
    const regNewUnlisted = await request('POST', '/api/auth/register', {
      name: 'Pending Two',
      email: pending2Email,
      password: 'PendingTwo2026',
    });

    const inactiveEmail = 'inactive.enum@msunaawan.edu.ph';
    await request('POST', '/api/auth/register', {
      name: 'Inactive Enum',
      email: inactiveEmail,
      password: 'InactiveEnum2026',
    });
    const inactivePending = (await request('GET', '/api/auth/pending', null, secHdr))
      .body.pendingRegistrations.find((u) => u.email === inactiveEmail);
    await request('POST', `/api/auth/pending/${inactivePending.id}/reject`, { reason: 'Unverified' }, secHdr);

    // Compare POST /api/auth/register responses across ALL 4 states:
    const regExistingActive = await request('POST', '/api/auth/register', {
      name: 'Attacker Probe',
      email: newFacultyEmail,
      password: 'ProbePassword2026',
    });
    const regExistingPending = await request('POST', '/api/auth/register', {
      name: 'Attacker Probe',
      email: pending2Email,
      password: 'ProbePassword2026',
    });
    const regExistingInactive = await request('POST', '/api/auth/register', {
      name: 'Attacker Probe',
      email: inactiveEmail,
      password: 'ProbePassword2026',
    });

    for (const [label, res] of [
      ['new unlisted', regNewUnlisted],
      ['existing active', regExistingActive],
      ['existing pending', regExistingPending],
    ]) {
      assert.strictEqual(res.status, 202, `Register (${label}) must return uniform 202, got ${res.status}`);
      assert.deepStrictEqual(
        res.body,
        regNewUnlisted.body,
        `Register (${label}) response must match brand-new registration byte-for-byte to prevent enumeration`
      );
    }

    // Previously rejected/deactivated account receives clear 409 ACCOUNT_INACTIVE instead of silent fake 202
    assert.strictEqual(regExistingInactive.status, 409, `Register (existing inactive) must return 409, got ${regExistingInactive.status}`);
    assert.strictEqual(regExistingInactive.body.code, 'ACCOUNT_INACTIVE');

    // Verify existing active password was NOT overwritten & inactive account stayed Inactive
    const anaSignIn = await request('POST', '/api/auth/login', {
      email: newFacultyEmail,
      password: newFacultyPass,
    });
    assert.strictEqual(anaSignIn.status, 200, 'Active user password must remain intact after duplicate register probe');

    const inactiveCheck = await UserModel.findByEmail(inactiveEmail);
    assert.strictEqual(inactiveCheck.account_status, 'Inactive', 'Rejected user must stay Inactive');

    // Compare POST /api/auth/forgot-password across ALL 4 states:
    sentResetEmails.length = 0;
    const fpUnregistered = await request('POST', '/api/auth/forgot-password', {
      email: 'nobody.here@msunaawan.edu.ph',
    });
    const fpPending = await request('POST', '/api/auth/forgot-password', { email: pending2Email });
    const fpInactive = await request('POST', '/api/auth/forgot-password', { email: inactiveEmail });
    const fpActive = await request('POST', '/api/auth/forgot-password', { email: newFacultyEmail });

    for (const [label, res] of [
      ['unregistered', fpUnregistered],
      ['pending', fpPending],
      ['inactive', fpInactive],
      ['active', fpActive],
    ]) {
      assert.strictEqual(res.status, 200, `Forgot-password (${label}) must return uniform 200, got ${res.status}`);
      assert.strictEqual(res.body.success, true);
      assert.strictEqual(
        res.body.message,
        fpActive.body.message,
        `Forgot-password (${label}) message must be identical to active account to prevent enumeration`
      );
      assert.strictEqual(res.body.code, undefined, 'Production must never leak raw OTP in HTTP body');
      assert.strictEqual(res.body.resetToken, undefined, 'Production must never leak raw resetToken in HTTP body');
    }

    assert.strictEqual(sentResetEmails.length, 1, 'OTP email must ONLY be dispatched for the active account');
    assert.strictEqual(sentResetEmails[0].to, newFacultyEmail);
    console.log('PASS Bug #3: Account enumeration eliminated on both registration and forgot-password.');

    console.log('\n✅ ALL TESTER BUGS #1, #2, AND #3 REGRESSION TESTS PASSED!');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    supabase.from = origFrom;
    Object.assign(supabase.auth.admin, origAdmin);
    supabase.createAuthClient = origCreateAuthClient;
    EmailService.sendRegistrationQueuedEmail = origSendQueued;
    EmailService.sendAccountActivatedEmail = origSendActivated;
    EmailService.sendPasswordResetEmail = origSendReset;
    EmailService.sendPasswordChangedAlert = origSendChanged;
    SessionModel._resetClient();
    UserModel._resetIdNumberCache();
    MasterlistModel._resetFallbackStore();
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

runTests().catch((err) => {
  console.error('❌ TESTER BUGS #1-#3 REGRESSION SUITE FAILED:', err);
  process.exit(1);
});
