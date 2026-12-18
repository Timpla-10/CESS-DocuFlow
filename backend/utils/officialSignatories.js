const JSZip = require('jszip');
const { DOMParser } = require('@xmldom/xmldom');
const SignatureModel = require('../models/signatureModel');
const UserModel = require('../models/userModel');
const FileStorageService = require('../services/fileStorageService');
const { ROLES, ROLE_OFFICE } = require('./roles');
const {
  ALLOWED_OFFICIAL_SIGNATORY_ROLES,
  OFFICE_LABELS,
  PREPARED_BY_HEADING_RE,
  SECRETARY_ROLE_RE,
  CHAIRPERSON_ROLE_RE,
  DEAN_ROLE_RE,
  sanitizeSignatureDataUrl,
  isOfficialHeadingLine,
  isOfficialRoleLine,
  classifyOfficialRoleFromLines,
} = require('./officialSignatoryRules');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeRoleKey(roleOrOffice) {
  const raw = String(roleOrOffice || '').trim().toLowerCase();
  if (!raw) return null;
  const mapped = ROLE_OFFICE[raw] || raw;
  return ALLOWED_OFFICIAL_SIGNATORY_ROLES.includes(mapped) ? mapped : null;
}

function extractParagraphText(pEl) {
  if (!pEl) return '';
  const tNodes = pEl.getElementsByTagName('w:t');
  let out = '';
  for (let i = 0; i < tNodes.length; i += 1) {
    out += tNodes[i].textContent || '';
  }
  return out.replace(/\s+/g, ' ').trim();
}

function childElements(node, tagName = null) {
  const out = [];
  if (!node) return out;
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1 && (!tagName || c.tagName === tagName)) {
      out.push(c);
    }
  }
  return out;
}

/**
 * Parses a `.docx` binary buffer and detects which of the 3 allowed CESS official signatories
 * (`secretary`, `chairperson`, `dean`) have signatory blocks in the document.
 */
async function detectOfficialSignatoriesInDocxBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return [];

  let zip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return [];
  }

  const docEntry = zip.file('word/document.xml');
  if (!docEntry) return [];

  const xml = await docEntry.async('string');
  const parser = new DOMParser({
    errorHandler: { warning: () => {}, error: () => {}, fatalError: () => {} },
  });
  const doc = parser.parseFromString(xml, 'application/xml');
  const body = doc?.getElementsByTagName('w:body')?.[0];
  if (!body) return [];

  const detectedMap = new Map(); // role -> { role, officeLabel, matchedText, source }

  // 1. Scan all table cells (<w:tc>)
  const cells = body.getElementsByTagName('w:tc');
  for (let i = 0; i < cells.length; i += 1) {
    const tc = cells[i];
    const pEls = childElements(tc, 'w:p');
    const lines = pEls.map(extractParagraphText).filter(Boolean);
    const role = classifyOfficialRoleFromLines(lines);
    if (role && !detectedMap.has(role)) {
      detectedMap.set(role, {
        role,
        officeLabel: OFFICE_LABELS[role],
        matchedText: lines.slice(0, 3).join(' · '),
        source: 'docx',
      });
    }
  }

  // 2. Scan top-level body paragraphs (<w:p> direct children of <w:body>) in sliding signature blocks
  const topParagraphs = childElements(body, 'w:p').map(extractParagraphText).filter(Boolean);
  for (let i = 0; i < topParagraphs.length; i += 1) {
    const line = topParagraphs[i];
    if (
      !isOfficialHeadingLine(line) &&
      !SECRETARY_ROLE_RE.test(line) &&
      !CHAIRPERSON_ROLE_RE.test(line) &&
      !DEAN_ROLE_RE.test(line)
    ) {
      continue;
    }

    // Collect a small contiguous window (up to 4 lines, stopping at another heading)
    const windowLines = [line];
    if (isOfficialHeadingLine(line)) {
      for (let j = i + 1; j < Math.min(topParagraphs.length, i + 5); j += 1) {
        const nextLine = topParagraphs[j];
        if (isOfficialHeadingLine(nextLine) || PREPARED_BY_HEADING_RE.test(nextLine)) break;
        windowLines.push(nextLine);
      }
    } else if (i > 0) {
      // Role line encountered directly (e.g. "____________________" followed by "College Dean")
      const prev1 = topParagraphs[i - 1];
      const prev2 = i > 1 ? topParagraphs[i - 2] : null;
      if (prev2 && isOfficialHeadingLine(prev2)) {
        windowLines.unshift(prev2, prev1);
      } else if (prev1 && (/^[_\-\u2013\u2014.\s]{4,}$/.test(prev1) || isOfficialHeadingLine(prev1))) {
        windowLines.unshift(prev1);
      }
    }

    const role = classifyOfficialRoleFromLines(windowLines);
    if (role && !detectedMap.has(role)) {
      detectedMap.set(role, {
        role,
        officeLabel: OFFICE_LABELS[role],
        matchedText: windowLines.slice(0, 3).join(' · '),
        source: 'docx',
      });
    }
  }

  // Preserve institutional order: Secretary -> Department Chairperson -> College Dean
  return ALLOWED_OFFICIAL_SIGNATORY_ROLES.filter((role) => detectedMap.has(role)).map((role) =>
    detectedMap.get(role)
  );
}

/**
 * Extracts allowed official signatory roles (`secretary`, `chairperson`, `dean`)
 * from a document's configured routing chain (used as fallback when no `.docx` attachment exists).
 */
function detectOfficialSignatoriesFromRoute(doc) {
  const steps = Array.isArray(doc?.route)
    ? doc.route
    : Array.isArray(doc?.route_steps)
    ? doc.route_steps
    : [];

  const found = new Set();
  for (const step of steps) {
    const role = normalizeRoleKey(step?.office || step?.office_name || step?.role);
    if (role) found.add(role);
  }

  // Also check current_office / office names in case route_steps wasn't hydrated on minimal doc payloads
  const currentOfficeRole = normalizeRoleKey(doc?.current_office || doc?.currentOffice);
  if (currentOfficeRole) found.add(currentOfficeRole);

  return ALLOWED_OFFICIAL_SIGNATORY_ROLES.filter((role) => found.has(role)).map((role) => ({
    role,
    officeLabel: OFFICE_LABELS[role],
    matchedText: OFFICE_LABELS[role],
    source: 'route',
  }));
}

async function resolveSignatureImageDataUrl(sig) {
  if (!sig) return null;

  // 1. Inline data URL directly on the document_signature record
  const direct = sanitizeSignatureDataUrl(sig.image) || sanitizeSignatureDataUrl(sig.signatureUrl);
  if (direct) return direct;

  // 2. Stored binary in Supabase Storage / FileStorageService
  if (sig.storagePath) {
    try {
      const downloaded = await FileStorageService.downloadFile(sig.storagePath, {
        fallbackMimeType: sig.mimeType || 'image/png',
      });
      if (downloaded?.buffer && downloaded.buffer.length > 0) {
        const mime = downloaded.mimeType || sig.mimeType || 'image/png';
        const dataUrl = `data:${mime};base64,${downloaded.buffer.toString('base64')}`;
        const safe = sanitizeSignatureDataUrl(dataUrl);
        if (safe) return safe;
      }
    } catch {
      // Fall through to user's saved Account Settings signature
    }
  }

  // 3. Fallback to the signer's saved Account Settings signature (`"User".signature_url`)
  if (sig.signerId && UUID_RE.test(String(sig.signerId))) {
    try {
      const userRecord = await UserModel.findById(String(sig.signerId));
      const userSig = sanitizeSignatureDataUrl(userRecord?.signatureUrl || userRecord?.signature_url);
      if (userSig) return userSig;
    } catch {
      // Ignore lookup error
    }
  }

  return null;
}

/**
 * Resolves BOTH:
 *  - `detectedSignatories`: which of `{ secretary, chairperson, dean }` are detected in the document
 *  - `officialSignatories`: full status array for each detected/signed CESS official (capped strictly to
 *    `secretary`, `chairperson`, `dean`), including live `data:image/*` signature data for signed officials.
 */
async function resolveDocumentOfficialSignatories(doc, { docxBuffer = null } = {}) {
  if (!doc) {
    return { detectedSignatories: [], officialSignatories: [] };
  }

  const docId = doc.document_id || doc.id;
  const currentRevision = Number(doc.current_revision_no || doc.revision || 1);

  // 1. Detect signatory slots from `.docx` buffer (or fallback to route filtered to Sec / Chair / Dean)
  let detected = docxBuffer ? await detectOfficialSignatoriesInDocxBuffer(docxBuffer) : [];
  if (detected.length === 0) {
    detected = detectOfficialSignatoriesFromRoute(doc);
  }

  // 2. Load official recorded signatures for this document & current revision (strictly Sec / Chair / Dean)
  let rawSignatures = Array.isArray(doc.signatures) ? doc.signatures : null;
  if (!rawSignatures && docId) {
    rawSignatures = await SignatureModel.listByDocument(docId).catch(() => []);
  }
  rawSignatures = Array.isArray(rawSignatures) ? rawSignatures : [];

  const signedByRole = new Map();
  for (const sig of rawSignatures) {
    const rev = Number(sig.revision || sig.revision_no || 1);
    if (rev !== currentRevision) continue;
    const role = normalizeRoleKey(sig.office || sig.signerRole || sig.signer_role);
    if (!role) continue;
    // Keep the latest signature recorded by that office on the current revision
    signedByRole.set(role, sig);
  }

  // Build ordered union of detected roles + any already-signed allowed roles (strictly capped at Sec, Chair, Dean)
  const detectedRoleSet = new Set(detected.map((d) => d.role));
  const allRelevantRoles = ALLOWED_OFFICIAL_SIGNATORY_ROLES.filter(
    (role) => detectedRoleSet.has(role) || signedByRole.has(role)
  );

  const officialSignatories = [];
  for (const role of allRelevantRoles) {
    const detectedEntry = detected.find((d) => d.role === role) || null;
    const sig = signedByRole.get(role) || null;
    const signatureUrl = sig ? await resolveSignatureImageDataUrl(sig) : null;

    officialSignatories.push({
      role,
      officeLabel: OFFICE_LABELS[role],
      detected: Boolean(detectedEntry),
      source: detectedEntry?.source || 'signature',
      status: sig ? 'signed' : 'pending',
      signerId: sig?.signerId || sig?.signer_id || null,
      signerName: sig?.signerName || sig?.signer_name || '',
      signatureUrl,
      signedAt: sig?.signedAt || sig?.signed_at || null,
      actionType: sig?.actionType || sig?.action_type || null,
      placement: sig?.placement || null,
    });
  }

  return {
    detectedSignatories: detected,
    officialSignatories,
  };
}

module.exports = {
  ALLOWED_OFFICIAL_SIGNATORY_ROLES,
  OFFICE_LABELS,
  sanitizeSignatureDataUrl,
  normalizeRoleKey,
  classifyOfficialRoleFromLines,
  isOfficialHeadingLine,
  isOfficialRoleLine,
  detectOfficialSignatoriesInDocxBuffer,
  detectOfficialSignatoriesFromRoute,
  resolveDocumentOfficialSignatories,
};
