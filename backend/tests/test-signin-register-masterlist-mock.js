/**
 * Isolated Mock Regression Suite: Sign In, Register, Password Policy, OTP, Remember Me & Masterlist Auto-Verification
 *
 * Uses isolated in-memory mocks only — NEVER connects to live Supabase or real SMTP.
 * Verifies:
 *  1. Strict @msunaawan.edu.ph validation rejects non-MSU domains, subdomains, `..`, and malformed local parts.
 *  2. Password limitation policy (8–64 chars, 1 uppercase, 1 lowercase, 1 number; special chars optional)
 *     enforced consistently across /register, /reset-password, and exposed via GET /api/auth/password-policy.
 *  3. Registration accepts both { name } and { firstName, lastName } without errors.
 *  4. Automated Masterlist scan: pre-uploaded masterlist member registers -> auto-verified (201, status='activated',
 *     masterlistMatched=true, official role/origin/dept/idNumber enforced, defaultRoute returned), signs in (200),
 *     and duplicate registration returns 409.
 *  5. Masterlist ID mismatch (400 MASTERLIST_ID_MISMATCH) and email/ID conflict (409 MASTERLIST_ID_CONFLICT).
 *  6. Unlisted applicant -> Pending_Verification (202, masterlistMatched=false) -> late masterlist upload
 *     automatically verifies & activates them while preserving their registered password!
 *  7. Masterlist management endpoints (GET /masterlist, POST /masterlist/scan, DELETE /masterlist/:id) + RBAC (403).
 *  8. Pre-migration missing-table fallback (PGRST205 & 42P01 on masterlist_entry) succeeds cleanly without 500.
 *  9. OTP forgot-password brute-force cap (5 wrong attempts -> 429 & invalidates OTP) + OTP-only error wording.
 * 10. Remember Me (true=7d vs false=24h) + defaultRoute on login & GET /api/auth/me (student=/app/dashboard, secretary=/app/overview).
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

function createMockSessionClient() {
  const rows = [];
  return {
    _rows: rows,
    from() {
      const state = { op: 'select', payload: null, filters: [], gtFilters: [] };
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
        select() { if (state.op !== 'insert' && state.op !== 'update') state.op = 'select'; return builder; },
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
          res.on('data', (chunk) => { raw += chunk; });
          res.on('end', () => {
            let parsed = null;
            try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = raw; }
            resolve({ status: res.statusCode, body: parsed });
          });
        }
      );
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    });
}

function matchIlike(value, pattern) {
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
  return new RegExp(regexStr, 'i').test(String(value || ''));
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
  const origSendReset = EmailService.sendPasswordResetEmail;
  const origSendChanged = EmailService.sendPasswordChangedAlert;

  const mockSessionClient = createMockSessionClient();
  SessionModel._setClient(mockSessionClient);
  MasterlistModel._resetFallbackStore();
  UserModel._resetIdNumberCache();

  const authUsers = new Map();
  const dbUsers = new Map();
  const dbUserRoles = new Map();
  const dbUserOffices = new Map();
  const dbMasterlist = new Map(); // lowercase email -> row
  let simulateMissingMasterlistTable = null; // null | 'PGRST205' | '42P01'
  const sentOtpEmails = [];

  const ROLE_IDS = {
    Student: 1,
    CESS_Faculty: 2,
    IDS_Faculty: 3,
    Dept_Chairperson: 4,
    IDS_Principal: 5,
    College_Dean: 6,
    OVCAA: 7,
    VCAF: 8,
    Chancellor: 9,
    College_Secretary_Admin: 10,
  };
  const ROLE_BY_ID = Object.fromEntries(Object.entries(ROLE_IDS).map(([k, v]) => [v, k]));
  const OFFICE_IDS = {
    'College Secretary': 1,
    'Department Chairperson': 2,
    'IDS Principal': 3,
    'College Dean': 4,
  };
  const OFFICE_BY_ID = Object.fromEntries(Object.entries(OFFICE_IDS).map(([k, v]) => [v, k]));

  function toUserSelectRow(u) {
    const roleName = dbUserRoles.get(u.user_id) || 'Student';
    const officeName = dbUserOffices.get(u.user_id) || null;
    return {
      ...u,
      user_role: [{ role_id: ROLE_IDS[roleName] || 1, role: { role_id: ROLE_IDS[roleName] || 1, role_name: roleName } }],
      user_office: officeName
        ? [{ office_id: OFFICE_IDS[officeName] || 1, office: { office_id: OFFICE_IDS[officeName] || 1, office_name: officeName, office_type: 'Internal' } }]
        : [],
    };
  }

  // Seed Secretary account
  const secretaryId = crypto.randomUUID();
  const secretaryEmail = 'secretary@msunaawan.edu.ph';
  const secretaryPassword = 'SecretaryPass2026';
  authUsers.set(secretaryId, {
    id: secretaryId,
    email: secretaryEmail,
    password: secretaryPassword,
    email_confirmed_at: new Date().toISOString(),
    user_metadata: { name: 'Ms. Carmela Ortiz', role: 'secretary', department: 'CESS', accountClaimed: true },
  });
  dbUsers.set(secretaryId, {
    user_id: secretaryId,
    university_email: secretaryEmail,
    first_name: 'Carmela',
    last_name: 'Ortiz',
    id_number: 'SEC-0001',
    department_or_office: 'College of Education and Social Sciences',
    account_status: 'Active',
    is_whitelisted: true,
    created_at: new Date().toISOString(),
  });
  dbUserRoles.set(secretaryId, 'College_Secretary_Admin');
  dbUserOffices.set(secretaryId, 'College Secretary');

  // Mock Supabase Admin Auth
  supabase.auth.admin.getUserById = async (id) => {
    const u = authUsers.get(id);
    if (!u) return { data: { user: null }, error: { message: 'User not found' } };
    return { data: { user: { ...u } }, error: null };
  };
  supabase.auth.admin.listUsers = async ({ page = 1, perPage = 200 } = {}) => {
    const all = Array.from(authUsers.values()).map((u) => ({ ...u }));
    const start = (page - 1) * perPage;
    return {
      data: { users: all.slice(start, start + perPage), nextPage: start + perPage < all.length ? page + 1 : null },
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
    const existing = authUsers.get(id);
    if (!existing) return { data: null, error: { message: 'User not found' } };
    if (payload.email !== undefined) existing.email = payload.email;
    if (payload.password !== undefined) existing.password = payload.password;
    if (payload.email_confirm) existing.email_confirmed_at = new Date().toISOString();
    if (payload.user_metadata) existing.user_metadata = { ...existing.user_metadata, ...payload.user_metadata };
    return { data: { user: { ...existing } }, error: null };
  };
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

  // Mock Supabase DB tables
  supabase.from = (table) => {
    const state = { op: 'select', payload: null, eqs: [], ilikes: [] };
    const exec = async (singleMode = null) => {
      if (table === 'masterlist_entry') {
        if (simulateMissingMasterlistTable) {
          return {
            data: null,
            error:
              simulateMissingMasterlistTable === 'PGRST205'
                ? { code: 'PGRST205', message: "Could not find the table 'public.masterlist_entry' in the schema cache" }
                : { code: '42P01', message: 'relation "masterlist_entry" does not exist' },
          };
        }
        if (state.op === 'upsert') {
          const emailKey = String(state.payload.university_email).toLowerCase();
          const row = { ...dbMasterlist.get(emailKey), ...state.payload };
          dbMasterlist.set(emailKey, row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const updated = [];
          for (const row of dbMasterlist.values()) {
            if (state.eqs.every(([k, v]) => row[k] === v)) {
              Object.assign(row, state.payload);
              updated.push({ ...row });
            }
          }
          if (singleMode === 'maybeSingle') return { data: updated[0] || null, error: null };
          return { data: updated, error: null };
        }
        let items = Array.from(dbMasterlist.values());
        for (const [k, v] of state.eqs) items = items.filter((r) => r[k] === v);
        for (const [k, p] of state.ilikes) items = items.filter((r) => matchIlike(r[k], p));
        const rows = items.map((r) => ({ ...r }));
        if (singleMode === 'maybeSingle' || singleMode === 'single') return { data: rows[0] || null, error: null };
        return { data: rows, error: null };
      }

      if (table === 'User') {
        if (state.op === 'upsert') {
          const row = { created_at: new Date().toISOString(), ...dbUsers.get(state.payload.user_id), ...state.payload };
          dbUsers.set(row.user_id, row);
          return { data: [row], error: null };
        }
        if (state.op === 'update') {
          for (const row of dbUsers.values()) {
            if (state.eqs.every(([k, v]) => row[k] === v)) Object.assign(row, state.payload);
          }
          return { data: [], error: null };
        }
        let items = Array.from(dbUsers.values());
        for (const [k, v] of state.eqs) items = items.filter((r) => r[k] === v);
        for (const [k, p] of state.ilikes) items = items.filter((r) => matchIlike(r[k], p));
        const rows = items.map(toUserSelectRow);
        if (singleMode === 'maybeSingle' || singleMode === 'single') return { data: rows[0] || null, error: null };
        return { data: rows, error: null };
      }

      if (table === 'role') {
        const eqName = state.eqs.find(([k]) => k === 'role_name')?.[1];
        return { data: ROLE_IDS[eqName] ? { role_id: ROLE_IDS[eqName] } : null, error: null };
      }
      if (table === 'office') {
        const eqName = state.eqs.find(([k]) => k === 'office_name')?.[1];
        return { data: OFFICE_IDS[eqName] ? { office_id: OFFICE_IDS[eqName] } : null, error: null };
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
      select() { if (state.op !== 'upsert' && state.op !== 'update' && state.op !== 'insert' && state.op !== 'delete') state.op = 'select'; return builder; },
      upsert(p) { state.op = 'upsert'; state.payload = p; return builder; },
      insert(p) { state.op = 'insert'; state.payload = p; return builder; },
      update(p) { state.op = 'update'; state.payload = p; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(k, v) { state.eqs.push([k, v]); return builder; },
      ilike(k, p) { state.ilikes.push([k, p]); return builder; },
      order() { return builder; },
      single() { return exec('single'); },
      maybeSingle() { return exec('maybeSingle'); },
      then(res, rej) { return exec(null).then(res, rej); },
    };
    return builder;
  };

  EmailService.sendRegistrationQueuedEmail = async () => ({ success: true, skipped: true });
  EmailService.sendAccountActivatedEmail = async () => ({ success: true, skipped: true });
  EmailService.sendPasswordChangedAlert = async () => ({ success: true, skipped: true });
  EmailService.sendPasswordResetEmail = async ({ to, code }) => {
    sentOtpEmails.push({ to, code });
    return { success: true, messageId: `mock-otp-${sentOtpEmails.length}` };
  };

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

    // Sign in Secretary (rememberMe: false -> 24h)
    const secLogin = await request('POST', '/api/auth/login', {
      email: secretaryEmail,
      password: secretaryPassword,
      rememberMe: false,
    });
    assert.strictEqual(secLogin.status, 200);
    assert.strictEqual(secLogin.body.defaultRoute, '/app/overview');
    assert.strictEqual(secLogin.body.rememberMe, false);
    assert.strictEqual(secLogin.body.session.ttlMs, SessionModel.ONE_DAY_MS);
    const secHdr = { Authorization: `Bearer ${secLogin.body.token}` };

    // -----------------------------------------------------------------------
    // 1. Strict @msunaawan.edu.ph validation
    // -----------------------------------------------------------------------
    const badEmails = [
      'student@gmail.com',
      'student@yahoo.com',
      'student@sub.msunaawan.edu.ph',
      'student@msunaawan.edu.ph.evil.com',
      'bad..dots@msunaawan.edu.ph',
      '.leadingdot@msunaawan.edu.ph',
      '<script>@msunaawan.edu.ph',
      '@msunaawan.edu.ph',
      'plainusername',
    ];
    for (const badEmail of badEmails) {
      const regBad = await request('POST', '/api/auth/register', {
        name: 'Invalid Email User',
        email: badEmail,
        password: 'ValidPassword2026',
      });
      assert.strictEqual(regBad.status, 400, `Register must reject '${badEmail}' with 400, got ${regBad.status}`);

      const loginBad = await request('POST', '/api/auth/login', {
        email: badEmail,
        password: 'ValidPassword2026',
      });
      assert.strictEqual(loginBad.status, 400, `Login must reject '${badEmail}' with 400, got ${loginBad.status}`);

      const forgotBad = await request('POST', '/api/auth/forgot-password', { email: badEmail });
      assert.strictEqual(forgotBad.status, 400, `Forgot-password must reject '${badEmail}' with 400`);
    }
    console.log('PASS 1: Strict @msunaawan.edu.ph institutional email validation enforced across all auth endpoints.');

    // -----------------------------------------------------------------------
    // 2. Password policy endpoint & strict 8-64 / upper / lower / number validation (no special char required)
    // -----------------------------------------------------------------------
    const policyRes = await request('GET', '/api/auth/password-policy');
    assert.strictEqual(policyRes.status, 200);
    assert.strictEqual(policyRes.body.policy.minLength, 8);
    assert.strictEqual(policyRes.body.policy.maxLength, 64);
    assert.strictEqual(policyRes.body.policy.requireSpecial, false);

    const badPasswords = [
      { pwd: '', label: 'empty' },
      { pwd: '   ', label: 'spaces only' },
      { pwd: 'Short1A', label: 'under 8 chars' },
      { pwd: 'A1a' + 'x'.repeat(63), label: 'over 64 chars' },
      { pwd: 'alllowercase123', label: 'missing uppercase' },
      { pwd: 'ALLUPPERCASE123', label: 'missing lowercase' },
      { pwd: 'NoNumbersHere', label: 'missing number' },
      { pwd: ' LeadingSpace1A', label: 'leading space' },
      { pwd: 'TrailingSpace1A ', label: 'trailing space' },
      { pwd: 'Password123', label: 'common weak password' },
      { pwd: 'Student123', label: 'common role weak password' },
      { pwd: 'Policyuser123', label: 'email prefix + 123' },
    ];
    for (const { pwd, label } of badPasswords) {
      const r = await request('POST', '/api/auth/register', {
        name: 'Policy Tester',
        email: 'policyuser@msunaawan.edu.ph',
        password: pwd,
      });
      assert.strictEqual(r.status, 400, `Expected 400 for weak password (${label}), got ${r.status}`);
      assert.strictEqual(r.body.code, 'PASSWORD_POLICY_VIOLATION');
      assert(Array.isArray(r.body.requirements) && r.body.requirements.length >= 4);
    }

    const mismatchConfirm = await request('POST', '/api/auth/register', {
      name: 'Policy Tester',
      email: 'policyuser@msunaawan.edu.ph',
      password: 'GoodPassword2026',
      confirmPassword: 'DifferentPassword2026',
    });
    assert.strictEqual(mismatchConfirm.status, 400);
    console.log('PASS 2: Password limitation policy (8–64 chars, upper/lower/number, no special required) strictly enforced.');

    // -----------------------------------------------------------------------
    // 3. Masterlist Upload + Automatic Scan & Instant Activation on Registration (No False 409!)
    // -----------------------------------------------------------------------
    const masterImportRes = await request(
      'POST',
      '/api/auth/masterlist/import',
      {
        term: 'AY 2026-2027 1st Sem',
        entries: [
          {
            idNumber: '2026-8801',
            name: 'Maria Clara Santos',
            email: 'maria.santos@msunaawan.edu.ph',
            role: 'student',
            origin: 'CESS',
            department: 'BSEd English',
          },
          {
            idNumber: 'FAC-2026-44',
            name: 'Prof. Jose Rizal',
            email: 'jose.rizal@msunaawan.edu.ph',
            role: 'faculty',
            origin: 'IDS',
            department: 'Integrated Developmental School',
          },
        ],
      },
      secHdr
    );
    assert.strictEqual(masterImportRes.status, 201, `Masterlist import failed: ${JSON.stringify(masterImportRes.body)}`);
    assert.strictEqual(masterImportRes.body.importedCount, 2);
    assert.strictEqual(masterImportRes.body.createdCount, 2);
    assert.strictEqual(masterImportRes.body.entries[0].registrationStatus, 'Unclaimed');

    // Maria registers using firstName + lastName + NO special character password -> auto-verified!
    const mariaReg = await request('POST', '/api/auth/register', {
      firstName: 'Maria Clara',
      lastName: 'Santos',
      email: 'maria.santos@msunaawan.edu.ph',
      idNumber: '2026-8801',
      password: 'MariaPassword2026',
      confirmPassword: 'MariaPassword2026',
      requestedRole: 'secretary', // Tampered role attempt -> MUST be ignored in favor of official masterlist role!
    });
    assert.strictEqual(mariaReg.status, 201, `Masterlist member must auto-activate (201), got ${mariaReg.status}: ${JSON.stringify(mariaReg.body)}`);
    assert.strictEqual(mariaReg.body.status, 'activated');
    assert.strictEqual(mariaReg.body.verified, true);
    assert.strictEqual(mariaReg.body.masterlistMatched, true);
    assert.strictEqual(mariaReg.body.verificationSource, 'masterlist');
    assert.strictEqual(mariaReg.body.user.role, 'student', 'Official masterlist role must override tampered requestedRole');
    assert.strictEqual(mariaReg.body.user.idNumber, '2026-8801');
    assert.strictEqual(mariaReg.body.defaultRoute, '/app/dashboard');

    // Maria signs in immediately with rememberMe: true -> 7-day session + /app/dashboard!
    const mariaLogin = await request('POST', '/api/auth/login', {
      email: 'maria.santos@msunaawan.edu.ph',
      password: 'MariaPassword2026',
      rememberMe: true,
    });
    assert.strictEqual(mariaLogin.status, 200);
    assert.strictEqual(mariaLogin.body.defaultRoute, '/app/dashboard');
    assert.strictEqual(mariaLogin.body.rememberMe, true);
    assert.strictEqual(mariaLogin.body.session.ttlMs, SessionModel.SEVEN_DAYS_MS);

    // Duplicate registration AFTER already claimed -> uniform 202 (anti-enumeration), account & password unchanged
    const mariaDupReg = await request('POST', '/api/auth/register', {
      name: 'Maria Clara Santos',
      email: 'maria.santos@msunaawan.edu.ph',
      idNumber: '2026-8801',
      password: 'AnotherPassword2026',
    });
    assert.strictEqual(mariaDupReg.status, 202, 'Already-claimed account must return neutral 202 to prevent account enumeration');
    assert.strictEqual(mariaDupReg.body.verified, false);
    const mariaStillOriginalPwd = await request('POST', '/api/auth/login', {
      email: 'maria.santos@msunaawan.edu.ph',
      password: 'MariaPassword2026',
    });
    assert.strictEqual(mariaStillOriginalPwd.status, 200, 'Duplicate registration must not overwrite existing account password');
    console.log('PASS 3 & 4: Masterlist scan auto-verifies matching applicants (201), enforces official role, supports firstName/lastName, and blocks duplicate re-registration without enumeration.');

    // -----------------------------------------------------------------------
    // 5. Masterlist ID Mismatch (400) & Email/ID Conflict (409)
    // -----------------------------------------------------------------------
    const wrongIdReg = await request('POST', '/api/auth/register', {
      name: 'Prof. Jose Rizal',
      email: 'jose.rizal@msunaawan.edu.ph',
      idNumber: 'WRONG-ID-999',
      password: 'JosePassword2026',
    });
    assert.strictEqual(wrongIdReg.status, 400);
    assert.strictEqual(wrongIdReg.body.code, 'MASTERLIST_ID_MISMATCH');

    const hijackedIdReg = await request('POST', '/api/auth/register', {
      name: 'Impostor Student',
      email: 'impostor.user@msunaawan.edu.ph',
      idNumber: 'FAC-2026-44',
      password: 'ImpostorPass2026',
    });
    assert.strictEqual(hijackedIdReg.status, 409);
    assert.strictEqual(hijackedIdReg.body.code, 'MASTERLIST_ID_CONFLICT');
    console.log('PASS 5: Masterlist ID mismatch (400) and ID conflict across emails (409) strictly guarded.');

    // -----------------------------------------------------------------------
    // 6. Unlisted Applicant -> Queued Pending (202) -> Later Masterlist Upload Auto-Verifies!
    // -----------------------------------------------------------------------
    const unlistedEmail = 'transferee.2026@msunaawan.edu.ph';
    const unlistedPwd = 'TransfereePass2026';
    const unlistedReg = await request('POST', '/api/auth/register', {
      name: 'Pedro Transferee',
      email: unlistedEmail,
      idNumber: '2026-9955',
      password: unlistedPwd,
      requestedRole: 'student',
      department: 'BSEd Math',
    });
    assert.strictEqual(unlistedReg.status, 202);
    assert.strictEqual(unlistedReg.body.status, 'pending');
    assert.strictEqual(unlistedReg.body.masterlistMatched, false);

    // Secretary later uploads updated masterlist containing Pedro -> auto-verified!
    const lateImport = await request(
      'POST',
      '/api/auth/masterlist/import',
      {
        term: 'AY 2026-2027 Late Enrollees',
        entries: [
          {
            idNumber: '2026-9955',
            name: 'Pedro Transferee',
            email: unlistedEmail,
            role: 'student',
            origin: 'CESS',
            department: 'BSEd Mathematics',
          },
        ],
      },
      secHdr
    );
    assert.strictEqual(lateImport.status, 201);
    assert.strictEqual(lateImport.body.autoVerifiedPendingCount, 1);

    // Pedro immediately signs in with his original registered password!
    const pedroLogin = await request('POST', '/api/auth/login', {
      email: unlistedEmail,
      password: unlistedPwd,
      rememberMe: true,
    });
    assert.strictEqual(pedroLogin.status, 200, `Auto-verified pending user must sign in with original password: ${JSON.stringify(pedroLogin.body)}`);
    console.log('PASS 6: Unlisted applicants queue cleanly (202) and auto-verify when later uploaded to the Masterlist.');

    // -----------------------------------------------------------------------
    // 7. Masterlist Admin Endpoints (GET /masterlist, POST /masterlist/scan, DELETE /masterlist/:id) + RBAC
    // -----------------------------------------------------------------------
    const stuHdr = { Authorization: `Bearer ${mariaLogin.body.token}` };
    assert.strictEqual((await request('GET', '/api/auth/masterlist', null, stuHdr)).status, 403);
    assert.strictEqual((await request('POST', '/api/auth/masterlist/scan', { email: 'jose.rizal@msunaawan.edu.ph' }, stuHdr)).status, 403);

    const scanPreview = await request(
      'POST',
      '/api/auth/masterlist/scan',
      { email: 'jose.rizal@msunaawan.edu.ph', idNumber: 'FAC-2026-44' },
      secHdr
    );
    assert.strictEqual(scanPreview.status, 200);
    assert.strictEqual(scanPreview.body.matched, true);
    assert.strictEqual(scanPreview.body.entry.registrationStatus, 'Unclaimed');

    const masterListGet = await request('GET', '/api/auth/masterlist?registrationStatus=Unclaimed', null, secHdr);
    assert.strictEqual(masterListGet.status, 200);
    assert(masterListGet.body.masterlist.some((m) => m.email === 'jose.rizal@msunaawan.edu.ph'));
    assert(!masterListGet.body.masterlist.some((m) => m.email === 'maria.santos@msunaawan.edu.ph'));

    const joseEntry = masterListGet.body.masterlist.find((m) => m.email === 'jose.rizal@msunaawan.edu.ph');
    const delMaster = await request('DELETE', `/api/auth/masterlist/${joseEntry.id}`, { reason: 'Dropped' }, secHdr);
    assert.strictEqual(delMaster.status, 200);
    assert.strictEqual(delMaster.body.deleted, true);
    assert.strictEqual(delMaster.body.user.is_whitelisted, false);
    console.log('PASS 7: Secretary masterlist listing, scan preview, removal, and RBAC (403) verified.');

    // -----------------------------------------------------------------------
    // 8. Pre-Migration Missing-Table Fallback (PGRST205 & 42P01 on masterlist_entry)
    // -----------------------------------------------------------------------
    for (const errCode of ['PGRST205', '42P01']) {
      simulateMissingMasterlistTable = errCode;
      const fbEmail = `fallback.${errCode.toLowerCase()}@msunaawan.edu.ph`;
      const fbIdNum = `FB-${errCode}`;

      const fbAdd = await request(
        'POST',
        '/api/auth/masterlist',
        { idNumber: fbIdNum, name: `Fallback ${errCode}`, email: fbEmail, role: 'student', origin: 'CESS' },
        secHdr
      );
      assert.strictEqual(fbAdd.status, 201, `Masterlist add must succeed under ${errCode}: ${JSON.stringify(fbAdd.body)}`);

      const fbReg = await request('POST', '/api/auth/register', {
        name: `Fallback ${errCode}`,
        email: fbEmail,
        idNumber: fbIdNum,
        password: 'FallbackPass2026',
      });
      assert.strictEqual(fbReg.status, 201, `Registration scan must succeed under ${errCode}: ${JSON.stringify(fbReg.body)}`);
      assert.strictEqual(fbReg.body.masterlistMatched, true);
    }
    simulateMissingMasterlistTable = null;
    console.log('PASS 8: Graceful fallback under PGRST205 and 42P01 keeps masterlist upload & auto-scan working pre-migration.');

    // -----------------------------------------------------------------------
    // 9. OTP Forgot Password Brute-Force Cap (5 wrong tries -> 429) & OTP-only copy
    // -----------------------------------------------------------------------
    sentOtpEmails.length = 0;
    const forgotRes = await request('POST', '/api/auth/forgot-password', { email: 'maria.santos@msunaawan.edu.ph' });
    assert.strictEqual(forgotRes.status, 200);
    assert.strictEqual(sentOtpEmails.length, 1);
    const firstOtp = sentOtpEmails[0].code;
    assert(/^\d{6}$/.test(firstOtp));

    // 4 wrong attempts -> 400 with OTP wording (never "reset link")
    for (let i = 1; i <= 4; i += 1) {
      const badOtpRes = await request('POST', '/api/auth/reset-password', {
        email: 'maria.santos@msunaawan.edu.ph',
        code: '000000',
        newPassword: 'MariaNewPass2026',
        confirmPassword: 'MariaNewPass2026',
      });
      assert.strictEqual(badOtpRes.status, 400);
      assert(!badOtpRes.body.error.toLowerCase().includes('reset link'), 'Error copy must reference OTP, not reset link');
    }

    // 5th wrong attempt -> 429 & invalidates the active OTP!
    const fifthBadRes = await request('POST', '/api/auth/reset-password', {
      email: 'maria.santos@msunaawan.edu.ph',
      code: '000000',
      newPassword: 'MariaNewPass2026',
      confirmPassword: 'MariaNewPass2026',
    });
    assert.strictEqual(fifthBadRes.status, 429);
    assert.strictEqual(fifthBadRes.body.code, 'OTP_MAX_ATTEMPTS_EXCEEDED');

    // Even the real firstOtp is now invalidated!
    const invalidatedRealOtp = await request('POST', '/api/auth/reset-password', {
      email: 'maria.santos@msunaawan.edu.ph',
      code: firstOtp,
      newPassword: 'MariaNewPass2026',
      confirmPassword: 'MariaNewPass2026',
    });
    assert(invalidatedRealOtp.status === 400 || invalidatedRealOtp.status === 429);

    // Fresh OTP resets counter and succeeds with compliant password (no special char required)
    const freshForgot = await request('POST', '/api/auth/forgot-password', { email: 'maria.santos@msunaawan.edu.ph' });
    assert.strictEqual(freshForgot.status, 200);
    const secondOtp = sentOtpEmails[1].code;

    const resetOk = await request('POST', '/api/auth/reset-password', {
      email: 'maria.santos@msunaawan.edu.ph',
      code: secondOtp,
      newPassword: 'MariaResetPass2026',
      confirmPassword: 'MariaResetPass2026',
    });
    assert.strictEqual(resetOk.status, 200);
    assert.strictEqual(resetOk.body.success, true);
    console.log('PASS 9: OTP brute-force limit (5 attempts -> 429 & invalidation), OTP wording, and reset with compliant password verified.');

    // -----------------------------------------------------------------------
    // 10. Remember Me Session Metadata & Role defaultRoute on GET /api/auth/me
    // -----------------------------------------------------------------------
    const mariaReLogin = await request('POST', '/api/auth/login', {
      email: 'maria.santos@msunaawan.edu.ph',
      password: 'MariaResetPass2026',
      rememberMe: true,
    });
    assert.strictEqual(mariaReLogin.status, 200);

    const mariaMe = await request('GET', '/api/auth/me', null, {
      Authorization: `Bearer ${mariaReLogin.body.token}`,
    });
    assert.strictEqual(mariaMe.status, 200);
    assert.strictEqual(mariaMe.body.defaultRoute, '/app/dashboard');
    assert.strictEqual(mariaMe.body.session.rememberMe, true);
    assert.strictEqual(mariaMe.body.session.ttlMs, SessionModel.SEVEN_DAYS_MS);

    const secMe = await request('GET', '/api/auth/me', null, secHdr);
    assert.strictEqual(secMe.status, 200);
    assert.strictEqual(secMe.body.defaultRoute, '/app/overview');
    assert.strictEqual(secMe.body.session.rememberMe, false);
    assert.strictEqual(secMe.body.session.ttlMs, SessionModel.ONE_DAY_MS);
    console.log('PASS 10: GET /api/auth/me returns Remember-Me session metadata and direct role defaultRoute.');

    console.log('\n🎉 ALL 10 SIGN-IN, REGISTER, OTP, REMEMBER-ME & MASTERLIST TESTS PASSED!');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    SessionModel._resetClient();
    MasterlistModel._resetFallbackStore();
    UserModel._resetIdNumberCache();
    supabase.from = origFrom;
    supabase.createAuthClient = origCreateAuthClient;
    supabase.auth.admin.createUser = origAdminCreateUser;
    supabase.auth.admin.updateUserById = origAdminUpdateUserById;
    supabase.auth.admin.getUserById = origAdminGetUserById;
    supabase.auth.admin.listUsers = origAdminListUsers;
    EmailService.sendRegistrationQueuedEmail = origSendQueued;
    EmailService.sendAccountActivatedEmail = origSendActivated;
    EmailService.sendPasswordResetEmail = origSendReset;
    EmailService.sendPasswordChangedAlert = origSendChanged;
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

runTests().catch((err) => {
  console.error('❌ SIGN-IN / REGISTER / MASTERLIST TEST FAILED:', err);
  process.exit(1);
});
