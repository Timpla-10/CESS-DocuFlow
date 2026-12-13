/**
 * Isolated Mock Regression Test: Role <-> Unit/School (`origin`) Enforcement,
 * Principal Role Alias (`principal` -> `ids_principal`, strictly `IDS`),
 * College Dean CESS-Only Rule, Pending `origin` Persistence Across Cold Starts,
 * and Public `/api/auth/roles` Metadata Endpoint.
 *
 * Uses strictly isolated in-memory mocks (NEVER touches live Supabase or sends SMTP emails).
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
  console.log('🧪 MOCK REGRESSION: ROLE <-> UNIT/SCHOOL (ORIGIN) & PRINCIPAL ROLE FIXES');
  console.log('=========================================================================\n');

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
  const origSendQueuedEmail = EmailService.sendRegistrationQueuedEmail;
  const origSendActivatedEmail = EmailService.sendAccountActivatedEmail;

  const ROLES_TABLE = [
    { role_id: 1, role_name: 'Student' },
    { role_id: 2, role_name: 'CESS_Faculty' },
    { role_id: 3, role_name: 'IDS_Faculty' },
    { role_id: 4, role_name: 'College_Secretary_Admin' },
    { role_id: 5, role_name: 'College_Dean' },
    { role_id: 6, role_name: 'IDS_Principal' },
    { role_id: 7, role_name: 'Dept_Chairperson' },
  ];

  const authUsers = new Map();
  const dbUsers = new Map();
  const dbUserRoles = new Map();
  const dbMasterlist = [];
  const queuedEmails = [];

  const secId = '11111111-1111-4111-8111-111111111111';
  authUsers.set(secId, {
    id: secId,
    email: 'cess.secretary@msunaawan.edu.ph',
    user_metadata: { name: 'Carmela Ortiz', idNumber: '1000001' },
  });
  dbUsers.set(secId, {
    user_id: secId,
    university_email: 'cess.secretary@msunaawan.edu.ph',
    first_name: 'Carmela',
    last_name: 'Ortiz',
    department_or_office: 'Office of the College Secretary',
    account_status: 'Active',
    is_whitelisted: true,
    id_number: '1000001',
    created_at: '2026-01-01T08:00:00.000Z',
  });
  dbUserRoles.set(secId, 4);

  function buildNormalizedUser(userId) {
    const raw = dbUsers.get(userId);
    if (!raw) return null;
    const roleId = dbUserRoles.get(userId) || 1;
    const roleRow = ROLES_TABLE.find((r) => r.role_id === roleId) || ROLES_TABLE[0];
    return UserModel._normalizeUserRow({
      ...raw,
      user_role: [{ role_id: roleRow.role_id, role: roleRow }],
      user_office: [],
    });
  }

  AuthService._resetPendingRequestedRolesCache();
  MasterlistModel._resetFallbackStore();

  UserModel.findAll = async () => Array.from(dbUsers.keys()).map(buildNormalizedUser).filter(Boolean);
  UserModel.findById = async (id) => buildNormalizedUser(id);
  UserModel.findByEmail = async (email) => {
    const target = String(email || '').trim().toLowerCase();
    for (const [id, raw] of dbUsers.entries()) {
      if (String(raw.university_email || '').toLowerCase() === target) {
        return buildNormalizedUser(id);
      }
    }
    return null;
  };
  UserModel.findByIdNumber = async (idNum) => {
    const target = String(idNum || '').trim().toLowerCase();
    if (!target) return null;
    for (const [id, raw] of dbUsers.entries()) {
      if (String(raw.id_number || '').trim().toLowerCase() === target) {
        return buildNormalizedUser(id);
      }
    }
    return null;
  };
  UserModel.getRoleIdByName = async (name) => ROLES_TABLE.find((r) => r.role_name === name)?.role_id || null;
  UserModel.getOfficeIdByName = async () => null;
  UserModel.revokeUserOffices = async () => true;
  SessionModel.validateSession = async () => null;
  SessionModel.revokeAllUserSessions = async () => true;
  EmailService.sendRegistrationQueuedEmail = async (payload) => {
    queuedEmails.push(payload);
    return { success: true };
  };
  EmailService.sendAccountActivatedEmail = async () => ({ success: true });

  supabase.auth.admin = {
    createUser: async ({ email, user_metadata = {} }) => {
      const id = crypto.randomUUID();
      const user = { id, email, user_metadata: { ...user_metadata } };
      authUsers.set(id, user);
      return { data: { user }, error: null };
    },
    updateUserById: async (id, payload = {}) => {
      const existing = authUsers.get(id);
      if (!existing) return { data: null, error: { message: 'User not found' } };
      const updated = {
        ...existing,
        ...(payload.email ? { email: payload.email } : {}),
        user_metadata: payload.user_metadata ? { ...payload.user_metadata } : existing.user_metadata,
      };
      authUsers.set(id, updated);
      return { data: { user: updated }, error: null };
    },
    getUserById: async (id) => {
      const u = authUsers.get(id);
      return u ? { data: { user: u }, error: null } : { data: null, error: { message: 'Not found' } };
    },
    listUsers: async () => ({ data: { users: Array.from(authUsers.values()) }, error: null }),
  };

  supabase.from = (table) => {
    const filters = [];
    const chain = {
      select() { return chain; },
      eq(col, val) { filters.push({ op: 'eq', col, val }); return chain; },
      ilike(col, val) { filters.push({ op: 'ilike', col, val }); return chain; },
      order() { return chain; },
      limit() { return chain; },
      upsert(payload) {
        if (table === 'User') {
          const prev = dbUsers.get(payload.user_id) || {};
          dbUsers.set(payload.user_id, {
            ...prev,
            ...payload,
            created_at: prev.created_at || payload.created_at || new Date().toISOString(),
          });
          return Promise.resolve({ data: [dbUsers.get(payload.user_id)], error: null });
        }
        if (table === 'masterlist_entry') {
          const idx = dbMasterlist.findIndex(
            (m) => String(m.university_email).toLowerCase() === String(payload.university_email).toLowerCase()
          );
          const row = { ...payload };
          if (idx >= 0) dbMasterlist[idx] = row;
          else dbMasterlist.push(row);
          return {
            select: () => ({
              single: () => Promise.resolve({ data: row, error: null }),
            }),
          };
        }
        return Promise.resolve({ data: payload, error: null });
      },
      insert(payload) {
        if (table === 'user_role') {
          dbUserRoles.set(payload.user_id, payload.role_id);
          return Promise.resolve({ data: payload, error: null });
        }
        return Promise.resolve({ data: payload, error: null });
      },
      delete() {
        return {
          eq(col, val) {
            if (table === 'user_role' && col === 'user_id') dbUserRoles.delete(val);
            return Promise.resolve({ data: null, error: null });
          },
        };
      },
      maybeSingle() {
        return chain.then(({ data, error }) => ({
          data: Array.isArray(data) ? data[0] || null : data,
          error,
        }));
      },
      single() {
        return chain.then(({ data, error }) => ({
          data: Array.isArray(data) ? data[0] || null : data,
          error,
        }));
      },
      then(resolve, reject) {
        try {
          if (table === 'masterlist_entry') {
            const matched = dbMasterlist.filter((row) =>
              filters.every((f) => {
                if (f.op === 'eq') return row[f.col] === f.val;
                if (f.op === 'ilike') {
                  return String(row[f.col] || '').toLowerCase() === String(f.val || '').replace(/\\/g, '').toLowerCase();
                }
                return true;
              })
            );
            return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        } catch (err) {
          return Promise.reject(err).then(resolve, reject);
        }
      },
    };
    return chain;
  };

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const req = (method, p, opts) => makeRequest(port, method, p, opts);
  const secHdr = { 'x-user-email': 'cess.secretary@msunaawan.edu.ph' };

  try {
    // 1. Public role & unit catalog endpoint (`GET /api/auth/roles` & `/api/auth/registration-options`)
    const rolesRes = await req('GET', '/api/auth/roles');
    assert.strictEqual(rolesRes.status, 200);
    const deanMeta = rolesRes.body.roles.find((r) => r.role === 'dean');
    const principalMeta = rolesRes.body.roles.find((r) => r.role === 'ids_principal');
    const facultyMeta = rolesRes.body.roles.find((r) => r.role === 'faculty');

    assert(deanMeta, 'College Dean role must exist in catalog');
    assert.deepStrictEqual(deanMeta.allowedOrigins, ['CESS'], 'College Dean must allow CESS only (not IDS)');
    assert.strictEqual(deanMeta.defaultOrigin, 'CESS');

    assert(principalMeta, 'IDS Principal role must exist in catalog');
    assert.strictEqual(principalMeta.label, 'IDS Principal');
    assert(principalMeta.aliases.includes('principal'), 'Principal alias must be listed');
    assert.deepStrictEqual(principalMeta.allowedOrigins, ['IDS'], 'IDS Principal must allow IDS only');
    assert.strictEqual(principalMeta.defaultOrigin, 'IDS');

    assert.deepStrictEqual(facultyMeta.allowedOrigins, ['CESS', 'IDS']);

    const aliasRes = await req('GET', '/api/auth/registration-options');
    assert.strictEqual(aliasRes.status, 200);
    assert.strictEqual(aliasRes.body.roles.length, rolesRes.body.roles.length);
    console.log('✅ Test 1 passed: GET /api/auth/roles exposes College Dean (CESS only) and IDS Principal (IDS only).');

    // 2. Reject invalid Role <-> Origin pairs on Register (Dean + IDS, Principal + CESS, invalid role)
    const deanIdsReg = await req('POST', '/api/auth/register', {
      json: {
        name: 'Mildred Mendoza',
        email: 'mildred.mendoza@msunaawan.edu.ph',
        idNumber: '1021447',
        password: 'DeanPassword2026',
        confirmPassword: 'DeanPassword2026',
        requestedRole: 'dean',
        origin: 'IDS',
        department: 'Office of the College Dean',
      },
    });
    assert.strictEqual(deanIdsReg.status, 400, `Dean + IDS must return 400, got ${deanIdsReg.status}`);
    assert.strictEqual(deanIdsReg.body.code, 'INVALID_ROLE_ORIGIN');
    assert(/IDS/i.test(deanIdsReg.body.error) && /College Dean/i.test(deanIdsReg.body.error));

    const principalCessReg = await req('POST', '/api/auth/register', {
      json: {
        name: 'Dr. Noel Principal',
        email: 'noel.principal@msunaawan.edu.ph',
        idNumber: '1021448',
        password: 'PrincipalPass2026',
        confirmPassword: 'PrincipalPass2026',
        requestedRole: 'principal',
        origin: 'CESS',
        department: 'Integrated Developmental School',
      },
    });
    assert.strictEqual(principalCessReg.status, 400, `Principal + CESS must return 400, got ${principalCessReg.status}`);
    assert.strictEqual(principalCessReg.body.code, 'INVALID_ROLE_ORIGIN');

    const badRoleReg = await req('POST', '/api/auth/register', {
      json: {
        name: 'Invalid Role User',
        email: 'badrole.reg@msunaawan.edu.ph',
        idNumber: '1021449',
        password: 'ValidPassword2026',
        confirmPassword: 'ValidPassword2026',
        requestedRole: 'superadmin',
      },
    });
    assert.strictEqual(badRoleReg.status, 400, 'Unknown role must return 400 instead of silently downgrading to student');
    assert.strictEqual(badRoleReg.body.code, 'INVALID_ROLE');
    console.log('✅ Test 2 passed: Self-registration rejects Dean+IDS, Principal+CESS, and unknown roles with 400.');

    // 3. Register as `principal` alias (omitting origin -> auto-defaults to IDS) & survive cold start
    const principalReg = await req('POST', '/api/auth/register', {
      json: {
        name: 'Dr. Teresa Principal',
        email: 'teresa.principal@msunaawan.edu.ph',
        idNumber: '1021500',
        password: 'PrincipalPass2026',
        confirmPassword: 'PrincipalPass2026',
        requestedRole: 'principal',
        department: 'Integrated Developmental School',
      },
    });
    assert.strictEqual(principalReg.status, 202, `Principal register failed: ${JSON.stringify(principalReg.body)}`);
    const dbPrincipalRow = await UserModel.findByEmail('teresa.principal@msunaawan.edu.ph');
    assert(dbPrincipalRow, 'Pending principal row must exist');
    assert.strictEqual(dbPrincipalRow.role, 'student', 'Unapproved principal must stay capped to student in DB');
    assert.strictEqual(authUsers.get(dbPrincipalRow.id).user_metadata.requestedRole, 'ids_principal');
    assert.strictEqual(authUsers.get(dbPrincipalRow.id).user_metadata.requestedOrigin, 'IDS');
    assert.strictEqual(queuedEmails[queuedEmails.length - 1]?.requestedRole, 'ids_principal');

    // Simulate cold start -> verify GET /api/auth/pending preserves BOTH requestedRole='ids_principal' AND origin='IDS'!
    AuthService._resetPendingRequestedRolesCache();
    const pendingRes = await req('GET', '/api/auth/pending', { headers: secHdr });
    assert.strictEqual(pendingRes.status, 200);
    const pendingPrincipal = pendingRes.body.pendingRegistrations.find(
      (p) => p.email === 'teresa.principal@msunaawan.edu.ph'
    );
    assert(pendingPrincipal, 'Pending principal must appear in GET /api/auth/pending');
    assert.strictEqual(pendingPrincipal.requestedRole, 'ids_principal');
    assert.strictEqual(pendingPrincipal.requestedRoleLabel, 'IDS Principal');
    assert.strictEqual(pendingPrincipal.origin, 'IDS', 'Pending principal must preserve IDS origin across cold start');
    assert.strictEqual(pendingPrincipal.requestedOrigin, 'IDS');

    // Reject bad override on approve, then approve cleanly using alias `'principal'` (auto-resolves IDS!)
    const badApprove = await req('POST', `/api/auth/pending/${pendingPrincipal.id}/approve`, {
      headers: secHdr,
      json: { role: 'principal', origin: 'CESS' },
    });
    assert.strictEqual(badApprove.status, 400);
    assert.strictEqual(badApprove.body.code, 'INVALID_ROLE_ORIGIN');

    const okApprove = await req('POST', `/api/auth/pending/${pendingPrincipal.id}/approve`, {
      headers: secHdr,
      json: { role: 'principal', department: 'Integrated Developmental School' },
    });
    assert.strictEqual(okApprove.status, 200, `Approve principal failed: ${JSON.stringify(okApprove.body)}`);
    assert.strictEqual(okApprove.body.user.role, 'ids_principal');
    assert.strictEqual(okApprove.body.user.origin, 'IDS');
    assert.strictEqual(okApprove.body.user.dbRoleName, 'IDS_Principal');
    assert.strictEqual(authUsers.get(pendingPrincipal.id).user_metadata.requestedRole, null);
    assert.strictEqual(authUsers.get(pendingPrincipal.id).user_metadata.requestedOrigin, null);
    console.log('✅ Test 3 passed: Principal registration preserves requestedRole + IDS origin across cold starts and approves cleanly.');

    // 4. Admin user management & masterlist single/batch validation
    const badUserCreate = await req('POST', '/api/auth/users', {
      headers: secHdr,
      json: {
        name: 'Bad Dean IDS',
        email: 'bad.dean.ids@msunaawan.edu.ph',
        role: 'dean',
        origin: 'IDS',
      },
    });
    assert.strictEqual(badUserCreate.status, 400);
    assert.strictEqual(badUserCreate.body.code, 'INVALID_ROLE_ORIGIN');

    const badMasterlistSingle = await req('POST', '/api/auth/masterlist', {
      headers: secHdr,
      json: {
        name: 'Bad Principal CESS',
        email: 'bad.principal.cess@msunaawan.edu.ph',
        role: 'ids_principal',
        origin: 'CESS',
      },
    });
    assert.strictEqual(badMasterlistSingle.status, 400);
    assert.strictEqual(badMasterlistSingle.body.code, 'INVALID_ROLE_ORIGIN');

    const okMasterlistPrincipal = await req('POST', '/api/auth/masterlist', {
      headers: secHdr,
      json: {
        name: 'Masterlist Principal',
        email: 'ml.principal@msunaawan.edu.ph',
        idNumber: '1021600',
        role: 'principal',
        department: 'Integrated Developmental School',
      },
    });
    assert.strictEqual(okMasterlistPrincipal.status, 201);
    assert.strictEqual(okMasterlistPrincipal.body.user.role, 'ids_principal');
    assert.strictEqual(okMasterlistPrincipal.body.user.origin, 'IDS');

    const batchImport = await req('POST', '/api/auth/masterlist/import', {
      headers: secHdr,
      json: {
        term: 'AY 2026-2027',
        entries: [
          { name: 'Valid Dean CESS', email: 'valid.dean@msunaawan.edu.ph', role: 'dean', origin: 'CESS' },
          { name: 'Valid Principal Alias', email: 'valid.principal@msunaawan.edu.ph', role: 'principal', origin: 'IDS' },
          { name: 'Invalid Dean IDS', email: 'invalid.dean.ids@msunaawan.edu.ph', role: 'dean', origin: 'IDS' },
          { name: 'Invalid Principal CESS', email: 'invalid.prin.cess@msunaawan.edu.ph', role: 'ids_principal', origin: 'CESS' },
        ],
      },
    });
    assert.strictEqual(batchImport.status, 201);
    assert.strictEqual(batchImport.body.importedCount, 2);
    assert.strictEqual(batchImport.body.invalidEntries.length, 2);
    console.log('✅ Test 4 passed: Admin user & masterlist endpoints block invalid role-origin pairs and normalize principal alias.');

    // 5. Swagger spec check
    const swaggerRes = await req('GET', '/api-docs.json');
    assert.strictEqual(swaggerRes.status, 200);
    assert(swaggerRes.body.paths['/api/auth/roles'], 'Swagger must document GET /api/auth/roles');
    const roleEnum = swaggerRes.body.paths['/api/auth/register'].post.requestBody.content['application/json'].schema.properties.requestedRole.enum;
    assert(roleEnum.includes('ids_principal') && roleEnum.includes('principal'), 'Swagger register requestedRole must include ids_principal & principal');
    console.log('✅ Test 5 passed: Swagger /api-docs.json updated cleanly.');

    console.log('\n🎉 ALL ROLE-ORIGIN & PRINCIPAL BACKEND REGRESSION TESTS PASSED!');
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
    EmailService.sendRegistrationQueuedEmail = origSendQueuedEmail;
    EmailService.sendAccountActivatedEmail = origSendActivatedEmail;
    AuthService._resetPendingRequestedRolesCache();
    MasterlistModel._resetFallbackStore();
  }
}

runTests().catch((err) => {
  console.error('❌ TEST FAILED:', err);
  process.exit(1);
});
