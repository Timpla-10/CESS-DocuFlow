/**
 * Isolated Mock Regression Test: Newly Created Account Visibility & Access Fixes
 *
 * Strictly isolated in-memory mocks (NEVER touches live Supabase or sends real SMTP emails):
 *  1. Secretary creates user via POST /api/auth/users WITHOUT password -> strong random Auth
 *     password created (never weak <prefix>123), accountClaimed=false, onboarding email sent,
 *     visible immediately in GET /api/auth/users, AND tester claims it via POST /api/auth/register
 *     preserving Secretary-assigned role/origin/dept and immediately signs in!
 *  2. Secretary creates user via POST /api/auth/users WITH explicit password -> weak password
 *     rejected (400), strong password succeeds (accountClaimed=true) and tester signs in directly.
 *  3. Orphaned auth.users row (no public."User" row, e.g. after partial DB wipe) during
 *     POST /api/auth/register -> recovers cleanly instead of vanishing silently into a 202,
 *     appears in GET /api/auth/pending, approves, and signs in with registered password.
 *  4. POST /api/auth/pending/:id/approve with empty body `{}` after cold start -> hydrates
 *     requestedRole & requestedOrigin (e.g. ids_principal / IDS) instead of staying capped as student.
 *  5. Missing role in populated DB Role table throws clear 500 MISSING_DB_ROLE instead of silently
 *     leaving user as Student.
 *  6. Newly created active Faculty accounts immediately appear in GET /api/directory (unit-scoped).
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
const SessionModel = require('../models/sessionModel');
const MasterlistModel = require('../models/masterlistModel');
const AuthService = require('../services/authService');
const EmailService = require('../services/emailService');

const SECRETARY_ID = '11111111-1111-4111-8111-111111111111';
const DEAN_ID = '22222222-2222-4222-8222-222222222222';

const ROLES_TABLE = [
  { role_id: 1, role_name: 'Student' },
  { role_id: 2, role_name: 'CESS_Faculty' },
  { role_id: 3, role_name: 'IDS_Faculty' },
  { role_id: 4, role_name: 'Dept_Chairperson' },
  { role_id: 5, role_name: 'IDS_Principal' },
  { role_id: 6, role_name: 'College_Dean' },
  { role_id: 7, role_name: 'OVCAA' },
  { role_id: 8, role_name: 'VCAF' },
  { role_id: 9, role_name: 'Chancellor' },
  { role_id: 10, role_name: 'College_Secretary_Admin' },
  { role_id: 11, role_name: 'OVCSAS' },
];

const OFFICES_TABLE = [
  { office_id: 1, office_name: 'College Secretary', office_type: 'Admin' },
  { office_id: 2, office_name: 'Department Chairperson', office_type: 'Reviewing' },
  { office_id: 3, office_name: 'College Dean', office_type: 'Reviewing' },
  { office_id: 4, office_name: 'IDS Principal', office_type: 'Reviewing' },
  { office_id: 5, office_name: 'OVCAA', office_type: 'External' },
  { office_id: 6, office_name: 'VCAF', office_type: 'External' },
  { office_id: 7, office_name: 'OVCSAS', office_type: 'External' },
  { office_id: 8, office_name: 'Office of the Chancellor', office_type: 'External' },
];

const authUsers = new Map(); // id -> { id, email, password, email_confirmed_at, user_metadata }
const dbUsers = new Map(); // id -> row in public."User"
const dbUserRoles = new Map(); // user_id -> [role_id]
const dbUserOffices = new Map(); // user_id -> [office_id]
const sentEmails = [];
let hideOrphanOnFirstListUsers = false;
let omitOvcsasFromRoles = false;

function seedBaseUsers() {
  authUsers.clear();
  dbUsers.clear();
  dbUserRoles.clear();
  dbUserOffices.clear();
  sentEmails.length = 0;

  const base = [
    {
      id: SECRETARY_ID,
      email: 'cess.secretary@msunaawan.edu.ph',
      first_name: 'Carmela',
      last_name: 'Ortiz',
      department_or_office: 'Office of the College Secretary',
      id_number: '1000001',
      role_id: 10,
      office_id: 1,
    },
    {
      id: DEAN_ID,
      email: 'cess.dean@msunaawan.edu.ph',
      first_name: 'Sunshine',
      last_name: 'Reyes',
      department_or_office: 'Office of the College Dean',
      id_number: '1000002',
      role_id: 6,
      office_id: 3,
    },
  ];

  for (const u of base) {
    authUsers.set(u.id, {
      id: u.id,
      email: u.email,
      password: 'SeedPassword2026',
      email_confirmed_at: new Date().toISOString(),
      user_metadata: { name: `${u.first_name} ${u.last_name}`, accountClaimed: true, idNumber: u.id_number },
    });
    dbUsers.set(u.id, {
      user_id: u.id,
      university_email: u.email,
      first_name: u.first_name,
      last_name: u.last_name,
      department_or_office: u.department_or_office,
      id_number: u.id_number,
      account_status: 'Active',
      is_whitelisted: true,
      created_at: new Date(Date.now() - 60_000).toISOString(),
    });
    dbUserRoles.set(u.id, [u.role_id]);
    dbUserOffices.set(u.id, [u.office_id]);
  }
}

function hydrateDbUser(row) {
  if (!row) return null;
  const roleIds = dbUserRoles.get(row.user_id) || [];
  const officeIds = dbUserOffices.get(row.user_id) || [];
  return {
    ...row,
    user_role: roleIds.map((rid) => {
      const r = ROLES_TABLE.find((x) => x.role_id === rid);
      return { role_id: rid, role: r ? { ...r } : null };
    }),
    user_office: officeIds.map((oid) => {
      const o = OFFICES_TABLE.find((x) => x.office_id === oid);
      return { office_id: oid, office: o ? { ...o } : null };
    }),
  };
}

function installMocks() {
  seedBaseUsers();

  MasterlistModel.scanApplicant = async () => ({ matched: false, entry: null, reason: 'not_found' });
  MasterlistModel.findByEmail = async () => null;
  MasterlistModel.findByIdNumber = async () => null;
  MasterlistModel.findAll = async () => [];
  SessionModel.createSession = async ({ userId, email, role, origin, rememberMe }) => ({
    sessionId: crypto.randomUUID(),
    token: `tok-${userId}`,
    rememberMe: Boolean(rememberMe),
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    ttlMs: 86400000,
    email,
    role,
    origin,
  });
  SessionModel.revokeAllUserSessions = async () => true;

  EmailService.sendAccountCreatedByAdminEmail = async (payload) => {
    sentEmails.push({ type: 'admin_created', ...payload });
    return { success: true, mocked: true };
  };
  EmailService.sendAccountActivatedEmail = async (payload) => {
    sentEmails.push({ type: 'activated', ...payload });
    return { success: true, mocked: true };
  };
  EmailService.sendRegistrationQueuedEmail = async (payload) => {
    sentEmails.push({ type: 'queued', ...payload });
    return { success: true, mocked: true };
  };

  supabase.auth.admin = {
    getUserById: async (id) => {
      const u = authUsers.get(id);
      if (!u) return { data: { user: null }, error: { message: 'User not found' } };
      return { data: { user: { ...u, user_metadata: { ...(u.user_metadata || {}) } } }, error: null };
    },
    listUsers: async ({ page = 1, perPage = 200 } = {}) => {
      let list = Array.from(authUsers.values());
      if (hideOrphanOnFirstListUsers) {
        hideOrphanOnFirstListUsers = false;
        list = list.filter((u) => !u.email.includes('orphan'));
      }
      const start = (page - 1) * perPage;
      const slice = list.slice(start, start + perPage);
      return {
        data: {
          users: slice.map((u) => ({ ...u, user_metadata: { ...(u.user_metadata || {}) } })),
          nextPage: start + perPage < list.length ? page + 1 : null,
        },
        error: null,
      };
    },
    createUser: async ({ email, password, email_confirm, user_metadata }) => {
      const clean = String(email || '').trim().toLowerCase();
      const dup = Array.from(authUsers.values()).find((u) => u.email.toLowerCase() === clean);
      if (dup) {
        return {
          data: null,
          error: { message: 'A user with this email address has already been registered' },
        };
      }
      const id = crypto.randomUUID();
      const record = {
        id,
        email: clean,
        password,
        email_confirmed_at: email_confirm ? new Date().toISOString() : null,
        user_metadata: { ...(user_metadata || {}) },
      };
      authUsers.set(id, record);
      return { data: { user: { ...record } }, error: null };
    },
    updateUserById: async (id, patch = {}) => {
      const existing = authUsers.get(id);
      if (!existing) return { data: null, error: { message: 'User not found' } };
      if (patch.email) existing.email = String(patch.email).trim().toLowerCase();
      if (patch.password) existing.password = patch.password;
      if (patch.email_confirm) existing.email_confirmed_at = new Date().toISOString();
      if (patch.user_metadata) existing.user_metadata = { ...patch.user_metadata };
      return { data: { user: { ...existing } }, error: null };
    },
    deleteUser: async (id) => {
      authUsers.delete(id);
      return { data: {}, error: null };
    },
  };

  supabase.createAuthClient = () => ({
    auth: {
      signInWithPassword: async ({ email, password }) => {
        const clean = String(email || '').trim().toLowerCase();
        const found = Array.from(authUsers.values()).find((u) => u.email.toLowerCase() === clean);
        if (!found || found.password !== password) {
          return { data: { user: null }, error: { message: 'Invalid login credentials' } };
        }
        return { data: { user: { ...found } }, error: null };
      },
    },
  });

  supabase.from = (table) => {
    const state = { table, op: 'select', payload: null, filters: [], ilikeFilters: [], limitN: null };

    const execute = async () => {
      if (state.table === 'User') {
        if (state.op === 'upsert') {
          const id = state.payload.user_id;
          const prev = dbUsers.get(id) || { created_at: new Date().toISOString() };
          dbUsers.set(id, { ...prev, ...state.payload });
          return { data: [hydrateDbUser(dbUsers.get(id))], error: null };
        }
        if (state.op === 'update') {
          for (const row of dbUsers.values()) {
            if (state.filters.every((f) => String(row[f.col]) === String(f.val))) {
              Object.assign(row, state.payload);
            }
          }
          return { data: [], error: null };
        }
        let rows = Array.from(dbUsers.values());
        for (const f of state.filters) {
          rows = rows.filter((r) => String(r[f.col] ?? '') === String(f.val ?? ''));
        }
        for (const f of state.ilikeFilters) {
          const target = String(f.val || '').replace(/\\([%_\\])/g, '$1').toLowerCase();
          rows = rows.filter((r) => String(r[f.col] ?? '').toLowerCase() === target);
        }
        return { data: rows.map(hydrateDbUser), error: null };
      }

      if (state.table === 'role') {
        let rows = omitOvcsasFromRoles
          ? ROLES_TABLE.filter((r) => r.role_name !== 'OVCSAS')
          : [...ROLES_TABLE];
        for (const f of state.filters) {
          rows = rows.filter((r) => String(r[f.col]) === String(f.val));
        }
        for (const f of state.ilikeFilters) {
          const target = String(f.val || '').replace(/\\([%_\\])/g, '$1').toLowerCase();
          rows = rows.filter((r) => String(r[f.col]).toLowerCase() === target);
        }
        if (state.limitN != null) rows = rows.slice(0, state.limitN);
        return { data: rows, error: null };
      }

      if (state.table === 'office') {
        let rows = [...OFFICES_TABLE];
        for (const f of state.filters) {
          rows = rows.filter((r) => String(r[f.col]) === String(f.val));
        }
        return { data: rows, error: null };
      }

      if (state.table === 'user_role') {
        if (state.op === 'delete') {
          const uid = state.filters.find((f) => f.col === 'user_id')?.val;
          if (uid) dbUserRoles.set(uid, []);
          return { data: [], error: null };
        }
        if (state.op === 'insert') {
          const cur = dbUserRoles.get(state.payload.user_id) || [];
          cur.push(state.payload.role_id);
          dbUserRoles.set(state.payload.user_id, cur);
          return { data: [state.payload], error: null };
        }
      }

      if (state.table === 'user_office') {
        if (state.op === 'delete') {
          const uid = state.filters.find((f) => f.col === 'user_id')?.val;
          if (uid) dbUserOffices.set(uid, []);
          return { data: [], error: null };
        }
        if (state.op === 'insert') {
          const cur = dbUserOffices.get(state.payload.user_id) || [];
          cur.push(state.payload.office_id);
          dbUserOffices.set(state.payload.user_id, cur);
          return { data: [state.payload], error: null };
        }
      }

      if (['faculty_profile', 'subject', 'syllabus'].includes(state.table)) {
        return { data: [], error: null };
      }

      return { data: [], error: null };
    };

    const builder = {
      select() { return builder; },
      insert(payload) { state.op = 'insert'; state.payload = payload; return builder; },
      upsert(payload) { state.op = 'upsert'; state.payload = payload; return builder; },
      update(payload) { state.op = 'update'; state.payload = payload; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(col, val) { state.filters.push({ col, val }); return builder; },
      ilike(col, val) { state.ilikeFilters.push({ col, val }); return builder; },
      order() { return builder; },
      limit(n) { state.limitN = n; return builder; },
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

function req(port, method, urlPath, { headers = {}, json } = {}) {
  return new Promise((resolve, reject) => {
    const reqHeaders = { ...headers };
    let payload = null;
    if (json !== undefined) {
      payload = Buffer.from(JSON.stringify(json));
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = payload.length;
    }
    const r = http.request({ hostname: '127.0.0.1', port, path: urlPath, method, headers: reqHeaders }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = JSON.parse(text); } catch { body = text; }
        resolve({ status: res.statusCode, headers: res.headers, body, text });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

const secHdr = {
  'x-user-email': 'cess.secretary@msunaawan.edu.ph',
  'x-user-role': 'secretary',
  'x-user-origin': 'CESS',
};

const deanHdr = {
  'x-user-email': 'cess.dean@msunaawan.edu.ph',
  'x-user-role': 'dean',
  'x-user-origin': 'CESS',
};

async function run() {
  installMocks();
  UserModel._resetIdNumberCache();
  AuthService._resetPendingRequestedRolesCache();

  const server = app.listen(0);
  const { port } = server.address();

  try {
    console.log('\n🧪 Running Newly Created Account Visibility & Access Mock Suite...\n');

    // TEST 1: Secretary creates account WITHOUT password -> strong random Auth password,
    // onboarding email sent, accountClaimed=false, visible in GET /api/auth/users,
    // and tester seamlessly claims it via Create Account (POST /api/auth/register) & signs in!
    const createNoPw = await req(port, 'POST', '/api/auth/users', {
      headers: secHdr,
      json: {
        name: 'Dr. Liza Navarro',
        email: 'liza.navarro@msunaawan.edu.ph',
        idNumber: '1088001',
        role: 'chairperson',
        origin: 'CESS',
        department: 'Department of Social Sciences and Humanities',
      },
    });
    assert.strictEqual(createNoPw.status, 201, `Admin create failed: ${createNoPw.text}`);
    assert.strictEqual(createNoPw.body.accountClaimed, false);
    assert.strictEqual(createNoPw.body.requiresPasswordSetup, true);
    assert.strictEqual(createNoPw.body.onboardingEmailSent, true);
    assert.strictEqual(createNoPw.body.user.role, 'chairperson');
    const createdAuth = authUsers.get(createNoPw.body.user.id);
    assert(createdAuth, 'Supabase Auth user must exist');
    assert(createdAuth.password.length >= 12, 'Generated initial password must be >= 12 chars');
    assert(/[A-Z]/.test(createdAuth.password) && /[a-z]/.test(createdAuth.password) && /\d/.test(createdAuth.password),
      'Generated initial password must include upper, lower, and digit');
    assert.strictEqual(createdAuth.user_metadata.accountClaimed, false);
    assert(sentEmails.some((e) => e.type === 'admin_created' && e.to === 'liza.navarro@msunaawan.edu.ph' && e.requiresPasswordSetup === true));

    // Must immediately appear in GET /api/auth/users
    const usersList1 = await req(port, 'GET', '/api/auth/users', { headers: secHdr });
    assert(usersList1.body.users.some((u) => u.email === 'liza.navarro@msunaawan.edu.ph'));

    // Tester claims the Secretary-created account via Create Account with their own password
    const claimRes = await req(port, 'POST', '/api/auth/register', {
      json: {
        name: 'Dr. Liza Navarro',
        email: 'liza.navarro@msunaawan.edu.ph',
        idNumber: '1088001',
        password: 'MyChairPassword2026',
        confirmPassword: 'MyChairPassword2026',
        requestedRole: 'student', // Should keep official Secretary-assigned role 'chairperson'!
        origin: 'CESS',
        department: 'Department of Social Sciences and Humanities',
      },
    });
    assert.strictEqual(claimRes.status, 201, `Claim via register failed: ${claimRes.text}`);
    assert.strictEqual(claimRes.body.status, 'activated');
    assert.strictEqual(claimRes.body.user.role, 'chairperson', 'Claiming must preserve Secretary-assigned role');

    // Tester immediately signs in with their chosen password
    const claimLogin = await req(port, 'POST', '/api/auth/login', {
      json: { email: 'liza.navarro@msunaawan.edu.ph', password: 'MyChairPassword2026' },
    });
    assert.strictEqual(claimLogin.status, 200, `Login after claim failed: ${claimLogin.text}`);
    assert.strictEqual(claimLogin.body.user.role, 'chairperson');
    console.log('✅ Test 1 passed: Passwordless Secretary-created account sends onboarding email, appears immediately, and can be claimed & logged into.');

    // TEST 2: Secretary creates account WITH explicit password -> weak password blocked (400), strong succeeds & logs in
    const weakCreate = await req(port, 'POST', '/api/auth/users', {
      headers: secHdr,
      json: {
        name: 'Weak Test',
        email: 'weak.test@msunaawan.edu.ph',
        role: 'student',
        password: 'password123',
      },
    });
    assert.strictEqual(weakCreate.status, 400);

    const strongCreate = await req(port, 'POST', '/api/auth/users', {
      headers: secHdr,
      json: {
        name: 'Carlo Mendoza',
        email: 'carlo.mendoza@msunaawan.edu.ph',
        idNumber: '1088002',
        role: 'student',
        origin: 'CESS',
        department: 'BS Psychology',
        password: 'CarloStrong2026',
      },
    });
    assert.strictEqual(strongCreate.status, 201, `Explicit password create failed: ${strongCreate.text}`);
    assert.strictEqual(strongCreate.body.accountClaimed, true);
    assert.strictEqual(strongCreate.body.requiresPasswordSetup, false);
    const strongLogin = await req(port, 'POST', '/api/auth/login', {
      json: { email: 'carlo.mendoza@msunaawan.edu.ph', password: 'CarloStrong2026' },
    });
    assert.strictEqual(strongLogin.status, 200);
    console.log('✅ Test 2 passed: Explicit password on POST /api/auth/users is policy-validated and immediately usable for sign-in.');

    // TEST 3: Orphaned auth.users row (no public."User" row) during POST /api/auth/register recovers cleanly!
    const orphanId = crypto.randomUUID();
    authUsers.set(orphanId, {
      id: orphanId,
      email: 'orphan.tester@msunaawan.edu.ph',
      password: 'OldOrphanPassword1',
      email_confirmed_at: new Date().toISOString(),
      user_metadata: { name: 'Stale Orphan' },
    });
    hideOrphanOnFirstListUsers = true;

    const orphanReg = await req(port, 'POST', '/api/auth/register', {
      json: {
        name: 'Recovered Tester',
        email: 'orphan.tester@msunaawan.edu.ph',
        idNumber: '1088003',
        password: 'FreshPassword2026',
        confirmPassword: 'FreshPassword2026',
        requestedRole: 'student',
        origin: 'CESS',
        department: 'BSEd English',
      },
    });
    assert.strictEqual(orphanReg.status, 202, `Orphan registration failed: ${orphanReg.text}`);

    // Must actually exist in public."User" and appear in GET /api/auth/pending!
    const pendingList = await req(port, 'GET', '/api/auth/pending', { headers: secHdr });
    const orphanPending = pendingList.body.pendingRegistrations.find((p) => p.email === 'orphan.tester@msunaawan.edu.ph');
    assert(orphanPending, 'Recovered orphan registration MUST appear in GET /api/auth/pending');
    assert.strictEqual(orphanPending.id, orphanId);

    const approveOrphan = await req(port, 'POST', `/api/auth/pending/${orphanId}/approve`, {
      headers: secHdr,
      json: {},
    });
    assert.strictEqual(approveOrphan.status, 200);
    const orphanLogin = await req(port, 'POST', '/api/auth/login', {
      json: { email: 'orphan.tester@msunaawan.edu.ph', password: 'FreshPassword2026' },
    });
    assert.strictEqual(orphanLogin.status, 200, `Recovered orphan must sign in with new password: ${orphanLogin.text}`);
    console.log('✅ Test 3 passed: Orphaned auth.users row recovers cleanly on register, appears in Pending, and signs in after approval.');

    // TEST 4: Approving pending IDS Principal with empty body `{}` after cold start hydrates requestedRole & requestedOrigin!
    const regPrincipal = await req(port, 'POST', '/api/auth/register', {
      json: {
        name: 'Dr. Elena Principal',
        email: 'elena.principal@msunaawan.edu.ph',
        idNumber: '1088004',
        password: 'PrincipalPass2026',
        confirmPassword: 'PrincipalPass2026',
        requestedRole: 'ids_principal',
        origin: 'IDS',
        department: 'Integrated Developmental School',
      },
    });
    assert.strictEqual(regPrincipal.status, 202);
    const pendingPrincipalRow = await UserModel.findByEmail('elena.principal@msunaawan.edu.ph');
    assert.strictEqual(pendingPrincipalRow.role, 'student', 'Unapproved pending DB role stays capped to student');

    // Wipe in-memory cache to simulate Vercel Serverless cold start, then approve with empty `{}`
    AuthService._resetPendingRequestedRolesCache();
    const approveNoOverride = await req(port, 'POST', `/api/auth/pending/${pendingPrincipalRow.id}/approve`, {
      headers: secHdr,
      json: {},
    });
    assert.strictEqual(approveNoOverride.status, 200, `Approve without override failed: ${approveNoOverride.text}`);
    assert.strictEqual(approveNoOverride.body.user.role, 'ids_principal', 'Approval without overrides.role must hydrate requestedRole');
    assert.strictEqual(approveNoOverride.body.user.origin, 'IDS', 'Approval without overrides.origin must hydrate requestedOrigin');
    assert(approveNoOverride.body.user.officeNames.includes('IDS Principal'));
    console.log('✅ Test 4 passed: Approving without explicit role/origin overrides hydrates requestedRole & requestedOrigin across cold starts.');

    // TEST 5: Missing Role row in populated DB Role table returns clear 500 MISSING_DB_ROLE instead of silently assigning Student
    omitOvcsasFromRoles = true;
    const missingRoleRes = await req(port, 'POST', '/api/auth/users', {
      headers: secHdr,
      json: {
        name: 'OVCSAS Officer',
        email: 'ovcsas.test@msunaawan.edu.ph',
        role: 'ovcsas',
        origin: 'CESS',
        department: 'OVCSAS',
      },
    });
    omitOvcsasFromRoles = false;
    assert.strictEqual(missingRoleRes.status, 500);
    assert.strictEqual(missingRoleRes.body.code, 'MISSING_DB_ROLE');
    console.log('✅ Test 5 passed: Missing DB Role table row fails loudly (500 MISSING_DB_ROLE) instead of silently downgrading to Student.');

    // TEST 6: Newly created active CESS & IDS Faculty accounts immediately appear in GET /api/directory (unit-scoped!)
    const cessFacCreate = await req(port, 'POST', '/api/auth/users', {
      headers: secHdr,
      json: {
        name: 'Prof. New CESS Faculty',
        email: 'new.cess.faculty@msunaawan.edu.ph',
        idNumber: '1088005',
        role: 'faculty',
        origin: 'CESS',
        department: 'Department of Secondary and Elementary Education',
      },
    });
    assert.strictEqual(cessFacCreate.status, 201);

    const idsFacCreate = await req(port, 'POST', '/api/auth/users', {
      headers: secHdr,
      json: {
        name: 'Mr. New IDS Teacher',
        email: 'new.ids.teacher@msunaawan.edu.ph',
        idNumber: '1088006',
        role: 'faculty',
        origin: 'IDS',
        department: 'Integrated Developmental School',
      },
    });
    assert.strictEqual(idsFacCreate.status, 201);

    const secDir = await req(port, 'GET', '/api/directory', { headers: secHdr });
    assert.strictEqual(secDir.status, 200);
    assert(secDir.body.faculty.some((f) => f.email === 'new.cess.faculty@msunaawan.edu.ph'), 'Secretary must see newly created CESS faculty in directory');
    assert(secDir.body.faculty.some((f) => f.email === 'new.ids.teacher@msunaawan.edu.ph'), 'Secretary must see newly created IDS faculty in directory');

    const deanDir = await req(port, 'GET', '/api/directory', { headers: deanHdr });
    assert.strictEqual(deanDir.status, 200);
    assert(deanDir.body.faculty.some((f) => f.email === 'new.cess.faculty@msunaawan.edu.ph'), 'CESS Dean must see newly created CESS faculty in directory');
    assert(!deanDir.body.faculty.some((f) => f.email === 'new.ids.teacher@msunaawan.edu.ph'), 'CESS Dean must NOT see IDS faculty in directory');
    console.log('✅ Test 6 passed: Newly created active Faculty accounts immediately appear in GET /api/directory with strict CESS/IDS unit scoping.');

    // TEST 7: Duplicate ID number & Inactive/rejected email return clear 409 errors (never silent 202, never scrubbed by Frontend regex)
    const frontendScrubRegex = /already\s+(exists|registered|pending)|account\s+.*already|use\s+forgot\s+password|pending\s+verification/i;
    const dupIdReg = await req(port, 'POST', '/api/auth/register', {
      json: {
        name: 'Reused ID Tester',
        email: 'reused.id.tester@msunaawan.edu.ph',
        idNumber: '1088001', // owned by Dr. Liza Navarro
        password: 'ValidPassword2026',
        confirmPassword: 'ValidPassword2026',
        requestedRole: 'student',
      },
    });
    assert.strictEqual(dupIdReg.status, 409, `Expected 409 DUPLICATE_ID_NUMBER, got ${dupIdReg.status}: ${dupIdReg.text}`);
    assert.strictEqual(dupIdReg.body.code, 'DUPLICATE_ID_NUMBER');
    assert(!frontendScrubRegex.test(dupIdReg.body.error), `DUPLICATE_ID_NUMBER message must pass through Frontend intact: ${dupIdReg.body.error}`);

    const rejectedReg = await req(port, 'POST', '/api/auth/register', {
      json: {
        name: 'Rejected Applicant',
        email: 'rejected.once@msunaawan.edu.ph',
        idNumber: '1088099',
        password: 'RejectedPass2026',
        confirmPassword: 'RejectedPass2026',
        requestedRole: 'student',
      },
    });
    assert.strictEqual(rejectedReg.status, 202);
    const rejectedUser = await UserModel.findByEmail('rejected.once@msunaawan.edu.ph');
    const rejAction = await req(port, 'POST', `/api/auth/pending/${rejectedUser.id}/reject`, {
      headers: secHdr,
      json: { reason: 'Incomplete credentials' },
    });
    assert.strictEqual(rejAction.status, 200);

    const retryRejected = await req(port, 'POST', '/api/auth/register', {
      json: {
        name: 'Rejected Applicant',
        email: 'rejected.once@msunaawan.edu.ph',
        idNumber: '1088099',
        password: 'RejectedPass2026',
        confirmPassword: 'RejectedPass2026',
        requestedRole: 'student',
      },
    });
    assert.strictEqual(retryRejected.status, 409, `Expected 409 ACCOUNT_INACTIVE, got ${retryRejected.status}: ${retryRejected.text}`);
    assert.strictEqual(retryRejected.body.code, 'ACCOUNT_INACTIVE');
    assert(!frontendScrubRegex.test(retryRejected.body.error), `ACCOUNT_INACTIVE message must pass through Frontend intact: ${retryRejected.body.error}`);
    console.log('✅ Test 7 passed: Duplicate ID number and previously rejected/inactive re-registration return clear 409 errors.');

    console.log('\n🎉 ALL 7 NEW ACCOUNT VISIBILITY & ACCESS TESTS PASSED!\n');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
