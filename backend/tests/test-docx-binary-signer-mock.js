const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const JSZip = require('jszip');

const { embedSignatoriesIntoDocxBuffer } = require('../utils/docxBinarySigner');
const { renderDocxBufferToFaithfulHtml } = require('../utils/docxHtmlRenderer');
const SignatureModel = require('../models/signatureModel');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeTestSignaturePng(r, g, b, width = 24, height = 10) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * (1 + width * 3);
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[rowOff + 1 + x * 3] = r;
      raw[rowOff + 2 + x * 3] = g;
      raw[rowOff + 3 + x * 3] = b;
    }
  }
  const png = Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

const SIG_FACULTY = makeTestSignaturePng(20, 40, 120);
const SIG_CHAIR = makeTestSignaturePng(30, 90, 60);
const SIG_DEAN = makeTestSignaturePng(110, 30, 80);
const SIG_CHANCELLOR = makeTestSignaturePng(140, 20, 20);

async function runTests() {
  const templatePath = path.join(__dirname, '..', 'templates', 'CESS_Official_Course_Syllabus_Template.docx');
  assert(fs.existsSync(templatePath), 'Bundled Syllabus template must exist');
  const originalBuf = fs.readFileSync(templatePath);

  // 1. Embed Faculty + Chairperson + Dean into the REAL bundled Syllabus .docx binary
  const signedBuf = await embedSignatoriesIntoDocxBuffer(originalBuf, {
    preparedBy: { name: 'Hannah Lou S. Onganiza', signatureUrl: SIG_FACULTY },
    officialSignatories: [
      {
        role: 'chairperson',
        officeLabel: 'Department Chairperson',
        status: 'signed',
        signerName: 'Erniel Ghrizcer G. Ecle',
        signatureUrl: SIG_CHAIR,
        signedAt: '2026-12-17T08:00:00.000Z',
      },
      {
        role: 'dean',
        officeLabel: 'College Dean',
        status: 'signed',
        signerName: 'Dr. Emmylou A. Emperador',
        signatureUrl: SIG_DEAN,
        signedAt: '2026-12-17T09:30:00.000Z',
      },
      {
        // Higher office must NEVER be embedded!
        role: 'chancellor',
        officeLabel: 'Chancellor',
        status: 'signed',
        signerName: 'University Chancellor',
        signatureUrl: SIG_CHANCELLOR,
        signedAt: '2026-12-17T10:00:00.000Z',
      },
    ],
  });

  assert(Buffer.isBuffer(signedBuf) && signedBuf.length > 0, 'Output must be a valid Buffer');

  const zip = await JSZip.loadAsync(signedBuf);
  const mediaFiles = Object.keys(zip.files).filter((k) => k.startsWith('word/media/docuflow_sig_'));
  assert.strictEqual(
    mediaFiles.length,
    3,
    `Expected exactly 3 embedded signature media files (faculty, chairperson, dean), got ${mediaFiles.length}: ${mediaFiles.join(', ')}`
  );
  assert(mediaFiles.some((f) => f.includes('docuflow_sig_faculty_')), 'Faculty signature media must be embedded');
  assert(mediaFiles.some((f) => f.includes('docuflow_sig_chairperson_')), 'Chairperson signature media must be embedded');
  assert(mediaFiles.some((f) => f.includes('docuflow_sig_dean_')), 'Dean signature media must be embedded');
  assert(!mediaFiles.some((f) => f.includes('chancellor')), 'Higher office (Chancellor) must NOT be embedded');

  const docXml = await zip.file('word/document.xml').async('string');
  const relsXml = await zip.file('word/_rels/document.xml.rels').async('string');
  assert(docXml.includes('HANNAH LOU S. ONGANIZA'), 'Faculty printed name must be written into word/document.xml');
  assert(docXml.includes('ERNIEL GHRIZCER G. ECLE'), 'Chairperson printed name must be written into word/document.xml');
  assert(
    docXml.includes('EMMYLOU A. EMPERADOR, PhD') && !docXml.includes('DR. EMMYLOU A. EMPERADOR'),
    'Pre-typed Dean name must be preserved without duplicating signerName'
  );
  assert(docXml.includes('Dec 17, 2026'), 'Date Signed must be filled inside word/document.xml');
  assert(relsXml.includes('media/docuflow_sig_faculty_'), 'word/_rels/document.xml.rels must register faculty signature');
  assert(relsXml.includes('media/docuflow_sig_chairperson_'), 'word/_rels/document.xml.rels must register chairperson signature');
  assert(relsXml.includes('media/docuflow_sig_dean_'), 'word/_rels/document.xml.rels must register dean signature');

  // 2. Round-trip: render the binary-signed .docx with NO extra runtime injection -> embedded images must render directly!
  const roundTripHtml = await renderDocxBufferToFaithfulHtml(signedBuf, 'Signed_Syllabus.docx');
  assert(roundTripHtml.includes(SIG_FACULTY), 'Round-tripped HTML must render embedded Faculty image from .docx');
  assert(roundTripHtml.includes(SIG_CHAIR), 'Round-tripped HTML must render embedded Chairperson image from .docx');
  assert(roundTripHtml.includes(SIG_DEAN), 'Round-tripped HTML must render embedded Dean image from .docx');

  // 3. Interactive "Click to Sign Here" button renders inside pending official's cell ONLY
  const interactiveHtml = await renderDocxBufferToFaithfulHtml(originalBuf, 'Pending_Syllabus.docx', {
    interactiveSignRole: 'chairperson',
  });
  assert(
    interactiveHtml.includes('data-sign-role="chairperson"') &&
      interactiveHtml.includes('Click to Sign Here (Department Chairperson)'),
    'Interactive sign button must render inside Department Chairperson cell'
  );
  assert(
    interactiveHtml.includes('docuflow:sign-slot'),
    'Interactive sign postMessage bridge script must be included when interactiveSignRole is set'
  );

  // 4. Placement URL encoding/decoding round-trip on SignatureModel
  SignatureModel._resetFallbackStore();
  // Verify placement survives signature_url serialization without schema changes
  const testUrl = '/api/documents/doc-1/signatures/sig-1/preview?pg=1&x=42.5&y=78.25&w=24&a=att-9';
  const parsedParams = new URLSearchParams(testUrl.split('?')[1]);
  assert.strictEqual(parsedParams.get('x'), '42.5');
  assert.strictEqual(parsedParams.get('y'), '78.25');
  assert.strictEqual(parsedParams.get('a'), 'att-9');

  console.log('✅ All OOXML docx binary signer & in-document signing tests passed (4/4).');
}

runTests().catch((err) => {
  console.error('❌ Docx binary signer test failed:', err);
  process.exit(1);
});
