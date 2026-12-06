/**
 * Isolated Mock Regression Test Suite:
 * Strict OOXML `.docx` Builder, Dead `/templates/...` Sanitization & Write Blocking,
 * Requirement-Level Download Endpoint (`GET /api/document-types/:id/requirements/:formId/download`),
 * and Pre-Storage `/api/document-types/files/:fileId/download` Graceful Fallback.
 *
 * 100% isolated in-memory — NEVER connects to live Supabase or sends real SMTP emails.
 */
const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const mammoth = require('mammoth');

process.env.SUPABASE_URL = 'https://placeholder.invalid';
process.env.SUPABASE_ANON_KEY = 'placeholder-anon-key';
process.env.NODE_ENV = 'test';

const supabase = require('../config/database');
const UserModel = require('../models/userModel');
const SessionModel = require('../models/sessionModel');
const DocumentTypeModel = require('../models/documentTypeModel');
const FileStorageService = require('../services/fileStorageService');
const app = require('../server');

const SAMPLE_PDF_BUF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');

function createRequester(port) {
  return (method, reqPath, { json = null, headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const reqHeaders = { ...headers };
      let payload = null;
      if (json !== null) {
        payload = Buffer.from(JSON.stringify(json), 'utf8');
        reqHeaders['Content-Type'] = 'application/json';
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
            const text = buffer.toString('utf8');
            let body = null;
            if (String(res.headers['content-type'] || '').includes('application/json')) {
              try {
                body = JSON.parse(text);
              } catch {
                body = text;
              }
            }
            resolve({ status: res.statusCode, headers: res.headers, body, text, buffer });
          });
        }
      );
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
}

function parseStrictZip(buf) {
  const localEntries = [];
  let offset = 0;
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const flags = buf.readUInt16LE(offset + 6);
    const modTime = buf.readUInt16LE(offset + 10);
    const modDate = buf.readUInt16LE(offset + 12);
    const crc = buf.readUInt32LE(offset + 14);
    const compSize = buf.readUInt32LE(offset + 18);
    const uncompSize = buf.readUInt32LE(offset + 22);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const name = buf.toString('utf8', offset + 30, offset + 30 + nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = buf.slice(dataStart, dataStart + compSize);
    localEntries.push({ name, flags, modTime, modDate, crc, compSize, uncompSize, data });
    offset = dataStart + compSize;
  }

  const centralEntries = [];
  while (offset + 46 <= buf.length && buf.readUInt32LE(offset) === 0x02014b50) {
    const flags = buf.readUInt16LE(offset + 8);
    const modTime = buf.readUInt16LE(offset + 12);
    const modDate = buf.readUInt16LE(offset + 14);
    const crc = buf.readUInt32LE(offset + 16);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
    centralEntries.push({ name, flags, modTime, modDate, crc });
    offset += 46 + nameLen + extraLen + commentLen;
  }

  assert.strictEqual(buf.readUInt32LE(offset), 0x06054b50, 'ZIP must end with valid EOCD signature');
  assert.strictEqual(localEntries.length, centralEntries.length, 'Local and central directory counts must match');
  return { localEntries, centralEntries };
}

async function runTests() {
  console.log('========================================================================');
  console.log('🧪 MOCK REGRESSION: OOXML DOCX, /templates/ FIX & REQUIREMENT DOWNLOADS');
  console.log('========================================================================\n');

  DocumentTypeModel._resetRuntimeCaches();
  FileStorageService._clearMemoryStore();
  FileStorageService._resetStorageClient();

  const origFrom = supabase.from;
  const origFindByEmail = UserModel.findByEmail;
  const origFindById = UserModel.findById;
  const origValidateSession = SessionModel.validateSession;

  const USERS = {
    secretary: {
      id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
      email: 'secretary@msunaawan.edu.ph',
      name: 'Ms. Carmela Ortiz',
      role: 'secretary',
      origin: 'CESS',
      department: 'Office of the College Secretary',
      active: true,
    },
    faculty: {
      id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
      email: 'kaye.barrientos@msunaawan.edu.ph',
      name: 'Kaye Barrientos',
      role: 'faculty',
      origin: 'CESS',
      department: 'Department of Social Sciences and Humanities',
      active: true,
    },
    student: {
      id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3',
      email: 'juan.student@msunaawan.edu.ph',
      name: 'Juan Dela Cruz',
      role: 'student',
      origin: 'CESS',
      department: 'BSEd English',
      active: true,
    },
    idsFaculty: {
      id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc4',
      email: 'ids.faculty@msunaawan.edu.ph',
      name: 'Prof. Elena Cruz',
      role: 'faculty',
      origin: 'IDS',
      department: 'Integrated Developmental School',
      active: true,
    },
  };

  const lostReqFileId = crypto.randomUUID();
  const dbDocTypes = [
    {
      doc_type_id: 5,
      type_name: 'Travel Order',
      origin: 'CESS',
      audience: 'faculty',
      standard_processing_days: 3,
      is_active: true,
      template_url: '/templates/MSUN_Travel_Order_Form_Template.pdf',
      template_name: 'MSUN_Travel_Order_Form_Template.pdf',
      created_at: '2026-01-01T00:00:00.000Z',
    },
  ];
  const dbReqForms = [
    {
      form_id: 11,
      doc_type_id: 5,
      form_name: 'Travel Order Form',
      is_required: true,
      source_office: 'HR or Administrative Services Office',
      template_url: '/templates/MSUN_Travel_Order_Form_Template.pdf',
    },
    {
      form_id: 12,
      doc_type_id: 5,
      form_name: 'Invitation/Program/Itinerary',
      is_required: true,
      source_office: 'Issuing/Host Organization',
      template_url: null,
    },
    {
      form_id: 13,
      doc_type_id: 5,
      form_name: 'Endorsement',
      is_required: true,
      source_office: 'Immediate Supervisor/Dean/Head of Office',
      template_url: null,
    },
    {
      form_id: 14,
      doc_type_id: 5,
      form_name: 'Pre-Storage Travel Authority Copy',
      is_required: false,
      source_office: 'HR or Administrative Services Office',
      template_url: `/api/document-types/files/${lostReqFileId}/download`,
    },
  ];

  let nextDocTypeId = 20;
  let nextFormId = 200;

  supabase.from = (table) => {
    const state = { op: 'select', payload: null, eqs: [], ilikes: [] };
    const matches = (row) => {
      for (const [k, v] of state.eqs) {
        if (row[k] !== v) return false;
      }
      for (const [k, p] of state.ilikes) {
        const needle = String(p || '').replace(/^%|%$/g, '').toLowerCase();
        if (!String(row[k] || '').toLowerCase().includes(needle)) return false;
      }
      return true;
    };

    const exec = async (singleMode = null) => {
      if (table === 'document_type') {
        if (state.op === 'insert') {
          const row = {
            doc_type_id: nextDocTypeId++,
            created_at: new Date().toISOString(),
            ...state.payload,
          };
          dbDocTypes.push(row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const updated = [];
          for (const r of dbDocTypes) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              updated.push({ ...r });
            }
          }
          return { data: singleMode ? updated[0] || null : updated, error: null };
        }
        const rows = dbDocTypes
          .filter(matches)
          .map((r) => ({
            ...r,
            required_form: dbReqForms.filter((f) => f.doc_type_id === r.doc_type_id).map((f) => ({ ...f })),
          }));
        return { data: singleMode ? rows[0] || null : rows, error: null };
      }

      if (table === 'required_form') {
        if (state.op === 'insert') {
          const row = { form_id: nextFormId++, ...state.payload };
          dbReqForms.push(row);
          return { data: { ...row }, error: null };
        }
        if (state.op === 'update') {
          const updated = [];
          for (const r of dbReqForms) {
            if (matches(r)) {
              Object.assign(r, state.payload);
              updated.push({ ...r });
            }
          }
          return { data: singleMode ? updated[0] || null : updated, error: null };
        }
        const rows = dbReqForms.filter(matches).map((f) => ({ ...f }));
        return { data: singleMode ? rows[0] || null : rows, error: null };
      }

      return { data: singleMode ? null : [], error: null };
    };

    const chain = {
      select() { return chain; },
      insert(p) { state.op = 'insert'; state.payload = p; return chain; },
      update(p) { state.op = 'update'; state.payload = p; return chain; },
      delete() { state.op = 'delete'; return chain; },
      eq(k, v) { state.eqs.push([k, v]); return chain; },
      ilike(k, p) { state.ilikes.push([k, p]); return chain; },
      order() { return chain; },
      limit() { return chain; },
      single() { return exec('single'); },
      maybeSingle() { return exec('maybeSingle'); },
      then(resolve, reject) { return exec(null).then(resolve, reject); },
    };
    return chain;
  };

  UserModel.findByEmail = async (email) =>
    Object.values(USERS).find((u) => u.email.toLowerCase() === String(email).toLowerCase()) || null;
  UserModel.findById = async (id) => Object.values(USERS).find((u) => u.id === id) || null;
  SessionModel.validateSession = async (token) => {
    const key = String(token || '').replace(/^sess_mock_/, '');
    const u = USERS[key];
    if (!u) return { valid: false, status: 401, reason: 'Invalid session' };
    return {
      valid: true,
      session: {
        sessionId: `sid_${key}`,
        userId: u.id,
        email: u.email,
        role: u.role,
        origin: u.origin,
      },
    };
  };

  const server = app.listen(0);
  const port = server.address().port;
  const req = createRequester(port);
  const hdr = (key) => ({ Authorization: `Bearer sess_mock_${key}` });

  try {
    // =========================================================================
    // TEST 1: Strict ZIP + OOXML verification of buildValidDocxBuffer() (Item 1)
    // =========================================================================
    const docxBuf = FileStorageService.buildValidDocxBuffer({
      title: 'MSU-Naawan — Travel Order & Endorsement\x00\x0B\x1F',
      subtitle: 'CESS <Official> "Form" \'2026\'',
      sections: [
        {
          heading: '1. Required Attachments',
          lines: ['Travel Order Form & Itinerary\x07'],
        },
      ],
    });
    const { localEntries, centralEntries } = parseStrictZip(docxBuf);
    const partNames = localEntries.map((e) => e.name);
    for (const part of [
      '[Content_Types].xml',
      '_rels/.rels',
      'word/_rels/document.xml.rels',
      'word/styles.xml',
      'word/document.xml',
    ]) {
      assert(partNames.includes(part), `OOXML .docx missing required part: ${part}`);
    }
    for (let i = 0; i < localEntries.length; i += 1) {
      const local = localEntries[i];
      const central = centralEntries[i];
      assert.strictEqual(local.modDate, 0x0021, `Local ZIP header for ${local.name} must use valid DOS date 0x0021`);
      assert.strictEqual(central.modDate, 0x0021, `Central ZIP header for ${central.name} must use valid DOS date 0x0021`);
      assert.strictEqual(local.flags & 0x0800, 0x0800, `Local ZIP header for ${local.name} must set UTF-8 flag`);
      assert.strictEqual(central.flags & 0x0800, 0x0800, `Central ZIP header for ${central.name} must set UTF-8 flag`);
      assert.strictEqual(local.crc, central.crc, `CRC mismatch between local and central headers for ${local.name}`);
    }
    const docXml = localEntries.find((e) => e.name === 'word/document.xml').data.toString('utf8');
    const stylesXml = localEntries.find((e) => e.name === 'word/styles.xml').data.toString('utf8');
    assert(docXml.includes('<w:pgSz ') && docXml.includes('<w:pgMar '), 'word/document.xml must include valid <w:pgSz> and <w:pgMar>');
    assert(stylesXml.includes('w:styleId="Heading1"') && stylesXml.includes('w:styleId="Heading2"'), 'word/styles.xml must define Heading1 and Heading2');
    assert(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(docXml), 'XML control characters must be stripped');
    const htmlCheck = await mammoth.convertToHtml({ buffer: docxBuf });
    assert(htmlCheck.value.includes('Travel Order &amp; Endorsement'), 'mammoth must cleanly parse generated .docx');
    console.log('✅ Test 1 passed: buildValidDocxBuffer() emits strict Desktop-Word OOXML parts, <w:pgSz>/<w:pgMar>, and valid MS-DOS date 0x0021.');

    // =========================================================================
    // TEST 2: Dead `/templates/...` sanitization on read + blocking on write (Item 2)
    // =========================================================================
    const catalogRes = await req('GET', '/api/document-types', { headers: hdr('faculty') });
    assert.strictEqual(catalogRes.status, 200);
    const travelOrder = catalogRes.body.documentTypes.find((t) => t.id === 5);
    assert(travelOrder, 'Faculty must see Travel Order');
    assert.strictEqual(
      travelOrder.template_url,
      '/api/document-types/5/template/download',
      'Dead /templates/*.pdf on document_type must resolve to /api/document-types/5/template/download'
    );
    assert(
      travelOrder.templateName.endsWith('.docx'),
      `Starter fallback templateName must align to .docx, got: ${travelOrder.templateName}`
    );

    const req11 = travelOrder.requirements.find((r) => r.form_id === 11);
    const req12 = travelOrder.requirements.find((r) => r.form_id === 12);
    const req13 = travelOrder.requirements.find((r) => r.form_id === 13);
    assert.strictEqual(
      req11.template_url,
      '/api/document-types/5/requirements/11/download',
      'Dead /templates/*.pdf on required_form must resolve to /api/document-types/5/requirements/11/download'
    );
    assert.strictEqual(req12.template_url, null, 'External requirement (Invitation) must stay null');
    assert.strictEqual(req13.template_url, null, 'External requirement (Endorsement) must stay null');

    // Reject dead `/templates/...` writes across all mutation endpoints
    const badStaticCreate = await req('POST', '/api/document-types', {
      json: {
        name: 'Bad Static Template Folder',
        origin: 'CESS',
        audience: 'faculty',
        template_url: '/templates/Fake_Placeholder.pdf',
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badStaticCreate.status, 400);
    assert.strictEqual(badStaticCreate.body.code, 'STATIC_TEMPLATE_URL_NOT_ALLOWED');

    const badStaticUpdate = await req('PUT', '/api/document-types/5', {
      json: { template_url: '/templates/Fake_Placeholder.pdf' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badStaticUpdate.status, 400);
    assert.strictEqual(badStaticUpdate.body.code, 'STATIC_TEMPLATE_URL_NOT_ALLOWED');

    const badStaticReplace = await req('PUT', '/api/document-types/5/template', {
      json: { template_url: '/templates/Fake_Placeholder.pdf' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badStaticReplace.status, 400);
    assert.strictEqual(badStaticReplace.body.code, 'STATIC_TEMPLATE_URL_NOT_ALLOWED');

    const badStaticReq = await req('POST', '/api/document-types/5/requirements', {
      json: { form_name: 'Broken Form', template_url: '/templates/Broken.pdf' },
      headers: hdr('secretary'),
    });
    assert.strictEqual(badStaticReq.status, 400);
    assert.strictEqual(badStaticReq.body.code, 'STATIC_TEMPLATE_URL_NOT_ALLOWED');

    // Creating a folder with a parent template_url must NOT auto-copy it to requirements[0] when null
    const cleanCreate = await req('POST', '/api/document-types', {
      json: {
        name: 'Official Seminar Request',
        origin: 'CESS',
        audience: 'faculty',
        template_url: 'https://storage.msunaawan.edu.ph/templates/Seminar_Request.docx',
        requirements: [
          { form_name: 'Host Invitation Letter', is_required: true, source_office: 'Host Organization', template_url: null },
        ],
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(cleanCreate.status, 201);
    assert.strictEqual(
      cleanCreate.body.documentType.requirements[0].template_url,
      null,
      'requirements[0] with template_url=null must stay null'
    );
    console.log('✅ Test 2 passed: Dead /templates/... URLs sanitized on read, rejected on write (400 STATIC_TEMPLATE_URL_NOT_ALLOWED), and null requirements stay null.');

    // =========================================================================
    // TEST 3: New GET /api/document-types/:id/requirements/:formId/download (Item 2)
    // =========================================================================
    // 3A. Requirement with legacy /templates/... link -> streams strict-Word .docx tailored to Travel Order Form
    const reqDl = await req('GET', '/api/document-types/5/requirements/11/download', {
      headers: hdr('faculty'),
    });
    assert.strictEqual(reqDl.status, 200, `Requirement download failed: ${reqDl.status}`);
    assert.strictEqual(
      reqDl.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    assert(String(reqDl.headers['content-disposition']).includes('Travel_Order_Form_Template.docx'));
    parseStrictZip(reqDl.buffer);
    const reqHtml = await mammoth.convertToHtml({ buffer: reqDl.buffer });
    assert(reqHtml.value.includes('Travel Order Form'), 'Starter .docx must be tailored to Travel Order Form');
    assert(
      reqHtml.value.includes('HR or Administrative Services Office'),
      'Starter .docx must include the requirement source office'
    );

    // 3B. Alias /api/documents/types/:id/requirements/:formId/download + /preview also work
    const reqAliasDl = await req('GET', '/api/documents/types/5/requirements/11/download', {
      headers: hdr('faculty'),
    });
    assert.strictEqual(reqAliasDl.status, 200);
    const reqPreview = await req('GET', '/api/document-types/5/requirements/11/preview', {
      headers: hdr('faculty'),
    });
    assert.strictEqual(reqPreview.status, 200);
    assert(String(reqPreview.headers['content-type']).includes('text/html'));
    assert(reqPreview.text.includes('Travel Order Form'));

    // 3C. Requirement backed by a REAL uploaded PDF file streams the exact PDF binary
    const pdfUpload = await req('POST', '/api/document-types/files', {
      json: {
        fileName: 'Official_Travel_Order_Form.pdf',
        mimeType: 'application/pdf',
        contentBase64: SAMPLE_PDF_BUF.toString('base64'),
        kind: 'requirement',
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(pdfUpload.status, 201);
    const realReqCreate = await req('POST', '/api/document-types/5/requirements', {
      json: {
        form_name: 'Uploaded PDF Travel Order',
        is_required: true,
        source_office: 'HRMO',
        template_url: pdfUpload.body.fileUrl,
      },
      headers: hdr('secretary'),
    });
    assert.strictEqual(realReqCreate.status, 201);
    const uploadedReqId = realReqCreate.body.requirement.form_id;
    const realReqDl = await req('GET', `/api/document-types/5/requirements/${uploadedReqId}/download`, {
      headers: hdr('faculty'),
    });
    assert.strictEqual(realReqDl.status, 200);
    assert.strictEqual(realReqDl.headers['content-type'], 'application/pdf');
    assert.strictEqual(Buffer.compare(realReqDl.buffer, SAMPLE_PDF_BUF), 0, 'Must stream exact uploaded PDF bytes');

    // 3D. RBAC & 404 guards on requirement download
    const stuReqBlocked = await req('GET', '/api/document-types/5/requirements/11/download', {
      headers: hdr('student'),
    });
    assert.strictEqual(stuReqBlocked.status, 403, 'Student must be blocked from Faculty-only requirement download');

    const idsReqBlocked = await req('GET', '/api/document-types/5/requirements/11/download', {
      headers: hdr('idsFaculty'),
    });
    assert.strictEqual(idsReqBlocked.status, 403, 'IDS Faculty must be blocked from CESS requirement download');

    const missingFormDl = await req('GET', '/api/document-types/5/requirements/9999/download', {
      headers: hdr('faculty'),
    });
    assert.strictEqual(missingFormDl.status, 404, 'Unknown formId must return 404');
    console.log('✅ Test 3 passed: GET /api/document-types/:id/requirements/:formId/download streams uploaded files or tailored strict-Word .docx with RBAC.');

    // =========================================================================
    // TEST 4: Graceful fallback on GET /api/document-types/files/:fileId/download (Item 3)
    // =========================================================================
    // lostReqFileId is linked to form_id 14 (Pre-Storage Travel Authority Copy) but missing in Storage -> 200 strict-Word .docx!
    const fallbackFileDl = await req('GET', `/api/document-types/files/${lostReqFileId}/download`, {
      headers: hdr('faculty'),
    });
    assert.strictEqual(fallbackFileDl.status, 200, `Expected 200 fallback for linked pre-Storage UUID, got ${fallbackFileDl.status}`);
    assert.strictEqual(
      fallbackFileDl.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    parseStrictZip(fallbackFileDl.buffer);
    const fbHtml = await mammoth.convertToHtml({ buffer: fallbackFileDl.buffer });
    assert(
      fbHtml.value.includes('Pre-Storage Travel Authority Copy'),
      'Fallback .docx must be tailored to the linked requirement'
    );

    // Cross-audience and cross-unit still blocked with 403
    const fbStuBlocked = await req('GET', `/api/document-types/files/${lostReqFileId}/download`, {
      headers: hdr('student'),
    });
    assert.strictEqual(fbStuBlocked.status, 403);

    const fbIdsBlocked = await req('GET', `/api/document-types/files/${lostReqFileId}/download`, {
      headers: hdr('idsFaculty'),
    });
    assert.strictEqual(fbIdsBlocked.status, 403);

    // Random unlinked UUID still returns 404
    const unlinkedDl = await req('GET', `/api/document-types/files/${crypto.randomUUID()}/download`, {
      headers: hdr('faculty'),
    });
    assert.strictEqual(unlinkedDl.status, 404, 'Unlinked UUID must still return 404');
    console.log('✅ Test 4 passed: Pre-Storage linked fileId falls back gracefully to strict-Word .docx (200) while unlinked UUIDs return 404 and RBAC holds.');

    console.log('\n========================================================================');
    console.log('🎉 ALL 4 STRICT OOXML, TEMPLATE & REQUIREMENT DOWNLOAD TESTS PASSED!');
    console.log('========================================================================');
  } finally {
    server.close();
    supabase.from = origFrom;
    UserModel.findByEmail = origFindByEmail;
    UserModel.findById = origFindById;
    SessionModel.validateSession = origValidateSession;
    DocumentTypeModel._resetRuntimeCaches();
    FileStorageService._clearMemoryStore();
    FileStorageService._resetStorageClient();
  }
}

runTests().catch((err) => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
