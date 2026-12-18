/**
 * Isolated Mock Regression Suite: Self-Registration -> Secretary Approval -> Sign-In
 *
 * Uses isolated in-memory mocks only — NEVER connects to live Supabase.
 * Verifies:
 *  1. POST /api/auth/register rejects missing, whitespace, or <8 char passwords (400).
 *  2. Self-registration queues unwhitelisted user in Pending_Verification with their chosen password.
 *  3. Pending user attempting POST /api/auth/login is rejected with 403 ("pending verification").
 *  4. Secretary approval (POST /api/auth/pending/:id/approve) without a password preserves the
 *     user's registered Supabase Auth password (NEVER overwrites with <prefix>123 / student123).
 *  5. Approved user signs in via POST /api/auth/login in production mode with their original password (200)
 *     while fallback/demo passwords are rejected (401).
 *  6. Subsequent Secretary edits (PUT /api/auth/users/:id, POST /api/auth/users) without password
 *     also preserve the user's password.
 *  7. Deactivated/rejected users (account_status='Inactive', is_whitelisted=false) receive the
 *     "deactivated" 403 message (not "pending verification") on login & forgot-password.
 *  8. Auth lookup handles >200 users via pagination without duplicate-user creation crashes.
 *  9. UserModel.findByEmail escapes SQL ILIKE wildcards (`_`, `%`, `\`).
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://placeholder.invalid';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'placeholder-anon-key';

const supabase = require('../config/database');
const UserModel = require('../models/userModel');
const SessionModel = require('../models/sessionModel');
const EmailService = require('../services/emailService');
const { provisionVerifiedUser } = require('../services/authService');
const app = require('../server');

function createMockSessionClient() {
  const rows = [];
  return {
    _rows: rows,
    from() {
      const state = { op: null, payload: null, filters: [], gtFilters: [] };
      const matches = (row) => {
        for (const [k, v] of state.filters) {
          if (row[k] !== v) return false;
        }
        for (const [k, v] of state.gtFilters) {
          if (!(new Date(row[k]).getTime() > new Date(v).getTime())) return false;
        }
        return true;
      };
      const execute = async (singleMode = null) => {
        if (state.op === 'insert') {
          const items = Array.isArray(state.payload) ? state.payload : [state.payload];
          const inserted = items.map((item) => {
            const copy = { ...item };
            rows.push(copy);
            return copy;
          });
          return { data: singleMode === 'single' ? inserted[0] : inserted, error: null };
        }
        if (state.op === 'update') {
          const updated = [];
          for (const row of rows) {
            if (matches(row)) {
              Object.assign(row, state.payload);
              updated.push({ ...row });
            }
          }
          if (singleMode === 'maybeSingle') return { data: updated[0] || null, error: null };
          return { data: updated, error: null };
        }
        const found = rows.filter(matches).map((r) => ({ ...r }));
        if (singleMode === 'maybeSingle') return { data: found[0] || null, error: null };
        return { data: found, error: null };
      };
      const builder = {
        insert(p) { state.op = 'insert'; state.payload = p; return builder; },
        update(p) { state.op = 'update'; state.payload = p; return builder; },
        select() { if (!state.op) state.op = 'select'; return builder; },
        eq(k, v) { state.filters.push([k, v]); return builder; },
        gt(k, v) { state.gtFilters.push([k, v]); return builder; },
        single() { return execute('single'); },
        maybeSingle() { return execute('maybeSingle'); },
        then(res, rej) { return execute(null).then(res, rej); },
      };
      return builder;
    },
  };
}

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

async function runTests() {
  const origEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ALLOW_DEMO_AUTH: process.env.ALLOW_DEMO_AUTH,
    ALLOW_HEADER_AUTH: process.env.ALLOW_HEADER_AUTH,
  };
  const origFrom = supabase.from;
  const origCreateAuthClient = supabase.createAuthClient;
  const origAdminCreateUser = supabase.auth.admin.createUser;
  const origAdminUpdateUserById = supabase.auth.admin.updateUserById;
  const origAdminGetUserById = supabase.auth.admin.getUserById;
  const origAdminListUsers = supabase.auth.admin.listUsers;
  const origSendQueued = EmailService.sendRegistrationQueuedEmail;
  const origSendActivated = EmailService.sendAccountActivatedEmail;

  // In-memory Supabase Auth & DB tables
  const authUsers = new Map(); // id -> { id, email, password, email_confirmed_at, user_metadata }
  const dbUsers = new Map(); // id -> raw "User" row
  const dbUserRoles = new Map(); // user_id -> role_name
  const dbUserOffices = new Map(); // user_id -> office_name
  const updateCalls = [];
  let lastIlikeArg = null;

  const ROLE_IDS = {
    Student: 1,
    CESS_Faculty: 2,
    IDS_Faculty: 3,
    Dept_Chairperson: 4,
    College_Dean: 5,
    College_Secretary_Admin: 6,
  };
  const ROLE_BY_ID = Object.fromEntries(Object.entries(ROLE_IDS).map(([k, v]) => [v, k]));

  const OFFICE_IDS = {
    'College Secretary': 1,
    'Department Chairperson': 2,
    'College Dean': 3,
  };
  const OFFICE_BY_ID = Object.fromEntries(Object.entries(OFFICE_IDS).map(([k, v]) => [v, k]));

  const toUserSelectRow = (row) => {
    if (!row) return null;
    const roleName = dbUserRoles.get(row.user_id) || 'Student';
    const officeName = dbUserOffices.get(row.user_id);
    return {
      ...row,
      user_role: [{ role_id: ROLE_IDS[roleName] || 1, role: { role_id: ROLE_IDS[roleName] || 1, role_name: roleName } }],
      user_office: officeName
        ? [{ office_id: OFFICE_IDS[officeName] || 1, office: { office_id: OFFICE_IDS[officeName] || 1, office_name: officeName, office_type: 'Internal' } }]
        : [],
    };
  };

  // Seed an active College Secretary account for approvals
  const secretaryId = crypto.randomUUID();
  const secretaryEmail = 'secretary@msunaawan.edu.ph';
  const secretaryPassword = 'SecStrongPassword#2026!';
  authUsers.set(secretaryId, {
    id: secretaryId,
    email: secretaryEmail,
    password: secretaryPassword,
    email_confirmed_at: new Date().toISOString(),
    user_metadata: { name: 'Ms. Carmela Ortiz', role: 'secretary', department: 'CESS' },
  });
  dbUsers.set(secretaryId, {
    user_id: secretaryId,
    university_email: secretaryEmail,
    first_name: 'Ms. Carmela',
    last_name: 'Ortiz',
    department_or_office: 'CESS',
    account_status: 'Active',
    is_whitelisted: true,
    created_at: new Date().toISOString(),
  });
  dbUserRoles.set(secretaryId, 'College_Secretary_Admin');
  dbUserOffices.set(secretaryId, 'College Secretary');

  // Mock Supabase Admin Auth methods
  supabase.auth.admin.getUserById = async (id) => {
    const u = authUsers.get(id);
    if (!u) return { data: { user: null }, error: { message: 'User not found' } };
    return { data: { user: { ...u } }, error: null };
  };

  supabase.auth.admin.listUsers = async ({ page = 1, perPage = 200 } = {}) => {
    const all = Array.from(authUsers.values()).map((u) => ({ ...u }));
    const start = (page - 1) * perPage;
    const slice = all.slice(start, start + perPage);
    return {
      data: {
        users: slice,
        nextPage: start + perPage < all.length ? page + 1 : null,
      },
      error: null,
    };
  };

  supabase.auth.admin.createUser = async ({ email, password, email_confirm, user_metadata }) => {
    const clean = String(email).trim().toLowerCase();
    for (const existing of authUsers.values()) {
      if (existing.email.toLowerCase() === clean) {
        return { data: null, error: { message: 'A user with this email address has already been registered' } };
      }
    }
    const id = crypto.randomUUID();
    const record = {
      id,
      email: clean,
      password,
      email_confirmed_at: email_confirm ? new Date().toISOString() : null,
      user_metadata: user_metadata || {},
    };
    authUsers.set(id, record);
    return { data: { user: { ...record } }, error: null };
  };

  supabase.auth.admin.updateUserById = async (id, payload) => {
    updateCalls.push({ id, payload: { ...payload } });
    const existing = authUsers.get(id);
    if (!existing) return { data: null, error: { message: 'User not found' } };
    if (payload.email !== undefined) existing.email = payload.email;
    if (payload.password !== undefined) existing.password = payload.password;
    if (payload.email_confirm) existing.email_confirmed_at = new Date().toISOString();
    if (payload.user_metadata) existing.user_metadata = { ...existing.user_metadata, ...payload.user_metadata };
    return { data: { user: { ...existing } }, error: null };
  };

  // Mock isolated auth client for signInWithPassword
  supabase.createAuthClient = () => ({
    auth: {
      signInWithPassword: async ({ email, password }) => {
        const clean = String(email).trim().toLowerCase();
        const found = Array.from(authUsers.values()).find((u) => u.email.toLowerCase() === clean);
        if (!found || found.password !== password) {
          return { data: { user: null }, error: { message: 'Invalid login credentials' } };
        }
        return { data: { user: { id: found.id, email: found.email } }, error: null };
      },
    },
  });

  // Mock DB tables (`User`, `role`, `office`, `user_role`, `user_office`)
  let simulateMissingUserIdNumberColumn = null; // null | 'PGRST204' | '42703'
  supabase.from = (table) => {
    const state = { op: 'select', payload: null, eqs: [], ilikes: [] };
    const exec = async (singleMode = null) => {
      if (table === 'User') {
        if (state.op === 'upsert') {
          if (simulateMissingUserIdNumberColumn && Object.prototype.hasOwnProperty.call(state.payload, 'id_number')) {
            return {
              data: null,
              error:
                simulateMissingUserIdNumberColumn === 'PGRST204'
                  ? { code: 'PGRST204', message: "Could not find the 'id_number' column of 'User' in the schema cache" }
                  : { code: '42703', message: 'column "id_number" of relation "User" does not exist' },
            };
          }
          const row = { created_at: new Date().toISOString(), ...dbUsers.get(state.payload.user_id), ...state.payload };
          dbUsers.set(row.user_id, row);
          return { data: row, error: null };
        }
        if (state.op === 'update') {
          for (const [k, v] of state.eqs) {
            if (k === 'user_id' && dbUsers.has(v)) {
              Object.assign(dbUsers.get(v), state.payload);
            }
          }
          return { data: [], error: null };
        }
        let items = Array.from(dbUsers.values());
        for (const [k, v] of state.eqs) {
          items = items.filter((r) => r[k] === v);
        }
        for (const [k, pattern] of state.ilikes) {
          lastIlikeArg = pattern;
          // Evaluate escaped ILIKE pattern accurately
          let regexStr = '^';
          for (let i = 0; i < pattern.length; i += 1) {
            const ch = pattern[i];
            if (ch === '\\' && i + 1 < pattern.length) {
              regexStr += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              i += 1;
            } else if (ch === '%') {
              regexStr += '.*';
            } else if (ch === '_') {
              regexStr += '.';
            } else {
              regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            }
          }
          regexStr += '$';
          const re = new RegExp(regexStr, 'i');
          items = items.filter((r) => re.test(String(r[k] || '')));
        }
        const rows = items.map(toUserSelectRow);
        if (singleMode === 'maybeSingle') {
          if (rows.length > 1) {
            return { data: null, error: { message: 'JSON object requested, multiple rows returned' } };
          }
          return { data: rows[0] || null, error: null };
        }
        return { data: rows, error: null };
      }

      if (table === 'role') {
        const eqName = state.eqs.find(([k]) => k === 'role_name')?.[1];
        const id = ROLE_IDS[eqName] || null;
        return { data: id ? { role_id: id } : null, error: null };
      }

      if (table === 'office') {
        const eqName = state.eqs.find(([k]) => k === 'office_name')?.[1];
        const id = OFFICE_IDS[eqName] || null;
        return { data: id ? { office_id: id } : null, error: null };
      }

      if (table === 'user_role') {
        if (state.op === 'delete') {
          const uid = state.eqs.find(([k]) => k === 'user_id')?.[1];
          if (uid) dbUserRoles.delete(uid);
          return { data: null, error: null };
        }
        if (state.op === 'insert') {
          dbUserRoles.set(state.payload.user_id, ROLE_BY_ID[state.payload.role_id] || 'Student');
          return { data: state.payload, error: null };
        }
      }

      if (table === 'user_office') {
        if (state.op === 'delete') {
          const uid = state.eqs.find(([k]) => k === 'user_id')?.[1];
          if (uid) dbUserOffices.delete(uid);
          return { data: null, error: null };
        }
        if (state.op === 'insert') {
          dbUserOffices.set(state.payload.user_id, OFFICE_BY_ID[state.payload.office_id]);
          return { data: state.payload, error: null };
        }
      }

      return { data: [], error: null };
    };

    const builder = {
      select() { return builder; },
      upsert(p) { state.op = 'upsert'; state.payload = p; return builder; },
      insert(p) { state.op = 'insert'; state.payload = p; return builder; },
      update(p) { state.op = 'update'; state.payload = p; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(k, v) { state.eqs.push([k, v]); return builder; },
      ilike(k, v) { state.ilikes.push([k, v]); return builder; },
      order() { return builder; },
      maybeSingle() { return exec('maybeSingle'); },
      single() { return exec('single'); },
      then(res, rej) { return exec(null).then(res, rej); },
    };
    return builder;
  };

  EmailService.sendRegistrationQueuedEmail = async () => ({ success: true });
  EmailService.sendAccountActivatedEmail = async () => ({ success: true });

  const mockSessionDb = createMockSessionClient();
  SessionModel._setClient(mockSessionDb);

  let server;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_DEMO_AUTH;
    delete process.env.ALLOW_HEADER_AUTH;

    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    const request = createJsonRequester(port);

    // Sign in as Secretary to get a real Bearer session token (production mode)
    const secLogin = await request('POST', '/api/auth/login', {
      email: secretaryEmail,
      password: secretaryPassword,
    });
    assert.strictEqual(secLogin.status, 200, `Secretary login must succeed: ${JSON.stringify(secLogin.body)}`);
    const secAuthHeader = { Authorization: `Bearer ${secLogin.body.token}` };

    // 1. Registration rejects missing / whitespace / <8-char passwords (400)
    for (const badPwd of [undefined, '', '   ', 'short7']) {
      const badReg = await request('POST', '/api/auth/register', {
        name: 'Bad Password User',
        email: 'badpwd@msunaawan.edu.ph',
        password: badPwd,
        requestedRole: 'student',
        department: 'BSEd English',
      });
      assert.strictEqual(badReg.status, 400, `Expected 400 for invalid password (${JSON.stringify(badPwd)}), got ${badReg.status}`);
    }
    console.log('PASS 1: Registration rejects missing, whitespace, and <8-character passwords (400).');

    // 2. Self-register with user-chosen password and institutional ID number
    const userEmail = 'hazel_tester@msunaawan.edu.ph';
    const userChosenPassword = 'HazelMyRealPassword#2026!';
    const userIdNumber = '2026-0142';
    const regRes = await request('POST', '/api/auth/register', {
      name: 'Hazel Tester',
      email: userEmail,
      password: userChosenPassword,
      idNumber: userIdNumber,
      requestedRole: 'student',
      origin: 'CESS',
      department: 'BSEd English',
    });
    assert.strictEqual(regRes.status, 202, `Expected 202 pending registration, got ${regRes.status}: ${JSON.stringify(regRes.body)}`);
    assert.strictEqual(regRes.body.status, 'pending');
    assert.strictEqual(regRes.body.pending, undefined, 'Public registration response must not leak internal pending record');

    // Verify pending user appears in GET /api/auth/pending with idNumber, and NOT in GET /api/auth/users by default
    const pendingListRes = await request('GET', '/api/auth/pending', null, secAuthHeader);
    assert.strictEqual(pendingListRes.status, 200);
    const pendingRecord = pendingListRes.body.pendingRegistrations.find((u) => u.email === userEmail);
    assert(pendingRecord, 'Newly registered user must appear in GET /api/auth/pending');
    assert.strictEqual(pendingRecord.idNumber, userIdNumber, 'Pending registration must persist idNumber');
    const pendingUserId = pendingRecord.id;
    assert.strictEqual(authUsers.get(pendingUserId).password, userChosenPassword);
    assert.strictEqual(authUsers.get(pendingUserId).user_metadata.idNumber, userIdNumber);

    const activeDirBeforeApprove = await request('GET', '/api/auth/users', null, secAuthHeader);
    assert.strictEqual(activeDirBeforeApprove.status, 200);
    assert(
      !activeDirBeforeApprove.body.users.some((u) => u.id === pendingUserId),
      'Pending_Verification user must NOT appear in default GET /api/auth/users Active User Directory'
    );
    console.log('PASS 2: Self-registration queues pending account with user-chosen password and idNumber (hidden from Active User Directory).');

    // 3. Attempting to sign in while pending returns clear 403 pending message
    const pendingLogin = await request('POST', '/api/auth/login', {
      email: userEmail,
      password: userChosenPassword,
    });
    assert.strictEqual(pendingLogin.status, 403);
    assert(
      pendingLogin.body.error.toLowerCase().includes('pending verification'),
      `Expected pending verification error, got: ${pendingLogin.body.error}`
    );
    console.log('PASS 3: Pending user sign-in blocked cleanly with 403 pending verification message.');

    // 4. Secretary approves pending registration WITHOUT passing a password
    updateCalls.length = 0;
    const approveRes = await request(
      'POST',
      `/api/auth/pending/${pendingUserId}/approve`,
      { role: 'student', department: 'BSEd English', origin: 'CESS' },
      secAuthHeader
    );
    assert.strictEqual(approveRes.status, 200, `Approval must succeed: ${JSON.stringify(approveRes.body)}`);
    assert.strictEqual(approveRes.body.user.account_status, 'Active');
    assert.strictEqual(approveRes.body.user.is_whitelisted, true);
    assert.strictEqual(approveRes.body.user.active, true);
    assert.strictEqual(approveRes.body.user.idNumber, userIdNumber, 'Approval must preserve registered idNumber');

    // Verify idNumber is exposed on GET /api/auth/users, /api/auth/directory, and searchable on /api/auth/whitelist
    const dirRes = await request('GET', '/api/auth/directory', null, secAuthHeader);
    assert.strictEqual(dirRes.status, 200);
    const dirHazel = dirRes.body.users.find((u) => u.id === pendingUserId);
    assert(dirHazel && dirHazel.idNumber === userIdNumber, 'GET /api/auth/directory must include idNumber');

    const wlSearch = await request('GET', `/api/auth/whitelist?search=${encodeURIComponent(userIdNumber)}`, null, secAuthHeader);
    assert.strictEqual(wlSearch.status, 200);
    assert(wlSearch.body.whitelist.some((u) => u.id === pendingUserId && u.idNumber === userIdNumber), 'Whitelist search must match idNumber');

    assert.strictEqual(updateCalls.length, 1, 'updateUserById must be invoked once during approval');
    assert.strictEqual(
      Object.prototype.hasOwnProperty.call(updateCalls[0].payload, 'password'),
      false,
      'BUG: approval must NEVER pass a password field to updateUserById when overrides.password is omitted'
    );
    assert.strictEqual(
      authUsers.get(pendingUserId).password,
      userChosenPassword,
      'User chosen registration password must remain intact in Supabase Auth after approval'
    );
    console.log('PASS 4: Secretary approval preserves the user-chosen password (no overwrite).');

    // 5. Approved user signs in in production mode with their ORIGINAL password -> 200 OK
    const postApproveLogin = await request('POST', '/api/auth/login', {
      email: userEmail,
      password: userChosenPassword,
      rememberMe: true,
    });
    assert.strictEqual(
      postApproveLogin.status,
      200,
      `Approved user must sign in with their registered password, got ${postApproveLogin.status}: ${JSON.stringify(postApproveLogin.body)}`
    );
    assert.strictEqual(postApproveLogin.body.verified, true);
    assert(postApproveLogin.body.token && postApproveLogin.body.token.startsWith('sess_'));
    assert.strictEqual(postApproveLogin.body.user.active, true);

    // Fallback role/prefix passwords must be REJECTED (401)
    for (const fallbackPwd of ['student123', 'hazel_tester123', 'hazeltester123']) {
      const badLogin = await request('POST', '/api/auth/login', {
        email: userEmail,
        password: fallbackPwd,
      });
      assert.strictEqual(badLogin.status, 401, `Fallback password '${fallbackPwd}' must be rejected with 401`);
    }
    console.log('PASS 5: Approved user signs in with original password (200) while demo/role passwords fail (401).');

    // 6. Secretary edits user department/role without password -> password STILL preserved!
    updateCalls.length = 0;
    const editRes = await request(
      'PUT',
      `/api/auth/users/${pendingUserId}`,
      { department: 'BSEd Mathematics', role: 'student' },
      secAuthHeader
    );
    assert.strictEqual(editRes.status, 200);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(updateCalls[0].payload, 'password'), false);

    const postEditLogin = await request('POST', '/api/auth/login', {
      email: userEmail,
      password: userChosenPassword,
    });
    assert.strictEqual(postEditLogin.status, 200, 'User must still sign in with original password after Secretary edit');
    console.log('PASS 6: Secretary user edits preserve existing user password.');

    // 7. Deactivated / rejected user gets "deactivated" 403 message (not "pending verification")
    const deactivateRes = await request(
      'PATCH',
      `/api/auth/users/${pendingUserId}/status`,
      { active: false, reason: 'Graduated' },
      secAuthHeader
    );
    assert.strictEqual(deactivateRes.status, 200);

    const inactiveLogin = await request('POST', '/api/auth/login', {
      email: userEmail,
      password: userChosenPassword,
    });
    assert.strictEqual(inactiveLogin.status, 403);
    assert(
      inactiveLogin.body.error.toLowerCase().includes('deactivated'),
      `Deactivated user must receive deactivated error, got: ${inactiveLogin.body.error}`
    );

    const inactiveReset = await request('POST', '/api/auth/forgot-password', { email: userEmail });
    assert.strictEqual(inactiveReset.status, 200, 'Forgot-password must return uniform 200 to prevent account enumeration');
    assert.strictEqual(inactiveReset.body.success, true);
    assert.strictEqual(inactiveReset.body.code, undefined, 'Deactivated account must not receive an OTP code');
    console.log('PASS 7: Deactivated accounts receive accurate deactivated 403 on login and non-enumerating 200 on forgot-password.');

    // 8. Paginated lookup (>200 Supabase Auth users) finds user on page 2 without creating duplicate
    for (let i = 1; i <= 205; i += 1) {
      const dummyId = crypto.randomUUID();
      authUsers.set(dummyId, {
        id: dummyId,
        email: `bulkuser${i}@msunaawan.edu.ph`,
        password: `BulkSecret#${i}!`,
        email_confirmed_at: new Date().toISOString(),
        user_metadata: {},
      });
    }
    const page2Email = 'bulkuser205@msunaawan.edu.ph';
    const page2AuthBefore = Array.from(authUsers.values()).find((u) => u.email === page2Email);
    const provisionedPage2 = await provisionVerifiedUser({
      email: page2Email,
      name: 'Bulk User 205',
      role: 'student',
      origin: 'CESS',
      department: 'BSEd Science',
      accountStatus: 'Active',
      isWhitelisted: true,
    });
    assert.strictEqual(provisionedPage2.id, page2AuthBefore.id, 'Must reuse existing page-2 Auth user ID');
    assert.strictEqual(
      authUsers.get(page2AuthBefore.id).password,
      'BulkSecret#205!',
      'Page-2 Auth user password must be preserved when no password override is supplied'
    );
    console.log('PASS 8: Paginated Auth lookup (>200 users) reuses existing Auth account & preserves password.');

    // 9. UserModel.findByEmail escapes `_` wildcard so underscore emails never collide with dot emails
    const dotUserId = crypto.randomUUID();
    dbUsers.set(dotUserId, {
      user_id: dotUserId,
      university_email: 'hazel.tester@msunaawan.edu.ph',
      first_name: 'Hazel',
      last_name: 'Dot',
      department_or_office: 'CESS',
      account_status: 'Active',
      is_whitelisted: true,
      created_at: new Date().toISOString(),
    });
    dbUserRoles.set(dotUserId, 'Student');

    const exactUnderscore = await UserModel.findByEmail('hazel_tester@msunaawan.edu.ph');
    assert(exactUnderscore && exactUnderscore.id === pendingUserId, 'Must match exact underscore email without colliding with dot email');
    assert.strictEqual(lastIlikeArg, 'hazel\\_tester@msunaawan.edu.ph', 'Underscore wildcard must be escaped in ILIKE query');
    console.log('PASS 9: UserModel.findByEmail escapes SQL ILIKE wildcards without email collisions.');

    // 10. Pre-migration fallback (PGRST204 / 42703) + Whitelist import with idNumber
    for (const errCode of ['PGRST204', '42703']) {
      simulateMissingUserIdNumberColumn = errCode;
      const wlEmail = `wl.${errCode.toLowerCase()}@msunaawan.edu.ph`;
      const wlIdNum = `FAC-${errCode}`;
      const importRes = await request(
        'POST',
        '/api/auth/whitelist/import',
        {
          entries: [
            {
              idNumber: wlIdNum,
              name: `Fallback User ${errCode}`,
              email: wlEmail,
              role: 'faculty',
              origin: 'CESS',
              department: 'Secondary Education',
            },
          ],
          term: 'AY 2026-2027',
        },
        secAuthHeader
      );
      assert.strictEqual(importRes.status, 201, `Whitelist import must succeed under ${errCode} fallback: ${JSON.stringify(importRes.body)}`);
      assert.strictEqual(importRes.body.entries[0].idNumber, wlIdNum, `Imported user must preserve idNumber under ${errCode} fallback`);
    }
    simulateMissingUserIdNumberColumn = null;
    console.log('PASS 10: Whitelist import & idNumber fallback succeed cleanly under PGRST204 and 42703.');

    console.log('\n✅ ALL 10 REGISTER -> APPROVE -> SIGN-IN & ID NUMBER REGRESSION TESTS PASSED!');
  } finally {
    UserModel._resetIdNumberCache();
    if (server) await new Promise((resolve) => server.close(resolve));
    SessionModel._resetClient();
    supabase.from = origFrom;
    supabase.createAuthClient = origCreateAuthClient;
    supabase.auth.admin.createUser = origAdminCreateUser;
    supabase.auth.admin.updateUserById = origAdminUpdateUserById;
    supabase.auth.admin.getUserById = origAdminGetUserById;
    supabase.auth.admin.listUsers = origAdminListUsers;
    EmailService.sendRegistrationQueuedEmail = origSendQueued;
    EmailService.sendAccountActivatedEmail = origSendActivated;
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

runTests().catch((err) => {
  console.error('❌ REGISTER -> APPROVE -> SIGN-IN TEST FAILED:', err);
  process.exit(1);
});
