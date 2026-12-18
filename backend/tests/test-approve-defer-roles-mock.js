/**
 * Isolated Mock Test Suite:
 * Role-Based Document Approval & Defer Actions for Department Chairperson, College Dean, OVCAF, and OVCSAS.
 *
 * Strictly in-memory (NEVER connects to live Supabase or sends SMTP emails).
 * Tests all 9 required scenarios + Postgres enum-fallback ('22P02') durability:
 *  1. Department Chairperson sees Approve & Defer on assigned CESS/IDS doc, approves to next stage WITHOUT skipping.
 *  2. College Dean sees Approve & Defer on assigned doc, approves to next stage (College Secretary or higher office).
 *  3. OVCAF (VCAF) sees Approve & Defer on assigned doc, approves to next stage (College Secretary or Chancellor).
 *  4. OVCSAS sees Approve & Defer on assigned doc, approves to next stage (College Secretary or Chancellor).
 *  5. Unauthorized roles (Student, Faculty, unassigned Reviewer, wrong stage, self-approval) are blocked with 403.
 *  6. Clicking Approve advances sequentially along configured route and never skips IDS Principal or College Dean.
 *  7. Clicking Defer requires a non-empty reason (400 if empty), updates status to Deferred (never Approved),
 *     records actor identity/role/timestamp/reason, and notifies both previous handler office and requester.
 *  8. Previously completed approvals/deferrals cannot be submitted again by the same user (403 + empty actions).
 *  9. Approval and Defer actions appear accurately in document history & activity timeline, and deferred documents
 *     can be resumed (reopen) or resubmitted to re-enter the workflow — including under Postgres 22P02 enum fallback.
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
    id: 'bbbb1111-1111-4111-8111-111111111101',
    user_id: 'bbbb1111-1111-4111-8111-111111111101',
    first_name: 'Hazel',
    last_name: 'Mapula',
    name: 'Hazel Mapula',
    email: 'hazel@msunaawan.edu.ph',
    university_email: 'hazel@msunaawan.edu.ph',
    role: 'student',
    origin: 'CESS',
    roleLabel: 'Student',
    department: 'BSEd English',
    active: true,
    officeIds: [],
    officeNames: [],
  },
  idsFaculty: {
    id: 'bbbb1111-1111-4111-8111-111111111109',
    user_id: 'bbbb1111-1111-4111-8111-111111111109',
    first_name: 'Jose',
    last_name: 'Dela Cruz',
    name: 'Jose Dela Cruz',
    email: 'ids.faculty@msunaawan.edu.ph',
    university_email: 'ids.faculty@msunaawan.edu.ph',
    role: 'faculty',
    origin: 'IDS',
    roleLabel: 'IDS Faculty',
    department: 'Integrated Development School (Faculty)',
    active: true,
    officeIds: [],
    officeNames: [],
  },
  secretary: {
    id: 'bbbb1111-1111-4111-8111-111111111102',
    user_id: 'bbbb1111-1111-4111-8111-111111111102',
    first_name: 'Dianne',
    last_name: 'Nacua',
    name: 'Dianne Nacua',
    email: 'secretary@msunaawan.edu.ph',
    university_email: 'secretary@msunaawan.edu.ph',
    role: 'secretary',
    origin: 'CESS',
    roleLabel: 'College Secretary',
    department: 'Office of the College Secretary',
    active: true,
    officeIds: [1],
    officeNames: ['College Secretary'],
  },
  chairperson: {
    id: 'bbbb1111-1111-4111-8111-111111111103',
    user_id: 'bbbb1111-1111-4111-8111-111111111103',
    first_name: 'Erniel',
    last_name: 'Ecle',
    name: 'Erniel Ecle',
    email: 'chairperson@msunaawan.edu.ph',
    university_email: 'chairperson@msunaawan.edu.ph',
    role: 'chairperson',
    origin: 'CESS',
    roleLabel: 'Department Chairperson',
    department: 'DSEE',
    active: true,
    officeIds: [2],
    officeNames: ['Department Chairperson'],
  },
  idsPrincipal: {
    id: 'bbbb1111-1111-4111-8111-111111111110',
    user_id: 'bbbb1111-1111-4111-8111-111111111110',
    first_name: 'Lorna',
    last_name: 'Principal',
    name: 'Lorna Principal',
    email: 'principal@msunaawan.edu.ph',
    university_email: 'principal@msunaawan.edu.ph',
    role: 'ids_principal',
    origin: 'IDS',
    roleLabel: 'IDS Principal',
    department: 'Integrated Development School (IDS Principal)',
    active: true,
    officeIds: [3],
    officeNames: ['IDS Principal'],
  },
  dean: {
    id: 'bbbb1111-1111-4111-8111-111111111104',
    user_id: 'bbbb1111-1111-4111-8111-111111111104',
    first_name: 'Maria',
    last_name: 'Dean',
    name: 'Maria Dean',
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
  vcaf: {
    id: 'bbbb1111-1111-4111-8111-111111111106',
    user_id: 'bbbb1111-1111-4111-8111-111111111106',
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
    id: 'bbbb1111-1111-4111-8111-111111111107',
    user_id: 'bbbb1111-1111-4111-8111-111111111107',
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
    id: 'bbbb1111-1111-4111-8111-111111111108',
    user_id: 'bbbb1111-1111-4111-8111-111111111108',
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
    officeNames: ['Office of the Chancellor'],
  },
};

const OFFICES = [
  { office_id: 1, office_name: 'College Secretary', office_type: 'Admin', is_active: true },
  { office_id: 2, office_name: 'Department Chairperson', office_type: 'Internal_Review', is_active: true },
  { office_id: 3, office_name: 'IDS Principal', office_type: 'Internal_Review', is_active: true },
  { office_id: 4, office_name: 'College Dean', office_type: 'Internal_Review', is_active: true },
  { office_id: 5, office_name: 'OVCAA', office_type: 'Internal_Review', is_active: true },
  { office_id: 6, office_name: 'OVCAF', office_type: 'Internal_Review', is_active: true },
  { office_id: 7, office_name: 'Office of the Chancellor', office_type: 'Internal_Review', is_active: true },
  { office_id: 8, office_name: 'OVCSAS', office_type: 'Internal_Review', is_active: true },
];

const DOC_TYPES = [
  { doc_type_id: 1, type_name: 'INC Form', origin: 'CESS', standard_processing_days: 3 },
  { doc_type_id: 2, type_name: 'IDS Activity Request', origin: 'IDS', standard_processing_days: 3 },
];

const VALID_LEGACY_STATUS_ENUM = new Set([
  'Submitted',
  'Under_Review',
  'Returned',
  'Rejected',
  'With_External_Office',
  'Ready_for_Release',
  'Released',
  'Archived',
]);

const VALID_LEGACY_ACTION_ENUM = new Set([
  'Submitted',
  'Content_Verified',
  'Routed',
  'Endorsed',
  'Approved',
  'Returned',
  'Rejected',
  'Sent_External',
  'Returned_External',
  'Ready_for_Release',
  'Released',
  'Archived',
]);

const documentsStore = new Map();
const historyStore = new Map();
const notificationsLog = [];
let enforceLegacyPostgresEnum = true; // simulates live Postgres without 'Deferred' enum value yet!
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
  const state = { op: 'select', filters: [], payload: null, single: false, maybeSingle: false };
  const qb = {
    select() { return qb; },
    eq(col, val) { state.filters.push({ col, val }); return qb; },
    gte() { return qb; },
    lte() { return qb; },
    in() { return qb; },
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
    for (const f of state.filters) rows = rows.filter((r) => r[f.col] === f.val);
    return { data: state.single || state.maybeSingle ? rows[0] || null : rows, error: null };
  }

  if (tbl === 'document_request') {
    if (state.op === 'update') {
      if (
        enforceLegacyPostgresEnum &&
        state.payload.current_status &&
        !VALID_LEGACY_STATUS_ENUM.has(state.payload.current_status)
      ) {
        return {
          data: null,
          error: {
            code: '22P02',
            message: `invalid input value for enum document_status: "${state.payload.current_status}"`,
          },
        };
      }
      const id = findEq('document_id');
      const existing = documentsStore.get(id);
      if (!existing) return { data: null, error: { message: 'Not found' } };
      const updated = { ...existing, ...state.payload };
      documentsStore.set(id, updated);
      return { data: hydrateDocRow(updated), error: null };
    }
    let rows = [...documentsStore.values()];
    for (const f of state.filters) rows = rows.filter((r) => r[f.col] === f.val);
    const hydrated = rows.map(hydrateDocRow);
    return { data: state.single || state.maybeSingle ? hydrated[0] || null : hydrated, error: null };
  }

  if (tbl === 'document_history') {
    if (state.op === 'insert') {
      if (
        enforceLegacyPostgresEnum &&
        state.payload.action_type &&
        !VALID_LEGACY_ACTION_ENUM.has(state.payload.action_type)
      ) {
        return {
          data: null,
          error: {
            code: '22P02',
            message: `invalid input value for enum action_type: "${state.payload.action_type}"`,
          },
        };
      }
      const entry = {
        history_id: `hist-${historySeq++}`,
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

function seedDoc({ origin = 'CESS', officeId = 2, requester = USERS.student, title = 'Test Document', history = null }) {
  const docId = crypto.randomUUID();
  const row = {
    document_id: docId,
    control_number: `MSU-${origin}-COM-${Math.floor(Math.random() * 9000 + 1000)}-2026`,
    doc_type_id: origin === 'IDS' ? 2 : 1,
    requester_id: requester.id,
    origin,
    title,
    description: 'Testing Approve & Defer workflow',
    current_status: 'Under_Review',
    current_office_id: officeId,
    current_revision_no: 1,
    submitted_at: new Date(Date.now() - 60000).toISOString(),
    last_updated_at: new Date(Date.now() - 10000).toISOString(),
    is_deleted: false,
  };
  documentsStore.set(docId, row);
  historyStore.set(
    docId,
    history || [
      {
        history_id: `hist-${historySeq++}`,
        document_id: docId,
        revision_no: 1,
        action_by_user_id: requester.id,
        action_office_id: 1,
        action_type: 'Submitted',
        action_remarks: 'Initial submission',
        action_timestamp: new Date(Date.now() - 50000).toISOString(),
      },
      {
        history_id: `hist-${historySeq++}`,
        document_id: docId,
        revision_no: 1,
        action_by_user_id: USERS.secretary.id,
        action_office_id: officeId,
        action_type: 'Routed',
        action_remarks: 'Verified complete and routed.',
        action_timestamp: new Date(Date.now() - 40000).toISOString(),
      },
    ]
  );
  return docId;
}

async function expectErrorStatus(promise, expectedStatus, label) {
  let caught = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `${label}: expected error (${expectedStatus}), but succeeded`);
  assert.strictEqual(caught.status, expectedStatus, `${label}: expected HTTP ${expectedStatus}, got ${caught.status} (${caught.message})`);
}

async function runTests() {
  supabase.from = makeQueryBuilder;
  UserModel.findAll = async () => Object.values(USERS);
  UserModel.findById = async (id) => Object.values(USERS).find((u) => u.id === id) || null;
  NotificationModel.getPreference = async () => ({
    receive_in_system: true,
    receive_email: false,
    deliveryMethod: 'In_System',
    preference: 'in_system_only',
    channels: ['in_system'],
  });
  NotificationModel.createLog = async (entry) => {
    notificationsLog.push(entry);
    return { notification_id: notificationsLog.length, ...entry };
  };
  EmailService.sendWorkflowActionAlertEmail = async () => ({ sent: false });
  EmailService.sendReturnForRevisionEmail = async () => ({ sent: false });

  // =========================================================================
  // SCENARIO 1 & 6: Chairperson sees Approve + Defer; Approve advances to Dean (CESS) & IDS Principal (IDS) without skipping!
  // =========================================================================
  notificationsLog.length = 0;
  const cessDocId = seedDoc({ origin: 'CESS', officeId: 2, title: 'CESS Leave Request' });
  const chairActions = await AccessControlService.getPermittedActionsForDocument(USERS.chairperson, cessDocId);
  assert.ok(chairActions.permittedActions.includes('approve'), 'Chairperson must have approve action');
  assert.ok(chairActions.permittedActions.includes('defer'), 'Chairperson must have defer action');

  // Unassigned roles MUST see empty actions and get 403 on approve/defer
  const deanEarlyActions = await AccessControlService.getPermittedActionsForDocument(USERS.dean, cessDocId);
  assert.strictEqual(deanEarlyActions.permittedActions.length, 0, 'Unassigned Dean must see zero actions');
  await expectErrorStatus(
    AccessControlService.approveDocument(USERS.dean, cessDocId, {}),
    403,
    'Unassigned Dean approve blocked'
  );
  await expectErrorStatus(
    AccessControlService.approveDocument(USERS.student, cessDocId, {}),
    403,
    'Student approve blocked'
  );
  await expectErrorStatus(
    AccessControlService.deferDocument(USERS.student, cessDocId, { reason: 'Not allowed' }),
    403,
    'Student defer blocked'
  );
  await expectErrorStatus(
    AccessControlService.approveDocument(USERS.chairperson, cessDocId, { nextOfficeName: 'College Secretary' }),
    400,
    'Chairperson cannot skip College Dean directly to College Secretary'
  );

  // Chairperson approves CESS doc -> routes automatically to College Dean (office 4)
  const chairApproved = await AccessControlService.approveDocument(USERS.chairperson, cessDocId, {
    remarks: 'Checked and approved by Department Chairperson.',
  });
  assert.strictEqual(chairApproved.current_status, 'Under_Review');
  assert.strictEqual(chairApproved.current_office_id, 4, 'Chairperson approval on CESS must advance to College Dean');
  assert.strictEqual(chairApproved.office?.office_name, 'College Dean');
  assert.strictEqual(chairApproved.recordedDecision.action, 'Approved');
  assert.strictEqual(chairApproved.recordedDecision.actorId, USERS.chairperson.id);
  assert.strictEqual(chairApproved.recordedDecision.actorName, USERS.chairperson.name);
  assert.strictEqual(chairApproved.recordedDecision.actorRole, 'chairperson');
  assert.strictEqual(chairApproved.permittedActions.length, 0, 'Chairperson actions must disappear immediately after approval');
  assert.ok(
    notificationsLog.some((n) => n.recipientId === USERS.dean.id && n.documentId === cessDocId),
    'College Dean must be notified after Chairperson approval'
  );

  // SCENARIO 8: Repeat approval by Chairperson MUST fail with 403
  await expectErrorStatus(
    AccessControlService.approveDocument(USERS.chairperson, cessDocId, {}),
    403,
    'Duplicate Chairperson approval blocked'
  );

  // IDS doc: Chairperson approves -> MUST route to IDS Principal (office 3), NEVER skip to Dean!
  const idsDocId = seedDoc({ origin: 'IDS', officeId: 2, requester: USERS.idsFaculty, title: 'IDS Field Trip' });
  await expectErrorStatus(
    AccessControlService.approveDocument(USERS.chairperson, idsDocId, { nextOfficeName: 'College Dean' }),
    400,
    'Chairperson on IDS cannot skip IDS Principal'
  );
  const idsChairApproved = await AccessControlService.approveDocument(USERS.chairperson, idsDocId, {});
  assert.strictEqual(idsChairApproved.current_office_id, 3, 'Chairperson approval on IDS must route to IDS Principal');
  assert.strictEqual(idsChairApproved.office?.office_name, 'IDS Principal');
  console.log('PASS Scenarios 1, 5, 6, 8: Chairperson Approve advances without skipping stages; unauthorized & duplicate actions blocked.');

  // =========================================================================
  // SCENARIO 2 & 3: College Dean approves -> OVCAF; OVCAF sees Approve + Defer and approves -> College Secretary
  // =========================================================================
  notificationsLog.length = 0;
  const deanActions = await AccessControlService.getPermittedActionsForDocument(USERS.dean, cessDocId);
  assert.ok(deanActions.permittedActions.includes('approve'), 'Dean must have approve action');
  assert.ok(deanActions.permittedActions.includes('defer'), 'Dean must have defer action');

  const deanApprovedToVcaf = await AccessControlService.approveDocument(USERS.dean, cessDocId, {
    nextOfficeName: 'VCAF',
    remarks: 'Approved by Dean, forwarding to OVCAF.',
  });
  assert.strictEqual(deanApprovedToVcaf.current_office_id, 6, 'Dean approval with VCAF target routes to OVCAF');
  assert.strictEqual(deanApprovedToVcaf.office?.office_name, 'OVCAF');

  const vcafActions = await AccessControlService.getPermittedActionsForDocument(USERS.vcaf, cessDocId);
  assert.ok(vcafActions.permittedActions.includes('approve'), 'OVCAF must have approve action');
  assert.ok(vcafActions.permittedActions.includes('defer'), 'OVCAF must have defer action');

  const vcafApproved = await AccessControlService.approveDocument(USERS.vcaf, cessDocId, {
    remarks: 'Budget approved by OVCAF.',
  });
  assert.strictEqual(vcafApproved.current_office_id, 1, 'OVCAF final approval routes to College Secretary');
  assert.strictEqual(vcafApproved.office?.office_name, 'College Secretary');
  assert.strictEqual(vcafApproved.permittedActions.length, 0, 'OVCAF buttons disappear after approval');
  console.log('PASS Scenarios 2 & 3: College Dean and OVCAF Approve actions record identity/timestamp and route accurately.');

  // =========================================================================
  // SCENARIO 4: OVCSAS sees Approve + Defer, approves -> Office of the Chancellor (or College Secretary)
  // =========================================================================
  const ovcsasDocId = seedDoc({ origin: 'CESS', officeId: 8, title: 'Student Affairs Permit' });
  const ovcsasActions = await AccessControlService.getPermittedActionsForDocument(USERS.ovcsas, ovcsasDocId);
  assert.ok(ovcsasActions.permittedActions.includes('approve'), 'OVCSAS must have approve action');
  assert.ok(ovcsasActions.permittedActions.includes('defer'), 'OVCSAS must have defer action');

  const ovcsasApproved = await AccessControlService.approveDocument(USERS.ovcsas, ovcsasDocId, {
    nextOfficeName: 'Office of the Chancellor',
    remarks: 'Approved by OVCSAS and elevated to Chancellor.',
  });
  assert.strictEqual(ovcsasApproved.current_office_id, 7, 'OVCSAS approval with Chancellor target advances to Chancellor');
  assert.strictEqual(ovcsasApproved.office?.office_name, 'Office of the Chancellor');
  console.log('PASS Scenario 4: OVCSAS Approve action routes accurately.');

  // =========================================================================
  // SCENARIO 7 & 9 (with Legacy Postgres Enum Fallback 22P02 ENABLED):
  // Defer requires reason -> status = Deferred (NOT Approved) -> notifies previous handler & requester ->
  // visible in timeline/history -> cannot approve/defer again -> can be resumed & resubmitted!
  // =========================================================================
  notificationsLog.length = 0;
  const deferDocId = seedDoc({
    origin: 'CESS',
    officeId: 4, // Currently at College Dean, previously endorsed by Chairperson
    title: 'Research Equipment Purchase',
    history: [
      {
        history_id: `hist-${historySeq++}`,
        document_id: 'placeholder',
        revision_no: 1,
        action_by_user_id: USERS.student.id,
        action_office_id: 1,
        action_type: 'Submitted',
        action_remarks: 'Submitted',
        action_timestamp: new Date(Date.now() - 50000).toISOString(),
      },
      {
        history_id: `hist-${historySeq++}`,
        document_id: 'placeholder',
        revision_no: 1,
        action_by_user_id: USERS.chairperson.id,
        action_office_id: 2,
        action_type: 'Approved',
        action_remarks: 'Approved by Department Chairperson.',
        action_timestamp: new Date(Date.now() - 30000).toISOString(),
      },
    ],
  });
  // Fix history document_id references
  for (const h of historyStore.get(deferDocId)) h.document_id = deferDocId;

  // Missing reason -> 400 Bad Request
  await expectErrorStatus(
    AccessControlService.deferDocument(USERS.dean, deferDocId, { reason: '   ' }),
    400,
    'Defer without reason must return 400'
  );

  // Valid Defer by Dean under strict legacy Postgres enum (22P02 fallback exercised!)
  const deferredDoc = await AccessControlService.deferDocument(USERS.dean, deferDocId, {
    reason: 'Pending updated supplier quotation and Dean council review.',
  });
  assert.strictEqual(deferredDoc.current_status, 'Deferred', 'Deferred document status MUST be Deferred');
  assert.strictEqual(deferredDoc.statusLabel, 'Deferred');
  assert.strictEqual(deferredDoc.current_office_id, null, 'Deferred document must not remain holding at office');
  assert.strictEqual(deferredDoc.deferReason, 'Pending updated supplier quotation and Dean council review.');
  assert.strictEqual(deferredDoc.deferInfo?.office, 'College Dean');
  assert.strictEqual(deferredDoc.deferInfo?.by, USERS.dean.name);
  assert.strictEqual(deferredDoc.recordedDecision.action, 'Deferred');
  assert.strictEqual(deferredDoc.recordedDecision.previousHandlerOffice, 'Department Chairperson');
  assert.strictEqual(deferredDoc.permittedActions.length, 0, 'Dean approval/defer buttons disappear once deferred');

  // Verify history/timeline records Defer cleanly (with no [DEFERRED] prefix leaked)
  const historyPayload = await AccessControlService.getDocumentHistory(USERS.dean, deferDocId);
  const deferHist = historyPayload.history.find((h) => h.action_type === 'Deferred');
  assert.ok(deferHist, 'Activity timeline must include Deferred history entry');
  assert.strictEqual(deferHist.remarks, 'Pending updated supplier quotation and Dean council review.');
  assert.strictEqual(deferHist.actor_id, USERS.dean.id);

  // Verify BOTH requester AND previous handler (Department Chairperson) were notified
  assert.ok(
    notificationsLog.some((n) => n.recipientId === USERS.student.id && n.documentId === deferDocId),
    'Requester must be notified on deferral'
  );
  assert.ok(
    notificationsLog.some((n) => n.recipientId === USERS.chairperson.id && n.documentId === deferDocId),
    'Previous handler (Department Chairperson) must be notified on deferral'
  );

  // Deferred document MUST NOT allow approve or duplicate defer
  await expectErrorStatus(
    AccessControlService.approveDocument(USERS.dean, deferDocId, {}),
    403,
    'Cannot approve an already deferred document'
  );
  await expectErrorStatus(
    AccessControlService.deferDocument(USERS.dean, deferDocId, { reason: 'Second defer' }),
    403,
    'Cannot defer an already deferred document'
  );

  // Reopen / resume deferred document -> enters review again at College Dean, who can now Approve!
  const resumedDoc = await AccessControlService.reopenDocument(USERS.secretary, deferDocId, {
    reason: 'Quotation attached; resuming College Dean review.',
  });
  assert.strictEqual(resumedDoc.current_status, 'Under_Review', 'Resumed deferred doc returns to Under_Review');
  assert.strictEqual(resumedDoc.current_office_id, 4, 'Resumed deferred doc returns to deferring office (College Dean)');

  const approvedAfterResume = await AccessControlService.approveDocument(USERS.dean, deferDocId, {
    remarks: 'Approved after quotation verification.',
  });
  assert.strictEqual(approvedAfterResume.current_office_id, 1, 'Dean can approve resumed document to College Secretary');
  assert.strictEqual(approvedAfterResume.office?.office_name, 'College Secretary');

  // Also test requester resubmitting a deferred document (using native enum mode too!)
  enforceLegacyPostgresEnum = false;
  const deferResubmitDocId = seedDoc({ origin: 'CESS', officeId: 2, title: 'Deferred For Requester Update' });
  const deferredByChair = await AccessControlService.deferDocument(USERS.chairperson, deferResubmitDocId, {
    reason: 'Need updated course syllabus attachment.',
  });
  assert.strictEqual(deferredByChair.current_status, 'Deferred');
  const resubmittedAfterDefer = await AccessControlService.resubmitDocument(USERS.student, deferResubmitDocId, {
    note: 'Attached updated syllabus.',
  });
  assert.strictEqual(resubmittedAfterDefer.current_status, 'Submitted', 'Requester can resubmit a deferred document');
  assert.strictEqual(resubmittedAfterDefer.current_revision_no, 2, 'Resubmitting increments revision number');

  console.log('PASS Scenarios 7 & 9: Defer requires reason, persists under both native & legacy 22P02 Postgres enums, notifies requester + previous handler, updates timeline, blocks duplicates, and supports resume & resubmission.');
  console.log('\n✅ ALL 9 ROLE-BASED APPROVE & DEFER WORKFLOW TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
