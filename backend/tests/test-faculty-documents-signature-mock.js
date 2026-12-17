const assert = require('assert');
const JSZip = require('jszip');

const { renderDocxBufferToFaithfulHtml } = require('../utils/docxHtmlRenderer');
const DocumentController = require('../controllers/documentController');
const DirectoryController = require('../controllers/directoryController');
const AccessControlService = require('../services/accessControlService');
const DirectoryModel = require('../models/directoryModel');
const UserModel = require('../models/userModel');

const SAMPLE_SIG_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function buildMinimalDocx(bodyXml) {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'
  );
  zip.file(
    'word/document.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${bodyXml}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body>` +
      '</w:document>'
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

function makeMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headers,
    body: null,
    jsonBody: null,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(obj) {
      this.jsonBody = obj;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

async function runTests() {
  const facultyId = '11111111-1111-4111-8111-111111111111';
  const studentId = '22222222-2222-4222-8222-222222222222';
  const secretaryUser = {
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Dianne Secretary',
    role: 'secretary',
    origin: 'ALL',
    active: true,
  };
  const facultyUser = {
    id: facultyId,
    name: 'Hannah Lou S. Onganiza',
    email: 'faculty1@msunaawan.edu.ph',
    role: 'faculty',
    origin: 'CESS',
    department: 'Department of Social Sciences and Humanities',
    active: true,
    signatureUrl: SAMPLE_SIG_PNG,
    signature_url: SAMPLE_SIG_PNG,
  };
  const studentUser = {
    id: studentId,
    name: 'Juan Dela Cruz',
    email: 'student1@msunaawan.edu.ph',
    role: 'student',
    origin: 'CESS',
    active: true,
    signatureUrl: SAMPLE_SIG_PNG,
    signature_url: SAMPLE_SIG_PNG,
  };

  // 1. Non-table body paragraph "Prepared by:" injection (e.g. Faculty Letter / Proposal)
  const letterDocx = await buildMinimalDocx(
    '<w:p><w:r><w:t>ACTIVITY PROPOSAL</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Prepared by:</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>____________________________</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Faculty</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Approved by:</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>____________________________</w:t></w:r></w:p>'
  );
  const letterHtml = await renderDocxBufferToFaithfulHtml(letterDocx, 'Proposal.docx', {
    preparedBy: { name: facultyUser.name, signatureUrl: SAMPLE_SIG_PNG },
  });
  assert(letterHtml.includes(SAMPLE_SIG_PNG), 'Body-paragraph Prepared by should inject faculty signature');
  assert(letterHtml.includes('Hannah Lou S. Onganiza'), 'Body-paragraph Prepared by should inject faculty name');
  assert(!letterHtml.includes('<section class="doc-prepared-fallback">'), 'Should inject inline, not as fallback box');
  assert(letterHtml.includes('Approved by:'), 'Should preserve subsequent Approved by section');

  // 2. Alternate table label "Requested by:" (e.g. Travel Order / Request Form without "Prepared by:")
  const travelOrderDocx = await buildMinimalDocx(
    '<w:tbl><w:tr>' +
      '<w:tc><w:p><w:r><w:t>Requested by:</w:t></w:r></w:p><w:p><w:r><w:t>____________________</w:t></w:r></w:p><w:p><w:r><w:t>Faculty</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>Approved by:</w:t></w:r></w:p><w:p><w:r><w:t>____________________</w:t></w:r></w:p></w:tc>' +
      '</w:tr></w:tbl>'
  );
  const travelHtml = await renderDocxBufferToFaithfulHtml(travelOrderDocx, 'Travel_Order.docx', {
    preparedBy: { name: facultyUser.name, signatureUrl: SAMPLE_SIG_PNG },
  });
  assert(travelHtml.includes(SAMPLE_SIG_PNG), 'Requested by table cell should inject faculty signature');
  assert(travelHtml.includes('Hannah Lou S. Onganiza'), 'Requested by table cell should inject faculty name');
  assert(!travelHtml.includes('<section class="doc-prepared-fallback">'), 'Requested by table cell should inject inline');

  // 3. Blank template (preparedBy: null) remains untouched
  const blankHtml = await renderDocxBufferToFaithfulHtml(travelOrderDocx, 'Template.docx', {
    preparedBy: null,
  });
  assert(!blankHtml.includes(SAMPLE_SIG_PNG), 'Blank template must NOT inject signature');
  assert(!blankHtml.includes('<div class="doc-prepared-signatory">'), 'Blank template must NOT include signatory block');

  // 4. Document with no signatory label at all gets fallback "Prepared by:" box
  const plainDocx = await buildMinimalDocx(
    '<w:p><w:r><w:t>Course Assessment Summary Report</w:t></w:r></w:p>'
  );
  const plainHtml = await renderDocxBufferToFaithfulHtml(plainDocx, 'Assessment.docx', {
    preparedBy: { name: facultyUser.name, signatureUrl: SAMPLE_SIG_PNG },
  });
  assert(plainHtml.includes('<section class="doc-prepared-fallback">'), 'Doc without label should render fallback Prepared by box');
  assert(plainHtml.includes(SAMPLE_SIG_PNG), 'Fallback Prepared by box should include faculty signature');
  assert(plainHtml.includes('Hannah Lou S. Onganiza'), 'Fallback Prepared by box should include faculty name');

  // Save originals before stubbing
  const origFindById = UserModel.findById;
  const origFindByEmail = UserModel.findByEmail;
  const origGetAttachmentBinary = AccessControlService.getAttachmentBinary;
  const origGetDocumentByIdForUser = AccessControlService.getDocumentByIdForUser;
  const origFindFacultyById = DirectoryModel.findFacultyById;

  try {
    UserModel.findById = async (id) => {
      if (id === facultyId) return facultyUser;
      if (id === studentId) return studentUser;
      return null;
    };
    UserModel.findByEmail = async (email) => {
      if (email === facultyUser.email) return facultyUser;
      if (email === studentUser.email) return studentUser;
      return null;
    };

    // 5. DocumentController.previewAttachment: Faculty requester gets signature injected
    AccessControlService.getAttachmentBinary = async (_user, docId) => ({
      document: {
        document_id: docId,
        requester_id: facultyId,
        requester_name: facultyUser.name,
        requester_role: 'faculty',
      },
      attachment: { attachment_id: 'att-1', file_name: 'Faculty_Travel_Order.docx' },
      buffer: travelOrderDocx,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      fileName: 'Faculty_Travel_Order.docx',
    });

    const facPreviewRes = makeMockRes();
    await DocumentController.previewAttachment(
      { user: secretaryUser, params: { id: 'doc-fac-1', attachmentId: 'att-1' }, query: {} },
      facPreviewRes,
      (err) => {
        throw err;
      }
    );
    assert.strictEqual(facPreviewRes.statusCode, 200);
    assert(
      String(facPreviewRes.body || '').includes(SAMPLE_SIG_PNG),
      'Faculty document attachment preview must inject faculty signature'
    );
    assert(
      String(facPreviewRes.body || '').includes('Hannah Lou S. Onganiza'),
      'Faculty document attachment preview must inject faculty name'
    );
    assert.strictEqual(
      facPreviewRes.headers['cache-control'],
      'private, no-store',
      'Personalized faculty attachment preview must use private, no-store cache header'
    );

    // 6. DocumentController.previewAttachment: Student requester does NOT get faculty signature injected
    AccessControlService.getAttachmentBinary = async (_user, docId) => ({
      document: {
        document_id: docId,
        requester_id: studentId,
        requester_name: studentUser.name,
        requester_role: 'student',
      },
      attachment: { attachment_id: 'att-2', file_name: 'Student_Form.docx' },
      buffer: travelOrderDocx,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      fileName: 'Student_Form.docx',
    });

    const stuPreviewRes = makeMockRes();
    await DocumentController.previewAttachment(
      { user: secretaryUser, params: { id: 'doc-stu-1', attachmentId: 'att-2' }, query: {} },
      stuPreviewRes,
      (err) => {
        throw err;
      }
    );
    assert.strictEqual(stuPreviewRes.statusCode, 200);
    assert(
      !String(stuPreviewRes.body || '').includes(SAMPLE_SIG_PNG),
      'Student document attachment preview must NOT inject faculty signature'
    );

    // 7. DocumentController.getDocumentSignatory: Faculty returns signatory; Student returns null
    AccessControlService.getDocumentByIdForUser = async (_user, docId) =>
      docId === 'doc-fac-1'
        ? { document_id: docId, requester_id: facultyId, requester_name: facultyUser.name, requester_role: 'faculty' }
        : { document_id: docId, requester_id: studentId, requester_name: studentUser.name, requester_role: 'student' };

    const facSigRes = makeMockRes();
    await DocumentController.getDocumentSignatory(
      { user: secretaryUser, params: { id: 'doc-fac-1' } },
      facSigRes,
      (err) => {
        throw err;
      }
    );
    assert.strictEqual(facSigRes.headers['cache-control'], 'private, no-store');
    assert.deepStrictEqual(facSigRes.jsonBody, {
      preparedBy: { name: facultyUser.name, signatureUrl: SAMPLE_SIG_PNG },
    });

    const stuSigRes = makeMockRes();
    await DocumentController.getDocumentSignatory(
      { user: secretaryUser, params: { id: 'doc-stu-1' } },
      stuSigRes,
      (err) => {
        throw err;
      }
    );
    assert.deepStrictEqual(stuSigRes.jsonBody, { preparedBy: null });

    // 8. DirectoryController.getFacultySignatory: Lookup by user UUID & directory ID; Student returns 404
    DirectoryModel.findFacultyById = async (id) => {
      if (id === 'fac-dir-1') {
        return {
          id: 'fac-dir-1',
          userId: facultyId,
          name: facultyUser.name,
          email: facultyUser.email,
          unit: 'CESS',
          department: facultyUser.department,
        };
      }
      return null;
    };

    const byUuidRes = makeMockRes();
    await DirectoryController.getFacultySignatory(
      { user: secretaryUser, params: { id: facultyId } },
      byUuidRes
    );
    assert.strictEqual(byUuidRes.statusCode, 200);
    assert.strictEqual(byUuidRes.headers['cache-control'], 'private, no-store');
    assert.deepStrictEqual(byUuidRes.jsonBody, {
      preparedBy: { name: facultyUser.name, signatureUrl: SAMPLE_SIG_PNG },
    });

    const byDirIdRes = makeMockRes();
    await DirectoryController.getFacultySignatory(
      { user: secretaryUser, params: { id: 'fac-dir-1' } },
      byDirIdRes
    );
    assert.strictEqual(byDirIdRes.statusCode, 200);
    assert.deepStrictEqual(byDirIdRes.jsonBody, {
      preparedBy: { name: facultyUser.name, signatureUrl: SAMPLE_SIG_PNG },
    });

    const studentLookupRes = makeMockRes();
    await DirectoryController.getFacultySignatory(
      { user: secretaryUser, params: { id: studentId } },
      studentLookupRes
    );
    assert.strictEqual(studentLookupRes.statusCode, 404, 'Non-faculty user UUID must return 404');

    console.log('✅ All faculty document signature injection tests passed (8/8).');
  } finally {
    UserModel.findById = origFindById;
    UserModel.findByEmail = origFindByEmail;
    AccessControlService.getAttachmentBinary = origGetAttachmentBinary;
    AccessControlService.getDocumentByIdForUser = origGetDocumentByIdForUser;
    DirectoryModel.findFacultyById = origFindFacultyById;
  }
}

runTests().catch((err) => {
  console.error('❌ Faculty documents signature mock test failed:', err);
  process.exit(1);
});
