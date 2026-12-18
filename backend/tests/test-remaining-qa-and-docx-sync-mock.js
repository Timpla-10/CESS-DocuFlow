/**
 * Isolated Mock Regression Test Suite: Remaining QA Backend Fixes & Frontend Sync
 *
 * Covers (100% isolated in-memory, zero live Supabase DB/Storage or SMTP writes):
 *  1. DELETE /api/auth/users/:id — Secretary permanent deletion for mistaken/unused accounts,
 *     self-delete guard (400), RBAC guard (403), and document audit-trail protection (409 + forceDeactivate).
 *  2. idNumber format & length validation — blocks 21-digit garbage ("123123123123123123123"),
 *     repeated characters ("00000000"), symbols, and >12 pure digits while accepting valid MSU IDs;
 *     exposes idNumberPolicy on GET /api/auth/password-policy.
 *  3. Vercel-safe /api/document-types/files — Supabase Storage upload (no local disk writes),
 *     magic-byte verification, genuine .docx binary download (never index.html), and mammoth HTML preview.
 *  4. Official Syllabus Template & Faculty Syllabi — real binary download & mammoth .docx HTML preview,
 *     serverless cold-start recovery from Storage, and syllabus RBAC enforcement.
 *  5. OVCSAS role, routing (Dean -> VCAF -> OVCSAS -> Chancellor), privilege-escalation cap,
 *     and avatarUrl / signatureUrl exposure on normalized user profiles.
 */

const assert = require('assert');
const http = require('http');
const crypto = require('crypto');

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://mock.placeholder.invalid';

const app = require('../server');
const supabase = require('../config/database');
const SessionModel = require('../models/sessionModel');
const UserModel = require('../models/userModel');
const MasterlistModel = require('../models/masterlistModel');
const DirectoryModel = require('../models/directoryModel');
const WorkflowRouteModel = require('../models/workflowRouteModel');
const EmailService = require('../services/emailService');
const FileStorageService = require('../services/fileStorageService');
const {
  ROLES,
  getDefaultRouteForRole,
  validateRouteTransition,
  toDbRoleName,
  fromDbRoleName,
} = require('../utils/roles');

const ROLE_IDS = {
  Student: 1,
  CESS_Faculty: 2,
  IDS_Faculty: 3,
  IDS_Principal: 4,
  Dept_Chairperson: 5,
  College_Dean: 6,
  OVCAA: 7,
  VCAF: 8,
  OVCSAS: 9,
  Chancellor: 10,
  College_Secretary_Admin: 11,
};

const OFFICE_IDS = {
  'College Secretary': 1,
  'Department Chairperson': 2,
  'IDS Principal': 3,
  'College Dean': 4,
  OVCAA: 5,
  VCAF: 6,
  OVCSAS: 7,
  'Office of the Chancellor': 8,
};

const ROLE_NAME_BY_ID = Object.fromEntries(Object.entries(ROLE_IDS).map(([k, v]) => [v, k]));
const OFFICE_NAME_BY_ID = Object.fromEntries(Object.entries(OFFICE_IDS).map(([k, v]) => [v, k]));

// In-memory tables
const db = {
  users: new Map(), // user_id -> raw User row
  userRoles: new Map(), // user_id -> [{ role_id }]
  userOffices: new Map(), // user_id -> [{ office_id }]
  documents: [], // { document_id, requester_id }
  authUsers: new Map(), // user_id -> { id, email, user_metadata }
  deletedAuthIds: [],
  revokedSessionUserIds: [],
  masterlist: new Map(), // entry_id -> row
  announcements: new Map(), // announcement_id -> row
  announcementSeq: 500,
};

function seedUser({
  id,
  email,
  first_name,
  last_name,
  dbRoleName,
  department_or_office = 'CESS',
  account_status = 'Active',
  is_whitelisted = true,
  id_number = null,
  avatar_url = null,
  signature_url = null,
  officeName = null,
}) {
  db.users.set(id, {
    user_id: id,
    university_email: email.toLowerCase(),
    first_name,
    last_name,
    department_or_office,
    account_status,
    is_whitelisted,
    id_number,
    avatar_url,
    signature_url,
    created_at: '2026-11-01T08:00:00.000Z',
    updated_at: '2026-11-01T08:00:00.000Z',
  });
  db.userRoles.set(id, [{ role_id: ROLE_IDS[dbRoleName] || 1 }]);
  db.userOffices.set(id, officeName && OFFICE_IDS[officeName] ? [{ office_id: OFFICE_IDS[officeName] }] : []);
  db.authUsers.set(id, {
    id,
    email: email.toLowerCase(),
    user_metadata: {
      name: `${first_name} ${last_name}`.trim(),
      idNumber: id_number || undefined,
      accountClaimed: true,
    },
  });
}

function hydrateUserJoin(row) {
  if (!row) return null;
  const roles = (db.userRoles.get(row.user_id) || []).map((ur) => ({
    role_id: ur.role_id,
    role: { role_id: ur.role_id, role_name: ROLE_NAME_BY_ID[ur.role_id] || 'Student' },
  }));
  const offices = (db.userOffices.get(row.user_id) || []).map((uo) => ({
    office_id: uo.office_id,
    office: {
      office_id: uo.office_id,
      office_name: OFFICE_NAME_BY_ID[uo.office_id] || 'College Secretary',
      office_type: 'Internal_Review',
    },
  }));
  return { ...row, user_role: roles, user_office: offices };
}

// Seed base actors
const SEC_ID = '11111111-1111-4111-8111-111111111111';
const STU_ID = '22222222-2222-4222-8222-222222222222';
const FAC_ID = '33333333-3333-4333-8333-333333333333';
const IDS_STU_ID = '44444444-4444-4444-8444-444444444444';
const MISTAKEN_ID = '55555555-5555-4555-8555-555555555555';
const DOC_OWNER_ID = '66666666-6666-4666-8666-666666666666';

seedUser({
  id: SEC_ID,
  email: 'secretary@msunaawan.edu.ph',
  first_name: 'Carmela',
  last_name: 'Ortiz',
  dbRoleName: 'College_Secretary_Admin',
  department_or_office: 'Office of the College Secretary',
  id_number: 'EMP-2020-01',
  avatar_url: 'https://cdn.example.invalid/avatars/sec.png',
  signature_url: 'https://cdn.example.invalid/sigs/sec.png',
  officeName: 'College Secretary',
});
seedUser({
  id: STU_ID,
  email: 'juan.student@msunaawan.edu.ph',
  first_name: 'Juan',
  last_name: 'Dela Cruz',
  dbRoleName: 'Student',
  department_or_office: 'BSEd English',
  id_number: '2024-0012',
});
seedUser({
  id: FAC_ID,
  email: 'ana.faculty@msunaawan.edu.ph',
  first_name: 'Ana',
  last_name: 'Lim',
  dbRoleName: 'CESS_Faculty',
  department_or_office: 'Department of Secondary and Elementary Education',
  id_number: 'EMP-2022-04',
});
seedUser({
  id: IDS_STU_ID,
  email: 'ids.student@msunaawan.edu.ph',
  first_name: 'Lito',
  last_name: 'Santos',
  dbRoleName: 'Student',
  department_or_office: 'Integrated Developmental School',
  id_number: '2025-0088',
});
seedUser({
  id: MISTAKEN_ID,
  email: 'mistaken.signup@msunaawan.edu.ph',
  first_name: 'Kaye',
  last_name: 'Mistake',
  dbRoleName: 'CESS_Faculty',
  department_or_office: 'Department of Social Sciences and Humanities',
  account_status: 'Inactive',
  is_whitelisted: false,
  id_number: 'EMP-2026-10',
});
seedUser({
  id: DOC_OWNER_ID,
  email: 'has.docs@msunaawan.edu.ph',
  first_name: 'Pedro',
  last_name: 'Submitted',
  dbRoleName: 'Student',
  department_or_office: 'BSEd Mathematics',
  id_number: '2024-0099',
});

db.documents.push({
  document_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  requester_id: DOC_OWNER_ID,
});

// Masterlist entry claimed by MISTAKEN_ID so we test unlinking on delete
db.masterlist.set('ml-1', {
  entry_id: 'ml-1',
  university_email: 'mistaken.signup@msunaawan.edu.ph',
  full_name: 'Kaye Mistake',
  id_number: 'EMP-2026-10',
  role: 'faculty',
  origin: 'CESS',
  department: 'DSSH',
  academic_term: '2026-2027',
  is_active: true,
  claimed_user_id: MISTAKEN_ID,
  claimed_at: '2026-11-29T08:00:00.000Z',
  created_at: '2026-11-29T08:00:00.000Z',
  updated_at: '2026-11-29T08:00:00.000Z',
});

// Stub Supabase query builder & auth admin
function makeBuilder(table) {
  const state = {
    op: 'select',
    filters: [],
    payload: null,
    limitCount: null,
    singleMode: null,
  };

  function matchesFilters(row) {
    return state.filters.every(({ type, col, val }) => {
      const actual = row[col];
      if (type === 'eq') return String(actual ?? '') === String(val ?? '');
      if (type === 'ilike') {
        const cleanVal = String(val || '').replace(/\\([%_\\])/g, '$1').toLowerCase();
        return String(actual || '').toLowerCase() === cleanVal;
      }
      return true;
    });
  }

  function execute() {
    if (table === 'User') {
      if (state.op === 'select') {
        const rows = Array.from(db.users.values()).filter(matchesFilters).map(hydrateUserJoin);
        if (state.singleMode === 'maybeSingle') return { data: rows[0] || null, error: null };
        if (state.singleMode === 'single') return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'Not found' } };
        return { data: rows, error: null };
      }
      if (state.op === 'upsert') {
        const rec = state.payload;
        const prev = db.users.get(rec.user_id) || {};
        db.users.set(rec.user_id, {
          ...prev,
          ...rec,
          created_at: prev.created_at || new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        return { data: hydrateUserJoin(db.users.get(rec.user_id)), error: null };
      }
      if (state.op === 'update') {
        const updated = [];
        for (const [uid, row] of db.users.entries()) {
          if (matchesFilters(row)) {
            const next = { ...row, ...state.payload };
            db.users.set(uid, next);
            updated.push(hydrateUserJoin(next));
          }
        }
        return { data: state.singleMode ? updated[0] || null : updated, error: null };
      }
      if (state.op === 'delete') {
        for (const [uid, row] of Array.from(db.users.entries())) {
          if (matchesFilters(row)) db.users.delete(uid);
        }
        return { data: null, error: null };
      }
    }

    if (table === 'role') {
      const rows = Object.entries(ROLE_IDS).map(([role_name, role_id]) => ({ role_id, role_name })).filter(matchesFilters);
      return { data: state.singleMode ? rows[0] || null : rows, error: null };
    }

    if (table === 'office') {
      const rows = Object.entries(OFFICE_IDS).map(([office_name, office_id]) => ({ office_id, office_name })).filter(matchesFilters);
      return { data: state.singleMode ? rows[0] || null : rows, error: null };
    }

    if (table === 'user_role') {
      if (state.op === 'delete') {
        const uid = state.filters.find((f) => f.col === 'user_id')?.val;
        if (uid) db.userRoles.set(uid, []);
        return { data: null, error: null };
      }
      if (state.op === 'insert') {
        const rec = state.payload;
        const list = db.userRoles.get(rec.user_id) || [];
        list.push({ role_id: rec.role_id });
        db.userRoles.set(rec.user_id, list);
        return { data: rec, error: null };
      }
    }

    if (table === 'user_office') {
      if (state.op === 'delete') {
        const uid = state.filters.find((f) => f.col === 'user_id')?.val;
        if (uid) db.userOffices.set(uid, []);
        return { data: null, error: null };
      }
      if (state.op === 'insert') {
        const rec = state.payload;
        const list = db.userOffices.get(rec.user_id) || [];
        list.push({ office_id: rec.office_id });
        db.userOffices.set(rec.user_id, list);
        return { data: rec, error: null };
      }
    }

    if (table === 'document_request') {
      let rows = db.documents.filter(matchesFilters);
      if (state.limitCount) rows = rows.slice(0, state.limitCount);
      return { data: rows, error: null };
    }

    if (table === 'masterlist_entry') {
      if (state.op === 'select') {
        const rows = Array.from(db.masterlist.values()).filter(matchesFilters);
        return { data: state.singleMode ? rows[0] || null : rows, error: null };
      }
      if (state.op === 'upsert') {
        const rec = state.payload;
        const existing = Array.from(db.masterlist.values()).find(
          (r) => r.university_email === rec.university_email
        );
        const entryId = existing?.entry_id || rec.entry_id || crypto.randomUUID();
        const saved = { ...existing, ...rec, entry_id: entryId };
        db.masterlist.set(entryId, saved);
        return { data: saved, error: null };
      }
      if (state.op === 'update') {
        const updated = [];
        for (const [eid, row] of db.masterlist.entries()) {
          if (matchesFilters(row)) {
            const next = { ...row, ...state.payload };
            db.masterlist.set(eid, next);
            updated.push(next);
          }
        }
        return { data: state.singleMode ? updated[0] || null : updated, error: null };
      }
    }

    if (table === 'faculty_profile') {
      if (state.op === 'select') return { data: null, error: null };
      if (state.op === 'insert') return { data: { profile_id: 901, ...state.payload }, error: null };
      return { data: null, error: null };
    }

    if (table === 'subject') {
      if (state.op === 'select') return { data: null, error: null };
      if (state.op === 'insert') return { data: { subject_id: 801, ...state.payload }, error: null };
      return { data: null, error: null };
    }

    if (table === 'syllabus') {
      if (state.op === 'select') return { data: state.singleMode ? null : [], error: null };
      if (state.op === 'insert') return { data: { syllabus_id: 701, ...state.payload }, error: null };
      return { data: null, error: null };
    }

    if (table === 'announcement') {
      if (state.op === 'select') {
        const rows = Array.from(db.announcements.values()).filter(matchesFilters);
        return { data: state.singleMode ? rows[0] || null : rows, error: null };
      }
      if (state.op === 'insert') {
        const id = ++db.announcementSeq;
        const row = {
          announcement_id: id,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ...state.payload,
        };
        db.announcements.set(id, row);
        return { data: row, error: null };
      }
      if (state.op === 'update') {
        const updated = [];
        for (const [aid, row] of db.announcements.entries()) {
          if (matchesFilters(row)) {
            const next = { ...row, ...state.payload };
            db.announcements.set(aid, next);
            updated.push(next);
          }
        }
        return { data: state.singleMode ? updated[0] || null : updated, error: null };
      }
    }

    // Default safe no-op for auxiliary tables (notification_log, notification_preference, document_type)
    return { data: state.singleMode ? null : [], error: null };
  }

  const builder = {
    select() { return builder; },
    insert(p) { state.op = 'insert'; state.payload = p; return builder; },
    update(p) { state.op = 'update'; state.payload = p; return builder; },
    upsert(p) { state.op = 'upsert'; state.payload = p; return builder; },
    delete() { state.op = 'delete'; return builder; },
    eq(col, val) { state.filters.push({ type: 'eq', col, val }); return builder; },
    ilike(col, val) { state.filters.push({ type: 'ilike', col, val }); return builder; },
    order() { return builder; },
    limit(n) { state.limitCount = n; return builder; },
    maybeSingle() { state.singleMode = 'maybeSingle'; return Promise.resolve(execute()); },
    single() { state.singleMode = 'single'; return Promise.resolve(execute()); },
    then(resolve, reject) { return Promise.resolve(execute()).then(resolve, reject); },
    catch(onReject) { return Promise.resolve(execute()).catch(onReject); },
  };
  return builder;
}

supabase.from = (table) => makeBuilder(table);
supabase.auth = {
  admin: {
    async getUserById(id) {
      const u = db.authUsers.get(id);
      return u ? { data: { user: u }, error: null } : { data: null, error: { message: 'Not found' } };
    },
    async listUsers() {
      return { data: { users: Array.from(db.authUsers.values()), nextPage: null }, error: null };
    },
    async createUser({ email, user_metadata }) {
      const cleanEmail = String(email).toLowerCase();
      const dup = Array.from(db.authUsers.values()).find((u) => u.email === cleanEmail);
      if (dup) return { data: null, error: { message: 'User already registered' } };
      const id = crypto.randomUUID();
      const created = { id, email: cleanEmail, user_metadata: user_metadata || {} };
      db.authUsers.set(id, created);
      return { data: { user: created }, error: null };
    },
    async updateUserById(id, payload) {
      const existing = db.authUsers.get(id) || { id, email: payload.email || '', user_metadata: {} };
      const next = {
        ...existing,
        ...(payload.email ? { email: payload.email } : {}),
        ...(payload.user_metadata ? { user_metadata: payload.user_metadata } : {}),
      };
      db.authUsers.set(id, next);
      return { data: { user: next }, error: null };
    },
    async deleteUser(id) {
      db.authUsers.delete(id);
      db.deletedAuthIds.push(id);
      return { data: {}, error: null };
    },
  },
};

// Stub sessions & emails
const TOKENS = {
  sec: 'sess_sec_mock_token',
  stu: 'sess_stu_mock_token',
  fac: 'sess_fac_mock_token',
  idsStu: 'sess_ids_stu_mock_token',
};
const TOKEN_TO_UID = {
  [TOKENS.sec]: SEC_ID,
  [TOKENS.stu]: STU_ID,
  [TOKENS.fac]: FAC_ID,
  [TOKENS.idsStu]: IDS_STU_ID,
};

SessionModel.validateSession = async (rawToken) => {
  const clean = String(rawToken || '').replace(/^Bearer\s+/i, '').trim();
  const uid = TOKEN_TO_UID[clean];
  if (!uid) return { valid: false, status: 401, reason: 'Invalid session' };
  const row = db.users.get(uid);
  const roleEntry = db.userRoles.get(uid)?.[0];
  const roleInfo = fromDbRoleName(ROLE_NAME_BY_ID[roleEntry?.role_id] || 'Student');
  return {
    valid: true,
    session: {
      sessionId: `sid-${uid}`,
      userId: uid,
      email: row?.university_email || '',
      role: roleInfo.role,
      origin: roleInfo.origin,
      rememberMe: true,
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      lastActiveAt: new Date().toISOString(),
      ttlMs: 86400000,
    },
  };
};
SessionModel.revokeAllUserSessions = async (uid) => {
  db.revokedSessionUserIds.push(uid);
  return true;
};

EmailService.sendRegistrationQueuedEmail = async () => ({ success: true });
EmailService.sendAccountActivatedEmail = async () => ({ success: true });

// Helper HTTP client
function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function request(port, method, reqPath, { body = null, token = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payloadStr = body !== null && typeof body === 'object' && !Buffer.isBuffer(body)
      ? JSON.stringify(body)
      : body;
    const reqHeaders = { ...headers };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;
    if (payloadStr !== null && payloadStr !== undefined && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (payloadStr !== null && payloadStr !== undefined) {
      reqHeaders['Content-Length'] = Buffer.byteLength(payloadStr);
    }

    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const rawBuffer = Buffer.concat(chunks);
          const text = rawBuffer.toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // non-JSON response (binary or HTML)
          }
          resolve({ status: res.statusCode, headers: res.headers, buffer: rawBuffer, text, body: json });
        });
      }
    );
    req.on('error', reject);
    if (payloadStr !== null && payloadStr !== undefined) req.write(payloadStr);
    req.end();
  });
}

async function runTests() {
  const { server, port } = await startServer();
  FileStorageService._clearMemoryStore();

  try {
    console.log('========================================================================');
    console.log('🧪 MOCK REGRESSION: QA REMAINING FIXES, DOCX PREVIEW & OVCSAS SYNC');
    console.log('========================================================================\n');

    // =========================================================================
    // TEST 1: DELETE /api/auth/users/:id (Secretary Account Removal + Guards)
    // =========================================================================
    const nonSecDel = await request(port, 'DELETE', `/api/auth/users/${MISTAKEN_ID}`, { token: TOKENS.stu });
    assert.strictEqual(nonSecDel.status, 403, 'Non-secretary must be blocked from deleting accounts');

    const selfDel = await request(port, 'DELETE', `/api/auth/users/${SEC_ID}`, { token: TOKENS.sec });
    assert.strictEqual(selfDel.status, 400, 'Secretary must not delete own account');

    const missingDel = await request(port, 'DELETE', '/api/auth/users/99999999-9999-4999-8999-999999999999', {
      token: TOKENS.sec,
    });
    assert.strictEqual(missingDel.status, 404, 'Unknown user ID must return 404');

    // Account with submitted documents -> blocked with 409 USER_HAS_DOCUMENTS
    const docOwnerDel = await request(port, 'DELETE', `/api/auth/users/${DOC_OWNER_ID}`, { token: TOKENS.sec });
    assert.strictEqual(docOwnerDel.status, 409, 'User with submitted documents must be protected with 409');
    assert.strictEqual(docOwnerDel.body.code, 'USER_HAS_DOCUMENTS');
    assert(db.users.has(DOC_OWNER_ID), 'User with documents must remain in DB');

    // Passing ?forceDeactivate=true safely soft-deactivates instead of failing
    const docOwnerForce = await request(
      port,
      'DELETE',
      `/api/auth/users/${DOC_OWNER_ID}?forceDeactivate=true`,
      { token: TOKENS.sec }
    );
    assert.strictEqual(docOwnerForce.status, 200);
    assert.strictEqual(docOwnerForce.body.mode, 'soft_deactivated');
    assert.strictEqual(docOwnerForce.body.deactivated, true);
    assert.strictEqual(db.users.get(DOC_OWNER_ID).account_status, 'Inactive');

    // Mistaken/unused account with NO documents -> hard-deleted cleanly from DB + Auth + unlinked from Masterlist
    const hardDel = await request(port, 'DELETE', `/api/auth/users/${MISTAKEN_ID}`, {
      token: TOKENS.sec,
      body: { reason: 'Duplicate mistaken signup' },
    });
    assert.strictEqual(hardDel.status, 200, `Hard delete failed: ${JSON.stringify(hardDel.body)}`);
    assert.strictEqual(hardDel.body.deleted, true);
    assert.strictEqual(hardDel.body.mode, 'hard_deleted');
    assert(!db.users.has(MISTAKEN_ID), 'Deleted user must be removed from "User" table');
    assert(db.deletedAuthIds.includes(MISTAKEN_ID), 'Deleted user must be removed from Supabase Auth');
    assert(db.revokedSessionUserIds.includes(MISTAKEN_ID), 'All sessions must be revoked on delete');
    assert.strictEqual(db.masterlist.get('ml-1').claimed_user_id, null, 'Masterlist claim must be unlinked');

    console.log('✅ Test 1 passed: DELETE /api/auth/users/:id hard-deletes unused accounts, unlinks masterlist, and guards docs/RBAC/self.');

    // =========================================================================
    // TEST 2: idNumber Format & Length Validation (QA Page 5)
    // =========================================================================
    const policyRes = await request(port, 'GET', '/api/auth/password-policy');
    assert.strictEqual(policyRes.status, 200);
    assert(policyRes.body.idNumberPolicy, 'GET /api/auth/password-policy must expose idNumberPolicy');
    assert.strictEqual(policyRes.body.idNumberPolicy.minLength, 4);
    assert.strictEqual(policyRes.body.idNumberPolicy.maxLength, 20);
    assert.strictEqual(policyRes.body.idNumberPolicy.maxPureDigits, 10);

    const invalidIds = [
      '123123123123123123123', // exact 21-digit QA screenshot input
      '12345678901',           // 11 pure digits (> 10 max matching Frontend)
      '00000000',              // repeated single character
      '12',                    // too short
      'ABCDEFG',               // letters-only (no digit)
      '2024@0012',             // invalid symbol
      '2024--0012',            // double hyphen
    ];

    for (const badId of invalidIds) {
      const badReg = await request(port, 'POST', '/api/auth/register', {
        body: {
          name: 'Test Student',
          email: 'badid.test@msunaawan.edu.ph',
          idNumber: badId,
          password: 'ValidPassword2026',
          confirmPassword: 'ValidPassword2026',
          requestedRole: 'student',
        },
      });
      assert.strictEqual(badReg.status, 400, `Expected 400 for invalid idNumber '${badId}', got ${badReg.status}`);
      assert.strictEqual(badReg.body.code, 'INVALID_ID_NUMBER', `Expected INVALID_ID_NUMBER for '${badId}'`);
    }

    // Valid institutional IDs succeed cleanly
    const validReg = await request(port, 'POST', '/api/auth/register', {
      body: {
        name: 'Maria Valid',
        email: 'maria.valid@msunaawan.edu.ph',
        idNumber: '2026-0145',
        password: 'ValidPassword2026',
        confirmPassword: 'ValidPassword2026',
        requestedRole: 'student',
      },
    });
    assert.strictEqual(validReg.status, 202, `Expected 202 for valid idNumber, got ${validReg.status}`);

    // Pure numeric 7-digit MSU ID (from QA Page 9 screenshot: 1016773) also succeeds
    const numericIdReg = await request(port, 'POST', '/api/auth/register', {
      body: {
        name: 'Numeric Student',
        email: 'numeric.student@msunaawan.edu.ph',
        idNumber: '1016773',
        password: 'ValidPassword2026',
        confirmPassword: 'ValidPassword2026',
        requestedRole: 'student',
      },
    });
    assert.strictEqual(numericIdReg.status, 202);

    // Admin saveUser & whitelist import also validate idNumber
    const badAdminSave = await request(port, 'POST', '/api/auth/users', {
      token: TOKENS.sec,
      body: {
        name: 'Bad Admin ID',
        email: 'bad.admin.id@msunaawan.edu.ph',
        idNumber: '123123123123123123123',
        role: 'student',
      },
    });
    assert.strictEqual(badAdminSave.status, 400);
    assert.strictEqual(badAdminSave.body.code, 'INVALID_ID_NUMBER');

    const mixedImport = await request(port, 'POST', '/api/auth/whitelist/import', {
      token: TOKENS.sec,
      body: {
        term: '2026-2027',
        entries: [
          { email: 'good.wl@msunaawan.edu.ph', name: 'Good WL', idNumber: 'EMP-2026-44', role: 'faculty' },
          { email: 'bad.wl@msunaawan.edu.ph', name: 'Bad WL', idNumber: '123123123123123123123', role: 'student' },
          { email: 'dupid.wl@msunaawan.edu.ph', name: 'Dup ID WL', idNumber: '2024-0012', role: 'student' },
        ],
      },
    });
    assert.strictEqual(mixedImport.status, 201);
    assert.strictEqual(mixedImport.body.importedCount, 1);
    assert.strictEqual(mixedImport.body.invalidEntries.length, 2);

    // Cross-table & intra-table duplicate idNumber ownership checks (matching DevOps uq_user_id_number_lower)
    const dupIdAdminCreate = await request(port, 'POST', '/api/auth/users', {
      token: TOKENS.sec,
      body: {
        name: 'Duplicate ID User',
        email: 'dup.id.user@msunaawan.edu.ph',
        idNumber: '2024-0012', // already owned by STU_ID (juan.student)
        role: 'student',
      },
    });
    assert.strictEqual(dupIdAdminCreate.status, 409, 'Admin duplicate idNumber must return 409');
    assert.strictEqual(dupIdAdminCreate.body.code, 'DUPLICATE_ID_NUMBER');

    // Public self-registration with another user's existing idNumber -> clear 409 DUPLICATE_ID_NUMBER (no 500, no duplicate row, no silent fake 202)
    const beforeCount = db.users.size;
    const dupIdPublicReg = await request(port, 'POST', '/api/auth/register', {
      body: {
        name: 'Impostor Student',
        email: 'impostor.id@msunaawan.edu.ph',
        idNumber: '2024-0012',
        password: 'ValidPassword2026',
        confirmPassword: 'ValidPassword2026',
        requestedRole: 'student',
      },
    });
    assert.strictEqual(dupIdPublicReg.status, 409, 'Duplicate idNumber on public register must return clear 409 DUPLICATE_ID_NUMBER');
    assert.strictEqual(dupIdPublicReg.body.code, 'DUPLICATE_ID_NUMBER');
    assert.strictEqual(db.users.size, beforeCount, 'Duplicate idNumber registration must NOT create a conflicting User row');

    console.log('✅ Test 2 passed: idNumber 10-digit cap, format validation, and cross-table duplicate ID uniqueness guard verified.');

    // =========================================================================
    // TEST 3: Vercel-safe /api/document-types/files Upload, Download & DOCX HTML Preview
    // =========================================================================
    const realDocxBuffer = FileStorageService.buildValidDocxBuffer({
      title: 'MSU-Naawan Official Course Syllabus 2026',
      subtitle: 'College of Education and Social Sciences',
      sections: [
        {
          heading: 'Outcomes-Based Education Learning Plan',
          lines: [
            'Course Code: EDUC 310 — Curriculum Development',
            'All CESS faculty must align weekly outcomes with CHED PSG.',
          ],
        },
      ],
    });

    // Non-secretary blocked (403)
    const stuUpload = await request(port, 'POST', '/api/document-types/files', {
      token: TOKENS.stu,
      body: {
        fileName: 'Forbidden.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        contentBase64: realDocxBuffer.toString('base64'),
        kind: 'template',
      },
    });
    assert.strictEqual(stuUpload.status, 403);

    // Forged .docx (plain text pretending to be .docx) rejected by magic-byte check (400)
    const forgedUpload = await request(port, 'POST', '/api/document-types/files', {
      token: TOKENS.sec,
      body: {
        fileName: 'Forged.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        contentBase64: Buffer.from('not a real docx file', 'utf8').toString('base64'),
        kind: 'template',
      },
    });
    assert.strictEqual(forgedUpload.status, 400);
    assert.strictEqual(forgedUpload.body.code, 'INVALID_FILE_SIGNATURE');

    // Genuine .docx upload via Frontend's exact JSON contract -> 201
    const docxUpload = await request(port, 'POST', '/api/document-types/files', {
      token: TOKENS.sec,
      body: {
        fileName: 'CESS_Custom_Syllabus_2026.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        contentBase64: realDocxBuffer.toString('base64'),
        kind: 'template',
      },
    });
    assert.strictEqual(docxUpload.status, 201, `DOCX upload failed: ${JSON.stringify(docxUpload.body)}`);
    assert(docxUpload.body.fileId, 'Must return UUID fileId');
    assert.strictEqual(docxUpload.body.fileUrl, `/api/document-types/files/${docxUpload.body.fileId}/download`);
    assert.strictEqual(docxUpload.body.previewUrl, `/api/document-types/files/${docxUpload.body.fileId}/preview`);

    // Download binary -> real DOCX bytes (PK header), NEVER index.html!
    const docxDl = await request(port, 'GET', docxUpload.body.fileUrl, { token: TOKENS.fac });
    assert.strictEqual(docxDl.status, 200);
    assert.strictEqual(
      docxDl.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    assert(docxDl.headers['content-disposition'].includes('attachment'));
    assert.strictEqual(docxDl.buffer[0], 0x50); // 'P'
    assert.strictEqual(docxDl.buffer[1], 0x4b); // 'K'
    assert.strictEqual(Buffer.compare(docxDl.buffer, realDocxBuffer), 0, 'Downloaded DOCX bytes must match uploaded bytes');

    // Inline preview -> mammoth converts DOCX to clean, sanitized HTML with strict CSP!
    const docxPrev = await request(port, 'GET', docxUpload.body.previewUrl, { token: TOKENS.fac });
    assert.strictEqual(docxPrev.status, 200);
    assert(docxPrev.headers['content-type'].includes('text/html'), 'DOCX preview must return rendered HTML');
    assert(docxPrev.headers['content-security-policy'].includes("default-src 'none'"), 'DOCX preview must enforce strict CSP');
    assert(docxPrev.text.includes('MSU-Naawan Official Course Syllabus 2026'), 'Preview HTML must include converted Word heading');
    assert(docxPrev.text.includes('Outcomes-Based Education Learning Plan'), 'Preview HTML must include converted Word body');

    console.log('✅ Test 3 passed: /api/document-types/files stores real DOCX in Storage, blocks forged binaries, downloads exact DOCX, and renders mammoth HTML preview.');

    // =========================================================================
    // TEST 4: Official Course Syllabus Template + Cold-Start Recovery + Faculty Syllabi Preview (QA Page 8)
    // =========================================================================
    DirectoryModel._resetOfficialTemplateMemory();
    const defaultTplMeta = await request(port, 'GET', '/api/directory/template', { token: TOKENS.fac });
    assert.strictEqual(defaultTplMeta.status, 200);
    assert(
      !String(defaultTplMeta.body.template.fileUrl).startsWith('/templates/'),
      'Template fileUrl must NEVER use dead /templates/ SPA path that downloads index.html'
    );
    assert.strictEqual(defaultTplMeta.body.template.previewUrl, '/api/directory/template/preview?raw=true');
    assert.strictEqual(defaultTplMeta.body.template.htmlPreviewUrl, '/api/directory/template/preview');

    // Default download streams a real valid OOXML DOCX (not fake text/plain!)
    const defaultTplBin = await request(port, 'GET', '/api/directory/template/download?download=true', {
      token: TOKENS.fac,
    });
    assert.strictEqual(defaultTplBin.status, 200);
    assert.strictEqual(
      defaultTplBin.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    assert.strictEqual(defaultTplBin.buffer[0], 0x50);
    assert.strictEqual(defaultTplBin.buffer[1], 0x4b);

    // Default preview renders faithful OOXML HTML with the bundled official CESS syllabus template
    const defaultTplPrev = await request(port, 'GET', '/api/directory/template/preview', { token: TOKENS.fac });
    assert.strictEqual(defaultTplPrev.status, 200);
    assert(defaultTplPrev.headers['content-type'].includes('text/html'));
    assert(
      defaultTplPrev.text.includes('College of Education and Social Sciences') &&
        defaultTplPrev.text.includes('COURSE SYLLABUS IN'),
      'Default official syllabus template preview must render bundled MSU-Naawan CESS syllabus content'
    );

    // Secretary updates Official Syllabus Template via Frontend's 2-step flow (PUT /api/directory/template with uploaded fileUrl)
    const updateTplRes = await request(port, 'PUT', '/api/directory/template', {
      token: TOKENS.sec,
      body: {
        fileName: 'CESS_Custom_Syllabus_2026.docx',
        fileUrl: docxUpload.body.fileUrl,
        academicTerm: '2026-2027 (2nd Semester)',
      },
    });
    assert.strictEqual(updateTplRes.status, 200, `Update template failed: ${JSON.stringify(updateTplRes.body)}`);
    assert.strictEqual(updateTplRes.body.template.hasStoredFile, true);

    // Simulate Vercel Serverless cold start!
    DirectoryModel._resetOfficialTemplateMemory();
    const afterColdStartMeta = await request(port, 'GET', '/api/directory/template', { token: TOKENS.fac });
    assert.strictEqual(afterColdStartMeta.status, 200);
    assert.strictEqual(afterColdStartMeta.body.template.fileName, 'CESS_Custom_Syllabus_2026.docx');
    assert.strictEqual(afterColdStartMeta.body.template.hasStoredFile, true);

    const afterColdStartPrev = await request(port, 'GET', '/api/directory/template/preview', { token: TOKENS.fac });
    assert.strictEqual(afterColdStartPrev.status, 200);
    assert(afterColdStartPrev.text.includes('Course Code: EDUC 310'), 'Cold-start recovered DOCX template must render uploaded Word content');

    // Faculty uploads a real .docx course syllabus -> authorized viewer downloads & previews HTML, IDS student blocked (403)
    const sylUploadRes = await request(port, 'POST', '/api/directory/syllabi', {
      token: TOKENS.sec,
      body: {
        facultyId: 'fac-1',
        subjectCode: 'EDUC 101',
        subjectName: 'The Child and Adolescent Learner',
        fileName: 'EDUC101_Custom_2026.docx',
        fileBase64: realDocxBuffer.toString('base64'),
      },
    });
    assert.strictEqual(sylUploadRes.status, 201, `Syllabus upload failed: ${JSON.stringify(sylUploadRes.body)}`);
    const sylId = sylUploadRes.body.syllabus.id;
    assert(sylUploadRes.body.syllabus.downloadUrl.includes(`/api/directory/syllabi/${encodeURIComponent(sylId)}/download`));
    assert(sylUploadRes.body.syllabus.previewUrl.includes(`/api/directory/syllabi/${encodeURIComponent(sylId)}/preview`));

    const sylPrevOk = await request(port, 'GET', sylUploadRes.body.syllabus.previewUrl, { token: TOKENS.stu });
    assert.strictEqual(sylPrevOk.status, 200);
    assert.strictEqual(
      sylPrevOk.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    assert.strictEqual(sylPrevOk.buffer[0], 0x50);
    assert.strictEqual(sylPrevOk.buffer[1], 0x4b);

    const sylHtmlPrevOk = await request(port, 'GET', sylUploadRes.body.syllabus.htmlPreviewUrl, { token: TOKENS.stu });
    assert.strictEqual(sylHtmlPrevOk.status, 200);
    assert(sylHtmlPrevOk.headers['content-type'].includes('text/html'));
    assert(sylHtmlPrevOk.text.includes('Outcomes-Based Education Learning Plan'));

    const sylPrevCrossUnit = await request(port, 'GET', sylUploadRes.body.syllabus.previewUrl, {
      token: TOKENS.idsStu,
    });
    assert.strictEqual(sylPrevCrossUnit.status, 403, 'IDS student must be blocked from previewing CESS syllabus');

    console.log('✅ Test 4 passed: Official syllabus template & faculty syllabi serve real DOCX binaries, survive cold start, render mammoth HTML preview, and enforce RBAC.');

    // =========================================================================
    // TEST 5: OVCSAS Role, Routing, Privilege Guard & avatarUrl / signatureUrl Sync
    // =========================================================================
    assert.strictEqual(ROLES.OVCSAS, 'ovcsas');
    assert.strictEqual(toDbRoleName('ovcsas'), 'OVCSAS');
    assert.deepStrictEqual(fromDbRoleName('OVCSAS'), { role: 'ovcsas', origin: 'CESS', roleLabel: 'OVCSAS' });
    assert.strictEqual(getDefaultRouteForRole('ovcsas'), '/app/dashboard');

    // Secretary creates an OVCSAS account
    const createOvcsas = await request(port, 'POST', '/api/auth/users', {
      token: TOKENS.sec,
      body: {
        name: 'Dr. Elena Cruz',
        email: 'ovcsas.office@msunaawan.edu.ph',
        idNumber: 'EMP-2026-77',
        role: 'ovcsas',
        origin: 'CESS',
        department: 'Office of the Vice Chancellor for Student Affairs and Services',
      },
    });
    assert.strictEqual(createOvcsas.status, 201, `OVCSAS creation failed: ${JSON.stringify(createOvcsas.body)}`);
    assert.strictEqual(createOvcsas.body.user.role, 'ovcsas');
    assert.strictEqual(createOvcsas.body.user.roleLabel, 'OVCSAS');

    // Check avatarUrl & signatureUrl exposure on GET /api/auth/me
    const meRes = await request(port, 'GET', '/api/auth/me', { token: TOKENS.sec });
    assert.strictEqual(meRes.status, 200);
    assert.strictEqual(meRes.body.user.avatarUrl, 'https://cdn.example.invalid/avatars/sec.png');
    assert.strictEqual(meRes.body.user.signatureUrl, 'https://cdn.example.invalid/sigs/sec.png');

    // Unapproved self-registration claiming `ovcsas` is capped to `student`
    await request(port, 'POST', '/api/auth/register', {
      body: {
        name: 'Sneaky Applicant',
        email: 'sneaky.ovcsas@msunaawan.edu.ph',
        idNumber: '2026-9001',
        password: 'ValidPassword2026',
        confirmPassword: 'ValidPassword2026',
        requestedRole: 'ovcsas',
      },
    });
    const sneakyRow = await UserModel.findByEmail('sneaky.ovcsas@msunaawan.edu.ph');
    assert(sneakyRow, 'Pending user should be created');
    assert.strictEqual(sneakyRow.role, 'student', 'Unapproved self-registration claiming ovcsas must be capped to student');

    // Workflow route validation supports Dean -> VCAF -> OVCSAS -> Chancellor
    const seqCheck = WorkflowRouteModel.validateSequence('CESS', [
      'College Secretary',
      'Department Chairperson',
      'College Dean',
      'OVCAF',
      'OVCSAS',
      'OC',
      'College Secretary',
    ]);
    assert.strictEqual(seqCheck.valid, true, `OVCSAS route sequence should be valid: ${seqCheck.error}`);
    assert.deepStrictEqual(seqCheck.normalizedSequence, [
      'College Secretary',
      'Department Chairperson',
      'College Dean',
      'VCAF',
      'OVCSAS',
      'Office of the Chancellor',
      'College Secretary',
    ]);

    const mockDoc = {
      control_number: 'CESS-2026-OVCSAS-01',
      origin: 'CESS',
      current_status: 'Under_Review',
      office: { office_name: 'College Dean' },
    };
    const deanToOvcsas = validateRouteTransition(mockDoc, ROLES.DEAN, 'endorse_higher', 'OVCSAS');
    assert.strictEqual(deanToOvcsas.valid, true);
    assert.strictEqual(deanToOvcsas.targetOffice, 'OVCSAS');

    const deanSkipToOc = validateRouteTransition(mockDoc, ROLES.DEAN, 'endorse_higher', 'Office of the Chancellor');
    assert.strictEqual(deanSkipToOc.valid, false, 'Dean must still not skip directly to Office of the Chancellor');

    const ovcsasToOc = validateRouteTransition(
      { ...mockDoc, office: { office_name: 'OVCSAS' } },
      ROLES.OVCSAS,
      'endorse',
      'Office of the Chancellor'
    );
    assert.strictEqual(ovcsasToOc.valid, true);
    assert.strictEqual(ovcsasToOc.targetOffice, 'Office of the Chancellor');

    console.log('✅ Test 5 passed: OVCSAS role/routing, privilege-escalation cap, and avatarUrl/signatureUrl profile sync verified.');

    // =========================================================================
    // TEST 6: Notice expiryDate >= publishDate Validation (DevOps chk_announcement_dates)
    // =========================================================================
    const badNoticeDateRes = await request(port, 'POST', '/api/notices', {
      token: TOKENS.sec,
      body: {
        kind: 'notice',
        title: 'Invalid Date Notice',
        summary: 'Expiry earlier than publish must return 400.',
        status: 'draft',
        publishDate: '2026-12-10T08:00:00.000Z',
        expiryDate: '2026-12-05T08:00:00.000Z',
      },
    });
    assert.strictEqual(badNoticeDateRes.status, 400, 'Notice with expiryDate < publishDate must return 400');

    const goodNoticeRes = await request(port, 'POST', '/api/notices', {
      token: TOKENS.sec,
      body: {
        kind: 'notice',
        title: 'Valid Date Notice',
        summary: 'Valid schedule range.',
        status: 'draft',
        publishDate: '2026-12-10T08:00:00.000Z',
        expiryDate: '2026-12-20T08:00:00.000Z',
      },
    });
    assert.strictEqual(goodNoticeRes.status, 201);
    const createdNoticeId = goodNoticeRes.body.notice.id;

    // Updating expiryDate earlier than existing publishDate must also return 400
    const badNoticeUpdate = await request(port, 'PUT', `/api/notices/${createdNoticeId}`, {
      token: TOKENS.sec,
      body: { expiryDate: '2026-12-01T00:00:00.000Z' },
    });
    assert.strictEqual(badNoticeUpdate.status, 400, 'Updating notice expiryDate < publishDate must return 400');

    console.log('✅ Test 6 passed: Notice publishDate / expiryDate validation prevents PostgreSQL chk_announcement_dates violations (400).');

    console.log('\n========================================================================');
    console.log('🎉 ALL REMAINING QA FIXES, DOCX PREVIEW & OVCSAS SYNC TESTS PASSED!');
    console.log('========================================================================');
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error('❌ QA REMAINING FIXES MOCK TEST FAILED:', err);
  process.exit(1);
});
