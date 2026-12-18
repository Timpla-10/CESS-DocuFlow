/**
 * Isolated Mock Regression Test:
 * Dean -> OVCAF (VCAF) / OVCSAS Higher-Approval Routing, Approval, Chancellor Endorsement & Alias Resolution
 *
 * Strictly in-memory (NEVER connects to live Supabase or sends SMTP emails):
 *  1. Dean endorses to VCAF (OVCAF) with custom remarks -> DocumentModel.normalizeDoc preserves VCAF
 *     (never overwrites back to OVCAA), VCAF sees document in inbox, OVCAA does NOT, VCAF receives
 *     notification (even with DB office named 'OVCAF'), and GET /route expands VCAF + Chancellor.
 *  2. Dean endorses to OVCSAS -> DocumentModel.normalizeDoc preserves OVCSAS, OVCSAS sees document
 *     and approves it directly back to College Secretary for release.
 *  3. OVCAF (VCAF) endorses upward to Chancellor (using DB office alias 'Chancellor') -> Chancellor
 *     sees document and approves it back to College Secretary.
 *  4. Legacy 42703 DB trigger fallback still reconstructs next office accurately (recovering OVCSAS
 *     from remarks when DB update fails, or OVCAA default on generic remarks) and clears stale
 *     docCache office fields once DB updates succeed.
 */
const assert = require('assert');
const crypto = require('crypto');

process.env.SUPABASE_URL = 'https://placeholder.invalid';
process.env.SUPABASE_ANON_KEY = 'placeholder-anon-key';
process.env.ALLOW_HEADER_AUTH = 'true';
process.env.NODE_ENV = 'test';

const supabase = require('../config/database');
const UserModel = require('../models/userModel');
const DocumentModel = require('../models/documentModel');
const NotificationModel = require('../models/notificationModel');
const EmailService = require('../services/emailService');
const AccessControlService = require('../services/accessControlService');

const USERS = {
  student: {
    id: 'aaaa1111-1111-4111-8111-111111111101',
    user_id: 'aaaa1111-1111-4111-8111-111111111101',
    first_name: 'Maria',
    last_name: 'Santos',
    name: 'Maria Santos',
    email: 'maria.santos@msunaawan.edu.ph',
    university_email: 'maria.santos@msunaawan.edu.ph',
    role: 'student',
    origin: 'CESS',
    roleLabel: 'Student',
    department: 'BSEd English',
    active: true,
    officeIds: [],
    officeNames: [],
  },
  secretary: {
    id: 'aaaa1111-1111-4111-8111-111111111102',
    user_id: 'aaaa1111-1111-4111-8111-111111111102',
    first_name: 'Carmela',
    last_name: 'Ortiz',
    name: 'Carmela Ortiz',
    email: 'cess.secretary@msunaawan.edu.ph',
    university_email: 'cess.secretary@msunaawan.edu.ph',
    role: 'secretary',
    origin: 'CESS',
    roleLabel: 'College Secretary',
    department: 'Office of the College Secretary',
    active: true,
    officeIds: [1],
    officeNames: ['College Secretary'],
  },
  chairperson: {
    id: 'aaaa1111-1111-4111-8111-111111111103',
    user_id: 'aaaa1111-1111-4111-8111-111111111103',
    first_name: 'Ana',
    last_name: 'Reyes',
    name: 'Ana Reyes',
    email: 'chair@msunaawan.edu.ph',
    university_email: 'chair@msunaawan.edu.ph',
    role: 'chairperson',
    origin: 'CESS',
    roleLabel: 'Department Chairperson',
    department: 'DSEE',
    active: true,
    officeIds: [2],
    officeNames: ['Department Chairperson'],
  },
  dean: {
    id: 'aaaa1111-1111-4111-8111-111111111104',
    user_id: 'aaaa1111-1111-4111-8111-111111111104',
    first_name: 'Roberto',
    last_name: 'Cruz',
    name: 'Roberto Cruz',
    email: 'dean@msunaawan.edu.ph',
    university_email: 'dean@msunaawan.edu.ph',
    role: 'dean',
    origin: 'CESS',
    roleLabel: 'College Dean',
    department: 'Office of the College Dean',
    active: true,
    officeIds: [4],
    officeNames: ['College Dean'],
  },
  ovcaa: {
    id: 'aaaa1111-1111-4111-8111-111111111105',
    user_id: 'aaaa1111-1111-4111-8111-111111111105',
    first_name: 'Elena',
    last_name: 'Ramos',
    name: 'Elena Ramos',
    email: 'ovcaa@msunaawan.edu.ph',
    university_email: 'ovcaa@msunaawan.edu.ph',
    role: 'ovcaa',
    origin: 'CESS',
    roleLabel: 'OVCAA',
    department: 'OVCAA',
    active: true,
    officeIds: [5],
    officeNames: ['OVCAA'],
  },
  vcaf: {
    id: 'aaaa1111-1111-4111-8111-111111111106',
    user_id: 'aaaa1111-1111-4111-8111-111111111106',
    first_name: 'Victor',
    last_name: 'Bautista',
    name: 'Victor Bautista',
    email: 'ovcaf@msunaawan.edu.ph',
    university_email: 'ovcaf@msunaawan.edu.ph',
    role: 'vcaf',
    origin: 'CESS',
    roleLabel: 'VCAF',
    department: 'OVCAF',
    active: true,
    officeIds: [6],
    officeNames: ['OVCAF'],
  },
  ovcsas: {
    id: 'aaaa1111-1111-4111-8111-111111111107',
    user_id: 'aaaa1111-1111-4111-8111-111111111107',
    first_name: 'Sonia',
    last_name: 'Dela Cruz',
    name: 'Sonia Dela Cruz',
    email: 'ovcsas@msunaawan.edu.ph',
    university_email: 'ovcsas@msunaawan.edu.ph',
    role: 'ovcsas',
    origin: 'CESS',
    roleLabel: 'OVCSAS',
    department: 'OVCSAS',
    active: true,
    officeIds: [8],
    officeNames: ['OVCSAS'],
  },
  chancellor: {
    id: 'aaaa1111-1111-4111-8111-111111111108',
    user_id: 'aaaa1111-1111-4111-8111-111111111108',
    first_name: 'Carlos',
    last_name: 'Mendoza',
    name: 'Carlos Mendoza',
    email: 'chancellor@msunaawan.edu.ph',
    university_email: 'chancellor@msunaawan.edu.ph',
    role: 'chancellor',
    origin: 'CESS',
    roleLabel: 'Chancellor',
    department: 'Office of the Chancellor',
    active: true,
    officeIds: [7],
    officeNames: ['Chancellor'],
  },
};

// Intentionally use DB aliases ('OVCAF', 'Chancellor') to verify alias resolution end-to-end
const OFFICES = [
  { office_id: 1, office_name: 'College Secretary', office_type: 'Admin', is_active: true },
  { office_id: 2, office_name: 'Department Chairperson', office_type: 'Internal_Review', is_active: true },
  { office_id: 3, office_name: 'IDS Principal', office_type: 'Internal_Review', is_active: true },
  { office_id: 4, office_name: 'College Dean', office_type: 'Internal_Review', is_active: true },
  { office_id: 5, office_name: 'OVCAA', office_type: 'External', is_active: true },
  { office_id: 6, office_name: 'OVCAF', office_type: 'External', is_active: true },
  { office_id: 7, office_name: 'Chancellor', office_type: 'External', is_active: true },
  { office_id: 8, office_name: 'OVCSAS', office_type: 'Internal_Review', is_active: true },
];

const DOC_TYPES = [
  { doc_type_id: 1, type_name: 'Budget / Activity Request', origin: 'CESS', standard_processing_days: 3 },
];

const documentsStore = new Map();
const historyStore = new Map();
const notificationsLog = [];
let simulate42703OnUpdate = false;
let historySeq = 1;

function hydrateDocRow(doc) {
  if (!doc) return null;
  const requester = Object.values(USERS).find((u) => u.id === doc.requester_id) || null;
  const office = OFFICES.find((o) => o.office_id === doc.current_office_id) || null;
  const docType = DOC_TYPES.find((t) => t.doc_type_id === doc.doc_type_id) || DOC_TYPES[0];
  const hist = (historyStore.get(doc.document_id) || []).map((h) => ({
    ...h,
    office: OFFICES.find((o) => o.office_id === h.action_office_id) || null,
    actor: Object.values(USERS).find((u) => u.id === h.action_by_user_id) || null,
  }));
  return {
    ...doc,
    requester,
    office,
    document_type: docType,
    document_attachment: [],
    document_history: hist,
  };
}

function makeQueryBuilder(table) {
  const state = {
    op: 'select',
    filters: [],
    payload: null,
    single: false,
    maybeSingle: false,
  };

  const qb = {
    select() { return qb; },
    eq(col, val) { state.filters.push({ col, val }); return qb; },
    order() { return qb; },
    limit() { return qb; },
    insert(payload) { state.op = 'insert'; state.payload = payload; return qb; },
    update(payload) { state.op = 'update'; state.payload = payload; return qb; },
    single() { state.single = true; return qb; },
    maybeSingle() { state.maybeSingle = true; return qb; },
    then(resolve, reject) {
      try {
        resolve(executeQuery(table, state));
      } catch (e) {
        reject(e);
      }
    },
  };
  return qb;
}

function executeQuery(table, state) {
  const tbl = String(table || '').toLowerCase();
  const findEq = (col) => state.filters.find((f) => f.col === col)?.val;

  if (tbl === 'office') {
    let rows = [...OFFICES];
    for (const f of state.filters) {
      rows = rows.filter((r) => r[f.col] === f.val);
    }
    if (state.maybeSingle || state.single) {
      return { data: rows[0] || null, error: null };
    }
    return { data: rows, error: null };
  }

  if (tbl === 'document_request') {
    if (state.op === 'insert') {
      const id = state.payload.document_id || crypto.randomUUID();
      const row = {
        document_id: id,
        control_number: state.payload.control_number || `CESS-2026-${Math.floor(Math.random() * 9000 + 1000)}`,
        doc_type_id: state.payload.doc_type_id || 1,
        requester_id: state.payload.requester_id,
        origin: state.payload.origin || 'CESS',
        title: state.payload.title || 'Test Document',
        description: state.payload.description || '',
        current_status: state.payload.current_status || 'Submitted',
        current_office_id: state.payload.current_office_id ?? 1,
        current_revision_no: state.payload.current_revision_no || 1,
        submitted_at: new Date().toISOString(),
        last_updated_at: new Date().toISOString(),
        is_deleted: false,
      };
      documentsStore.set(id, row);
      return { data: hydrateDocRow(row), error: null };
    }
    if (state.op === 'update') {
      if (simulate42703OnUpdate) {
        return { data: null, error: { code: '42703', message: 'record "new" has no field "updated_at"' } };
      }
      const id = findEq('document_id');
      const existing = documentsStore.get(id);
      if (!existing) return { data: null, error: { message: 'Not found' } };
      const updated = { ...existing, ...state.payload };
      documentsStore.set(id, updated);
      return { data: hydrateDocRow(updated), error: null };
    }
    let rows = [...documentsStore.values()];
    for (const f of state.filters) {
      rows = rows.filter((r) => r[f.col] === f.val);
    }
    const hydrated = rows.map(hydrateDocRow);
    if (state.maybeSingle || state.single) {
      return { data: hydrated[0] || null, error: null };
    }
    return { data: hydrated, error: null };
  }

  if (tbl === 'document_history') {
    if (state.op === 'insert') {
      const entry = {
        history_id: historySeq++,
        action_timestamp: new Date(Date.now() + historySeq * 1000).toISOString(),
        ...state.payload,
      };
      const list = historyStore.get(entry.document_id) || [];
      list.push(entry);
      historyStore.set(entry.document_id, list);
      return { data: entry, error: null };
    }
    const docId = findEq('document_id');
    return { data: historyStore.get(docId) || [], error: null };
  }

  if (tbl === 'document_signature') {
    return { data: [], error: null };
  }

  return { data: state.single || state.maybeSingle ? null : [], error: null };
}

function seedDocAtDean(title) {
  const docId = crypto.randomUUID();
  const row = {
    document_id: docId,
    control_number: `CESS-2026-${Math.floor(Math.random() * 9000 + 1000)}`,
    doc_type_id: 1,
    requester_id: USERS.student.id,
    origin: 'CESS',
    title,
    description: 'Testing Dean higher endorsement routing',
    current_status: 'Under_Review',
    current_office_id: 4, // College Dean
    current_revision_no: 1,
    submitted_at: new Date().toISOString(),
    last_updated_at: new Date().toISOString(),
    is_deleted: false,
  };
  documentsStore.set(docId, row);
  historyStore.set(docId, [
    {
      history_id: historySeq++,
      document_id: docId,
      revision_no: 1,
      action_by_user_id: USERS.student.id,
      action_office_id: 1,
      action_type: 'Submitted',
      action_remarks: 'Initial submission',
      action_timestamp: new Date(Date.now() - 30000).toISOString(),
    },
    {
      history_id: historySeq++,
      document_id: docId,
      revision_no: 1,
      action_by_user_id: USERS.secretary.id,
      action_office_id: 2,
      action_type: 'Routed',
      action_remarks: 'Verified complete',
      action_timestamp: new Date(Date.now() - 20000).toISOString(),
    },
    {
      history_id: historySeq++,
      document_id: docId,
      revision_no: 1,
      action_by_user_id: USERS.chairperson.id,
      action_office_id: 2,
      action_type: 'Endorsed',
      action_remarks: 'Endorsed to College Dean',
      action_timestamp: new Date(Date.now() - 10000).toISOString(),
    },
  ]);
  return docId;
}

async function runTests() {
  supabase.from = makeQueryBuilder;

  UserModel.findAll = async () => Object.values(USERS);
  UserModel.findById = async (id) => Object.values(USERS).find((u) => u.id === id) || null;
  NotificationModel.getPreference = async () => ({
    receive_in_system: true,
    receive_email: false,
    deliveryMethod: 'In_System',
  });
  NotificationModel.createLog = async (entry) => {
    notificationsLog.push(entry);
    return { notification_id: notificationsLog.length, ...entry };
  };
  EmailService.sendWorkflowActionAlertEmail = async () => ({ sent: false });

  // =========================================================================
  // TEST 1: Dean endorses to VCAF (OVCAF) with custom remarks -> preserved!
  // =========================================================================
  notificationsLog.length = 0;
  const docForVcaf = seedDocAtDean('Budget Request for Seminar');
  const endorsedVcaf = await AccessControlService.reviewDocument(USERS.dean, docForVcaf, {
    action: 'endorse_higher',
    nextOfficeName: 'VCAF',
    remarks: 'Please evaluate budgetary allocation.',
  });

  assert.strictEqual(endorsedVcaf.current_status, 'Under_Review');
  assert.strictEqual(endorsedVcaf.current_office_id, 6, 'Expected current_office_id = 6 (OVCAF/VCAF), not OVCAA!');
  assert.strictEqual(endorsedVcaf.office?.office_name, 'OVCAF', 'Expected office = OVCAF, not OVCAA!');

  // Fresh read via findById & reviewer inboxes
  const freshVcafDoc = await DocumentModel.findById(docForVcaf);
  assert.strictEqual(freshVcafDoc.current_office_id, 6, 'Fresh findById must preserve OVCAF/VCAF');
  assert.strictEqual(freshVcafDoc.office?.office_name, 'OVCAF');

  const vcafInbox = await AccessControlService.getVisibleDocumentsForUser(USERS.vcaf, {});
  assert.ok(vcafInbox.some((d) => d.document_id === docForVcaf), 'OVCAF user MUST see Dean-endorsed document');

  const ovcaaInbox = await AccessControlService.getVisibleDocumentsForUser(USERS.ovcaa, {});
  assert.ok(!ovcaaInbox.some((d) => d.document_id === docForVcaf), 'OVCAA user MUST NOT see document endorsed to OVCAF');

  assert.ok(
    notificationsLog.some((n) => n.recipientId === USERS.vcaf.id && n.documentId === docForVcaf),
    'OVCAF user must receive workflow notification even with DB office name alias'
  );

  const vcafRoute = await AccessControlService.getDocumentRoute(USERS.vcaf, docForVcaf);
  assert.ok(vcafRoute.route.includes('VCAF'), 'Route must include VCAF');
  assert.ok(vcafRoute.route.includes('Office of the Chancellor'), 'Route must include Office of the Chancellor');
  assert.strictEqual(vcafRoute.route[vcafRoute.currentStepIndex], 'VCAF', 'currentStepIndex must point to VCAF');

  console.log('PASS Test 1: Dean -> OVCAF (VCAF) endorsement preserved (not overwritten to OVCAA), inbox/route/notify synced.');

  // =========================================================================
  // TEST 2: OVCAF endorses upward to Chancellor (DB alias 'Chancellor'), then Chancellor approves
  // =========================================================================
  notificationsLog.length = 0;
  const endorsedChancellor = await AccessControlService.reviewDocument(USERS.vcaf, docForVcaf, {
    action: 'endorse',
    nextOfficeName: 'Office of the Chancellor',
    remarks: 'Endorsed for final university approval.',
  });
  assert.strictEqual(endorsedChancellor.current_office_id, 7, 'Expected Chancellor office_id = 7');
  assert.strictEqual(endorsedChancellor.office?.office_name, 'Chancellor');

  const chancellorInbox = await AccessControlService.getVisibleDocumentsForUser(USERS.chancellor, {});
  assert.ok(chancellorInbox.some((d) => d.document_id === docForVcaf), 'Chancellor MUST see endorsed document');
  assert.ok(
    notificationsLog.some((n) => n.recipientId === USERS.chancellor.id && n.documentId === docForVcaf),
    'Chancellor must receive notification via alias match'
  );

  const chancellorApproved = await AccessControlService.reviewDocument(USERS.chancellor, docForVcaf, {
    action: 'approve',
    remarks: 'Approved by Chancellor.',
  });
  assert.strictEqual(chancellorApproved.current_office_id, 1, 'Approved document must route to College Secretary');
  assert.strictEqual(chancellorApproved.office?.office_name, 'College Secretary');

  console.log('PASS Test 2: OVCAF -> Chancellor endorsement & Chancellor final approval work across office aliases.');

  // =========================================================================
  // TEST 3: Dean endorses to OVCSAS -> OVCSAS sees doc & grants direct approval to Secretary
  // =========================================================================
  notificationsLog.length = 0;
  const docForOvcsas = seedDocAtDean('Student Organization Activity Permit');
  const endorsedOvcsas = await AccessControlService.reviewDocument(USERS.dean, docForOvcsas, {
    action: 'endorse_higher',
    nextOfficeName: 'OVCSAS',
    remarks: 'Forwarding for student affairs review.',
  });
  assert.strictEqual(endorsedOvcsas.current_office_id, 8, 'Expected OVCSAS office_id = 8, not OVCAA!');
  assert.strictEqual(endorsedOvcsas.office?.office_name, 'OVCSAS');

  const ovcsasInbox = await AccessControlService.getVisibleDocumentsForUser(USERS.ovcsas, {});
  assert.ok(ovcsasInbox.some((d) => d.document_id === docForOvcsas), 'OVCSAS user MUST see Dean-endorsed document');

  const ovcsasRoute = await AccessControlService.getDocumentRoute(USERS.ovcsas, docForOvcsas);
  assert.ok(ovcsasRoute.route.includes('OVCSAS'), 'Route must include OVCSAS');
  assert.strictEqual(ovcsasRoute.route[ovcsasRoute.currentStepIndex], 'OVCSAS');

  const ovcsasApproved = await AccessControlService.reviewDocument(USERS.ovcsas, docForOvcsas, {
    action: 'approve',
    remarks: 'Approved by OVCSAS.',
  });
  assert.strictEqual(ovcsasApproved.current_office_id, 1, 'OVCSAS approval must route to College Secretary');
  assert.strictEqual(ovcsasApproved.office?.office_name, 'College Secretary');

  console.log('PASS Test 3: Dean -> OVCSAS endorsement preserved and OVCSAS approval routes cleanly to College Secretary.');

  // =========================================================================
  // TEST 4: Legacy 42703 DB trigger fallback still recovers OVCSAS from remarks
  // =========================================================================
  const doc42703 = seedDocAtDean('Fallback 42703 Test Request');
  simulate42703OnUpdate = true;
  const endorsed42703 = await AccessControlService.reviewDocument(USERS.dean, doc42703, {
    action: 'endorse_higher',
    nextOfficeName: 'OVCSAS',
    remarks: '', // empty remarks -> default remarks include targetOffice ('OVCSAS')
  });
  assert.strictEqual(endorsed42703.current_office_id, 8, '42703 fallback must route to OVCSAS');
  assert.strictEqual(endorsed42703.office?.office_name, 'OVCSAS');

  // Re-enable DB updates and verify OVCSAS can still approve and DB write clears stale docCache
  simulate42703OnUpdate = false;
  // Simulate cold start (no docCache) by directly checking a DB row still stuck on College Dean
  const stuckRow = documentsStore.get(doc42703);
  assert.strictEqual(stuckRow.current_office_id, 4, 'DB row remained stuck at Dean during 42703');
  const recovered = await DocumentModel.findById(doc42703);
  assert.strictEqual(recovered.current_office_id, 8, 'normalizeDoc recovers OVCSAS from default remarks under 42703');

  const approvedAfter42703 = await AccessControlService.reviewDocument(USERS.ovcsas, doc42703, {
    action: 'approve',
    remarks: 'Approved after recovery.',
  });
  assert.strictEqual(approvedAfter42703.current_office_id, 1, 'Successful DB update clears stale docCache and moves to Secretary');
  assert.strictEqual(approvedAfter42703.office?.office_name, 'College Secretary');

  console.log('PASS Test 4: Legacy 42703 fallback recovers OVCSAS & clears stale cache on subsequent DB update.');
  console.log('\nALL 4 OVCAF/OVCSAS HIGHER-APPROVAL ROUTING TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
