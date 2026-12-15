/**
 * Isolated Mock Test: Bundled Official MSU-Naawan CESS Syllabus Template & Faithful OOXML DOCX HTML Previewer
 * Zero live DB / Supabase network calls.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DirectoryModel = require('../models/directoryModel');
const FileStorageService = require('../services/fileStorageService');

(async () => {
  console.log('=== Running Bundled Syllabus Template & Faithful DOCX Preview Mock Tests ===');

  // Mock Supabase Storage listing as empty (fresh deployment before Secretary uploads a custom override)
  const originalListFiles = FileStorageService.listFilesInFolder;
  FileStorageService.listFilesInFolder = async () => [];

  try {
    // 1. Default Official Syllabus Template serves the bundled MSU-Naawan CESS `.docx`
    DirectoryModel._resetOfficialTemplateMemory();
    const binary = await DirectoryModel.getOfficialTemplateBinary();
    const diskBuf = fs.readFileSync(
      path.join(__dirname, '..', 'templates', 'CESS_Official_Course_Syllabus_Template.docx')
    );

    assert(Buffer.isBuffer(binary.buffer), 'Template binary must be a Buffer');
    assert.strictEqual(binary.buffer[0], 0x50, 'Template binary must start with ZIP signature P');
    assert.strictEqual(binary.buffer[1], 0x4b, 'Template binary must start with ZIP signature K');
    assert.strictEqual(binary.buffer.length, diskBuf.length, 'Default binary must match bundled official template');
    assert.strictEqual(
      binary.mimeType,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    console.log('✅ Test 1 passed: Default Official Syllabus Template serves bundled MSU-Naawan CESS .docx.');

    // 2. Faithful OOXML HTML preview preserves landscape width, cropped header/footer, shading, column widths, nested tables, lists & signature block
    const html = await FileStorageService.convertDocxBufferToSafeHtml(binary.buffer, binary.fileName);
    assert(html.startsWith('<!DOCTYPE html>'), 'Must return a full HTML document');
    assert(html.includes('DOCX Preview • Landscape'), 'Must detect landscape orientation');
    assert(html.includes('max-width: 1248px;'), 'Must render 13-inch landscape width cleanly');
    assert(html.includes('doc-chrome-header'), 'Must render cropped MSU-Naawan header banner');
    assert(html.includes('doc-chrome-footer'), 'Must render cropped Bagong Pilipinas footer banner');
    assert(html.includes('aspect-ratio: 1994 / 253'), 'Must crop header1 image via <a:srcRect>');
    assert(html.includes('aspect-ratio: 1998 / 112'), 'Must crop footer1 image via <a:srcRect>');
    assert(
      !html.includes('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ'),
      'Must strip 1x1 spacer PNG image'
    );
    assert(
      html.includes('MSUN-CESS-SYL-000-2025-REV0') && html.includes('doc-textbox-right'),
      'Must render top-right document control code textbox'
    );
    assert(html.includes('College of Education and Social Sciences'), 'Must render college header');
    assert(html.includes('COURSE SYLLABUS IN _________'), 'Must render syllabus title');
    assert(html.includes('background-color:#d9e2f3'), 'Must preserve Word light-blue header shading (#d9e2f3)');
    assert(!html.includes('<th'), 'Must not turn Google-Docs tblHeader body rows into purple bold <th>');
    assert.strictEqual((html.match(/<table /g) || []).length, 9, 'Must render all 7 top-level + 2 nested tables');
    assert(html.includes('width:50.00%;'), 'Must preserve PART III 50/50 split column widths');
    assert(html.includes('doc-list-marker">a. </span>'), 'Must preserve nested lettered list numbering (a., b., c.)');
    assert(html.includes('doc-empty-row'), 'Must preserve readable height for empty Course Learning Plan rows');
    assert(html.includes('EMMYLOU A. EMPERADOR, PhD'), 'Must render signature block');
    assert(html.includes('class="doc-sig-line"'), 'Must render right-aligned Learning Contract signature lines');
    assert(
      !/class="doc-sig-line"[^>]*>[\s\S]*?<span class="doc-tab">/.test(html),
      'Learning Contract signature lines must not leave stray horizontal tab spans'
    );
    assert(!/<script\b/i.test(html), 'Rendered HTML must never contain <script> tags');
    console.log('✅ Test 2 passed: Faithful OOXML preview renders landscape CESS syllabus with cropped letterhead/footer, tables, shading & lists.');

    // 3. Portrait starter DOCX built by buildValidDocxBuffer() renders cleanly with portrait width and zero regressions
    const portraitDocx = FileStorageService.buildValidDocxBuffer({
      title: 'Sample Faculty Syllabus <script>alert(1)</script>',
      subtitle: 'EDUC 201 — Assessment of Learning',
      sections: [
        {
          heading: 'Course Description',
          lines: ['Covers formative & summative classroom assessment strategies.'],
        },
      ],
    });
    const portraitHtml = await FileStorageService.convertDocxBufferToSafeHtml(portraitDocx, 'EDUC201.docx');
    assert(!portraitHtml.includes('DOCX Preview • Landscape'), 'Portrait doc must not get landscape badge');
    assert(portraitHtml.includes('Sample Faculty Syllabus &lt;script&gt;alert(1)&lt;/script&gt;'), 'Must HTML-escape raw tags');
    assert(!/<script\b/i.test(portraitHtml), 'Must prevent XSS injection');
    assert(portraitHtml.includes('Course Description'), 'Must render section headings');
    console.log('✅ Test 3 passed: Portrait OOXML DOCX renders cleanly and escapes unsafe HTML.');

    // 4. Faculty Syllabus Preview injects Faculty Account Settings e-signature & Name into "Prepared by:" cell
    const sampleSigDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC';
    const facultyHtml = await FileStorageService.convertDocxBufferToSafeHtml(
      binary.buffer,
      'GEC101_Understanding_the_Self.docx',
      {
        preparedBy: {
          name: 'Hannah Lou S. Onganiza',
          signatureUrl: sampleSigDataUrl,
        },
      }
    );
    assert(facultyHtml.includes('class="doc-prepared-signatory"'), 'Must inject prepared-by signatory wrapper');
    assert(facultyHtml.includes(sampleSigDataUrl), 'Must render uploaded Faculty e-signature image');
    assert(
      facultyHtml.includes('<p class="doc-prepared-name">Hannah Lou S. Onganiza</p>'),
      'Must display Faculty printed name in Prepared by section'
    );
    assert(
      !facultyHtml.includes('Prepared by:</span></p><p><span style="font-family:\'Palatino Linotype\', \'Book Antiqua\', Palatino, Georgia, serif"><strong>____________________________________</strong>'),
      'Must replace the blank underscore placeholder in Prepared by cell'
    );
    assert(!facultyHtml.includes('<section class="doc-prepared-fallback"'), 'Should inject inline into Prepared by cell, not fallback');
    assert(!html.includes('class="doc-prepared-signatory"'), 'Official Template preview must keep Prepared by blank');
    console.log('✅ Test 4 passed: Faculty e-signature & Name automatically appear in Prepared by cell while Official Template stays blank.');

    // 5. Faculty without uploaded signature still displays Name cleanly without broken <img>, and unsafe payloads are sanitized
    const nameOnlyHtml = await FileStorageService.convertDocxBufferToSafeHtml(
      binary.buffer,
      'GEC101.docx',
      {
        preparedBy: {
          name: 'Prof. <script>x</script> Ana Lim',
          signatureUrl: 'javascript:alert(1)',
        },
      }
    );
    assert(nameOnlyHtml.includes('Prof. &lt;script&gt;x&lt;/script&gt; Ana Lim'), 'Must HTML-escape Faculty name');
    assert(!nameOnlyHtml.includes('javascript:alert'), 'Must strip unsafe non-data:image signature URLs');
    assert(!nameOnlyHtml.includes('class="doc-prepared-sig-img"'), 'Must omit <img> when no valid data:image signature exists');

    // 6. Custom DOCX without a Prepared by table cell appends the fallback Prepared by block
    const customFallbackHtml = await FileStorageService.convertDocxBufferToSafeHtml(
      portraitDocx,
      'Custom_Syllabus.docx',
      {
        preparedBy: {
          name: 'Hannah Lou S. Onganiza',
          signatureUrl: sampleSigDataUrl,
        },
      }
    );
    assert(customFallbackHtml.includes('class="doc-prepared-fallback"'), 'Must append Prepared by fallback block for non-template DOCX');
    assert(customFallbackHtml.includes(sampleSigDataUrl), 'Fallback block must render signature image');
    console.log('✅ Test 5 & 6 passed: Name-only rendering, XSS/URL sanitization, and non-template fallback verified.');

    console.log('\n🎉 ALL 6 SYLLABUS TEMPLATE & PREPARED-BY SIGNATURE PREVIEW TESTS PASSED!');
  } finally {
    FileStorageService.listFilesInFolder = originalListFiles;
  }
})().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
