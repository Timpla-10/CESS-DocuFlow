const assert = require('assert');
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');

const {
  detectOfficialSignatoriesInDocxBuffer,
  resolveDocumentOfficialSignatories,
} = require('../utils/officialSignatories');
const { renderDocxBufferToFaithfulHtml } = require('../utils/docxHtmlRenderer');
const DocumentController = require('../controllers/documentController');
const AccessControlService = require('../services/accessControlService');
const SignatureModel = require('../models/signatureModel');
const UserModel = require('../models/userModel');

const SIG_FACULTY =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const SIG_SECRETARY =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mP8z8AARAwMDAwAAgQBAf9j9dQAAAAASUVORK5CYII=';
const SIG_CHAIR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mNk+M/AARMDAAAAAwEBAf3qV2QAAAAASUVORK5CYII=';
const SIG_DEAN =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR42mP8z/CfAQYGAAAAAwEBAb9xM7oAAAAASUVORK5CYII=';
const SIG_CHANCELLOR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR42mP4z8BQDwAEgAF/QualIQAAAABJRU5ErkJggg==';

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
  return {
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
}

async function runTests() {
  // 1. Detect Sec, Dept Chair, Dean in table cells AND strictly exclude higher offices (OVCAA / Chancellor)
  const multiOfficeDocx = await buildMinimalDocx(
    '<w:tbl><w:tr>' +
      '<w:tc><w:p><w:r><w:t>Prepared by:</w:t></w:r></w:p><w:p><w:r><w:t>__________________</w:t></w:r></w:p><w:p><w:r><w:t>Faculty</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>Verified by:</w:t></w:r></w:p><w:p><w:r><w:t>__________________</w:t></w:r></w:p><w:p><w:r><w:t>College Secretary</w:t></w:r></w:p><w:p><w:r><w:t>Date Signed: __________</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>Reviewed by:</w:t></w:r></w:p><w:p><w:r><w:t>__________________</w:t></w:r></w:p><w:p><w:r><w:t>Department Chairperson</w:t></w:r></w:p><w:p><w:r><w:t>Date Signed: __________</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>Approved by:</w:t></w:r></w:p><w:p><w:r><w:t>EMMYLOU A. EMPERADOR, PhD</w:t></w:r></w:p><w:p><w:r><w:t>Dean</w:t></w:r></w:p><w:p><w:r><w:t>Date Signed: __________</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>Approved by:</w:t></w:r></w:p><w:p><w:r><w:t>__________________</w:t></w:r></w:p><w:p><w:r><w:t>Chancellor</w:t></w:r></w:p></w:tc>' +
      '<w:tc><w:p><w:r><w:t>Endorsed by:</w:t></w:r></w:p><w:p><w:r><w:t>__________________</w:t></w:r></w:p><w:p><w:r><w:t>OVCAA</w:t></w:r></w:p></w:tc>' +
      '</w:tr></w:tbl>'
  );

  const detected = await detectOfficialSignatoriesInDocxBuffer(multiOfficeDocx);
  assert.deepStrictEqual(
    detected.map((d) => d.role),
    ['secretary', 'chairperson', 'dean'],
    'Must detect ONLY secretary, chairperson, dean in institutional order (excluding Faculty, Chancellor, OVCAA)'
  );

  // 2. Approval-gated rendering: when ONLY secretary & chair signed (Dean still pending), Dean stays unsigned!
  const partialHtml = await renderDocxBufferToFaithfulHtml(multiOfficeDocx, 'Form.docx', {
    preparedBy: { name: 'Hannah Lou S. Onganiza', signatureUrl: SIG_FACULTY },
    officialSignatories: [
      {
        role: 'secretary',
        officeLabel: 'College Secretary',
        status: 'signed',
        signerName: 'Dianne Kate N. Nacua',
        signatureUrl: SIG_SECRETARY,
        signedAt: '2026-12-17T08:00:00.000Z',
      },
      {
        role: 'chairperson',
        officeLabel: 'Department Chairperson',
        status: 'signed',
        signerName: 'Rene Bautista',
        signatureUrl: SIG_CHAIR,
        signedAt: '2026-12-17T09:00:00.000Z',
      },
      {
        role: 'dean',
        officeLabel: 'College Dean',
        status: 'pending',
        signerName: '',
        signatureUrl: null,
        signedAt: null,
      },
      {
        // Even if someone passes a higher office like chancellor, renderer MUST ignore it!
        role: 'chancellor',
        officeLabel: 'Chancellor',
        status: 'signed',
        signerName: 'University Chancellor',
        signatureUrl: SIG_CHANCELLOR,
        signedAt: '2026-12-17T10:00:00.000Z',
      },
    ],
  });

  assert(partialHtml.includes(SIG_FACULTY), 'Faculty Prepared by signature must be injected');
  assert(partialHtml.includes(SIG_SECRETARY), 'Signed College Secretary e-signature must be injected');
  assert(partialHtml.includes('Dianne Kate N. Nacua'), 'Signed College Secretary printed name must be injected');
  assert(partialHtml.includes(SIG_CHAIR), 'Signed Dept Chairperson e-signature must be injected');
  assert(partialHtml.includes('Rene Bautista'), 'Signed Dept Chairperson printed name must be injected');
  assert(!partialHtml.includes(SIG_DEAN), 'Pending Dean must NOT be stamped before approval');
  assert(!partialHtml.includes(SIG_CHANCELLOR), 'Higher office (Chancellor) must NEVER be injected');
  assert(partialHtml.includes('Dec 17, 2026'), 'Date Signed must be auto-filled for signed officials');

  // 3. When Dean signs a pre-typed name cell ("EMMYLOU A. EMPERADOR, PhD"), inject signature above existing name without duplicating it!
  const allSignedHtml = await renderDocxBufferToFaithfulHtml(multiOfficeDocx, 'Form.docx', {
    preparedBy: { name: 'Hannah Lou S. Onganiza', signatureUrl: SIG_FACULTY },
    officialSignatories: [
      {
        role: 'secretary',
        officeLabel: 'College Secretary',
        status: 'signed',
        signerName: 'Dianne Kate N. Nacua',
        signatureUrl: SIG_SECRETARY,
        signedAt: '2026-12-17T08:00:00.000Z',
      },
      {
        role: 'chairperson',
        officeLabel: 'Department Chairperson',
        status: 'signed',
        signerName: 'Rene Bautista',
        signatureUrl: SIG_CHAIR,
        signedAt: '2026-12-17T09:00:00.000Z',
      },
      {
        role: 'dean',
        officeLabel: 'College Dean',
        status: 'signed',
        signerName: 'Dr. Emmylou A. Emperador',
        signatureUrl: SIG_DEAN,
        signedAt: '2026-12-17T11:30:00.000Z',
      },
    ],
  });

  assert(allSignedHtml.includes(SIG_DEAN), 'Signed Dean e-signature must be injected');
  assert(
    allSignedHtml.includes('EMMYLOU A. EMPERADOR, PhD') &&
      !allSignedHtml.includes('<p class="doc-prepared-name">Dr. Emmylou A. Emperador</p>'),
    'Pre-typed Dean name in Word cell must be preserved without duplicating signerName'
  );
  assert(
    !allSignedHtml.includes('<section class="doc-official-fallback-grid">'),
    'All 3 signed officials should inject inline into their detected table cells, not fallback grid'
  );

  // 4. Non-table body paragraph detection & injection (e.g. Faculty Letter / Proposal)
  const bodyLetterDocx = await buildMinimalDocx(
    '<w:p><w:r><w:t>MEMORANDUM REQUEST</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Reviewed by:</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>______________________</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Department Chairperson</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Approved by:</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>______________________</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>College Dean</w:t></w:r></w:p>'
  );
  const bodyDetected = await detectOfficialSignatoriesInDocxBuffer(bodyLetterDocx);
  assert.deepStrictEqual(
    bodyDetected.map((d) => d.role),
    ['chairperson', 'dean'],
    'Must detect Chairperson and Dean in non-table body paragraphs'
  );
  const bodyLetterHtml = await renderDocxBufferToFaithfulHtml(bodyLetterDocx, 'Memo.docx', {
    officialSignatories: [
      {
        role: 'chairperson',
        officeLabel: 'Department Chairperson',
        status: 'signed',
        signerName: 'Rene Bautista',
        signatureUrl: SIG_CHAIR,
        signedAt: '2026-12-17T09:00:00.000Z',
      },
      {
        role: 'dean',
        officeLabel: 'College Dean',
        status: 'signed',
        signerName: 'Emmylou A. Emperador, PhD',
        signatureUrl: SIG_DEAN,
        signedAt: '2026-12-17T11:30:00.000Z',
      },
    ],
  });
  assert(bodyLetterHtml.includes(SIG_CHAIR), 'Body-paragraph Chairperson e-signature must inject inline');
  assert(bodyLetterHtml.includes(SIG_DEAN), 'Body-paragraph Dean e-signature must inject inline');
  assert(!bodyLetterHtml.includes('<section class="doc-official-fallback-grid">'), 'Should inject inline into body paragraphs');

  // 5. Real bundled official CESS Syllabus template test
  const bundledTemplatePath = path.join(__dirname, '..', 'templates', 'CESS_Official_Course_Syllabus_Template.docx');
  if (fs.existsSync(bundledTemplatePath)) {
    const templateBuf = fs.readFileSync(bundledTemplatePath);
    const tmplDetected = await detectOfficialSignatoriesInDocxBuffer(templateBuf);
    assert.deepStrictEqual(
      tmplDetected.map((d) => d.role),
      ['chairperson', 'dean'],
      'Bundled CESS Syllabus template must detect Department Chairperson (Reviewed by) and College Dean (Approved by)'
    );
  }

  // 6. DocumentController.getDocumentSignatory & previewAttachment integration (mocked models)
  const origListByDoc = SignatureModel.listByDocument;
  const origGetDocForUser = AccessControlService.getDocumentByIdForUser;
  const origGetAttBinary = AccessControlService.getAttachmentBinary;
  const origFindUserById = UserModel.findById;

  try {
    const facultyId = '11111111-1111-4111-8111-111111111111';
    const secUser = { id: '22222222-2222-4222-8222-222222222222', role: 'secretary', name: 'Dianne Kate N. Nacua', active: true };

    UserModel.findById = async (id) =>
      id === facultyId
        ? { id: facultyId, name: 'Hannah Lou S. Onganiza', role: 'faculty', signatureUrl: SIG_FACULTY }
        : null;

    SignatureModel.listByDocument = async () => [
      {
        id: 'sig-1',
        signerId: secUser.id,
        signerName: 'Dianne Kate N. Nacua',
        signerRole: 'secretary',
        office: 'secretary',
        revision: 1,
        signedAt: '2026-12-17T08:00:00.000Z',
        image: SIG_SECRETARY,
      },
      {
        id: 'sig-2',
        signerId: '44444444-4444-4444-8444-444444444444',
        signerName: 'University Chancellor',
        signerRole: 'chancellor',
        office: 'chancellor',
        revision: 1,
        signedAt: '2026-12-17T12:00:00.000Z',
        image: SIG_CHANCELLOR,
      },
    ];

    AccessControlService.getDocumentByIdForUser = async () => ({
      document_id: 'doc-1',
      requester_id: facultyId,
      requester_name: 'Hannah Lou S. Onganiza',
      requester_role: 'faculty',
      current_revision_no: 1,
      route: [
        { office: 'secretary', stage: 'check' },
        { office: 'chairperson', stage: 'review' },
        { office: 'dean', stage: 'review' },
        { office: 'chancellor', stage: 'review' },
      ],
      attachments: [],
    });

    const sigRes = makeMockRes();
    await DocumentController.getDocumentSignatory(
      { user: secUser, params: { id: 'doc-1' } },
      sigRes,
      (err) => { throw err; }
    );
    assert.strictEqual(sigRes.headers['cache-control'], 'private, no-store');
    assert.deepStrictEqual(
      sigRes.jsonBody.detectedSignatories.map((d) => d.role),
      ['secretary', 'chairperson', 'dean'],
      'Route fallback detection must strictly cap at secretary, chairperson, dean (excluding chancellor)'
    );
    assert.strictEqual(sigRes.jsonBody.officialSignatories.length, 3);
    assert.strictEqual(sigRes.jsonBody.officialSignatories[0].status, 'signed');
    assert.strictEqual(sigRes.jsonBody.officialSignatories[1].status, 'pending');
    assert.strictEqual(sigRes.jsonBody.officialSignatories[2].status, 'pending');

    // Preview endpoint injects Faculty + signed Secretary, excludes Chancellor
    AccessControlService.getAttachmentBinary = async () => ({
      document: {
        document_id: 'doc-1',
        requester_id: facultyId,
        requester_name: 'Hannah Lou S. Onganiza',
        requester_role: 'faculty',
        current_revision_no: 1,
      },
      attachment: { attachment_id: 'att-1', file_name: 'Request_Form.docx' },
      buffer: multiOfficeDocx,
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      fileName: 'Request_Form.docx',
    });

    const previewRes = makeMockRes();
    await DocumentController.previewAttachment(
      { user: secUser, params: { id: 'doc-1', attachmentId: 'att-1' }, query: {} },
      previewRes,
      (err) => { throw err; }
    );
    assert.strictEqual(previewRes.statusCode, 200);
    assert.strictEqual(previewRes.headers['cache-control'], 'private, no-store');
    assert(String(previewRes.body).includes(SIG_SECRETARY), 'Attachment preview must inject signed Secretary e-signature');
    assert(!String(previewRes.body).includes(SIG_CHANCELLOR), 'Attachment preview must NEVER inject Chancellor signature');

    console.log('✅ All official signatory detection & e-signature tests passed (6/6).');
  } finally {
    SignatureModel.listByDocument = origListByDoc;
    AccessControlService.getDocumentByIdForUser = origGetDocForUser;
    AccessControlService.getAttachmentBinary = origGetAttBinary;
    UserModel.findById = origFindUserById;
  }
}

runTests().catch((err) => {
  console.error('❌ Official signatories e-sign test failed:', err);
  process.exit(1);
});
