/**
 * Pure classification rules for detecting CESS internal official signatory blocks
 * in submitted Word documents.
 *
 * Strictly scoped to the 3 allowed CESS offices ONLY:
 *   - 'secretary'   (College Secretary)
 *   - 'chairperson' (Department Chairperson)
 *   - 'dean'        (College Dean)
 *
 * Higher / external offices (OVCAA, VCAF, OVCSAS, Chancellor, IDS Principal, etc.)
 * and Faculty ("Prepared by:") slots are explicitly excluded.
 */

const ALLOWED_OFFICIAL_SIGNATORY_ROLES = ['secretary', 'chairperson', 'dean'];

const OFFICE_LABELS = {
  secretary: 'College Secretary',
  chairperson: 'Department Chairperson',
  dean: 'College Dean',
};

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const BLANK_LINE_PLACEHOLDER_RE = /^[_\-\u2013\u2014.\s]{4,}$/;

// Explicit exclusions so Faculty ("Prepared by:") and higher/external offices are NEVER misclassified
const EXCLUDED_OFFICE_RE =
  /\b(?:chancellor|vice\s+chancellor|ovcaa|ovcaf|vcaf|ovcsas|registrar|ids\s+principal|principal|president|accounting|budget\s+office|hr\s+office|human\s+resource|cashier|student|printed\s+name\s+and\s+signature)\b/i;

const PREPARED_BY_HEADING_RE = /^(?:prepared|submitted|requested)\s+by\s*:?/i;

const SECRETARY_ROLE_RE =
  /\b(?:college\s+secretary|cess\s+secretary|office\s+of\s+the\s+college\s+secretary|col\.?\s*sec\.?)\b/i;
const CHAIRPERSON_ROLE_RE =
  /\b(?:department\s+chairperson|dept\.?\s*chairperson|dept\.?\s*chair|department\s+chair|program\s+chair|chairperson)\b/i;
const DEAN_ROLE_RE = /\b(?:college\s+dean|cess\s+dean|office\s+of\s+the\s+dean|dean)\b/i;

const SECRETARY_HEADING_RE = /^(?:checked|verified|attested|certified|recorded)\s+by\s*:?/i;
const CHAIRPERSON_HEADING_RE = /^(?:reviewed|endorsed|recommended)\s+by\s*:?/i;
const DEAN_HEADING_RE = /^approved\s+by\s*:?/i;
const RECOMMENDING_APPROVAL_RE = /^recommending\s+approval\s*:?/i;
const NOTED_BY_RE = /^noted\s+by\s*:?/i;
const DATE_SIGNED_LINE_RE = /^date(?:\s+signed)?\s*:/i;

function sanitizeSignatureDataUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\s+/g, '');
  return SAFE_DATA_IMAGE_RE.test(cleaned) ? cleaned : null;
}

function isOfficialHeadingLine(txt = '') {
  const clean = String(txt || '').trim();
  return (
    SECRETARY_HEADING_RE.test(clean) ||
    CHAIRPERSON_HEADING_RE.test(clean) ||
    DEAN_HEADING_RE.test(clean) ||
    RECOMMENDING_APPROVAL_RE.test(clean) ||
    NOTED_BY_RE.test(clean)
  );
}

function isOfficialRoleLine(txt = '') {
  const clean = String(txt || '').trim();
  return (
    SECRETARY_ROLE_RE.test(clean) ||
    CHAIRPERSON_ROLE_RE.test(clean) ||
    (DEAN_ROLE_RE.test(clean) && !/\bassociate\s+dean\b/i.test(clean)) ||
    DATE_SIGNED_LINE_RE.test(clean)
  );
}

function classifyOfficialRoleFromLines(lines = []) {
  const cleaned = (Array.isArray(lines) ? lines : [])
    .map((line) => String(line || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  if (cleaned.length === 0) return null;

  const joined = cleaned.join(' | ');
  const firstLine = cleaned[0];

  // Never hijack Faculty's "Prepared by:" / "Submitted by:" / "Requested by:" slot
  if (PREPARED_BY_HEADING_RE.test(firstLine)) return null;

  // Never classify higher or external offices (Chancellor, OVCAA, VCAF, OVCSAS, IDS Principal, etc.)
  if (EXCLUDED_OFFICE_RE.test(joined)) return null;

  // Priority 1: Explicit role/title lines inside the cell or block
  if (SECRETARY_ROLE_RE.test(joined)) return 'secretary';
  if (CHAIRPERSON_ROLE_RE.test(joined)) return 'chairperson';
  if (DEAN_ROLE_RE.test(joined) && !/\bassociate\s+dean\b/i.test(joined)) return 'dean';

  // Priority 2: Standard institutional headings when paired with a signatory cue
  const hasSignatoryCue =
    cleaned.length <= 6 &&
    (cleaned.some((l) => BLANK_LINE_PLACEHOLDER_RE.test(l)) ||
      cleaned.some((l) => DATE_SIGNED_LINE_RE.test(l)) ||
      cleaned.length >= 2);

  if (!hasSignatoryCue) return null;

  if (SECRETARY_HEADING_RE.test(firstLine)) return 'secretary';
  if (CHAIRPERSON_HEADING_RE.test(firstLine)) return 'chairperson';
  if (DEAN_HEADING_RE.test(firstLine)) return 'dean';
  if (RECOMMENDING_APPROVAL_RE.test(firstLine)) return 'chairperson';
  if (NOTED_BY_RE.test(firstLine)) return 'secretary';

  return null;
}

function formatSignatoryDate(isoOrDate) {
  if (!isoOrDate) return '';
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

module.exports = {
  ALLOWED_OFFICIAL_SIGNATORY_ROLES,
  OFFICE_LABELS,
  SAFE_DATA_IMAGE_RE,
  BLANK_LINE_PLACEHOLDER_RE,
  PREPARED_BY_HEADING_RE,
  SECRETARY_ROLE_RE,
  CHAIRPERSON_ROLE_RE,
  DEAN_ROLE_RE,
  DATE_SIGNED_LINE_RE,
  sanitizeSignatureDataUrl,
  isOfficialHeadingLine,
  isOfficialRoleLine,
  classifyOfficialRoleFromLines,
  formatSignatoryDate,
};
